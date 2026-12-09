import { Component } from '@theme/component';
import { debounce, onAnimationEnd, prefersReducedMotion } from '@theme/utilities';
import { sectionRenderer } from '@theme/section-renderer';
import { morph } from '@theme/morph';
import { RecentlyViewed } from '@theme/recently-viewed-products';
import { DialogCloseEvent, DialogOpenEvent, DialogComponent } from '@theme/dialog';

/**
 * A custom element that allows the user to search for resources available on the store.
 *
 * @typedef {object} Refs
 * @property {HTMLInputElement} searchInput - The search input element.
 * @property {HTMLElement} predictiveSearchResults - The predictive search results container.
 * @property {HTMLElement} resetButton - The reset button element.
 * @property {HTMLElement[]} [resultsItems] - The search results items elements.
 * @property {HTMLElement} [recentlyViewedWrapper] - The recently viewed products wrapper.
 * @property {HTMLElement[]} [recentlyViewedTitle] - The recently viewed title elements.
 * @property {HTMLElement[]} [recentlyViewedItems] - The recently viewed product items.
 * @extends {Component<Refs>}
 */
class PredictiveSearchComponent extends Component {
  requiredRefs = ['searchInput', 'predictiveSearchResults', 'resetButton'];

  #controller = new AbortController();

  /**
   * @type {AbortController | null}
   */
  #activeFetch = null;

  #emptyStateLoaded = false;

  /**
   * Get the dialog component.
   * @returns {DialogComponent | null} The dialog component.
   */
  get dialog() {
    return this.closest('dialog-component');
  }

  connectedCallback() {
    super.connectedCallback();

    const { dialog } = this;
    const { signal } = this.#controller;

    if (this.refs.searchInput.value.length > 0) {
      this.#showResetButton();
    }

    this.#syncResultsLayout();

    if (dialog) {
      document.addEventListener('keydown', this.#handleKeyboardShortcut, { signal });
      dialog.addEventListener(DialogCloseEvent.eventName, this.#handleDialogClose, { signal });
      dialog.addEventListener(DialogOpenEvent.eventName, this.#handleDialogOpen, { signal, once: true });

      this.addEventListener('click', this.#handleModalClick, { signal });
    }

    if (RecentlyViewed.getProducts().length > 0) {
      requestIdleCallback(() => {
        this.#loadEmptyState();
      });
    }
  }

  static #RESULTS_LAYOUT_KEY = 'predictive-search-results-layout';

  /**
   * Switches the product results between list rows and a grid, and remembers the choice.
   * @param {MouseEvent} event - The click on a layout toggle button
   */
  setResultsLayout(event) {
    // The framework points `target` at the element that declares on:click.
    const button = event.target instanceof HTMLElement ? event.target : null;
    const layout = button?.dataset.layout === 'list' ? 'list' : 'grid';

    try {
      localStorage.setItem(PredictiveSearchComponent.#RESULTS_LAYOUT_KEY, layout);
    } catch {
      // Storage can be unavailable (private mode); the layout still applies for this page.
    }

    this.#syncResultsLayout(layout);
  }

  /**
   * Keeps Enter and Space on a layout toggle button from reaching the form's result navigation.
   * The framework routes a keydown only to the closest `on:keydown` owner.
   * @param {KeyboardEvent} _event
   */
  keepLayoutToggleKeys = (_event) => {};

  /**
   * Applies the saved results layout to this component and the toggle buttons in the current results.
   * @param {string} [layout] - The layout to apply, defaults to the saved one
   */
  #syncResultsLayout(layout) {
    if (!layout) {
      try {
        layout = localStorage.getItem(PredictiveSearchComponent.#RESULTS_LAYOUT_KEY) ?? 'grid';
      } catch {
        layout = this.dataset.resultsLayout ?? 'grid';
      }
    }
    if (layout !== 'list') layout = 'grid';

    this.dataset.resultsLayout = layout;

    for (const button of this.querySelectorAll('.predictive-search-layout-toggle__button')) {
      if (!(button instanceof HTMLElement)) continue;
      button.setAttribute('aria-pressed', String(button.dataset.layout === layout));
    }
  }

  /**
   * Handles clicks within the predictive search modal to maintain focus on the input
   * @param {MouseEvent} event - The mouse event
   */
  #handleModalClick = (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    const isInteractiveElement =
      target instanceof HTMLButtonElement ||
      target instanceof HTMLAnchorElement ||
      target instanceof HTMLInputElement ||
      target.closest('button') ||
      target.closest('a') ||
      target.closest('input');

    if (!isInteractiveElement && this.refs.searchInput) {
      this.refs.searchInput.focus();
    }
  };

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#controller.abort();
  }

  /**
   * Handles the CMD+K key combination.
   * @param {KeyboardEvent} event - The keyboard event.
   */
  #handleKeyboardShortcut = (event) => {
    if (event.metaKey && event.key === 'k') {
      this.dialog?.toggleDialog();
    }
  };

  /**
   * Handles the dialog close event.
   */
  #handleDialogClose = () => {
    this.#resetSearch();
  };

  #handleDialogOpen = () => {
    if (!this.#emptyStateLoaded && RecentlyViewed.getProducts().length > 0) {
      this.#loadEmptyState();
    }
  };

  #loadEmptyState() {
    if (this.#emptyStateLoaded) return;
    this.#emptyStateLoaded = true;
    this.resetSearch(false);
  }

  get #allResultsItems() {
    const containers = Array.from(
      this.querySelectorAll(
        '.predictive-search-results__wrapper-queries, ' +
          '.predictive-search-results__wrapper-products, ' +
          '.predictive-search-results__list'
      )
    );

    const allItems = containers
      .flatMap((container) => {
        if (container.classList.contains('predictive-search-results__wrapper-products')) {
          return Array.from(container.querySelectorAll('.predictive-search-results__card'));
        }
        return Array.from(container.querySelectorAll('[ref="resultsItems[]"], .predictive-search-results__card'));
      })
      .filter((item) => item instanceof HTMLElement);

    return /** @type {HTMLElement[]} */ (allItems);
  }

  /**
   * Track whether the last interaction was keyboard-based
   * @type {boolean}
   */
  #isKeyboardNavigation = false;

  get #currentIndex() {
    return this.#allResultsItems?.findIndex((item) => item.getAttribute('aria-selected') === 'true') ?? -1;
  }

  set #currentIndex(index) {
    if (!this.#allResultsItems?.length) return;

    let activeItem = null;

    this.#allResultsItems.forEach((item) => {
      item.classList.remove('keyboard-focus');
    });

    for (const [itemIndex, item] of this.#allResultsItems.entries()) {
      if (itemIndex === index) {
        item.setAttribute('aria-selected', 'true');
        if (this.#isKeyboardNavigation) {
          item.classList.add('keyboard-focus');
        }
        activeItem = item;
      } else {
        item.removeAttribute('aria-selected');
      }
    }

    activeItem?.scrollIntoView({ behavior: prefersReducedMotion() ? 'instant' : 'smooth', block: 'nearest' });
    this.refs.searchInput.focus();
  }

  get #currentItem() {
    return this.#allResultsItems?.[this.#currentIndex];
  }

  /**
   * Navigate through the predictive search results using arrow keys or close them with the Escape key.
   * @param {KeyboardEvent} event - The keyboard event.
   */
  onSearchKeyDown = (event) => {
    if (event.key === 'Escape') {
      this.#resetSearch();
      return;
    }

    if (!this.#allResultsItems?.length || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      return;
    }

    const currentIndex = this.#currentIndex;
    const totalItems = this.#allResultsItems.length;

    switch (event.key) {
      case 'ArrowDown':
        this.#isKeyboardNavigation = true;
        event.preventDefault();
        this.#currentIndex = currentIndex < totalItems - 1 ? currentIndex + 1 : 0;
        break;

      case 'Tab':
        if (event.shiftKey) {
          this.#isKeyboardNavigation = true;
          event.preventDefault();
          this.#currentIndex = currentIndex > 0 ? currentIndex - 1 : totalItems - 1;
        } else {
          this.#isKeyboardNavigation = true;
          event.preventDefault();
          this.#currentIndex = currentIndex < totalItems - 1 ? currentIndex + 1 : 0;
        }
        break;

      case 'ArrowUp':
        this.#isKeyboardNavigation = true;
        event.preventDefault();
        this.#currentIndex = currentIndex > 0 ? currentIndex - 1 : totalItems - 1;
        break;

      case 'Enter': {
        const singleResultContainer = this.refs.predictiveSearchResults.querySelector('[data-single-result-url]');
        if (singleResultContainer instanceof HTMLElement && singleResultContainer.dataset.singleResultUrl) {
          event.preventDefault();
          window.location.href = singleResultContainer.dataset.singleResultUrl;
          return;
        }

        if (this.#currentIndex >= 0) {
          event.preventDefault();
          this.#currentItem?.querySelector('a')?.click();
        } else {
          const searchUrl = new URL(Theme.routes.search_url, location.origin);
          searchUrl.searchParams.set('q', this.refs.searchInput.value);
          window.location.href = searchUrl.toString();
        }
        break;
      }
    }
  };

  /**
   * Clears the recently viewed products.
   * @param {Event} event - The event.
   */
  clearRecentlyViewedProducts(event) {
    event.stopPropagation();

    RecentlyViewed.clearProducts();

    const { recentlyViewedItems, recentlyViewedTitle, recentlyViewedWrapper } = this.refs;

    const allRecentlyViewedElements = [...(recentlyViewedItems || []), ...(recentlyViewedTitle || [])];

    if (allRecentlyViewedElements.length === 0) {
      return;
    }

    if (recentlyViewedWrapper) {
      recentlyViewedWrapper.classList.add('removing');

      onAnimationEnd(recentlyViewedWrapper, () => {
        recentlyViewedWrapper.remove();
      });
    }
  }

  /**
   * Reset the search state.
   * @param {boolean} [keepFocus=true] - Whether to keep focus on input after reset
   */
  resetSearch = debounce((keepFocus = true) => {
    if (keepFocus) {
      this.refs.searchInput.focus();
    }
    this.#resetSearch();
  }, 100);

  /**
   * Debounce the search handler to fetch and display search results based on the input value.
   * Reset the current selection index and close results if the search term is empty.
   */
  search = debounce((event) => {
    // If the input is not a text input (like using the Escape key), don't search
    if (!event.inputType) return;

    const searchTerm = this.refs.searchInput.value.trim();
    this.#currentIndex = -1;

    if (!searchTerm.length) {
      this.#resetSearch();
      return;
    }

    this.#showResetButton();
    this.#getSearchResults(searchTerm);
  }, 200);

  /**
   * Resets scroll positions for search results containers
   */
  #resetScrollPositions() {
    requestAnimationFrame(() => {
      this.refs.predictiveSearchResults.querySelector('.predictive-search-results__inner')?.scrollTo(0, 0);
      this.querySelector('.predictive-search-form__content')?.scrollTo(0, 0);
    });
  }

  /**
   * Set once the predictive search AJAX endpoint is confirmed to reject this buyer's
   * locale (4xx), so later keystrokes skip straight to the /search fallback instead of
   * wasting a round trip on a request that's already known to fail.
   * @type {boolean}
   */
  #predictiveSearchUnavailable = false;

  /**
   * Fetch search results using the section renderer and update the results container.
   * @param {string} searchTerm - The term to search for
   */
  async #getSearchResults(searchTerm) {
    if (!this.dataset.sectionId) return;

    const abortController = this.#createAbortController();

    if (this.#predictiveSearchUnavailable) {
      await this.#getSearchResultsFallback(searchTerm, abortController);
      return;
    }

    const url = new URL(Theme.routes.predictive_search_url, location.origin);
    url.searchParams.set('q', searchTerm);
    url.searchParams.set('resources[limit_scope]', 'each');
    // Ensure the predictive search returns product fields we need (title, variants and sku, tags)
    url.searchParams.set('resources[options][fields]', 'title,variants.title,variants.sku,tag');

    const { predictiveSearchResults } = this.refs;
    const tierOneProductsRequest = this.#getTierOneProductsList(searchTerm);

    sectionRenderer
      .getSectionHTML(this.dataset.sectionId, false, url)
      .then(async (resultsMarkup) => {
        if (!resultsMarkup) return;

        const tierOneProductsList = await tierOneProductsRequest;

        if (abortController.signal.aborted) return;

        morph(predictiveSearchResults, this.#withTierOneProducts(resultsMarkup, tierOneProductsList));
        this.#syncResultsLayout();

        this.#resetScrollPositions();
      })
      .catch((error) => {
        if (abortController.signal.aborted) return;

        // The predictive search AJAX endpoint can reject some buyer locales (e.g. secondary
        // storefront languages) with a 4xx response, even though the full-text /search page
        // works fine for them. Fetch this same section through the regular /search endpoint
        // instead, which doesn't have this restriction — sections/predictive-search.liquid
        // renders real matches from `search.results` in that case.
        const statusMatch = error instanceof Error && error.message.match(/status (\d+)/);
        const status = statusMatch ? Number(statusMatch[1]) : NaN;

        if (status >= 400 && status < 500) {
          this.#predictiveSearchUnavailable = true;
          this.#getSearchResultsFallback(searchTerm, abortController);
          return;
        }

        console.error(error);
      });
  }

  /**
   * Predictive search returns at most 10 products, so tier-one products (SKU codes like SIR1-, PIM1-)
   * that only match by SKU can rank outside them. Fetch the products list through the regular /search
   * endpoint, which returns more matches, and keep it only when it leads with a tier-one product.
   * @param {string} searchTerm - The term to search for
   * @returns {Promise<Element | null>} The products list element, or null when it has no tier-one product.
   */
  async #getTierOneProductsList(searchTerm) {
    if (!this.dataset.sectionId) return null;

    try {
      const markup = await sectionRenderer.getSectionHTML(this.dataset.sectionId, false, this.#productSearchUrl(searchTerm));
      const productsList = new DOMParser()
        .parseFromString(markup, 'text/html')
        .querySelector('#predictive-search-products');

      return productsList?.querySelector('.predictive-search-results__card')?.matches('[data-tier-one], [data-sku-match]')
        ? productsList
        : null;
    } catch {
      return null;
    }
  }

  /**
   * Builds a /search URL that finds products the way predictive search does: as-you-type, including by SKU.
   * @param {string} searchTerm - The term to search for
   * @returns {URL}
   */
  #productSearchUrl(searchTerm) {
    const url = new URL(Theme.routes.search_url, location.origin);
    url.searchParams.set('q', searchTerm);
    url.searchParams.set('type', 'product');
    url.searchParams.set('options[prefix]', 'last');
    url.searchParams.set('options[fields]', 'title,variants.title,variants.sku,tag');
    return url;
  }

  /**
   * Swap the products list in the predictive search markup for the tier-one-first list, when there is one.
   * @param {string} resultsMarkup - The predictive search section markup
   * @param {Element | null} tierOneProductsList - The list from #getTierOneProductsList
   * @returns {string | Node} The markup to morph into the results container
   */
  #withTierOneProducts(resultsMarkup, tierOneProductsList) {
    if (!tierOneProductsList) return resultsMarkup;

    const results = new DOMParser().parseFromString(resultsMarkup, 'text/html').body.firstElementChild;
    if (!results) return resultsMarkup;

    const productsList = results.querySelector('#predictive-search-products');
    if (productsList) {
      productsList.replaceWith(tierOneProductsList);
    } else {
      results.querySelector('[data-search-results] > p.predictive-search-results__no-results')?.remove();
      const queries = results.querySelector('.predictive-search-results__wrapper-queries');
      if (queries) {
        queries.after(tierOneProductsList);
      } else {
        results.querySelector('[data-search-results]')?.prepend(tierOneProductsList);
      }
    }

    return results;
  }

  /**
   * Fallback for locales where the predictive search AJAX endpoint rejects the request:
   * fetch the same predictive-search section through the regular /search endpoint, which
   * doesn't have this locale restriction (mirrors #getRecentlyViewedProductsMarkup below).
   * @param {string} searchTerm - The term to search for
   * @param {AbortController} abortController
   */
  async #getSearchResultsFallback(searchTerm, abortController) {
    if (!this.dataset.sectionId) return;

    const { predictiveSearchResults } = this.refs;

    try {
      const resultsMarkup = await sectionRenderer.getSectionHTML(this.dataset.sectionId, false, this.#productSearchUrl(searchTerm));
      if (!resultsMarkup) return;
      if (abortController.signal.aborted) return;

      morph(predictiveSearchResults, resultsMarkup);
      this.#syncResultsLayout();
      this.#resetScrollPositions();
    } catch (error) {
      if (abortController.signal.aborted) return;
      console.error(error);
    }
  }

  /**
   * Fetch the markup for the recently viewed products.
   * @returns {Promise<string | null>} The markup for the recently viewed products.
   */
  async #getRecentlyViewedProductsMarkup() {
    if (!this.dataset.sectionId) return null;

    const viewedProducts = RecentlyViewed.getProducts();
    if (viewedProducts.length === 0) return null;

    const url = new URL(Theme.routes.search_url, location.origin);
    url.searchParams.set('q', viewedProducts.map(/** @param {string} id */ (id) => `id:${id}`).join(' OR '));
    url.searchParams.set('resources[type]', 'product');

    return sectionRenderer.getSectionHTML(this.dataset.sectionId, false, url);
  }

  #hideResetButton() {
    const { resetButton } = this.refs;

    resetButton.hidden = true;
  }

  #showResetButton() {
    const { resetButton } = this.refs;

    resetButton.hidden = false;
  }

  #createAbortController() {
    const abortController = new AbortController();
    if (this.#activeFetch) {
      this.#activeFetch.abort();
    }
    this.#activeFetch = abortController;
    return abortController;
  }

  #resetSearch = async () => {
    const { predictiveSearchResults, searchInput } = this.refs;
    const emptySectionId = 'predictive-search-empty';

    this.#currentIndex = -1;
    searchInput.value = '';
    this.#hideResetButton();

    const abortController = this.#createAbortController();
    const url = new URL(window.location.href);
    url.searchParams.delete('page');

    const emptySectionMarkup = await sectionRenderer.getSectionHTML(emptySectionId, false, url);
    const parsedEmptySectionMarkup = new DOMParser()
      .parseFromString(emptySectionMarkup, 'text/html')
      .querySelector('.predictive-search-empty-section');

    if (!parsedEmptySectionMarkup) throw new Error('No empty section markup found');

    /** This needs to be awaited and not .then so the DOM is already morphed
     * when #closeResults is called and therefore the height is animated */
    const viewedProducts = RecentlyViewed.getProducts();

    if (viewedProducts.length > 0) {
      const recentlyViewedMarkup = await this.#getRecentlyViewedProductsMarkup();
      if (!recentlyViewedMarkup) return;

      const parsedRecentlyViewedMarkup = new DOMParser().parseFromString(recentlyViewedMarkup, 'text/html');
      const recentlyViewedProductsHtml = parsedRecentlyViewedMarkup.getElementById('predictive-search-products');
      if (!recentlyViewedProductsHtml) return;

      for (const child of recentlyViewedProductsHtml.children) {
        if (child instanceof HTMLElement) {
          child.setAttribute('ref', 'recentlyViewedWrapper');
        }
      }

      const collectionElement = parsedEmptySectionMarkup.querySelector('#predictive-search-products');
      if (!collectionElement) return;
      collectionElement.prepend(...recentlyViewedProductsHtml.children);
    }

    if (abortController.signal.aborted) return;

    morph(predictiveSearchResults, parsedEmptySectionMarkup);
    this.#resetScrollPositions();
  };
}

if (!customElements.get('predictive-search-component')) {
  customElements.define('predictive-search-component', PredictiveSearchComponent);
}

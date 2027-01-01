/**
 * @file
 * VvjcCarouselElement — `<vvjc-carousel>` custom element.
 *
 * Extends `Drupal.Vvj.ElementBase` from `vvj_core`. 3D carousel in two
 * styles: a ring (rotateY + translateZ placement of N cells on a virtual
 * cylinder, ping-pong at the ends) and a coverflow (an open fan, center card
 * forward, wrapping). The style comes from `data-vvjc-style`. Full
 * v1 feature set preserved: autoplay (with progress bar), arrows, dots
 * (with scrollable variant), play/pause, slide counter, screen-reader
 * announcer, deep linking, touch/swipe, keyboard navigation, RTL-aware,
 * reduced-motion aware, IntersectionObserver-driven pause-when-out-of-
 * viewport. The base class is pulled from the `Drupal.Vvj` namespace —
 * Drupal core's cross-file sharing pattern — with load order guaranteed
 * by the `vvjc` library's `dependencies:`.
 *
 * Public methods (used by the Drupal.vvjc.* compat shim):
 *   - goToSlide(slideIndex: number) → boolean (1-based)
 *   - getCurrentSlide() → number (1-based)
 *   - getTotalSlides() → number
 *   - nextSlide() → boolean
 *   - prevSlide() → boolean
 *   - pause() → boolean
 *   - resume() → boolean
 *
 * @license SPDX-License-Identifier: GPL-2.0-or-later
 */

// phpcs:disable Drupal.NamingConventions.UpperCaseConstant
// phpcs:disable Generic.PHP.UpperCaseConstant
// phpcs:disable Squiz.WhiteSpace.OperatorSpacing

((Drupal) => {
  const { ElementBase, ownWidth, watchOwnWidth } = Drupal.Vvj;

  // Below this own width (CSS px) a Pattern takes its stacked layout.
  const NARROW_WIDTH = 768;

  const PLAY_SVG = `<svg class="svg-play" xmlns="http://www.w3.org/2000/svg" viewBox="80 -880 800 800" fill="currentcolor"><path d="m380-300 280-180-280-180v360ZM480-80q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q134 0 227-93t93-227q0-134-93-227t-227-93q-134 0-227 93t-93 227q0 134 93 227t227 93Zm0-320Z"></path></svg>`;
  const PAUSE_SVG = `<svg class="svg-pause" xmlns="http://www.w3.org/2000/svg" viewBox="80 -880 800 800" fill="currentcolor"><path d="M360-320h80v-320h-80v320Zm160 0h80v-320h-80v320ZM480-80q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q134 0 227-93t93-227q0-134-93-227t-227-93q-134 0-227 93t-93 227q0 134 93 227t227 93Zm0-320Z"></path></svg>`;

  // Coverflow look. These are the values tuned for paragraphs_bundles' 3D
  // carousel (paragraph-bundle-3d-carousel.js), copied because the two
  // projects share no code. They are fixed constants, not settings.
  const CF_CENTRE_SCALE = 0.62;
  const CF_SPACING = 0.72;
  const CF_TILT = 45;
  // How far each step back pushes a card, as a share of the card's own width.
  // It was a fixed 120px, which looked deep on a small fan and flat on a wide
  // one; 0.21 is 120px on the usual 576px card.
  const CF_DEPTH_RATIO = 0.21;
  const CF_SHRINK = 0.16;
  const CF_MIN_SCALE = 0.3;

  function isRTLContext(element) {
    // Not the page's or an ancestor's `dir`: a nearer one may differ.
    return getComputedStyle(element).direction === 'rtl';
  }

  function debounce(fn, wait) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), wait);
    };
  }

  /**
   * Marks an arrow disabled or enabled without hiding it.
   *
   * aria-disabled (not the disabled attribute) keeps a focused arrow focused.
   *
   * @param {HTMLElement|null} button - The arrow button.
   * @param {boolean} disabled - Whether the arrow is at an end.
   */
  function setArrowDisabled(button, disabled) {
    if (!button) {
      return;
    }
    button.classList.toggle('vvjc-disabled', disabled);
    if (disabled) {
      button.setAttribute('aria-disabled', 'true');
    } else {
      button.removeAttribute('aria-disabled');
    }
  }
  class VvjcCarouselElement extends ElementBase {
    static get patternSlug() {
      return 'vvjc';
    }

    constructor() {
      super();
      this._items = null;
      this._cells = [];
      this._cellCount = 0;
      this._currentIndex = 0;
      this._direction = 1;
      this._isPaused = false;
      // Rotation holds while keyboard focus or the pointer is inside; these
      // are not the visitor's Pause (_isPaused), so leaving resumes it.
      this._focusWithin = false;
      this._hoverWithin = false;
      this._intervalId = null;
      this._progressIntervalId = null;
      this._rotationDelay = 0;
      this._isRTL = false;
      this._isInViewport = true;
      this._intersectionObserver = null;
      this._lastWidth = 0;
      // TRUE when the cards were laid out while there was no width to measure.
      this._layoutPending = false;
      // TRUE once the address had its turn: a move in the page runs setup
      // again, but keeps the slide.
      this._addressRead = false;

      // DOM refs.
      this._uniqueId = '';
      this._slideNumberEl = null;
      this._totalSlidesEl = null;
      this._prevButton = null;
      this._nextButton = null;
      this._playPauseButton = null;
      this._progressBar = null;
      this._announcer = null;
      this._dotsContainer = null;
      this._scrollableDotsWidth = 0;

      // Feature flags.
      this._features = {};

      // Geometry: 'ring' unless the markup says coverflow (_readConfig).
      this._style = 'ring';
      // Coverflow only: each card's slot at the previous layout, so a card
      // that wraps round the deck can be told apart from one that moves.
      this._lastSlot = new Map();
      // Coverflow only: the stylesheet's card transition in ms, memoized.
      this._cssDuration = null;
    }

    onHydrate() {
      // A listener for a slide change may take the carousel out of the page
      // during setup; after that `this.signal` is one that nothing aborts.
      const { signal } = this;
      this._items = this.querySelector('.vvjc-items');
      if (!this._items) {
        return;
      }

      this._uniqueId = (this._items.id || '').split('-')[2] ?? '';
      this._cells = this._items.querySelectorAll('.vvjc-item');
      this._cellCount = this._cells.length;
      if (this._cellCount === 0) {
        return;
      }

      this._readConfig();

      // Look up DOM refs.
      this._slideNumberEl = this.querySelector(`#index-${this._uniqueId}`);
      this._totalSlidesEl = this.querySelector('.total-slides');
      this._prevButton = this.querySelector(`#prev-${this._uniqueId}`);
      this._nextButton = this.querySelector(`#next-${this._uniqueId}`);
      this._playPauseButton = this.querySelector(`#btn-${this._uniqueId}`);
      this._progressBar = this.querySelector('.progressbar');
      // Pattern instances only (class `vvj-pattern`); a view without a
      // Pattern never reaches any of the Pattern code below.
      this._pattern = this.classList.contains('vvj-pattern');
      this._announcer = this.querySelector('.announcer');
      this._dotsContainer = this.querySelector('.vvjc-dots-nav');
      this._scrollableDotsWidth =
        parseInt(this._dotsContainer?.dataset.scrollableDotsWidth ?? '0', 10) ||
        0;

      const navTime = parseInt(
        this.querySelector('.vvjc-nav')?.getAttribute('data-time') ?? '0',
        10,
      );
      this._rotationDelay = Number.isFinite(navTime) ? navTime : 0;
      this._isRTL = isRTLContext(this);

      if (this._rotationDelay <= 0) {
        this._isPaused = true;
        this._updatePlayPauseButton(true);
      }

      if (this._features.pauseOnReducedMotion && this.reducedMotion) {
        this._isPaused = true;
        this._updatePlayPauseButton(true);
        if (this._features.enableScreenReader) {
          this._announce(
            Drupal.t('Carousel paused due to reduced motion preference'),
          );
        }
      }

      // A Pattern follows the room it has, so a narrow column on a wide
      // screen stacks too; its CSS keys on `vvjc-narrow`. A view without a
      // Pattern keeps the window rules.
      if (this._pattern) {
        this.classList.toggle('vvjc-narrow', ownWidth(this) < NARROW_WIDTH);
      }

      this._buildCarousel();
      this._setupControls();
      this._initDeepLinking();
      if (signal.aborted) {
        return;
      }
      if (this._features.enableTouchSwipe) {
        this._setupTouch();
      }
      if (this._features.showDotsNavigation && this._dotsContainer) {
        this._setupDotsNavigation();
        if (this._scrollableDotsWidth > 0) {
          this._initScrollableDots();
        }
      }

      this._updateSlide();
      if (signal.aborted) {
        return;
      }

      // Visibility-driven autoplay control.
      this._lastWidth = window.innerWidth;
      if ('IntersectionObserver' in window) {
        // Off screen until the observer reports, so no timer starts early.
        this._isInViewport = false;
        this._intersectionObserver = new IntersectionObserver(
          (entries) => {
            this._isInViewport = entries[0].isIntersecting;
            if (this._isInViewport && !this._isPaused) {
              this._startAutoPlay();
            } else {
              this._pauseAutoPlay();
            }
          },
          { threshold: 0.2 },
        );
        this._intersectionObserver.observe(this);
      } else if (!this._isPaused) {
        this._startAutoPlay();
      }

      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.hidden) {
            this._pauseAutoPlay();
          } else if (this._isInViewport && !this._isPaused) {
            this._startAutoPlay();
          }
        },
        { signal: this.signal },
      );

      const relayout = () => {
        this._buildCarousel();
        this._updateSlide();
        this._pauseAutoPlay();
        this._startAutoPlayOnScreen();
      };
      const onResize = debounce(() => {
        if (signal.aborted) {
          return;
        }
        const w = window.innerWidth;
        if (Math.abs(w - this._lastWidth) >= 50) {
          this._lastWidth = w;
          relayout();
        }
      }, 200);
      watchOwnWidth(this, this.signal, (width) => {
        const narrow = width < NARROW_WIDTH;
        const crossed =
          this._pattern && narrow !== this.classList.contains('vvjc-narrow');
        if (crossed) {
          this.classList.toggle('vvjc-narrow', narrow);
        }
        if (this._layoutPending) {
          // A script set the carousel up, or moved it, inside a closed tab or
          // accordion. Lay it out now, on the slide it is on.
          this._buildCarousel();
          this._updateSlide();
        } else if (crossed) {
          relayout();
        }
      });
      window.addEventListener('resize', onResize, { signal: this.signal });
      window.addEventListener('orientationchange', onResize, {
        signal: this.signal,
      });
    }

    onDisconnect() {
      this._pauseAutoPlay();
      this._intersectionObserver?.disconnect();
      this._intersectionObserver = null;
      // Nothing reports the pointer or the focus leaving after a removal.
      this._focusWithin = false;
      this._hoverWithin = false;
    }

    // -----------------------------------------------------------------
    // Configuration.
    // -----------------------------------------------------------------

    _readConfig() {
      const ds = this._items.dataset;
      this._features = {
        showProgressBar: ds.showProgressBar === 'true',
        showDotsNavigation: ds.showDotsNavigation === 'true',
        enableKeyboardNav: ds.enableKeyboardNav === 'true',
        enableTouchSwipe: ds.enableTouchSwipe === 'true',
        enablePauseOnHover: ds.enablePauseOnHover === 'true',
        enableScreenReader: ds.enableScreenReader === 'true',
        pauseOnReducedMotion: ds.pauseOnReducedMotion === 'true',
        showNavigationArrows: ds.showNavigationArrows === 'true',
        showPlayPause: ds.showPlayPause === 'true',
        showSlideCounter: ds.showSlideCounter === 'true',
      };
      // Emitted only for coverflow, so a ring's markup is unchanged.
      this._style = ds.vvjcStyle === 'coverflow' ? 'coverflow' : 'ring';
    }

    // -----------------------------------------------------------------
    // 3D layout.
    // -----------------------------------------------------------------

    /**
     * Hands the ring's measured width to the stylesheet.
     *
     * When no perspective is set in the view, vvjc.css uses this width times
     * --vvjc-perspective-ratio (5 for a ring, 2 for a coverflow), so the 3D
     * view looks the same at every width and screen size. A fixed 640px fell
     * under the ring's width from 700px up and hid its side cards. Runs on
     * build and after every resize; a CSSOM write, so CSP stays clean.
     *
     * @return {number}
     *   The width it measured, in pixels.
     */
    _setRingWidth() {
      const width = this._items.offsetWidth;
      this._layoutPending = width === 0;
      this._items.parentElement?.style.setProperty(
        '--vvjc-ring-width',
        String(width),
      );
      return width;
    }

    _buildCarousel() {
      // The width just measured: --vvjc-ring-width only sets the parent's
      // perspective, which does not change the ring's width, so reading
      // offsetWidth again would only force a style recalc.
      const ringWidth = this._setRingWidth();
      if (this._style === 'coverflow') {
        // The deck never rotates; _updateSlide(), which every caller runs
        // next, lays the cards out.
        this._items.style.transform = '';
        this._cells.forEach((cell) => cell.classList.remove('active'));
        this._cells[0]?.classList.add('active');
        this._updateNavVisibility();
        return;
      }

      const theta = 360 / this._cellCount;
      const radius = Math.round(
        ringWidth / 2 / Math.tan(Math.PI / this._cellCount),
      );
      const reducedMotion =
        this._features.pauseOnReducedMotion && this.reducedMotion;
      this._cells.forEach((cell, i) => {
        cell.style.opacity = '1';
        cell.style.transform = `rotateY(${theta * i}deg) translateZ(${radius}px)`;
        if (reducedMotion) {
          cell.style.transition = 'none';
        }
      });
      if (reducedMotion) {
        this._items.style.transition = 'none';
        this._items.classList.add('reduced-motion');
      }
      this._cells[0]?.classList.add('active');
      this._updateNavVisibility();
    }

    _updateSlide() {
      if (this._style === 'coverflow') {
        this._updateCoverflow();
        this._syncSlideState();
        return;
      }

      const theta = 360 / this._cellCount;
      const ringWidth = this._items.offsetWidth;
      this._layoutPending = this._layoutPending || ringWidth === 0;
      const radius = Math.round(
        ringWidth / 2 / Math.tan(Math.PI / this._cellCount),
      );
      const angle = theta * this._currentIndex * -1;
      // Inline, so it beats the stylesheet's reduced-motion rule; it must
      // therefore apply that rule itself or the drum still spins.
      this._items.style.transition = this.reducedMotion
        ? 'none'
        : 'transform 0.8s ease-in-out';
      this._items.style.transform = `translateZ(${-radius}px) rotateY(${angle}deg)`;

      // Read before anything moves: a slide turned `inert` below loses focus
      // at once (same rescue as _updateCoverflow()).
      const focused = document.activeElement;
      let focusLost = false;

      this._cells.forEach((cell, index) => {
        const isActive = index === this._currentIndex;
        if (!isActive && focused instanceof Node && cell.contains(focused)) {
          focusLost = true;
        }
        cell.setAttribute('aria-hidden', String(!isActive));
        // `inert` keeps every control of a hidden slide out of the Tab order
        // (fields, iframes, media controls too), as coverflow does, without
        // rewriting the tabindex values the content authored.
        cell.toggleAttribute('inert', !isActive);
        cell.classList.toggle('active', isActive);
      });

      if (focusLost) {
        this._cells[this._currentIndex]?.focus({ preventScroll: true });
      }

      this._syncSlideState();
    }

    /**
     * Everything a slide change updates besides the geometry.
     *
     * Moved unchanged out of _updateSlide(), so both geometries share one
     * counter, dots, announcer, progress and arrows. Not the page address:
     * loading, a resize and autoplay come through here too, and only a move
     * the visitor or a script asked for may change it.
     */
    _syncSlideState() {
      if (this._features.showSlideCounter && this._slideNumberEl) {
        this._slideNumberEl.textContent = String(this._currentIndex + 1);
      }
      if (this._features.showDotsNavigation) {
        this._updateDots();
      }
      if (this._features.enableScreenReader && this._announcer) {
        this._announcer.textContent = Drupal.t('Slide @current of @total', {
          '@current': this._currentIndex + 1,
          '@total': this._cellCount,
        });
      }
      if (
        (this._features.showProgressBar || this._pattern) &&
        this._rotationDelay > 0 &&
        !this._isPaused &&
        !this._isHeld()
      ) {
        this._startProgress();
      }
      this._updateNavVisibility();
      this._writePatternState();
      this._syncCellTabStops();
    }

    /**
     * Keeps a slide out of the Tab order unless it is the only way in.
     *
     * A slide is a group, not a control: Tab reaches the links and buttons
     * inside it, and arrows, dots or play reach the keys. Only when keyboard
     * navigation is on and the carousel shows none of those controls does
     * the current slide stay a tab stop, so the arrow keys can still be used.
     * Every slide keeps tabindex -1 so focus can still be moved to it.
     */
    _syncCellTabStops() {
      const hasControls =
        (this._features.showNavigationArrows &&
          Boolean(this._prevButton || this._nextButton)) ||
        (this._features.showDotsNavigation && Boolean(this._dotsContainer)) ||
        (this._features.showPlayPause && Boolean(this._playPauseButton));
      const slideIsTheWayIn = this._features.enableKeyboardNav && !hasControls;
      this._cells.forEach((cell, index) => {
        cell.setAttribute(
          'tabindex',
          slideIsTheWayIn && index === this._currentIndex ? '0' : '-1',
        );
      });
    }

    /**
     * Lays the coverflow out and sets what assistive technology can reach.
     *
     * Several cards are readable at once, so `inert` follows what is on
     * screen, read back from the opacity _applyCoverflow() has just written.
     * One source of truth, rather than repeating the distance maths here.
     */
    _updateCoverflow() {
      // Read before anything moves: a card turned `inert` below loses focus
      // at once, and reading it afterwards returns <body>.
      const focused = document.activeElement;
      let focusLost = false;

      this._applyCoverflow();
      this._cells.forEach((cell, index) => {
        const shown = cell.style.opacity !== '0';
        if (!shown && focused instanceof Node && cell.contains(focused)) {
          focusLost = true;
        }
        cell.setAttribute('aria-hidden', String(!shown));
        // `inert` alone keeps a hidden card's controls out of the Tab order;
        // no tabindex rewrite, so values the content authored stay.
        cell.toggleAttribute('inert', !shown);
        cell.classList.toggle('active', index === this._currentIndex);
      });

      // A keyboard user whose card has just left the screen goes to the
      // center card rather than to the top of the page (measured 2026-09-26:
      // a focused link on the edge card fell to <body> on one Prev).
      if (focusLost) {
        this._cells[this._currentIndex]?.focus({ preventScroll: true });
      }
    }

    /**
     * Card width, spacing and how far out a card can sit and still be seen.
     *
     * @return {{left: number, right: number, step: number, maxDist: number}}
     *   Cards left and right of center, px between slots, and the furthest
     *   slot still inside the clipping box.
     */
    _getCoverflowLayout() {
      const cardWidth = this._cells[0]?.offsetWidth || this._items.offsetWidth;

      // Split the cards round one center card; an odd remainder goes right.
      const left = Math.floor((this._cellCount - 1) / 2);
      const right = this._cellCount - 1 - left;
      const step = CF_SPACING * cardWidth * CF_CENTRE_SCALE;

      // MEASURE THE BOX THAT CLIPS. `overflow: hidden` is on the element
      // itself (.vvjc) and, below the breakpoint, on .vvjc-inner. Never on
      // .vvjc-items. Which one clips is read from the cascade, not assumed.
      const inner = this.querySelector('.vvjc-inner');
      const clipWidth = Math.min(
        this.offsetWidth || Infinity,
        inner && getComputedStyle(inner).overflow === 'hidden'
          ? inner.offsetWidth
          : Infinity,
      );
      const reach = clipWidth / 2 + (cardWidth * CF_CENTRE_SCALE) / 2;
      const maxDist = Number.isFinite(reach)
        ? Math.max(1, Math.floor(reach / step))
        : this._cellCount;

      return { left, right, step, maxDist };
    }

    /**
     * The card in a given slot, wrapping round the ends.
     *
     * @param {number} slot
     *   Slots from the center; negative is left.
     * @return {number}
     *   The cell index for that slot.
     */
    _coverflowIndexAt(slot) {
      return (
        (((this._currentIndex + slot) % this._cellCount) + this._cellCount) %
        this._cellCount
      );
    }

    /**
     * The stylesheet's card transition duration in ms, memoized.
     *
     * First read at the first wrap, when the card carries no inline
     * transition of its own, so this is the stylesheet's value.
     *
     * @param {HTMLElement} cell
     *   A card.
     * @return {number}
     *   Duration in ms; 0 when none is declared.
     */
    _cssDurationOf(cell) {
      // vvj-motion: allow (d) clears the inline transition to read the stylesheet duration, once per instance.
      if (this._cssDuration !== null) {
        return this._cssDuration;
      }
      cell.style.transition = '';
      const raw = getComputedStyle(cell).transitionDuration.split(',')[0];
      const value = parseFloat(raw);
      if (!Number.isFinite(value)) {
        this._cssDuration = 0;
        return 0;
      }
      this._cssDuration = raw.trim().endsWith('ms') ? value : value * 1000;
      return this._cssDuration;
    }

    /**
     * Places every card on the fan.
     *
     * Every style write is a CSSOM property write, never a `style` attribute,
     * so the carousel stays clean under a CSP without 'unsafe-inline'.
     *
     * Reduced motion follows the OS setting, not the pause option: vvjc.css
     * already drops every card transition under prefers-reduced-motion, and
     * the wrap animation below is JS, which CSS cannot reach.
     */
    _applyCoverflow() {
      const { reducedMotion } = this;
      const { left, right, step, maxDist } = this._getCoverflowLayout();
      this._setRingWidth();
      const depth =
        CF_DEPTH_RATIO *
        (this._cells[0]?.offsetWidth || this._items.offsetWidth);
      // RTL: the next card sits on the left, so the fan is mirrored.
      const mirror = this._isRTL ? -1 : 1;

      const placed = new Map();
      for (let slot = -left; slot <= right; slot++) {
        const dist = Math.abs(slot);
        placed.set(this._coverflowIndexAt(slot), {
          slot,
          dist,
          x: slot * step * mirror,
          z: -dist * depth,
          ry: -Math.sign(slot) * CF_TILT * mirror,
          scale: Math.max(
            CF_CENTRE_SCALE * (1 - dist * CF_SHRINK),
            CF_MIN_SCALE,
          ),
        });
      }

      this._cells.forEach((cell, index) => {
        const at = placed.get(index);
        if (!at) {
          return;
        }

        // A WRAPPING CARD MUST NOT SLIDE. On every step one card leaves one
        // end and reappears at the other; a plain transition flies it across
        // the whole fan (measured in paragraphs_bundles 2026-09-25: 472px,
        // still 20% opaque halfway). It fades out, jumps while invisible and
        // fades in. "Wrapping" is a slot change of more than half the deck.
        const previous = this._lastSlot.get(index);
        this._lastSlot.set(index, at.slot);
        const wraps =
          !reducedMotion &&
          previous !== undefined &&
          Math.abs(at.slot - previous) * 2 > this._cellCount;

        // ORDER IS LOAD-BEARING: the transition is set and the duration read
        // BEFORE the transform is written. Reading computed style after the
        // write starts the ordinary slide on the spot.
        const duration = wraps ? this._cssDurationOf(cell) : 0;
        const animated =
          wraps && duration > 0 && typeof cell.animate === 'function';
        if (animated) {
          cell.style.transition = `transform 0s ${duration / 2}ms, opacity 0s`;
        } else {
          cell.style.transition = reducedMotion || wraps ? 'none' : '';
        }

        const fromOpacity = cell.style.opacity || '1';
        cell.style.opacity = at.dist > maxDist ? '0' : '1';
        cell.style.zIndex = String(100 - at.dist);
        cell.style.transform =
          `translateX(${at.x}px) ` +
          `translateZ(${at.z}px) ` +
          `rotateY(${at.ry}deg) ` +
          `scale(${at.scale})`;

        if (animated) {
          cell.animate(
            [
              { opacity: fromOpacity },
              { opacity: 0, offset: 0.5 },
              { opacity: cell.style.opacity },
            ],
            { duration, easing: 'ease-in-out' },
          );
        }
      });

      this._items.style.transition = '';
      this._items.style.transform = '';
    }

    _updateNavVisibility() {
      if (!this._features.showNavigationArrows) {
        return;
      }
      // The ring ping-pongs and stops at each end. The coverflow wraps, so
      // both arrows always do something, unless there is only one card and
      // neither can do anything. An arrow at an end stays in place but is
      // disabled, so the controls never shift. aria-disabled (not the
      // disabled attribute) keeps a focused arrow focused when the last click
      // brings it to the end.
      const looping = this._style === 'coverflow' && this._cellCount > 1;
      const atStart = !looping && this._currentIndex === 0;
      const atEnd = !looping && this._currentIndex === this._cellCount - 1;
      setArrowDisabled(this._prevButton, atStart);
      setArrowDisabled(this._nextButton, atEnd);
    }

    // -----------------------------------------------------------------
    // Navigation primitives.
    // -----------------------------------------------------------------

    _advanceSlide(step) {
      // One slide has nowhere to go. Without this the ring's ping-pong sets
      // the index to cellCount - 2 = -1 and every card loses `active`.
      if (this._cellCount <= 1) {
        return;
      }

      if (this._style === 'coverflow') {
        // The fan wraps. Autoplay passes no step and always moves forward;
        // a Prev click passes -1 and moves back once.
        const by = step ?? 1;
        this._currentIndex =
          (this._currentIndex + by + this._cellCount) % this._cellCount;
        this._updateSlide();
        return;
      }

      this._currentIndex += this._direction;
      if (this._currentIndex >= this._cellCount) {
        this._currentIndex = this._cellCount - 2;
        this._direction = -1;
      } else if (this._currentIndex < 0) {
        this._currentIndex = 1;
        this._direction = 1;
      }
      this._updateSlide();
    }

    _manualAdvance(direction) {
      if (this._cellCount <= 1) {
        return;
      }
      if (this._style === 'coverflow') {
        // A step, not a heading: the ring's _direction would leave autoplay
        // running backwards after one Prev click.
        this._advanceSlide(direction);
        this._updateDeepLinkHash();
        this._restartAutoPlay();
        return;
      }
      // The ring stops at its ends for the visitor: an arrow, key or swipe
      // past an end does nothing, as its disabled arrow says. Only autoplay
      // bounces back from an end.
      if (
        (direction > 0 && this._currentIndex === this._cellCount - 1) ||
        (direction < 0 && this._currentIndex === 0)
      ) {
        return;
      }
      this._direction = direction;
      this._advanceSlide();
      this._updateDeepLinkHash();
      this._restartAutoPlay();
    }

    _goToSlideIndex(targetIndex) {
      if (targetIndex < 0 || targetIndex >= this._cellCount) {
        return;
      }
      if (targetIndex > this._currentIndex) {
        this._direction = 1;
      } else if (targetIndex < this._currentIndex) {
        this._direction = -1;
      }
      this._currentIndex = targetIndex;
      this._updateSlide();
      this._updateDeepLinkHash();
    }

    // -----------------------------------------------------------------
    // Controls wiring.
    // -----------------------------------------------------------------

    _setupControls() {
      if (this._features.showNavigationArrows) {
        this._nextButton?.addEventListener(
          'click',
          () => {
            if (this._nextButton.getAttribute('aria-disabled') === 'true') {
              return;
            }
            this._manualAdvance(1);
          },
          { signal: this.signal },
        );
        this._prevButton?.addEventListener(
          'click',
          () => {
            if (this._prevButton.getAttribute('aria-disabled') === 'true') {
              return;
            }
            this._manualAdvance(-1);
          },
          { signal: this.signal },
        );
      }

      if (this._features.showPlayPause && this._playPauseButton) {
        this._playPauseButton.style.display = 'flex';
        this._playPauseButton.addEventListener(
          'click',
          () => this._togglePlayPause(),
          { signal: this.signal },
        );
        // No keydown here: the native button already turns Enter and Space
        // into one click. A second handler toggled twice.
      }

      // A visitor action turns announcements back on (timer steps turn them
      // off in _startAutoPlay).
      const polite = () => this._setLiveRegions(true);
      this.addEventListener('click', polite, {
        capture: true,
        signal: this.signal,
      });
      this.addEventListener('keydown', polite, {
        capture: true,
        signal: this.signal,
      });

      if (this._features.enableKeyboardNav) {
        this.addEventListener(
          'keydown',
          (event) => {
            // A browser shortcut, such as Alt+Left (Back), or editable text.
            if (
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.target.isContentEditable
            ) {
              return;
            }
            // A focused button, link, field, tab or player keeps its own keys
            // (Space, Enter, Home, End); only the carousel or a slide gets
            // these. A slider uses all of them except Space.
            const control = event.target.closest(
              'a[href], button, input, select, textarea, summary, [contenteditable="true"], [role="tab"], [role="slider"], audio, video',
            );
            const usesKey =
              control?.getAttribute('role') !== 'slider' ||
              (event.key !== ' ' && event.key !== 'Spacebar');
            if (
              control &&
              control !== this &&
              this.contains(control) &&
              usesKey
            ) {
              return;
            }
            switch (event.key) {
              case 'ArrowRight':
                event.preventDefault();
                this._manualAdvance(this._isRTL ? -1 : 1);
                break;

              case 'ArrowLeft':
                event.preventDefault();
                this._manualAdvance(this._isRTL ? 1 : -1);
                break;

              case ' ':
              case 'Spacebar':
                // Only with a button to mirror; else the page keeps Space.
                if (this._features.showPlayPause && this._playPauseButton) {
                  event.preventDefault();
                  this._togglePlayPause();
                }
                break;

              case 'Home':
                event.preventDefault();
                this._goToSlideIndex(0);
                this._restartAutoPlay();
                break;

              case 'End':
                event.preventDefault();
                this._goToSlideIndex(this._cellCount - 1);
                this._restartAutoPlay();
                break;

              default:
                break;
            }
          },
          { signal: this.signal },
        );
      }

      // Keyboard focus inside holds rotation (APG carousel); it resumes when
      // focus leaves, unless the visitor pressed Pause. relatedTarget tells a
      // move between two controls inside from focus entering or leaving.
      this.addEventListener(
        'focusin',
        (event) => {
          if (this._focusWithin || this.contains(event.relatedTarget)) {
            return;
          }
          this._focusWithin = true;
          this._pauseAutoPlay();
          if (this._features.showProgressBar) {
            this._pauseProgress();
          }
        },
        { signal: this.signal },
      );
      this.addEventListener(
        'focusout',
        (event) => {
          if (this.contains(event.relatedTarget)) {
            return;
          }
          this._focusWithin = false;
          if (this._isInViewport && !document.hidden) {
            this._resumeAutoPlay();
          }
        },
        { signal: this.signal },
      );

      if (this._features.enablePauseOnHover) {
        this.addEventListener(
          'mouseenter',
          () => {
            this._hoverWithin = true;
            this._pauseAutoPlay();
            if (this._features.showProgressBar) {
              this._pauseProgress();
            }
          },
          { signal: this.signal },
        );
        this.addEventListener(
          'mouseleave',
          () => {
            this._hoverWithin = false;
            if (this._isInViewport && !document.hidden) {
              this._resumeAutoPlay();
            }
          },
          { signal: this.signal },
        );
      }
    }

    _setupTouch() {
      // The finger's start point; null when there is no swipe to measure.
      let start = null;
      this.addEventListener(
        'touchstart',
        (e) => {
          // A second finger makes it a pinch, not a swipe.
          const { clientX, clientY } = e.touches[0];
          start = e.touches.length === 1 ? { clientX, clientY } : null;
        },
        { passive: true, signal: this.signal },
      );
      this.addEventListener(
        'touchcancel',
        () => {
          start = null;
        },
        { passive: true, signal: this.signal },
      );
      this.addEventListener(
        'touchend',
        (e) => {
          if (!start) {
            return;
          }
          const end = e.changedTouches[0];
          const deltaX = end.clientX - start.clientX;
          const deltaY = end.clientY - start.clientY;
          start = null;
          // A tap barely moves; a mostly vertical move is a page scroll.
          if (Math.abs(deltaX) <= 50 || Math.abs(deltaX) <= Math.abs(deltaY)) {
            return;
          }
          const toLeft = deltaX < 0;
          this._manualAdvance(toLeft === this._isRTL ? -1 : 1);
        },
        { passive: true, signal: this.signal },
      );
    }

    _setupDotsNavigation() {
      this._dotsContainer
        .querySelectorAll('.dots-numbers-button')
        .forEach((dot, index) => {
          dot.addEventListener(
            'click',
            () => {
              this._goToSlideIndex(index);
              this._restartAutoPlay();
            },
            { signal: this.signal },
          );
        });
    }

    _updateDots() {
      if (!this._dotsContainer) {
        return;
      }
      this._dotsContainer
        .querySelectorAll('.dots-numbers-button')
        .forEach((dot, index) => {
          const isActive = index === this._currentIndex;
          dot.classList.toggle('active', isActive);
          // Plain buttons in the Tab order; aria-current marks the shown one.
          if (isActive) {
            dot.setAttribute('aria-current', 'true');
          } else {
            dot.removeAttribute('aria-current');
          }
        });
      if (this._scrollableDotsWidth > 0) {
        this._centerActiveDot();
      }
    }

    _initScrollableDots() {
      this._dotsContainer.style.maxWidth = `${this._scrollableDotsWidth}px`;
      this._dotsContainer.style.justifyContent = 'flex-start';
      requestAnimationFrame(() => this._centerActiveDot());
    }

    _centerActiveDot() {
      const activeDot = this._dotsContainer?.querySelector(
        '.dots-numbers-button.active',
      );
      if (!activeDot || this._scrollableDotsWidth <= 0) {
        return;
      }
      const containerWidth = this._dotsContainer.offsetWidth;
      const target =
        activeDot.offsetLeft - containerWidth / 2 + activeDot.offsetWidth / 2;
      const maxScroll = this._dotsContainer.scrollWidth - containerWidth;
      const clamped = Math.max(0, Math.min(target, maxScroll));
      this._dotsContainer.scrollTo({
        left: clamped,
        behavior: this.reducedMotion ? 'auto' : 'smooth',
      });
    }

    // -----------------------------------------------------------------
    // Autoplay + progress + play/pause.
    // -----------------------------------------------------------------

    /**
     * Whether focus or the pointer inside holds rotation for now.
     *
     * @return {boolean}
     *   TRUE while keyboard focus is inside, or the pointer is over the
     *   carousel with "Pause on hover" on.
     */
    _isHeld() {
      return this._focusWithin || this._hoverWithin;
    }

    _startAutoPlay() {
      clearInterval(this._intervalId);
      if (
        this.isConnected &&
        this._rotationDelay > 0 &&
        !this._isPaused &&
        !this._isHeld()
      ) {
        this._intervalId = setInterval(() => {
          // A timer step is not announced; a visitor action is.
          this._setLiveRegions(false);
          this._advanceSlide();
        }, this._rotationDelay);
        if (this._features.showProgressBar || this._pattern) {
          this._startProgress();
        }
      }
    }

    /**
     * Starts autoplay after a script or a resize asked for it.
     *
     * Off screen it stays stopped: the viewport observer starts it when the
     * carousel comes on screen.
     */
    _startAutoPlayOnScreen() {
      if (this._isInViewport) {
        this._startAutoPlay();
      }
    }

    /**
     * Turns the announcer and the slide counter on or off.
     *
     * @param {boolean} on
     *   TRUE after a visitor action, FALSE before a timer step, so autoplay
     *   does not talk over the page.
     */
    _setLiveRegions(on) {
      const value = on ? 'polite' : 'off';
      this._announcer?.setAttribute('aria-live', value);
      this._slideNumberEl?.setAttribute('aria-live', value);
    }

    _pauseAutoPlay() {
      clearInterval(this._intervalId);
      // A Pattern runs this clock without a progress bar too.
      this._pauseProgress();
    }

    _resumeAutoPlay() {
      if (!this._isPaused) {
        this._startAutoPlay();
      }
    }

    _restartAutoPlay() {
      this._pauseAutoPlay();
      this._startAutoPlay();
    }

    _togglePlayPause() {
      this._isPaused = !this._isPaused;
      this._updatePlayPauseButton(this._isPaused);
      if (this._isPaused) {
        this._pauseAutoPlay();
        if (this._features.showProgressBar) {
          this._pauseProgress();
        }
      } else {
        // Play is an explicit request: it overrides a focus or hover hold
        // (APG: rotation resumes only when the visitor asks for it).
        this._focusWithin = false;
        this._hoverWithin = false;
        this._restartAutoPlay();
      }
    }

    _updatePlayPauseButton(isPaused) {
      if (!this._playPauseButton) {
        return;
      }
      this._playPauseButton.innerHTML = isPaused ? PLAY_SVG : PAUSE_SVG;
      // The name carries the state, so no aria-pressed (it read as a
      // contradiction). The play / pause classes drive the Pattern icon.
      this._playPauseButton.setAttribute(
        'aria-label',
        isPaused ? Drupal.t('Play slideshow') : Drupal.t('Pause slideshow'),
      );
      this._playPauseButton.removeAttribute('aria-pressed');
      this._playPauseButton.classList.toggle('play', isPaused);
      this._playPauseButton.classList.toggle('pause', !isPaused);
    }

    // -----------------------------------------------------------------
    // Patterns (only on elements with the `vvj-pattern` class).
    // -----------------------------------------------------------------

    /**
     * Writes the shared state and resets the time fill of every dot.
     *
     * Dots before the active one read full, later ones empty; the active
     * dot fills with time in _writePatternProgress().
     */
    _writePatternState() {
      if (!this._pattern) {
        return;
      }
      this.writeState({
        index: this._currentIndex,
        total: this._cellCount,
        items: Array.from(this._cells),
      });
      this.querySelectorAll('.vvjc-dots-nav .dots-numbers-button').forEach(
        (dot, index) => {
          dot.style.setProperty(
            '--vvj-progress',
            index < this._currentIndex ? '1' : '0',
          );
        },
      );
    }

    /**
     * Patterns: the active dot fills with the autoplay time (0 to 1).
     *
     * @param {number} value
     *   The share of the slide time that has passed.
     */
    _writePatternProgress(value) {
      if (!this._pattern) {
        return;
      }
      this.querySelector(
        '.vvjc-dots-nav .dots-numbers-button.active',
      )?.style.setProperty('--vvj-progress', String(value));
    }

    _startProgress() {
      if (
        !this.isConnected ||
        (!this._progressBar && !this._pattern) ||
        this._rotationDelay <= 0
      ) {
        return;
      }
      clearInterval(this._progressIntervalId);
      this._progressBar?.style.setProperty('--progress', '0%');
      this._progressBar?.setAttribute('aria-valuenow', '0');
      const startTime = Date.now();
      this._progressIntervalId = setInterval(() => {
        if (this._isPaused) {
          clearInterval(this._progressIntervalId);
          return;
        }
        const elapsed = Date.now() - startTime;
        const progress = Math.min(100, (elapsed / this._rotationDelay) * 100);
        this._progressBar?.style.setProperty('--progress', `${progress}%`);
        this._progressBar?.setAttribute(
          'aria-valuenow',
          String(Math.round(progress)),
        );
        this._writePatternProgress(progress / 100);
        if (progress >= 100) {
          clearInterval(this._progressIntervalId);
        }
      }, 50);
    }

    _pauseProgress() {
      if (this._progressIntervalId) {
        clearInterval(this._progressIntervalId);
        this._progressIntervalId = null;
      }
    }

    _announce(message) {
      if (!this._announcer) {
        return;
      }
      const original = this._announcer.textContent;
      this._announcer.textContent = message;
      setTimeout(() => {
        this._announcer.textContent = original;
      }, 1000);
    }

    // -----------------------------------------------------------------
    // Deep linking.
    // -----------------------------------------------------------------

    _initDeepLinking() {
      const enabled = this._items.dataset.deeplinkEnabled === 'true';
      const id = this._items.dataset.deeplinkId || '';
      if (!enabled || !id) {
        return;
      }
      this._deeplinkId = id;
      const { signal } = this;

      // TRUE when the address names a slide of this carousel.
      const apply = (hash) => {
        const prefix = `#carousel3d-${id}-`;
        if (!hash || !hash.startsWith(prefix)) {
          return false;
        }
        // Text after the number is fine (`#carousel3d-gallery-2?utm_source=x`),
        // except more of a name and its number: `#carousel3d-gallery-2-3`
        // belongs to the identifier `gallery-2`. Same rule as wireDeeplink() in
        // vvj_core.
        const match = /^(\d+)(?![\w-]*-\d)/.exec(hash.slice(prefix.length));
        if (!match) {
          return false;
        }
        const slideNumber = parseInt(match[1], 10);
        if (slideNumber < 1 || slideNumber > this._cellCount) {
          return false;
        }
        this._goToSlideIndex(slideNumber - 1);
        return true;
      };

      if (!this._addressRead) {
        this._addressRead = true;
        apply(window.location.hash);
      }
      // Following a link is a visitor action, so it is announced. The slide it
      // opened gets its full time.
      const follow = () => {
        this._setLiveRegions(true);
        if (apply(window.location.hash)) {
          this._pauseAutoPlay();
          this._startAutoPlayOnScreen();
        }
      };
      window.addEventListener('hashchange', follow, {
        signal: this.signal,
      });
      // VVJ Core 2.1.0 does not have this helper yet.
      Drupal.Vvj.onRepeatedDeeplink?.(signal, () => {
        if (
          window.location.hash !== `#carousel3d-${id}-${this._currentIndex + 1}`
        ) {
          follow();
        }
      });
    }

    _updateDeepLinkHash() {
      if (!this._deeplinkId) {
        return;
      }
      const newHash = `#carousel3d-${this._deeplinkId}-${this._currentIndex + 1}`;
      if (window.location.hash !== newHash && window.history?.replaceState) {
        window.history.replaceState(null, '', newHash);
      }
    }

    // -----------------------------------------------------------------
    // Public API.
    // -----------------------------------------------------------------

    /**
     * Sets the carousel up now if it has not been on screen yet.
     *
     * Setup waits for the screen, but a script may call a public method
     * earlier. An element outside the page is left alone: its timers would
     * never be cleaned up.
     *
     * @return {boolean}
     *   TRUE when it is in the page and has slides to act on.
     */
    _ensureReady() {
      if (this.isConnected) {
        this._hydrate();
      }
      return this.isConnected && this._cellCount > 0;
    }

    goToSlide(slideIndex) {
      if (!this._ensureReady()) {
        return false;
      }
      if (slideIndex < 1 || slideIndex > this._cellCount) {
        // eslint-disable-next-line no-console
        console.warn(
          `VVJC: Invalid slide ${slideIndex}. Must be between 1 and ${this._cellCount}`,
        );
        return false;
      }
      this._goToSlideIndex(slideIndex - 1);
      this._startAutoPlayOnScreen();
      return true;
    }

    getCurrentSlide() {
      this._ensureReady();
      return this._currentIndex + 1;
    }

    getTotalSlides() {
      this._ensureReady();
      return this._cellCount;
    }

    nextSlide() {
      if (!this._ensureReady()) {
        return false;
      }
      const next = (this._currentIndex + 1) % this._cellCount;
      this._goToSlideIndex(next);
      this._startAutoPlayOnScreen();
      return true;
    }

    prevSlide() {
      if (!this._ensureReady()) {
        return false;
      }
      const prev = (this._currentIndex - 1 + this._cellCount) % this._cellCount;
      this._goToSlideIndex(prev);
      this._startAutoPlayOnScreen();
      return true;
    }

    pause() {
      if (!this._ensureReady() || this._isPaused) {
        return false;
      }
      this._isPaused = true;
      this._pauseAutoPlay();
      this._updatePlayPauseButton(true);
      return true;
    }

    resume() {
      if (!this._isHydrated || !this._isPaused || this._rotationDelay <= 0) {
        return false;
      }
      this._isPaused = false;
      this._focusWithin = false;
      this._hoverWithin = false;
      this._startAutoPlayOnScreen();
      this._updatePlayPauseButton(false);
      return true;
    }
  }

  if (!customElements.get('vvjc-carousel')) {
    customElements.define('vvjc-carousel', VvjcCarouselElement);
  }
})(Drupal);

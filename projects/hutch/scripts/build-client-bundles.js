/**
 * Bundle browser-side client modules into same-origin IIFE scripts.
 *
 * Why same-origin instead of STATIC_BASE_URL: the JS bundle changes per commit
 * and must ship with the server that renders the HTML. Routing through the CDN
 * meant any developer who pointed STATIC_BASE_URL at staging got a stale/404
 * response from CloudFront for the latest bundle.
 *
 * Output goes under `src/runtime/web/client-dist/` so the Lambda `copyAssetFiles`
 * step (everything in src/runtime that isn't .ts) ships it alongside the
 * handler, and it is also copied into the build output for test runs.
 *
 * client-dist is declared as an nx output of hutch:compile (project.json): it
 * lives outside dist/, so without that declaration a cache-replayed compile
 * skips recreating it and the Lambda zips build without the client bundles —
 * which made `pulumi preview` report code drift on every Lambda whenever the
 * preview ran on a warm nx cache while deploys built fresh. Renaming OUT_DIR
 * requires updating that outputs entry.
 */
const esbuild = require("esbuild");
const fs = require("node:fs");
const path = require("node:path");
const { SHARED_CLIENT_BUNDLES, buildOptions } = require("@packages/web-shell/client-bundles");
const { PAGE_EXIT_KINDS } = require("@packages/web-analytics");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(PROJECT_ROOT, "src", "runtime", "web", "client-dist");

/**
 * 1. `globalName` exposes the module exports inside the IIFE.
 * 2. the appended footer runs *after* the IIFE body, calling the exported factory with
 *    the real browser globals. The wiring stays out of the source TS so the
 *    client module remains pure and unit-testable.
 * 3. `keepNames: false` — the only reason esbuild's `__name` helper caused the
 *    original bug was an inline `.toString()`; inside a self-contained IIFE the
 *    helper is harmless, but we don't need name preservation for runtime logic.
 */
const BUNDLES = [
  {
    entry: path.join(PROJECT_ROOT, "src/runtime/web/pages/integrations/gmail-picker.client.ts"),
    outfile: path.join(OUT_DIR, "gmail-picker.client.js"),
    globalName: "GmailPicker",
    footer: "GmailPicker.initGmailPicker({ document: window.document });",
  },
  {
    entry: path.join(PROJECT_ROOT, "src/runtime/web/pages/integrations/gmail-dialog.client.ts"),
    outfile: path.join(OUT_DIR, "gmail-dialog.client.js"),
    globalName: "GmailDialog",
    footer: [
      "GmailDialog.initGmailDialog({",
      "  document: window.document,",
      "  supportsPopover: function () { return typeof HTMLElement.prototype.showPopover === 'function'; },",
      "  isOpen: function (panel) { return panel.matches(':popover-open'); },",
      "  showPopover: function (panel) { panel.showPopover(); },",
      "  follow: function (anchor) { anchor.click(); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/share-dialog/share-dialog.client.ts",
    ),
    outfile: path.join(OUT_DIR, "share-dialog.client.js"),
    globalName: "ShareDialog",
    footer: [
      "var shareDialog = ShareDialog.initShareDialog({",
      "  document: window.document,",
      "  navigator: window.navigator,",
      "  setTimeoutFn: function (cb, ms) { return window.setTimeout(cb, ms); },",
      "  clearTimeoutFn: function (id) { window.clearTimeout(id); }",
      "});",
      "shareDialog.attach();",
      "window.document.body.addEventListener('htmx:afterSettle', function () { shareDialog.reveal(); });",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/reader/reader-nav.client.ts",
    ),
    outfile: path.join(OUT_DIR, "reader-nav.client.js"),
    globalName: "ReaderNav",
    footer: [
      "ReaderNav.initReaderNav({",
      "  document: window.document,",
      "  window: window,",
      "  addSwapListener: function (listener) {",
      "    window.document.body.addEventListener('htmx:afterSwap', listener);",
      "  }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/player/player.client.ts",
    ),
    outfile: path.join(OUT_DIR, "player.client.js"),
    globalName: "Player",
    footer: [
      "Player.initPlayer({",
      "  document: window.document,",
      "  window: window,",
      "  addSwapListener: function (listener) {",
      "    window.document.body.addEventListener('htmx:afterSwap', listener);",
      "  }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/reader/reader-top.client.ts",
    ),
    outfile: path.join(OUT_DIR, "reader-top.client.js"),
    globalName: "ReaderTop",
    footer: "ReaderTop.initReaderTop({ document: window.document, window: window });",
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/listen/reader-listen.client.ts",
    ),
    outfile: path.join(OUT_DIR, "reader-listen.client.js"),
    globalName: "ReaderListen",
    footer: [
      "ReaderListen.initReaderListen({",
      "  document: window.document,",
      "  send: function (message) { window.document.dispatchEvent(new CustomEvent(ReaderListen.LISTEN_MESSAGE_EVENT, { detail: message })); },",
      "  bottomOf: function (node) { var range = window.document.createRange(); range.selectNode(node); return range.getBoundingClientRect().bottom; },",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/reading-layout/rail-scroll.client.ts",
    ),
    outfile: path.join(OUT_DIR, "rail-scroll.client.js"),
    globalName: "RailScroll",
    footer: [
      "RailScroll.initRailScroll({",
      "  document: window.document,",
      "  location: window.location,",
      "  narrow: window.matchMedia('(max-width: 1023px)'),",
      "  supportsPopover: function () { return typeof HTMLElement.prototype.showPopover === 'function'; },",
      "  showPopover: function (panel) { panel.showPopover(); },",
      "  hidePopover: function (panel) { panel.hidePopover(); },",
      "  isOpen: function (panel) { try { return panel.matches(':popover-open'); } catch (e) { return false; } }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/table-of-contents/table-of-contents.client.ts",
    ),
    outfile: path.join(OUT_DIR, "table-of-contents.client.js"),
    globalName: "TableOfContents",
    footer: [
      "TableOfContents.initBookReading({",
      "  document: window.document, window: window,",
      "  requestNext: function (element) { element.dispatchEvent(new CustomEvent('book-continue')); }",
      "});",
      "TableOfContents.initTableOfContents({",
      "  document: window.document,",
      "  window: window,",
      "  addSettleListener: function (listener) { window.document.body.addEventListener('htmx:afterSettle', listener); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/reading-place/reading-place.client.ts",
    ),
    outfile: path.join(OUT_DIR, "reading-place.client.js"),
    globalName: "ReadingPlace",
    footer: [
      "ReadingPlace.initReadingPlace({",
      "  document: window.document,",
      "  address: function () { return window.location; },",
      "  history: window.history,",
      "  navigationType: function () { return performance.getEntriesByType('navigation')[0].type; },",
      "  edge: function () { return parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop); },",
      "  scrollY: function () { return window.scrollY; },",
      "  scrollBy: function (top) { window.scrollBy({ top: top, behavior: 'instant' }); },",
      "  addScrollListener: function (listener) { window.addEventListener('scroll', listener, { passive: true }); },",
      "  addSettleListener: function (listener) { window.document.body.addEventListener('htmx:afterSettle', listener); },",
      "  addResizeListener: function (listener) { new ResizeObserver(listener).observe(window.document.body); },",
      "  requestFrame: function (callback) { window.requestAnimationFrame(callback); },",
      "  windowBottom: function () { return window.innerHeight; },",
      "  setTimer: function (callback, delayMs) { return window.setTimeout(callback, delayMs); },",
      "  clearTimer: function (timer) { window.clearTimeout(timer); },",
      "  addHiddenListener: function (listener) { document.addEventListener('visibilitychange', function () { if (document.hidden) listener(); }); },",
      "  addReaderInputListener: function (listener) { ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(function (type) { window.addEventListener(type, listener, { passive: true }); }); },",
      "  send: function (form) { form.dispatchEvent(new CustomEvent('reading-place')); },",
      "  announceAddress: function (path) { window.document.body.dispatchEvent(new CustomEvent('htmx:replacedInHistory', { detail: { path: path } })); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/highlights/highlight-toolbar.client.ts",
    ),
    outfile: path.join(OUT_DIR, "highlight-toolbar.client.js"),
    globalName: "HighlightToolbar",
    footer: [
      "HighlightToolbar.initHighlightToolbar({",
      "  document: window.document,",
      "  window: window,",
      "  timers: { setTimeout: function (callback, delayMs) { return window.setTimeout(callback, delayMs); }, clearTimeout: function (handle) { window.clearTimeout(handle); } },",
      "  rectsOf: function (range) { return Array.from(range.getClientRects()); },",
      "  isPopoverOpen: function () { try { return window.document.querySelector(':popover-open') !== null; } catch (e) { return false; } },",
      "  supportsPopover: function () { return typeof HTMLElement.prototype.showPopover === 'function'; },",
      "  showPopover: function (panel) { panel.showPopover(); },",
      "  hidePopover: function (panel) { panel.hidePopover(); },",
      "  paintDraft: function (range) { if (typeof window.Highlight === 'function' && window.CSS && window.CSS.highlights) { window.CSS.highlights.set('highlight-note-draft', new window.Highlight(range)); } },",
      "  clearDraft: function () { if (window.CSS && window.CSS.highlights) { window.CSS.highlights.delete('highlight-note-draft'); } },",
      "  paintPending: function (range) { if (typeof window.Highlight !== 'function' || !window.CSS || !window.CSS.highlights) { return false; } window.CSS.highlights.set('highlight-pending', new window.Highlight(range)); return true; },",
      "  clearPending: function () { if (window.CSS && window.CSS.highlights) { window.CSS.highlights.delete('highlight-pending'); } },",
      "  fetchReader: function (url) { return window.fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Purpose: 'prefetch', Accept: 'text/html' } }).then(function (response) { return response.text().then(function (html) { return { ok: response.ok, html: html }; }); }); },",
      "  parseHtml: function (html) { return new window.DOMParser().parseFromString(html, 'text/html'); },",
      "  isAutoPopoverOpen: function () { try { return window.document.querySelector('[popover=\"\"]:popover-open, [popover=\"auto\"]:popover-open:not(.book-panel)') !== null; } catch (e) { return false; } },",
      "  openBookPanel: function () { try { return window.document.querySelector('.book-panel:popover-open'); } catch (e) { return null; } },",
      "  chromeBottom: function () { return Array.from(window.document.querySelectorAll('.banner-area, .header, .article-body__toolbar')).filter(function (element) { return !element.matches('.article-body__toolbar') || window.getComputedStyle(element).position === 'sticky'; }).reduce(function (bottom, element) { return Math.max(bottom, element.getBoundingClientRect().bottom); }, 0); },",
      "  newAttemptId: function () { return window.crypto.randomUUID(); },",
      "  isOpen: function (popover) { try { return popover.matches(':popover-open'); } catch (e) { return false; } },",
      "  isFocusVisible: function (element) { return element.matches(':focus-visible'); },",
      "  sendBeacon: function (url) { window.navigator.sendBeacon(url); },",
      "  share: typeof window.navigator.share === 'function' ? window.navigator.share.bind(window.navigator) : undefined",
      "});",
      "HighlightToolbar.initHighlightCopy({",
      "  document: window.document,",
      "  navigator: window.navigator,",
      "  setTimeoutFn: function (callback, delayMs) { return window.setTimeout(callback, delayMs); },",
      "  clearTimeoutFn: function (handle) { window.clearTimeout(handle); },",
      "  sendBeacon: function (url) { window.navigator.sendBeacon(url); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/view/view-highlights.client.ts",
    ),
    outfile: path.join(OUT_DIR, "view-highlights.client.js"),
    globalName: "ViewHighlights",
    footer: [
      "(function () {",
      "  var storage;",
      "  try { storage = window.localStorage; } catch (e) { storage = { getItem: function () { return null; }, setItem: function () { throw e; }, removeItem: function () {} }; }",
      "  ViewHighlights.initViewHighlights({",
      "    document: window.document,",
      "    window: window,",
      "    storage: storage,",
      "    now: function () { return new Date(); },",
      "    newId: function () { return window.crypto.randomUUID(); },",
      "    supportsPopover: function () { return typeof HTMLElement.prototype.showPopover === 'function'; },",
      "    showPopover: function (panel) { panel.showPopover(); },",
      "    hidePopover: function (panel) { panel.hidePopover(); },",
      "    scrollIntoView: function (element) { element.scrollIntoView({ block: 'center' }); },",
      "    sendBeacon: function (url) { window.navigator.sendBeacon(url); },",
      "    submitForm: function (input) { input.form.requestSubmit(input.submitter); }",
      "  });",
      "})();",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/reader/reader-exit-confirm.client.ts",
    ),
    outfile: path.join(OUT_DIR, "reader-exit-confirm.client.js"),
    globalName: "ReaderExitConfirm",
    footer: [
      "ReaderExitConfirm.initReaderExitConfirm({",
      "  document: window.document,",
      "  supportsPopover: function () { return typeof HTMLElement.prototype.showPopover === 'function'; },",
      "  showPopover: function (panel) { panel.showPopover(); },",
      "  hidePopover: function (panel) { panel.hidePopover(); },",
      "  fetchFn: function (url, init) { return window.fetch(url, init); },",
      "  follow: function (anchor) { anchor.click(); },",
      "  announceMarkedRead: function () { window.document.dispatchEvent(new CustomEvent(ReaderExitConfirm.MARKED_READ_EVENT)); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/save-tip/save-tip.client.ts",
    ),
    outfile: path.join(OUT_DIR, "save-tip.client.js"),
    globalName: "SaveTip",
    footer: [
      "SaveTip.initSaveTip({",
      "  document: window.document,",
      "  supportsPopover: function () { return typeof HTMLElement.prototype.showPopover === 'function'; },",
      "  showPopover: function (panel) { panel.showPopover(); },",
      "  hidePopover: function (panel) { panel.hidePopover(); },",
      "  navigate: function (href) { window.location.assign(href); },",
      "  isSecureTransport: function () { return window.location.protocol === 'https:'; },",
      "  writeCookie: function (cookie) { window.document.cookie = cookie; },",
      "  sendBeacon: function (url) { window.navigator.sendBeacon(url); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/page-depth/page-depth.client.ts",
    ),
    outfile: path.join(OUT_DIR, "page-depth.client.js"),
    globalName: "PageDepthClient",
    footer: [
      "document.addEventListener('DOMContentLoaded', function () {",
      "  var el = window.document.querySelector('[data-page-depth-beacon]');",
      "  if (!el) { return; }",
      "  PageDepthClient.initPageDepth({",
      "    addClickListener: function (cb) { window.document.addEventListener('click', cb, true); },",
      "    addSubmitListener: function (cb) { window.document.addEventListener('submit', cb, true); },",
      "    addScrollListener: function (cb) { window.addEventListener('scroll', cb, { passive: true }); },",
      "    addLeaveListener: function (cb) {",
      "      window.addEventListener('pagehide', cb);",
      "      window.document.addEventListener('visibilitychange', function () {",
      "        if (window.document.visibilityState === 'hidden') { cb(); }",
      "      });",
      "    },",
      "    anchorHrefFromEvent: function (e) {",
      "      var t = e.target;",
      "      var a = t && t.closest ? t.closest('a') : null;",
      "      return a ? a.getAttribute('href') : null;",
      "    },",
      "    scrollY: function () { return window.scrollY; },",
      "    viewportHeight: function () { return window.innerHeight; },",
      "    documentHeight: function () { return window.document.documentElement.scrollHeight; },",
      "    sendBeacon: function (url) { window.navigator.sendBeacon(url); },",
      "    beaconUrl: el.getAttribute('data-page-depth-beacon'),",
      "    exitKinds: " + JSON.stringify(PAGE_EXIT_KINDS),
      "  });",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/landing-pages/epub-form/epub-form.client.ts",
    ),
    outfile: path.join(OUT_DIR, "epub-form.client.js"),
    globalName: "EpubForm",
    footer: [
      "EpubForm.initEpubForm({",
      "  document: window.document,",
      "  sendBeacon: function (url) { window.navigator.sendBeacon(url); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/upload-dropzone/upload-dropzone.client.ts",
    ),
    outfile: path.join(OUT_DIR, "upload-dropzone.client.js"),
    globalName: "UploadDropzone",
    footer: [
      "UploadDropzone.initUploadDropzone({",
      "  document: window.document,",
      "  createRequest: function () { return new XMLHttpRequest(); },",
      "  navigate: function (href) { window.location.assign(href); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/import/import.client.ts",
    ),
    outfile: path.join(OUT_DIR, "import.client.js"),
    globalName: "ImportClient",
    footer: [
      "ImportClient.initIndeterminateCheckboxes({",
      "  document: window.document,",
      "  addSwapListener: function (listener) {",
      "    window.document.body.addEventListener('htmx:afterSwap', listener);",
      "  }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/account/account-cards.client.ts",
    ),
    outfile: path.join(OUT_DIR, "account-cards.client.js"),
    globalName: "AccountCards",
    footer: [
      // Stripe.js must load from js.stripe.com for PCI SAQ-A — it is the one
      // allowed cross-origin script. This loader injects that tag on demand,
      // then returns the Stripe instance bound to the publishable key the
      // server rendered into the Elements container's data-* attributes.
      "AccountCards.initAccountCards({",
      "  document: window.document,",
      "  loadStripe: function (publishableKey) {",
      "    return new Promise(function (resolve, reject) {",
      "      if (window.Stripe) { resolve(window.Stripe(publishableKey)); return; }",
      "      var script = window.document.createElement('script');",
      "      script.src = 'https://js.stripe.com/v3/';",
      "      script.onload = function () { resolve(window.Stripe(publishableKey)); };",
      "      script.onerror = function () { reject(new Error('Failed to load Stripe.js')); };",
      "      window.document.head.appendChild(script);",
      "    });",
      "  },",
      "  confirmAdd: function (confirmInput) {",
      "    var form = window.document.createElement('form');",
      "    form.method = 'POST';",
      "    form.action = confirmInput.confirmUrl;",
      "    var input = window.document.createElement('input');",
      "    input.type = 'hidden';",
      "    input.name = 'setupId';",
      "    input.value = confirmInput.setupId;",
      "    form.appendChild(input);",
      "    window.document.body.appendChild(form);",
      "    form.submit();",
      "  },",
      "  addSettleListener: function (cb) { window.document.body.addEventListener('htmx:afterSettle', cb); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/auth/change-password.client.ts",
    ),
    outfile: path.join(OUT_DIR, "change-password.client.js"),
    globalName: "ChangePassword",
    footer: "ChangePassword.initChangePassword({ document: window.document });",
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/account/account-dialogs.client.ts",
    ),
    outfile: path.join(OUT_DIR, "account-dialogs.client.js"),
    globalName: "AccountDialogs",
    footer: "AccountDialogs.initAccountDialogs({ document: window.document });",
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/account/account-locale.client.ts",
    ),
    outfile: path.join(OUT_DIR, "account-locale.client.js"),
    globalName: "AccountLocale",
    footer: "AccountLocale.initAccountLocale({ document: window.document });",
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/reader-actions/readlist-picker.client.ts",
    ),
    outfile: path.join(OUT_DIR, "readlist-picker.client.js"),
    globalName: "ReadlistPicker",
    footer: [
      "ReadlistPicker.initReadlistPicker({",
      "  document: window.document",
      "}).attach();",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/reader-actions/text-size.client.ts",
    ),
    outfile: path.join(OUT_DIR, "text-size.client.js"),
    globalName: "TextSize",
    footer: [
      "TextSize.initTextSize({",
      "  document: window.document,",
      "  edge: function () { return parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop); },",
      "  scrollBy: function (top) { window.scrollBy({ top: top, behavior: 'instant' }); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/save/save-error.client.ts",
    ),
    outfile: path.join(OUT_DIR, "save-error.client.js"),
    globalName: "SaveErrorCountdown",
    footer: [
      "document.addEventListener('DOMContentLoaded', function () {",
      "  SaveErrorCountdown.initSaveErrorCountdown({",
      "    document: window.document,",
      "    setIntervalFn: function (cb, ms) { return window.setInterval(cb, ms); },",
      "    clearIntervalFn: function (id) { window.clearInterval(id); }",
      "  });",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/summary-slot/summary-toggle.client.ts",
    ),
    outfile: path.join(OUT_DIR, "summary-toggle.client.js"),
    globalName: "SummaryToggle",
    footer: [
      // navigator.sendBeacon keeps the request alive past the toggle even if
      // the reader navigates away immediately after; the swap listener re-binds
      // to the fresh <details> a poll response splices in.
      "SummaryToggle.initSummaryToggleBeacon({",
      "  document: window.document,",
      "  sendBeacon: function (url) { window.navigator.sendBeacon(url); },",
      "  addSwapListener: function (cb) { document.body.addEventListener('htmx:afterSwap', cb); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/report-article/report-article.client.ts",
    ),
    outfile: path.join(OUT_DIR, "report-article.client.js"),
    globalName: "ReportArticle",
    footer: "ReportArticle.initReportArticle({ document: window.document, sendBeacon: function (url) { window.navigator.sendBeacon(url); } });",
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/reader-slot/reader-image-boxes.client.ts",
    ),
    outfile: path.join(OUT_DIR, "reader-image-boxes.client.js"),
    globalName: "ReaderImageBoxes",
    footer: "ReaderImageBoxes.initReaderImageBoxes({ document, isImage: (target) => target instanceof HTMLImageElement });",
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/article-body/reader-slot/capture-failed-relay.client.ts",
    ),
    outfile: path.join(OUT_DIR, "capture-failed-relay.client.js"),
    globalName: "CaptureFailedRelay",
    footer: [
      "CaptureFailedRelay.initCaptureFailedRelay({",
      "  document: window.document,",
      "  isCaptureControl: function (target) { return target instanceof Element && target.closest('[data-reader-capture]') !== null; },",
      "  dispatchCaptureFailed: function () { window.document.dispatchEvent(new Event('readplace-capture-failed')); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/crawl-estimate/crawl-estimate.client.ts",
    ),
    outfile: path.join(OUT_DIR, "crawl-estimate.client.js"),
    globalName: "CrawlEstimate",
    footer: [
      "CrawlEstimate.initCrawlEstimate({",
      "  document: window.document,",
      "  everySecond: function (cb) { window.setInterval(cb, 1000); },",
      "  afterPageChange: function (cb) {",
      "    new MutationObserver(cb).observe(window.document.body, { childList: true, subtree: true });",
      "  }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/reader-open/reader-open.client.ts",
    ),
    outfile: path.join(OUT_DIR, "reader-open.client.js"),
    globalName: "ReaderOpen",
    footer: [
      "ReaderOpen.initReaderOpen({",
      "  document: window.document,",
      "  history: window.history,",
      "  currentHref: function () { return window.location.href; },",
      "  currentPath: function () { return window.location.pathname + window.location.search; },",
      "  navigate: function (href) { window.location.replace(href); },",
      "  reload: function () { window.location.reload(); },",
      "  scrollTo: function (top) { window.scrollTo(0, top); },",
      "  scrollY: function () { return window.scrollY; },",
      "  setTimeoutFn: function (cb, ms) { return window.setTimeout(cb, ms); },",
      "  clearTimeoutFn: function (id) { window.clearTimeout(id); },",
      "  parseHtml: function (html) { return new window.DOMParser().parseFromString(html, 'text/html'); },",
      "  paintDelayMs: 150,",
      "  addHtmxListener: function (name, cb) { window.document.body.addEventListener(name, cb); }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/readlist/readlist.client.ts",
    ),
    outfile: path.join(OUT_DIR, "readlist.client.js"),
    globalName: "Readlist",
    footer: "Readlist.initReadlist({ document: window.document, isOpen: function (popover) { try { return popover.matches(':popover-open'); } catch (e) { return false; } } });",
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/offline-reader/offline-reader.client.ts",
    ),
    outfile: path.join(OUT_DIR, "offline-reader.client.js"),
    globalName: "OfflineReader",
    footer: [
      "if (window.navigator.serviceWorker) {",
      "  OfflineReader.initOfflineReader({",
      "    serviceWorker: window.navigator.serviceWorker,",
      "    scriptUrl: OfflineReader.OFFLINE_READER_WORKER_PATH,",
      "    scope: OfflineReader.OFFLINE_READER_SCOPE",
      "  });",
      "}",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/offline-reader/offline-reader-worker.client.ts",
    ),
    outfile: path.join(OUT_DIR, "offline-reader-worker.client.js"),
    globalName: "OfflineReaderWorker",
    footer: [
      "OfflineReaderWorker.initOfflineReaderWorker({",
      "  origin: self.location.origin,",
      "  skipWaiting: function () { return self.skipWaiting(); },",
      "  claimClients: function () { return self.clients.claim(); },",
      "  findClient: function (id) { return self.clients.get(id); },",
      "  navigationPreload: self.registration.navigationPreload,",
      "  addInstallListener: function (cb) { self.addEventListener('install', cb); },",
      "  addActivateListener: function (cb) { self.addEventListener('activate', cb); },",
      "  addFetchListener: function (cb) { self.addEventListener('fetch', cb); },",
      "  addMessageListener: function (cb) { self.addEventListener('message', cb); },",
      "  caches: self.caches,",
      "  fetchFn: function (input, init) { return self.fetch(input, init); },",
      "  now: function () { return Date.now(); },",
      "  stampCopy: OfflineReaderWorker.stampOfflineCopy,",
      "  markOwner: OfflineReaderWorker.offlineOwnerMarker",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/shared/offline-reader/offline-download.client.ts",
    ),
    outfile: path.join(OUT_DIR, "offline-download.client.js"),
    globalName: "OfflineDownload",
    footer: [
      "OfflineDownload.initOfflineDownload({",
      "  document: window.document,",
      "  fetchFn: function (url, init) { return window.fetch(url, init); },",
      "  caches: window.caches,",
      "  parseHtml: function (html) { return new window.DOMParser().parseFromString(html, 'text/html'); },",
      "  addSettleListener: function (cb) { window.document.body.addEventListener('htmx:afterSettle', cb); },",
      "  addPageHideListener: function (cb) { window.addEventListener('pagehide', cb); },",
      "  now: function () { return Date.now(); },",
      "  delay: function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); },",
      "  stampCopy: OfflineDownload.stampOfflineCopy,",
      "  markOwner: OfflineDownload.offlineOwnerMarker,",
      "  runRecord: {",
      "    read: function () { try { return window.localStorage.getItem('readplace:offline-download-run'); } catch (e) { return null; } },",
      "    write: function (record) { try { window.localStorage.setItem('readplace:offline-download-run', record); } catch (e) {} },",
      "    clear: function () { try { window.localStorage.removeItem('readplace:offline-download-run'); } catch (e) {} }",
      "  }",
      "});",
    ].join("\n"),
  },
  {
    entry: path.join(
      PROJECT_ROOT,
      "src/runtime/web/pages/developers/developers.client.ts",
    ),
    outfile: path.join(OUT_DIR, "developers.client.js"),
    globalName: "Developers",
    footer: [
      "Developers.initDevelopers({",
      "  document: window.document,",
      "  navigator: window.navigator,",
      "  setTimeoutFn: function (cb, ms) { return window.setTimeout(cb, ms); },",
      "  clearTimeoutFn: function (id) { window.clearTimeout(id); },",
      "  observeIntersections: function (onChange, options) { return new IntersectionObserver(onChange, options); },",
      "  headerOffset: function () { return parseFloat(window.getComputedStyle(window.document.documentElement).scrollPaddingTop); },",
      "  isNarrowViewport: function () { return window.matchMedia('(max-width: 1023px)').matches; },",
      "  addSettleListener: function (listener) { window.document.body.addEventListener('htmx:afterSettle', listener); }",
      "});",
    ].join("\n"),
  },
];

const ALL_BUNDLES = [
  ...SHARED_CLIENT_BUNDLES.map((bundle) => ({
    ...bundle,
    outfile: path.join(OUT_DIR, bundle.outfile),
  })),
  ...BUNDLES,
];

async function main() {
  const watch = process.argv.includes("--watch");

  // Drop orphan output files from renamed or removed client entries — c8 would
  // otherwise pick them up as 0%-coverage sources and silently fail the gate.
  fs.rmSync(OUT_DIR, { recursive: true, force: true });

  fs.mkdirSync(OUT_DIR, { recursive: true });
  await esbuild.build({
    entryPoints: [require.resolve("htmx.org/dist/htmx.js")],
    outfile: path.join(OUT_DIR, "htmx.client.js"),
    minify: true,
    sourcemap: true,
    target: ["es2020"],
    logLevel: "info",
  });

  if (watch) {
    const contexts = await Promise.all(
      ALL_BUNDLES.map((b) => esbuild.context(buildOptions(b))),
    );
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log("build-client-bundles: watching for changes...");
    return;
  }

  await Promise.all(ALL_BUNDLES.map((b) => esbuild.build(buildOptions(b))));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

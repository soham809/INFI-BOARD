/**
 * INFI-BOARD Performance - DOM Cache & Environment Detection
 */

const DOMCache = {
  _map: Object.create(null),
  get(id) {
    if (!this._map[id]) {
      const el = document.getElementById(id);
      if (el) this._map[id] = el;
      return el;
    }
    return this._map[id];
  },
  clear() {
    this._map = Object.create(null);
  }
};

function isAndroidWebView() {
  const ua = navigator.userAgent || "";
  const isAndroid = /Android/i.test(ua);
  const isWebView = /wv\b/i.test(ua) || /Version\/\d+/i.test(ua) || /SmartBoard/i.test(ua);
  const isLowSpec = (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) || (navigator.deviceMemory && navigator.deviceMemory <= 4);
  return isAndroid && (isWebView || isLowSpec);
}

function isPerfMode() {
  return document.body.classList.contains("perf-mode") || document.body.classList.contains("performance-mode");
}

function getEffectiveDPR() {
  if (isPerfMode()) return 1;
  return Math.min(window.devicePixelRatio || 1, 2);
}

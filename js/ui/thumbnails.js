/**
 * INFI-BOARD UI - IntersectionObserver Thumbnail Virtualization
 */

let _thumbObserver = null;
let _thumbObservedCards = new Map();

function initThumbnailObserver() {
  if (typeof IntersectionObserver === "undefined") {
    _thumbObserver = null;
    _thumbObservedCards.clear();
    return;
  }
  if (_thumbObserver) {
    _thumbObserver.disconnect();
  } else {
    _thumbObservedCards.clear();
  }

  _thumbObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const card = entry.target;
      if (!card) continue;
      if (entry.isIntersecting) {
        const pageId = card.dataset?.pageId || "";
        if (pageId) _thumbObservedCards.delete(pageId);
        if (typeof renderSingleThumbnailCard === "function") {
          renderSingleThumbnailCard(card);
        }
      }
      // Intentionally NOT releasing canvas memory when out of view —
      // keep rendered thumbnails cached once drawn to avoid unnecessary re-renders.
    }
  }, {
    root: document.getElementById("thumbnailSection") || null,
    rootMargin: "150px 0px 150px 0px",
    threshold: 0.01
  });
}

function observeThumbnailCard(card) {
  if (!card) return;
  const pageId = card.dataset?.pageId || "";
  if (_thumbObserver) {
    _thumbObserver.observe(card);
    if (pageId) _thumbObservedCards.set(pageId, pageId);
  }
}

function unobserveThumbnailCardsExcept(visiblePageIds) {
  if (!_thumbObserver || !_thumbObservedCards.size) return;
  const visible = new Set(visiblePageIds);
  for (const pageId of _thumbObservedCards.keys()) {
    if (!visible.has(pageId)) {
      const card = _thumbCardById?.get(pageId);
      if (card && _thumbObserver) {
        _thumbObserver.unobserve(card);
        _thumbObservedCards.delete(pageId);
      }
    }
  }
}

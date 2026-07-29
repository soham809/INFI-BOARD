/**
 * INFI-BOARD UI - IntersectionObserver Thumbnail Virtualization
 */

let _thumbObserver = null;

function initThumbnailObserver() {
  if (typeof IntersectionObserver === "undefined") return;
  if (_thumbObserver) _thumbObserver.disconnect();

  _thumbObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const card = entry.target;
      if (entry.isIntersecting) {
        if (typeof renderSingleThumbnailCard === "function") {
          renderSingleThumbnailCard(card);
        }
      } else {
        // Bitmap Cleanup for hidden thumbnails
        const canvas = card.querySelector("canvas");
        if (canvas && typeof _releaseCanvasMemory === "function") {
          _releaseCanvasMemory(canvas);
          delete card.dataset.renderedKey;
        }
      }
    }
  }, {
    root: document.getElementById("thumbnailSection") || null,
    rootMargin: "150px 0px 150px 0px",
    threshold: 0.01
  });
}

function observeThumbnailCard(card) {
  if (_thumbObserver && card) {
    _thumbObserver.observe(card);
  }
}

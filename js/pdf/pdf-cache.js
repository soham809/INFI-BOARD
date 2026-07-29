/**
 * INFI-BOARD PDF Engine - Virtual Cache & Memory Cleanup
 */

const _pdfPageRenderCache = new Map();
const _pdfLoadedPageObjects = new Map();

function _pdfCacheLimit() {
  return 3; // Strict 3-page virtual window (Current - 1, Current, Current + 1)
}

function _virtualizePdfCache(currentIndex) {
  if (typeof pageItems === "undefined" || !pageItems.length) return;
  const validPageNums = new Set();
  for (let i = Math.max(0, currentIndex - 1); i <= Math.min(pageItems.length - 1, currentIndex + 1); i++) {
    if (pageItems[i]?.type === "pdf" && pageItems[i]?.pdfPage) {
      validPageNums.add(pageItems[i].pdfPage);
    }
  }

  // Evict any cached PDF page outside of the [current-1, current+1] window
  for (const [key, cached] of _pdfPageRenderCache.entries()) {
    const pageNum = parseInt(key.split("|")[0], 10);
    if (!validPageNums.has(pageNum)) {
      _releaseCanvasMemory(cached?.canvas);
      _pdfPageRenderCache.delete(key);
    }
  }

  // Call page.cleanup() on evicted PDF page objects
  for (const [pageNum, pageObj] of _pdfLoadedPageObjects.entries()) {
    if (!validPageNums.has(pageNum)) {
      try { if (typeof pageObj.cleanup === "function") pageObj.cleanup(); } catch {}
      _pdfLoadedPageObjects.delete(pageNum);
    }
  }
}

function clearPdfPageRenderCache() {
  for (const cached of _pdfPageRenderCache.values()) {
    _releaseCanvasMemory(cached?.canvas);
  }
  _pdfPageRenderCache.clear();
}

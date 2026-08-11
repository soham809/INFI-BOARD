/**
 * INFI-BOARD Performance - Memory Management & Buffer Cleanup
 */

function _releaseCanvasMemory(canvas) {
  if (!canvas) return;
  try {
    const ctx = canvas.getContext("2d");
    if (ctx && typeof ctx.clearRect === "function") {
      ctx.clearRect(0, 0, canvas.width || 1, canvas.height || 1);
    }
    canvas.width = 0;
    canvas.height = 0;
  } catch {}
}

function _releaseObjectUrl(url) {
  if (url && typeof url === "string" && url.startsWith("blob:")) {
    try { URL.revokeObjectURL(url); } catch {}
  }
}

function performLightweightGC() {
  if (typeof DOMCache !== "undefined" && typeof DOMCache.clear === "function") {
    DOMCache.clear();
  }
  if (typeof window !== "undefined" && window.gc) {
    try { window.gc(); } catch {}
  }
}

// Automatically purge DOM caches and temporary object references during idle or background periods
if (typeof window !== "undefined") {
  const scheduleIdlePrune = () => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(performLightweightGC, { timeout: 10000 });
    } else {
      setTimeout(performLightweightGC, 2000);
    }
  };
  window.addEventListener("blur", scheduleIdlePrune);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) scheduleIdlePrune();
    });
  }
}

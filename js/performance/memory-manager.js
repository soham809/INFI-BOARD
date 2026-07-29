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

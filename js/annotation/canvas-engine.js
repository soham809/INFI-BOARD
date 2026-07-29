/**
 * INFI-BOARD Annotation Engine - Dual-Canvas Rendering Pipeline
 */

let _drawAnnotationsRafId = null;
let _drawAnnotationsPendingExtra = null;
let _drawAnnotationsPendingLaser = null;

function drawAnnotations(extraStroke = null, laserPoint = null) {
  _drawAnnotationsPendingExtra = extraStroke ?? _drawAnnotationsPendingExtra;
  _drawAnnotationsPendingLaser = laserPoint ?? _drawAnnotationsPendingLaser;
  if (!_drawAnnotationsRafId) {
    _drawAnnotationsRafId = requestAnimationFrame(() => {
      _drawAnnotationsRafId = null;
      if (typeof _drawAnnotationsImmediate === "function") {
        _drawAnnotationsImmediate(_drawAnnotationsPendingExtra, _drawAnnotationsPendingLaser);
      }
      _drawAnnotationsPendingExtra = null;
      _drawAnnotationsPendingLaser = null;
    });
  }
}

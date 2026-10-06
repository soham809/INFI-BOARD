/**
 * INFI-BOARD Annotation Engine - Dual-Canvas Rendering Pipeline
 */

let _drawAnnotationsRafId = null;
let _drawAnnotationsPendingExtra = null;
let _drawAnnotationsPendingLaser = null;
let _drawAnnotationsPendingPredicted = null;

function drawAnnotations(extraStroke = null, laserPoint = null, predictedPoint = null) {
  _drawAnnotationsPendingExtra = extraStroke ?? _drawAnnotationsPendingExtra;
  _drawAnnotationsPendingLaser = laserPoint ?? _drawAnnotationsPendingLaser;
  _drawAnnotationsPendingPredicted = predictedPoint ?? _drawAnnotationsPendingPredicted;
  if (!_drawAnnotationsRafId) {
    _drawAnnotationsRafId = requestAnimationFrame(() => {
      _drawAnnotationsRafId = null;
      if (typeof _drawAnnotationsImmediate === "function") {
        _drawAnnotationsImmediate(_drawAnnotationsPendingExtra, _drawAnnotationsPendingLaser, _drawAnnotationsPendingPredicted);
      }
      _drawAnnotationsPendingExtra = null;
      _drawAnnotationsPendingLaser = null;
      _drawAnnotationsPendingPredicted = null;
    });
  }
}

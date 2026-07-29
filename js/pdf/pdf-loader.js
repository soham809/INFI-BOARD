/**
 * INFI-BOARD PDF Engine - PDF.js Document Loader & Worker Setup
 */

function setupPdfWorker() {
  const pdfjsLib = window.pdfjsLib || window["pdfjs-dist/build/pdf"];
  if (pdfjsLib && pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
  }
  return pdfjsLib;
}

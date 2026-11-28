/*
 * app.js - the page: photo input, counting square, OpenCV.js circle detection,
 * results, saved history and CSV export. All counting rules live in core.js.
 *
 * UPGRADE (Avishkar), marked NEW:
 *   - counted-square size (1 mm / 0.2 mm) so cells/mL is calculated correctly
 *   - tap to remove or add a cell (human check of the automatic count)
 *   - accuracy check: app count vs manual count, with graphs for the poster
 *   - growth curve with doubling time (from saved readings of one experiment)
 *   - one-page report (image or Save as PDF)
 *   - yeast kept as an optional (beta) mode
 * The new panels are created by this file, so index.html needs no changes.
 * Needs the matching core.js and report.js (report.js loads by itself).
 */
(function () {
  "use strict";

  const $ = id => document.getElementById(id);

  const MAX_SIDE = 1600;                 // phone photos are shrunk to this size (same as the Streamlit app)
  const DEFAULTS = {                     // same starting values as cell_detection.py / viability.py
    rbc:    { minR: 8,  maxR: 16, sens: 18 },
    pollen: { minR: 24, maxR: 44, sens: 26 },
    yeast:  { minR: 6,  maxR: 14, sens: 18 }     // NEW: provisional, tune on real yeast photos
  };
  const STORE_KEY = "cellcounter_history_v1";    // keep this name so saved results are not lost
  const PREF_KEY = "cellcounter_prefs_v1";       // NEW

  let mode = "rbc";
  let cvReady = false;
  let hasImage = false;
  let lastResult = null;
  let showDemoGrowth = false;                    // NEW
  const srcCanvas = document.createElement("canvas");   // full (resized) photo

  const isStain = () => Core.isStainMode(mode);

  // made-up data, only for the "demo curve" button (always labelled as demo)
  const DEMO_GROWTH = { times: [0, 1, 2, 3, 4, 5, 6, 7],
                        counts: [1.0e5, 1.1e5, 1.8e5, 3.5e5, 7.0e5, 1.3e6, 1.9e6, 2.0e6] };

  // ---------------------------------------------------------------
  // OpenCV.js loading (works with the classic and the Promise build)
  // ---------------------------------------------------------------
  function markReady() {
    cvReady = true;
    $("status").textContent = "Ready (offline)";
    $("status").className = "badge ok";
  }

  function waitForCv() {
    const t0 = Date.now();
    (function poll() {
      if (typeof cv !== "undefined" && cv) {
        if (cv.Mat) { markReady(); return; }
        if (typeof cv.then === "function") {
          cv.then(function (m) { window.cv = m; markReady(); });   // callback returns nothing on purpose
          return;
        }
        cv.onRuntimeInitialized = markReady;
        return;
      }
      if (Date.now() - t0 > 90000) {
        $("status").textContent = "OpenCV did not load";
        $("status").className = "badge bad";
        return;
      }
      setTimeout(poll, 150);
    })();
  }

  // ---------------------------------------------------------------
  // small UI helpers
  // ---------------------------------------------------------------
  function msg(text) { $("msg").textContent = text; }

  function bindRange(id, outId) {
    const el = $(id), out = $(outId);
    const upd = () => { out.textContent = el.value; };
    el.addEventListener("input", upd);
    upd();
  }

  function currentSquare() {
    return Core.squareFromPercent(
      srcCanvas.width, srcCanvas.height,
      +$("left").value, +$("top").value, +$("width").value, +$("height").value
    );
  }

  function drawView() {
    if (!hasImage) return;
    const c = $("view");
    c.width = srcCanvas.width;
    c.height = srcCanvas.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(srcCanvas, 0, 0);
    const [x, y, w, h] = currentSquare();
    ctx.lineWidth = Math.max(3, c.width / 250);
    ctx.strokeStyle = "#00e676";
    ctx.strokeRect(x, y, w, h);
  }

  function applyMode(newMode) {
    mode = newMode;
    const d = DEFAULTS[mode];
    $("minR").value = d.minR; $("maxR").value = d.maxR; $("sens").value = d.sens;
    ["minR", "maxR", "sens"].forEach(id => $(id).dispatchEvent(new Event("input")));
    document.querySelectorAll(".pollenOnly").forEach(el => { el.hidden = !isStain(); });
    $("results").hidden = true;
    lastResult = null;
  }

  // ---------------------------------------------------------------
  // photo loading
  // ---------------------------------------------------------------
  async function loadFile(file) {
    if (!file) return;
    msg("Loading photo\u2026");
    let bmp;
    try {
      bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (e) {
      try { bmp = await createImageBitmap(file); }
      catch (e2) { msg("Could not read this photo."); return; }
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    srcCanvas.width = Math.round(bmp.width * scale);
    srcCanvas.height = Math.round(bmp.height * scale);
    srcCanvas.getContext("2d").drawImage(bmp, 0, 0, srcCanvas.width, srcCanvas.height);
    if (bmp.close) bmp.close();

    hasImage = true;
    $("viewSection").hidden = false;
    $("results").hidden = true;
    drawView();
    msg("Photo loaded. Position the green box, then press Count cells.");
    $("viewSection").scrollIntoView({ behavior: "smooth" });
  }

  // ---------------------------------------------------------------
  // detection (OpenCV.js) + counting (core.js)
  // ---------------------------------------------------------------
  function houghCircles(imageData, minR, maxR, sens) {
    const src = cv.matFromImageData(imageData);
    const gray = new cv.Mat();
    const circles = new cv.Mat();
    try {
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, gray, new cv.Size(7, 7), 0, 0, cv.BORDER_DEFAULT);
      const minDist = Math.max(8, Math.trunc(1.6 * minR));
      cv.HoughCircles(gray, circles, cv.HOUGH_GRADIENT, 1.2, minDist, 60, sens,
                      Math.trunc(minR), Math.trunc(maxR));
      const d = circles.data32F, out = [];
      for (let i = 0; i < circles.cols; i++) {
        out.push({ x: d[i * 3], y: d[i * 3 + 1], r: d[i * 3 + 2] });
      }
      return out;
    } finally {
      src.delete(); gray.delete(); circles.delete();
    }
  }

  function runCount() {
    if (!hasImage) { msg("Take or choose a photo first."); return; }
    if (!cvReady) { msg("OpenCV is still loading, try again in a moment."); return; }

    const btn = $("btnCount");
    btn.disabled = true; btn.textContent = "Counting\u2026";

    // let the button repaint before the heavy work
    setTimeout(function () {
      try {
        const [x, y, w, h] = currentSquare();
        const crop = srcCanvas.getContext("2d").getImageData(x, y, w, h);
        const minR = +$("minR").value, maxR = +$("maxR").value, sens = +$("sens").value;

        const circles = houghCircles(crop, minR, Math.max(maxR, minR + 1), sens);
        const res = Core.process(circles, crop.data, w, h, { mode: mode, margin:

/*
 * BioVision WBC detector (experimental) - drop-in replacement for wbc_detection.js
 * Requires OpenCV.js to be loaded before this file. Does NOT need createCLAHE.
 *
 * API (unchanged):
 *   const result = WBCDetector.detect(imageData, {
 *     contrastThreshold: 12,   // sensitivity slider; lower = finds more
 *     minRadiusPx: 1,          // smallest speck radius in pixels  (radius slider)
 *     maxRadiusPx: 8,          // largest speck radius in pixels   (radius slider)
 *     umPerPx: 0.67            // optional, only shown in the info line
 *   });
 *   result.circles -> [{x, y, r, confidence, violetScore, contrast, areaPx}]
 *   result.info    -> text line that says what was found and what was rejected
 *
 * Method: ignore the dark corners of the microscope field, mask the long bright grid
 * lines, find small DARK specks with a black top-hat filter (this ignores slow lighting
 * changes), keep specks whose size is within the pixel limits and which are roughly round.
 *
 * Counts total WBC-like specks only. No subtype classification, not a diagnostic result.
 */
(function (root) {
  "use strict";

  function detect(imageData, options) {
    const cv = root.cv;
    if (!cv || !cv.Mat) throw new Error("OpenCV.js is not ready.");
    if (!imageData || !imageData.data || !imageData.width || !imageData.height) {
      throw new Error("A valid ImageData object is required.");
    }

    const o = Object.assign({
      contrastThreshold: 12,
      minRadiusPx: 1,
      maxRadiusPx: 8,
      umPerPx: null
    }, options || {});

    const thr = Math.max(1, Number(o.contrastThreshold) || 12);
    const minR = Math.max(0.5, Number(o.minRadiusPx) || 1);
    const maxR = Math.max(minR + 0.5, Number(o.maxRadiusPx) || 8);

    const mats = [];
    const M = () => { const m = new cv.Mat(); mats.push(m); return m; };
    const K = (shape, w, h) => {
      const k = cv.getStructuringElement(shape, new cv.Size(Math.max(1, w), Math.max(1, h)));
      mats.push(k); return k;
    };
    const src = cv.matFromImageData(imageData); mats.push(src);

    try {
      const rows = src.rows, cols = src.cols;
      const grey = M(); cv.cvtColor(src, grey, cv.COLOR_RGBA2GRAY);

      // brightness of this photo (median of a sample of pixels), so dim or bright photos both work
      const gd = grey.data, step = Math.max(1, Math.floor(gd.length / 20000)), sample = [];
      for (let i = 0; i < gd.length; i += step) sample.push(gd[i]);
      sample.sort((a, b) => a - b);
      const med = Math.max(30, sample[sample.length >> 1]);

      // 1. valid area: ignore the dark corners outside the microscope field (relative to this photo)
      const soft = M(); cv.GaussianBlur(grey, soft, new cv.Size(0, 0), 5, 5, cv.BORDER_DEFAULT);
      const valid = M(); cv.threshold(soft, valid, Math.max(15, 0.45 * med), 255, cv.THRESH_BINARY);
      cv.erode(valid, valid, K(cv.MORPH_RECT, 31, 31));
      const validPct = Math.round(100 * cv.countNonZero(valid) / (rows * cols));

      // 2. grid lines = long bright structures; mask them out
      const bg = M(); cv.GaussianBlur(grey, bg, new cv.Size(0, 0), 20, 20, cv.BORDER_DEFAULT);
      const diff = M(); cv.subtract(grey, bg, diff);
      const bright = M(); cv.threshold(diff, bright, 20, 255, cv.THRESH_BINARY);
      const L = Math.max(15, Math.round(0.04 * rows));
      const lh = M(), lv = M();
      cv.morphologyEx(bright, lh, cv.MORPH_OPEN, K(cv.MORPH_RECT, L, 1));
      cv.morphologyEx(bright, lv, cv.MORPH_OPEN, K(cv.MORPH_RECT, 1, L));
      cv.bitwise_or(lh, lv, lh);
      cv.dilate(lh, lh, K(cv.MORPH_RECT, 17, 17));
      const notGrid = M(); cv.bitwise_not(lh, notGrid);

      // 3. small dark specks: black top-hat
      let k = Math.round(2 * maxR) | 1;
      k = Math.max(k + 4, 9);
      const gs = M(); cv.GaussianBlur(grey, gs, new cv.Size(0, 0), 0.8, 0.8, cv.BORDER_DEFAULT);
      const bh = M(); cv.morphologyEx(gs, bh, cv.MORPH_BLACKHAT, K(cv.MORPH_ELLIPSE, k, k));
      // sensitivity is defined for a photo of normal brightness (about 200); scale it for dim or bright photos
      const thrEff = Math.max(3, thr * Math.min(1.25, Math.max(0.6, med / 200)));
      const mask = M(); cv.threshold(bh, mask, thrEff, 255, cv.THRESH_BINARY);
      cv.bitwise_and(mask, valid, mask);
      cv.bitwise_and(mask, notGrid, mask);

      // 4. keep specks of cell size and roughly round
      const labels = M(), stats = M(), cents = M();
      const n = cv.connectedComponentsWithStats(mask, labels, stats, cents, 8, cv.CV_32S);
      const aMin = Math.PI * minR * minR, aMax = Math.PI * maxR * maxR;

      let small = 0, large = 0, notRound = 0;
      const found = [];
      for (let i = 1; i < n; i++) {
        const a = stats.intAt(i, cv.CC_STAT_AREA);
        if (a < aMin) { small++; continue; }
        if (a > aMax) { large++; continue; }
        const x0 = stats.intAt(i, cv.CC_STAT_LEFT), y0 = stats.intAt(i, cv.CC_STAT_TOP);
        const bw = stats.intAt(i, cv.CC_STAT_WIDTH), bhh = stats.intAt(i, cv.CC_STAT_HEIGHT);
        if (Math.max(bw, bhh) > 2.2 * Math.min(bw, bhh) + 1) { notRound++; continue; }

        // colour and contrast of the speck (screening evidence only)
        let sR = 0, sG = 0, sB = 0, sC = 0, pix = 0;
        for (let y = y0; y < Math.min(rows, y0 + bhh); y++) {
          for (let x = x0; x < Math.min(cols, x0 + bw); x++) {
            if (labels.intAt(y, x) !== i) continue;
            const p = (y * cols + x) * 4;
            sR += src.data[p]; sG += src.data[p + 1]; sB += src.data[p + 2];
            sC += bh.ucharAt(y, x); pix++;
          }
        }
        const contrast = pix ? sC / pix : 0;
        const violet = pix ? Math.max(0, ((sR + sB) / 2 - sG) / pix) : 0;
        found.push({
          x: cents.doubleAt(i, 0), y: cents.doubleAt(i, 1),
          r: Math.max(Math.sqrt(a / Math.PI), 1.5) + 2,          // +2 so the ring is visible
          areaPx: a, contrast: contrast, violetScore: violet,
          confidence: Math.round(100 * Math.min(1, contrast / 35))
        });
      }

      // merge detections that are the same speck
      found.sort((a, b) => b.confidence - a.confidence);
      const kept = [];
      for (const c of found) {
        if (kept.every(q => Math.hypot(c.x - q.x, c.y - q.y) >= 2 * Math.max(c.r, q.r))) kept.push(c);
      }

      const violetN = kept.filter(c => c.violetScore >= 12).length;
      const info = kept.length + " WBC-like specks counted (" + (n - 1) + " dark specks found; rejected: " +
        small + " too small, " + large + " too large, " + notRound + " not round). " +
        violetN + " show violet-like colour." +
        (kept.length === 0
          ? " NO SPECKS COUNTED: try Sensitivity 8 to 10 and Smallest radius 1." +
            (validPct < 50 ? " Only " + validPct + "% of the box looks like bright microscope field; move the green box onto the grid." : "")
          : "") +
        (o.umPerPx ? " Scale " + Number(o.umPerPx).toFixed(2) + " \u00B5m/px." : "");

      return { circles: kept, info: info, provisional: true,
               stainEvidence: { violetLikeCandidates: violetN, fraction: kept.length ? violetN / kept.length : 0 } };
    } finally {
      mats.forEach(m => { try { m.delete(); } catch (e) { /* ignore */ } });
    }
  }

  root.WBCDetector = { detect: detect };
})(typeof window !== "undefined" ? window : this);

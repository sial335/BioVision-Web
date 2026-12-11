/*
 * BioVision WBC detector — experimental / research-use module
 * Requires OpenCV.js to be loaded before this file.
 *
 * API:
 *   const result = WBCDetector.detect(imageData, {
 *     umPerPx: 3.3,              // MUST be calibrated from a 1 mm square
 *     contrastThreshold: 12,     // lower = more sensitive
 *     minObjectUm: 4,            // provisional nucleus-candidate envelope
 *     maxObjectUm: 20,
 *     minContrast: 5
 *   });
 *   result.circles -> [{x, y, r, confidence, violetScore, contrast}]
 *
 * Important:
 * - WBC cell diameters in references are not the same as isolated nucleus size.
 * - 4–20 um is a broad candidate-search envelope, NOT a validated diagnostic gate.
 * - This image's violet staining is not visually convincing. Candidates remain
 *   unconfirmed until checked against a clearly stained preparation/manual count.
 */
(function (root) {
  "use strict";

  function detect(imageData, options) {
    if (!root.cv || !root.cv.Mat) throw new Error("OpenCV.js is not ready.");
    if (!imageData || !imageData.data || !imageData.width || !imageData.height) {
      throw new Error("A valid ImageData object is required.");
    }

    const cv = root.cv;
    const opts = Object.assign({
      umPerPx: null,
      contrastThreshold: 12,
      minObjectUm: 4,
      maxObjectUm: 20,
      minContrast: 5,
      gridMaskDilatePx: 3,
      useVioletEvidence: true
    }, options || {});

    if (!(opts.umPerPx > 0)) {
      throw new Error("WBC detection needs calibration: select exactly one 1 mm square first.");
    }

    const mats = [];
    const makeMat = function () { const m = new cv.Mat(); mats.push(m); return m; };
    const makeKernel = function (shape, w, h) {
      const k = cv.getStructuringElement(shape, new cv.Size(Math.max(1, w), Math.max(1, h)));
      mats.push(k); return k;
    };

    const src = cv.matFromImageData(imageData); mats.push(src);
    let clahe = null;

    try {
      const rows = src.rows, cols = src.cols;
      const gray = makeMat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);

      // Local contrast enhancement. Keep the original image for colour evidence.
      const enhanced = makeMat();
      try {
        clahe = cv.createCLAHE(2.0, new cv.Size(8, 8));
        clahe.apply(gray, enhanced);
      } catch (e) {
        cv.equalizeHist(gray, enhanced);
      }

      // Estimate local background, then retain only locally darker structures.
      const background = makeMat();
      cv.GaussianBlur(enhanced, background, new cv.Size(0, 0), 6, 6, cv.BORDER_REPLICATE);
      const darkContrast = makeMat();
      cv.subtract(background, enhanced, darkContrast);

      const darkMask = makeMat();
      cv.threshold(darkContrast, darkMask,
        Math.max(1, Number(opts.contrastThreshold) || 12), 255, cv.THRESH_BINARY);

      // Find long bright horizontal/vertical grid lines and exclude a narrow band.
      const bright = makeMat();
      cv.threshold(gray, bright, 218, 255, cv.THRESH_BINARY);
      const hLen = Math.max(15, Math.round(cols * 0.16));
      const vLen = Math.max(15, Math.round(rows * 0.16));
      const hLines = makeMat(), vLines = makeMat();
      cv.morphologyEx(bright, hLines, cv.MORPH_OPEN, makeKernel(cv.MORPH_RECT, hLen, 1));
      cv.morphologyEx(bright, vLines, cv.MORPH_OPEN, makeKernel(cv.MORPH_RECT, 1, vLen));
      const grid = makeMat();
      cv.bitwise_or(hLines, vLines, grid);
      const d = Math.max(1, Math.round(opts.gridMaskDilatePx));
      cv.dilate(grid, grid, makeKernel(cv.MORPH_RECT, 2 * d + 1, 2 * d + 1));
      const notGrid = makeMat(); cv.bitwise_not(grid, notGrid);
      cv.bitwise_and(darkMask, notGrid, darkMask);

      // Remove isolated single-pixel noise, but preserve the very small candidates
      // expected at this image's estimated sampling scale.
      const labels = makeMat(), stats = makeMat(), centroids = makeMat();
      const componentCount = cv.connectedComponentsWithStats(
        darkMask, labels, stats, centroids, 8, cv.CV_32S
      );

      // Convert literature-scale size envelope into pixels using the square calibration.
      const minDiameterPx = opts.minObjectUm / opts.umPerPx;
      const maxDiameterPx = opts.maxObjectUm / opts.umPerPx;
      const minRadiusPx = Math.max(0.65, minDiameterPx / 2);
      const maxRadiusPx = Math.max(minRadiusPx + 0.25, maxDiameterPx / 2);
      const minArea = Math.max(1, Math.PI * minRadiusPx * minRadiusPx * 0.22);
      const maxArea = Math.max(minArea + 1, Math.PI * maxRadiusPx * maxRadiusPx * 1.8);

      // Evaluate components; use intensity-weighted centroid for subpixel localisation.
      const candidates = [];
      let rejectedSmall = 0, rejectedLarge = 0, rejectedShape = 0, rejectedContrast = 0;
      let violetCandidates = 0;

      for (let label = 1; label < componentCount; label++) {
        const area = stats.intAt(label, cv.CC_STAT_AREA);
        const x0 = stats.intAt(label, cv.CC_STAT_LEFT);
        const y0 = stats.intAt(label, cv.CC_STAT_TOP);
        const bw = stats.intAt(label, cv.CC_STAT_WIDTH);
        const bh = stats.intAt(label, cv.CC_STAT_HEIGHT);

        if (area < minArea) { rejectedSmall++; continue; }
        if (area > maxArea) { rejectedLarge++; continue; }
        if (Math.max(bw, bh) > maxDiameterPx * 2.0 + 2 ||
            Math.min(bw, bh) < 1 || Math.max(bw, bh) / Math.max(1, Math.min(bw, bh)) > 2.8) {
          rejectedShape++; continue;
        }

        let sumW = 0, sumX = 0, sumY = 0;
        let sumContrast = 0, sumR = 0, sumG = 0, sumB = 0, pix = 0;
        const x1 = Math.min(cols - 1, x0 + bw - 1);
        const y1 = Math.min(rows - 1, y0 + bh - 1);
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            if (labels.intAt(y, x) !== label) continue;
            const weight = Math.max(1, darkContrast.ucharAt(y, x));
            const p = (y * cols + x) * 4;
            sumW += weight; sumX += x * weight; sumY += y * weight;
            sumContrast += darkContrast.ucharAt(y, x);
            sumR += src.data[p]; sumG += src.data[p + 1]; sumB += src.data[p + 2];
            pix++;
          }
        }
        if (!pix || !sumW) continue;
        const meanContrast = sumContrast / pix;
        if (meanContrast < opts.minContrast) { rejectedContrast++; continue; }

        const cx = sumX / sumW;
        const cy = sumY / sumW;
        const meanR = sumR / pix, meanG = sumG / pix, meanB = sumB / pix;
        // Violet/purple evidence: red and blue elevated relative to green.
        // This is a screening cue, not a stain-specific classifier.
        const violetScore = Math.max(0, ((meanR + meanB) / 2) - meanG);
        if (violetScore >= 12) violetCandidates++;

        const radius = Math.max(0.7, Math.sqrt(area / Math.PI));
        const contrastScore = Math.min(1, meanContrast / 35);
        const violetNorm = Math.min(1, violetScore / 45);
        const confidence = Math.round(100 * (0.75 * contrastScore + 0.25 * violetNorm));
        candidates.push({
          x: cx, y: cy, r: radius,
          confidence: confidence,
          violetScore: violetScore,
          contrast: meanContrast,
          areaPx: area,
          diameterUmEstimate: 2 * radius * opts.umPerPx,
          evidence: violetScore >= 12 ? "dark + violet-like" : "dark contrast only"
        });
      }

      // Suppress duplicate detections caused by adjacent threshold fragments.
      candidates.sort((a, b) => b.confidence - a.confidence);
      const kept = [];
      for (const c of candidates) {
        const duplicate = kept.some(k => Math.hypot(c.x - k.x, c.y - k.y) <
          0.65 * (c.r + k.r));
        if (!duplicate) kept.push(c);
      }

      violetCandidates = kept.filter(c => c.violetScore >= 12).length;
      const violetFraction = kept.length ? violetCandidates / kept.length : 0;
      const stainWarning = kept.length && violetFraction < 0.25
        ? " WARNING: little violet-like colour evidence; candidates are unconfirmed and may include debris."
        : "";
      const info = kept.length + " WBC-like candidates; " + violetCandidates +
        " show violet-like colour. Calibration " + opts.umPerPx.toFixed(2) +
        " µm/px; search envelope " + opts.minObjectUm + "–" + opts.maxObjectUm +
        " µm. Rejected: " + rejectedSmall + " small, " + rejectedLarge +
        " large, " + rejectedShape + " shape, " + rejectedContrast + " low-contrast." + stainWarning;

      return {
        circles: kept,
        info: info,
        calibration: { umPerPx: opts.umPerPx, minDiameterPx, maxDiameterPx },
        stainEvidence: { violetLikeCandidates: violetCandidates, fraction: violetFraction },
        provisional: true
      };
    } finally {
      if (clahe) { try { clahe.delete(); } catch (e) {} }
      mats.forEach(m => { try { m.delete(); } catch (e) {} });
    }
  }

  root.WBCDetector = { detect: detect };
})(typeof window !== "undefined" ? window : this);

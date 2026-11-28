/*
 * report.js - builds the one-page "summary-first" BioVision report on a canvas.
 * No library needed, so it works offline and on Android and iPhone.
 *   const canvas = Report.build({...});
 *   Report.download(canvas, "report.png");   // image (Share sheet on phones)
 *   Report.printAsPdf(canvas);               // makes a one-page PDF (Share sheet on phones)
 * Needs core.js loaded first (uses Core.histogramBins and Core.detectPhase).
 */
(function (root) {
  "use strict";

  const Report = {};
  const W = 1240, H = 1754;                       // A4 at about 150 dpi
  const C = { text: "#2C2C2A", sub: "#5F5E5A", muted: "#888780", card: "#F1EFE8", line: "#D3D1C7",
              blue: "#378ADD", green: "#1D9E75", orange: "#D85A30", red: "#A32D2D",
              infoBg: "#E6F1FB", infoText: "#0C447C" };
  const SUP = { "0": "\u2070", "1": "\u00B9", "2": "\u00B2", "3": "\u00B3", "4": "\u2074", "5": "\u2075",
                "6": "\u2076", "7": "\u2077", "8": "\u2078", "9": "\u2079", "-": "\u207B" };

  function fmtConc(v) {
    if (!(v > 0)) return "0";
    const e = Math.floor(Math.log10(v));
    const m = v / Math.pow(10, e);
    return m.toFixed(1) + " \u00D7 10" + String(e).split("").map(ch => SUP[ch] || ch).join("");
  }
  function fmtShort(v) {
    if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
    return String(Math.round(v));
  }
  function font(ctx, size, weight, style) {
    ctx.font = (style || "normal") + " " + (weight || "normal") + " " + size + "px sans-serif";
  }
  function text(ctx, s, x, y, size, colour, weight, align, style) {
    font(ctx, size, weight, style);
    ctx.fillStyle = colour;
    ctx.textAlign = align || "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(s, x, y);
  }
  function wrap(ctx, s, maxW) {
    const words = s.split(" "), lines = [];
    let cur = "";
    for (const w of words) {
      const t = cur ? cur + " " + w : w;
      if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  }
  function card(ctx, x, y, w, h, label, value, sub) {
    ctx.fillStyle = C.card; ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = C.line; ctx.lineWidth = 1.5; ctx.strokeRect(x, y, w, h);
    text(ctx, label, x + 18, y + 38, 20, C.sub);
    text(ctx, value, x + 18, y + 98, 44, C.text, "bold");
    text(ctx, sub, x + 18, y + 132, 18, C.muted);
  }

  function drawHistogram(ctx, x, y, w, h, diameters, meanUm) {
    text(ctx, "Size distribution", x, y - 16, 24, C.text, "bold");
    const hb = root.Core.histogramBins(diameters, 8);
    const left = 70, bottom = 70, top = 20;
    const px = x + left, pw = w - left - 10, py = y + top, ph = h - bottom - top;
    ctx.strokeStyle = C.muted; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py + ph); ctx.lineTo(px + pw, py + ph); ctx.stroke();
    if (!hb.counts.length) return;
    const maxC = Math.max.apply(null, hb.counts);
    const lo = hb.edges[0], hi = hb.edges[hb.edges.length - 1], span = (hi - lo) || 1;
    const bw = pw / hb.counts.length;
    hb.counts.forEach((c, i) => {
      const bh = ph * c / maxC;
      ctx.fillStyle = C.blue;
      ctx.fillRect(px + i * bw + 3, py + ph - bh, bw - 6, bh);
    });
    const mx = px + pw * (meanUm - lo) / span;
    ctx.setLineDash([8, 6]); ctx.strokeStyle = C.red; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(mx, py); ctx.lineTo(mx, py + ph); ctx.stroke(); ctx.setLineDash([]);
    text(ctx, "mean", mx + 6, py + 16, 18, C.red);
    text(ctx, lo.toFixed(1), px, py + ph + 28, 18, C.sub, "normal", "center");
    text(ctx, hi.toFixed(1), px + pw, py + ph + 28, 18,

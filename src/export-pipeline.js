import { getColourStops } from "./colourmaps.js";
import { isosurfaceLegendEntries } from "./isosurface-legend.js";
import { normaliseExternalDatasetReference } from "./dataset-sources.js";

function clampValue(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function resolveExportBackground(backgroundColor) {
  return /^#[0-9a-f]{6}$/i.test(String(backgroundColor || ""))
    ? String(backgroundColor)
    : "#050505";
}

export function isLightHexColor(hex) {
  const match = String(hex || "").match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!match) return false;
  const r = parseInt(match[1], 16) / 255;
  const g = parseInt(match[2], 16) / 255;
  const b = parseInt(match[3], 16) / 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.6;
}

export function exportIncludesOverlays(params) {
  return Boolean(params?.showAxes || (params?.legendVisible && !params?.legendCollapsed));
}

export function drawRoundedRectPath(ctx, x, y, w, h, r) {
  if (typeof ctx?.beginPath !== "function") return;
  const rr = Math.min(r, 0.5 * w, 0.5 * h);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export function drawColourbarGradient(ctx, x, y, w, h, scheme, stops = getColourStops(scheme)) {
  const gradient = ctx.createLinearGradient(x, y, x + w, y);
  for (const [t, rgb] of stops) {
    gradient.addColorStop(clampValue(t, 0.0, 1.0), `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`);
  }
  ctx.fillStyle = gradient;
  drawRoundedRectPath(ctx, x, y, w, h, 0.5 * h);
  ctx.fill();
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.lineWidth = Math.max(1, h * 0.08);
  ctx.stroke();
}

export function drawExportColourbars(ctx, width, height, {
  params,
  slots,
  colourbars,
  isoMeshes = [],
  displayBoundaryName = (slot) => slot,
  innerWidth = 1280,
  getStops = (scheme) => getColourStops(scheme, params),
  drawGradient = drawColourbarGradient,
}) {
  const isoEntries = params.legendVisible && !params.legendCollapsed
    ? isosurfaceLegendEntries(isoMeshes)
    : [];
  const polarityLegend = params.legendVisible && !params.legendCollapsed && params.showFieldLines
    && ["polarity", "radial-polarity"].includes(params.lineColourMode);
  if (slots.length === 0 && isoEntries.length === 0 && !polarityLegend) return;

  const scale = clampValue(width / Math.max(1, innerWidth), 1.0, 4.0);
  const panelWidth = clampValue(Number(params.legendWidth) || 330, 220, 900) * scale;
  const panelHeight = 58 * scale;
  const gap = 8 * scale;
  const rowCount = slots.length + (isoEntries.length ? 1 : 0) + (polarityLegend ? 1 : 0);
  const totalHeight = rowCount * panelHeight + (rowCount - 1) * gap;
  const margin = 18 * scale;
  const maxX = Math.max(margin, width - panelWidth - margin);
  const maxY = Math.max(margin, height - totalHeight - margin);
  let x = margin;
  let y = 0.5 * (height - totalHeight);
  switch (params.legendPosition) {
    case "right-center": x = maxX; break;
    case "top-left": y = margin; break;
    case "top-right": x = maxX; y = margin; break;
    case "bottom-left": y = maxY; break;
    case "bottom-right": x = maxX; y = maxY; break;
    case "custom":
      x = margin + clampValue(Number(params.legendX), 0, 1) * Math.max(0, maxX - margin);
      y = margin + clampValue(Number(params.legendY), 0, 1) * Math.max(0, maxY - margin);
      break;
    default: break;
  }
  x = clampValue(x, margin, maxX);
  y = clampValue(y, margin, maxY);

  ctx.save();
  for (const slot of slots) {
    const bar = colourbars[slot];
    const scheme = slot === "fieldlines" ? (params.lineColormap || "viridis") : (params[`${slot}Colormap`] || "blue-white-red");

    ctx.fillStyle = "rgba(255,255,255,0.88)";
    ctx.strokeStyle = "rgba(0,0,0,0.22)";
    ctx.lineWidth = Math.max(1, scale);
    drawRoundedRectPath(ctx, x, y, panelWidth, panelHeight, 8 * scale);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "rgb(0,0,0)";
    ctx.font = `${Math.round(12 * scale)}px system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
    ctx.textBaseline = "top";
    ctx.fillText(bar.title?.textContent || displayBoundaryName(slot), x + 9 * scale, y + 7 * scale);

    const gx = x + 9 * scale;
    const gy = y + 27 * scale;
    const gw = panelWidth - 18 * scale;
    const gh = 13 * scale;
    drawGradient(ctx, gx, gy, gw, gh, scheme, bar.committedStops || getStops(scheme));

    ctx.font = `${Math.round(10 * scale)}px system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
    ctx.textBaseline = "top";
    ctx.fillStyle = "rgb(0,0,0)";
    const minText = bar.min?.textContent || "min";
    const midText = bar.mid?.textContent || "";
    const maxText = bar.max?.textContent || "max";
    ctx.fillText(minText, gx, y + 43 * scale);
    ctx.textAlign = "center";
    ctx.fillText(midText, gx + 0.5 * gw, y + 43 * scale);
    ctx.textAlign = "right";
    ctx.fillText(maxText, gx + gw, y + 43 * scale);
    ctx.textAlign = "left";

    y += panelHeight + gap;
  }
  if (isoEntries.length) {
    ctx.fillStyle = "rgba(255,255,255,0.88)";
    ctx.strokeStyle = "rgba(0,0,0,0.22)";
    ctx.lineWidth = Math.max(1, scale);
    drawRoundedRectPath(ctx, x, y, panelWidth, panelHeight, 8 * scale);
    ctx.fill(); ctx.stroke();
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "black";
    ctx.font = `${Math.round(12 * scale)}px system-ui, sans-serif`;
    ctx.fillText("Isosurfaces", x + 9 * scale, y + 6 * scale);
    isoEntries.forEach((entry, i) => {
      const yy = y + (24 + i * 16) * scale;
      ctx.fillStyle = entry.color;
      ctx.fillRect(x + 9 * scale, yy, 18 * scale, 11 * scale);
      ctx.fillStyle = "black";
      ctx.fillText(entry.label, x + 34 * scale, yy, panelWidth - 43 * scale);
    });
    y += panelHeight + gap;
  }
  if (polarityLegend) {
    const local = params.lineColourMode === "radial-polarity";
    ctx.fillStyle = "rgba(255,255,255,0.88)";
    ctx.strokeStyle = "rgba(0,0,0,0.22)";
    ctx.lineWidth = Math.max(1, scale);
    drawRoundedRectPath(ctx, x, y, panelWidth, panelHeight, 8 * scale);
    ctx.fill(); ctx.stroke(); ctx.textAlign = "left"; ctx.textBaseline = "top";
    ctx.fillStyle = "black"; ctx.font = `${Math.round(12 * scale)}px system-ui, sans-serif`;
    ctx.fillText(local ? "Local Br (grey: zero / unavailable)" : "CMB starting polarity",
      x + 9 * scale, y + 6 * scale, panelWidth - 18 * scale);
    for (const [i, colour, label] of [
      [0, params.linePositiveColor, local ? "Br > 0: outward here" : "Br > 0: outward at start"],
      [1, params.lineNegativeColor, local ? "Br < 0: inward here" : "Br < 0: inward at start"],
    ]) {
      const yy = y + (24 + i * 16) * scale;
      ctx.fillStyle = colour; ctx.fillRect(x + 9 * scale, yy, 18 * scale, 11 * scale);
      ctx.fillStyle = "black"; ctx.fillText(label, x + 34 * scale, yy, panelWidth - 43 * scale);
    }
  }
  ctx.restore();
}

export function drawExportAxesOverlay(ctx, width, height, {
  params,
  axesRenderer,
  axesCamera,
  updateAxesOverlay,
  THREE,
  innerWidth = 1280,
  backgroundHex = resolveExportBackground(params?.backgroundColor),
}, options = {}) {
  if (!params?.showAxes || !axesRenderer?.domElement) return;
  const scale = clampValue(width / Math.max(1, innerWidth), 1.0, 4.0);
  const size = Math.round(120 * scale);
  const margin = Math.round(14 * scale);
  const x = Math.max(margin, width - size - margin);
  const y = margin;

  const highResAxes = options.highResAxes !== false;
  const canResizeAxes = highResAxes
    && size > (axesRenderer.domElement.width || 0)
    && typeof axesRenderer.getSize === "function"
    && typeof axesRenderer.getPixelRatio === "function"
    && typeof axesRenderer.setPixelRatio === "function"
    && typeof axesRenderer.setSize === "function";
  let prevAxesSize = null;
  let prevAxesPixelRatio = null;
  if (canResizeAxes) {
    prevAxesSize = axesRenderer.getSize(new THREE.Vector2());
    prevAxesPixelRatio = axesRenderer.getPixelRatio();
    axesRenderer.setPixelRatio(1);
    axesRenderer.setSize(size, size, false);
  }
  updateAxesOverlay();

  const lightBg = isLightHexColor(backgroundHex);
  ctx.save();
  ctx.fillStyle = lightBg ? "rgba(255,255,255,0.78)" : "rgba(0,0,0,0.28)";
  ctx.strokeStyle = lightBg ? "rgba(0,0,0,0.22)" : "rgba(255,255,255,0.20)";
  ctx.lineWidth = Math.max(1, scale);
  drawRoundedRectPath(ctx, x, y, size, size, 10 * scale);
  ctx.fill();
  ctx.stroke();
  ctx.drawImage(axesRenderer.domElement, x, y, size, size);

  if (axesCamera && typeof THREE?.Vector3 === "function") {
    if (typeof axesCamera.updateMatrixWorld === "function") axesCamera.updateMatrixWorld();
    const pad = Math.round(10 * scale);
    ctx.font = `600 ${Math.round(11 * scale)}px system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const axisSpecs = [
      [1.06, 0, 0, "X", lightBg ? "#c62828" : "#ff6b6b"],
      [0, 1.06, 0, "Y", lightBg ? "#2e7d32" : "#69f0ae"],
      [0, 0, 1.06, "Z", lightBg ? "#1565c0" : "#64b5f6"],
    ];
    for (const [ax, ay, az, label, colour] of axisSpecs) {
      const tip = new THREE.Vector3(ax, ay, az);
      if (typeof tip.project === "function") {
        tip.project(axesCamera);
        const lx = clampValue(x + (tip.x * 0.5 + 0.5) * size, x + pad, x + size - pad);
        const ly = clampValue(y + (0.5 - tip.y * 0.5) * size, y + pad, y + size - pad);
        ctx.fillStyle = colour;
        ctx.fillText(label, lx, ly);
      }
    }
  }
  ctx.restore();

  if (canResizeAxes && prevAxesSize) {
    axesRenderer.setPixelRatio(prevAxesPixelRatio);
    axesRenderer.setSize(prevAxesSize.x, prevAxesSize.y, false);
    updateAxesOverlay();
  }
}

export function compositeExportFrame(ctx, width, height, {
  rendererDomElement,
  exportBackground,
  drawColourbars,
  drawAxes,
}) {
  ctx.fillStyle = exportBackground;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(rendererDomElement, 0, 0, width, height);
  drawColourbars(ctx, width, height);
  drawAxes(ctx, width, height, exportBackground);
}

export function isShareableDatasetRoot(rootPath) {
  const raw = String(rootPath || "").trim();
  if (!raw) return false;
  if (/^(?:fsdir|localfs):/i.test(raw)) return false;
  return /^(?:figshare|zenodo):[^/]+/i.test(raw) || /^https?:\/\//i.test(raw) || raw.startsWith("/");
}

export function buildShareableViewerUrl(baseHref, { dataset, secondary = null } = {}) {
  const cleanDataset = normaliseExternalDatasetReference(dataset);
  if (!isShareableDatasetRoot(cleanDataset)) return null;
  const url = new URL("./", baseHref);
  url.search = "";
  url.hash = "";
  url.searchParams.set("dataset", cleanDataset);
  const cleanSecondary = secondary ? normaliseExternalDatasetReference(secondary) : "";
  if (cleanSecondary && isShareableDatasetRoot(cleanSecondary)) {
    url.searchParams.set("secondary", cleanSecondary);
  }
  return url.toString();
}

export function buildShareableComparisonUrl(baseHref, {
  a = "",
  b = "",
  layout = "columns",
  linkCameras = true,
  linkFrames = false,
  linkColours = false,
  linkRadial = false,
} = {}) {
  const url = new URL("compare.html", baseHref);
  url.search = "";
  url.hash = "";
  const cleanA = a ? normaliseExternalDatasetReference(a) : "";
  const cleanB = b ? normaliseExternalDatasetReference(b) : "";
  if (cleanA && isShareableDatasetRoot(cleanA)) url.searchParams.set("a", cleanA);
  if (cleanB && isShareableDatasetRoot(cleanB)) url.searchParams.set("b", cleanB);
  if (layout === "rows") url.searchParams.set("layout", "rows");
  if (linkCameras === false) url.searchParams.set("link", "0");
  if (linkFrames) url.searchParams.set("frames", "1");
  if (linkColours) url.searchParams.set("colours", "1");
  if (linkRadial) url.searchParams.set("radial", "1");
  return url.toString();
}

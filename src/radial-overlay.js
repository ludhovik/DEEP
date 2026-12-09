import { formatProfileDescriptor, radialProfilesToCsv } from "./radial-profile.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const PROFILE_COLORS = ["#2563eb", "#dc2626", "#059669"];
export const PROFILE_SLOT_NAMES = ["Blue", "Red", "Green"];
export const PANEL_LAYOUT_VERSION = 2;

export function createRadialState() {
  return {
    show: false,
    showRays: true,
    syncField: true,
    sphericalEstimator: "auto", // "auto" | "sampled"
    rMinRo: 0.0,
    rMaxRo: 1.0,
    orientation: "r-x",      // "r-x" | "r-y"
    scale: "linear",         // "linear" | "log-abs"
    normalize: "none",       // "none" | "max-abs"
    autoX: true,
    xMin: 0.0,
    xMax: 1.0,
    autoY: true,
    yMin: -1.0,
    yMax: 1.0,
    p1Enabled: true,
    p1Field: "Br",
    p1Mode: "point",         // "point" | "phi-mean" | "spherical-mean" | "spherical-rms"
    p1Theta: 90,
    p1Phi: 0,
    p2Enabled: true,
    p2Field: "Br",
    p2Mode: "point",
    p2Theta: 45,
    p2Phi: 0,
    p3Enabled: true,
    p3Field: "Br",
    p3Mode: "point",
    p3Theta: 15,
    p3Phi: 0,
    panelLayoutVersion: PANEL_LAYOUT_VERSION,
    panelCustomPos: false,
    panelX: 0,
    panelY: 0,
    panelWidth: 0,
    panelPlotHeight: 0,
    panelCollapsed: false,
  };
}

function formatSci(v, digits = 3) {
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return "0";
  const av = Math.abs(v);
  if (av >= 1e4 || av < 1e-3) return v.toExponential(digits - 1);
  return Number(v.toPrecision(digits)).toString();
}

function formatPowerTick(exp) {
  const sup = String(exp).replace(/-/g, "−").replace(/[0-9]/g, d => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(d)]);
  return `10${sup}`;
}

function niceLinearTicks(min, max, count = 5) {
  if (!(max > min)) return [min];
  const rawStep = (max - min) / Math.max(1, count);
  if (!(rawStep > 0) || !Number.isFinite(rawStep)) return [min, max];
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const mult = norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10;
  const step = mult * mag;
  if (!(step > 0) || !Number.isFinite(step)) return [min, max];
  const start = Math.ceil(min / step - 1e-9) * step;
  const ticks = [];
  for (let k = 0; k < 64; k++) {
    const v = start + k * step;
    if (v > max + step * 1e-6) break;
    if (ticks.length > 0 && v <= ticks[ticks.length - 1]) break;
    ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  }
  return ticks.length ? ticks : [min, max];
}

function niceLogTicks(minExp, maxExp) {
  const lo = Math.ceil(minExp - 1e-9);
  const hi = Math.floor(maxExp + 1e-9);
  if (hi < lo) return [];
  const span = hi - lo;
  const step = span <= 6 ? 1 : span <= 12 ? 2 : Math.ceil(span / 5);
  const ticks = [];
  for (let e = lo; e <= hi; e += step) ticks.push(e);
  return ticks;
}

function entryQuantityKind(entry) {
  const r = entry?.result;
  if (!r?.vector) return "scalar";
  if (r.mode === "spherical-rms") return `rms-${r.energyKind || "vec"}`;
  return `energy-${r.energyKind || "vec"}`;
}

export function checkRadialComparability(entries = [], normalize = "none") {
  const valid = entries.filter(e => e?.result?.rNorm?.length > 0);
  if (valid.length <= 1 || normalize === "max-abs") {
    return { comparable: true, reason: null, warning: "" };
  }
  const units = [...new Set(valid.map(e => (e.displayUnit ? String(e.displayUnit).trim() : "")))];
  if (units.length > 1) {
    const unitDesc = units.map(u => u || "dimless").join(" vs ");
    return {
      comparable: false,
      reason: "unlike-units",
      warning: `⚠ unlike units (${unitDesc}) — use Normalize by max |f| to compare shapes`,
    };
  }
  const kinds = new Set(valid.map(entryQuantityKind));
  if (kinds.has("energy-KE") && kinds.has("energy-ME")) {
    return {
      comparable: false,
      reason: "ke-vs-me",
      warning: "⚠ raw ½|u|² vs ½|B|² (native units, not solver energy ratio — use Normalize for shapes)",
    };
  }
  const hasEnergy = [...kinds].some(k => k.startsWith("energy-"));
  const hasLinear = [...kinds].some(k => !k.startsWith("energy-"));
  if (hasEnergy && hasLinear) {
    return {
      comparable: false,
      reason: "mixed-quantity",
      warning: "⚠ mixed energy (½|v|²) and linear field amplitudes — use Normalize for shapes",
    };
  }
  return { comparable: true, reason: null, warning: "" };
}

export function radialValueAxisLabel(entries = [], { scale = "linear", normalize = "none" } = {}) {
  const valid = entries.filter(e => e?.result?.rNorm?.length > 0);
  if (normalize === "max-abs") {
    return scale === "log-abs" ? "Normalized |f| / max |f| (log₁₀)" : "Normalized f / max |f|";
  }
  const units = [...new Set(valid.map(e => (e.displayUnit ? String(e.displayUnit).trim() : "")))];
  const mixedUnits = units.length > 1;
  const unitTag = mixedUnits
    ? units.map(u => u || "dimless").join(" vs ")
    : (units[0] || "");
  const kinds = new Set(valid.map(entryQuantityKind));
  let base = "Field value";
  let nonNegative = false;
  if (valid.length === 1 && kinds.has("scalar")) {
    base = valid[0].label || "Field value";
  } else if (kinds.size === 1) {
    const only = [...kinds][0];
    if (only === "energy-KE") { base = "Raw ½|u|²"; nonNegative = true; }
    else if (only === "energy-ME") { base = "Raw ½|B|²"; nonNegative = true; }
    else if (only.startsWith("energy-")) { base = "Raw ½|v|²"; nonNegative = true; }
    else if (only === "rms-KE") { base = "RMS √⟨|u|²⟩"; nonNegative = true; }
    else if (only === "rms-ME") { base = "RMS √⟨|B|²⟩"; nonNegative = true; }
    else if (only.startsWith("rms-")) { base = "RMS √⟨|v|²⟩"; nonNegative = true; }
  } else if (valid.length > 0 && valid.every(e => e.label === valid[0].label)) {
    base = valid[0].label || "Field value";
  }
  const scaledBase = scale === "log-abs"
    ? (nonNegative ? `${base} (log₁₀)` : `|${base}| (log₁₀)`)
    : base;
  return unitTag ? `${scaledBase} [${unitTag}]` : scaledBase;
}

export function formatRadialBadge(entries = [], { scale = "linear", normalize = "none" } = {}) {
  const valid = entries.filter(e => e?.result?.rNorm?.length > 0);
  if (!valid.length) return "";
  let rMin = Infinity;
  let rMax = -Infinity;
  for (const e of valid) {
    const rn = e.result.rNorm;
    if (rn[0] < rMin) rMin = rn[0];
    if (rn[rn.length - 1] > rMax) rMax = rn[rn.length - 1];
  }
  const countTag = valid.length === 1
    ? `1 profile · ${valid[0].result.shellCount} ${valid[0].result.shellCount === 1 ? "shell" : "shells"}`
    : `${valid.length} profiles`;
  const rangeTag = Math.abs(rMax - rMin) <= 1e-6
    ? `r/r_o = ${rMin.toFixed(3)}`
    : `r/r_o ∈ [${rMin.toFixed(2)}, ${rMax.toFixed(2)}]`;
  const extras = [];
  const nonuniformEst = new Set(
    valid
      .filter(e => e.result.phiUniform === false && (e.result.mode === "spherical-mean" || e.result.mode === "spherical-rms"))
      .map(e => e.result.estimator)
      .filter(Boolean),
  );
  if (nonuniformEst.size > 0) extras.push([...nonuniformEst].join("/"));
  if (normalize === "max-abs") extras.push("norm max|f|");
  if (scale === "log-abs") extras.push("log₁₀|f|");
  return [countTag, rangeTag, ...extras].join(" · ");
}

export function formatRadialSummary(payload) {
  const valid = (payload?.entries || []).filter(e => e?.result?.rNorm?.length > 0);
  if (!valid.length) return "";
  const parts = valid.map(e => {
    const r = e.result;
    const slotTag = `P${(e.slotIndex ?? 0) + 1}`;
    const u = e.displayUnit ? ` ${e.displayUnit}` : "";
    const estNote = r.phiUniform === false && (r.mode === "spherical-mean" || r.mode === "spherical-rms") && r.estimator
      ? `, ${r.estimator}`
      : "";
    if (r.shellCount === 1) {
      return `${slotTag}: ${formatSci(r.values[0], 4)}${u}${estNote ? ` (${r.estimator})` : ""}`;
    }
    let avgTag;
    if (r.mode === "spherical-mean") {
      avgTag = `vol mean ${formatSci(r.volumeMean, 3)}`;
    } else if (r.mode === "spherical-rms") {
      avgTag = `vol RMS ${formatSci(r.volumeRms, 3)}`;
    } else if (r.mode === "phi-mean") {
      avgTag = `r²-mean at θ ${formatSci(r.volumeMean, 3)}`;
    } else {
      avgTag = `r²-mean along ray ${formatSci(r.volumeMean, 3)}`;
    }
    return `${slotTag}: [${formatSci(r.min, 3)}, ${formatSci(r.max, 3)}]${u} (${avgTag}${estNote})`;
  });
  const comp = checkRadialComparability(valid, payload?.normalize || "none");
  if (comp.warning) parts.push(comp.warning);
  if (valid.length > 1) {
    const ranges = valid.map(e => {
      const rn = e.result.rNorm;
      return `[${rn[0].toFixed(2)}, ${rn[rn.length - 1].toFixed(2)}]`;
    });
    if (new Set(ranges).size > 1) {
      parts.push(`⚠ different radial support (${ranges.join(" vs ")})`);
    }
  }
  if (payload?.scale === "log-abs") {
    const hasZeros = valid.some(e => {
      const vals = e.result.values;
      for (let i = 0; i < vals.length; i++) if (vals[i] === 0) return true;
      return false;
    });
    if (hasZeros) parts.push("exact zero shells omitted on log₁₀|f| scale");
  }
  return parts.join("  ·  ");
}

function drawMessageCanvas(ctx, width, height, message, isError = false) {
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = isError ? "#b91c1c" : "#475569";
  ctx.font = "13px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const words = String(message || "").split(/\s+/);
  const lines = [];
  let cur = "";
  const maxW = Math.max(120, width - 40);
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  const lineH = 18;
  const startY = height / 2 - ((lines.length - 1) * lineH) / 2;
  lines.forEach((line, i) => ctx.fillText(line, width / 2, startY + i * lineH));
}

export function paintRadialCanvas(canvas, payload) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const dpr = payload?.dpr || 1;
  const width = payload?.width || 540;
  const height = payload?.height || 320;
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (payload?.errorMessage) {
    drawMessageCanvas(ctx, width, height, payload.errorMessage, true);
    return null;
  }
  if (payload?.loadingMessage) {
    drawMessageCanvas(ctx, width, height, payload.loadingMessage, false);
    return null;
  }
  const entries = (payload?.entries || []).filter(e => e?.result?.rNorm?.length > 0);
  if (entries.length === 0) {
    drawMessageCanvas(ctx, width, height, "Enable at least one profile slot to plot radial profiles.", false);
    return null;
  }

  const orientation = payload?.orientation === "r-y" ? "r-y" : "r-x";
  const scale = payload?.scale === "log-abs" ? "log-abs" : "linear";
  const normalize = payload?.normalize === "max-abs" ? "max-abs" : "none";
  const hoverPx = payload?.hoverPx || null;

  // Build transformed curves & axis bounds
  let rMin = Infinity;
  let rMax = -Infinity;
  const icbNormValues = [];
  const distinctRanges = new Set();

  const prepared = entries.map((entry, idx) => {
    const res = entry.result;
    const rn = res.rNorm;
    const vals = res.values;
    const color = entry.color || PROFILE_COLORS[(entry.slotIndex ?? idx) % PROFILE_COLORS.length];
    const normFactor = normalize === "max-abs" ? (res.maxAbs > 0 ? res.maxAbs : 1) : 1;
    const r0 = rn[0];
    const r1 = rn[rn.length - 1];
    if (r0 < rMin) rMin = r0;
    if (r1 > rMax) rMax = r1;
    if (Number.isFinite(res.rIcbNorm)) {
      icbNormValues.push(res.rIcbNorm);
    }
    distinctRanges.add(`${r0.toFixed(3)}:${r1.toFixed(3)}`);

    const plotted = new Array(vals.length);
    for (let i = 0; i < vals.length; i++) {
      const scaled = vals[i] / normFactor;
      if (scale === "log-abs") {
        const av = Math.abs(scaled);
        plotted[i] = av > 0 ? Math.log10(av) : null;
      } else {
        plotted[i] = scaled;
      }
    }
    const baseDesc = formatProfileDescriptor(res, entry.label || `P${(entry.slotIndex ?? idx) + 1}`);
    return {
      entry,
      slotNumber: (entry.slotIndex ?? idx) + 1,
      color,
      normFactor,
      rMin: r0,
      rMax: r1,
      plotted,
      baseDesc,
    };
  });

  const rIcbNorm = icbNormValues.length > 0
    && icbNormValues.every(v => Math.abs(v - icbNormValues[0]) <= 1e-3)
    ? icbNormValues[0]
    : null;

  const singleGlobalShell = Math.abs(rMax - rMin) <= 1e-9;
  const autoRLo = singleGlobalShell ? Math.max(0, rMin - 0.05) : rMin;
  const autoRHi = singleGlobalShell ? rMax + 0.05 : rMax;

  let autoVLo, autoVHi;
  if (scale === "log-abs") {
    let eMin = Infinity;
    let eMax = -Infinity;
    for (const c of prepared) {
      for (let i = 0; i < c.plotted.length; i++) {
        const p = c.plotted[i];
        if (p !== null && Number.isFinite(p)) {
          if (p < eMin) eMin = p;
          if (p > eMax) eMax = p;
        }
      }
    }
    if (!Number.isFinite(eMax)) {
      drawMessageCanvas(ctx, width, height, "All sampled values are zero — switch Value scale to Linear.", false);
      return null;
    }
    const clampedMin = Math.max(eMin, eMax - 12);
    if (eMax - clampedMin < 0.25) {
      autoVLo = clampedMin - 0.5;
      autoVHi = eMax + 0.5;
    } else {
      const margin = 0.06 * (eMax - clampedMin);
      autoVLo = clampedMin - margin;
      autoVHi = eMax + margin;
    }
  } else {
    let minV = Infinity;
    let maxV = -Infinity;
    for (const c of prepared) {
      for (let i = 0; i < c.plotted.length; i++) {
        const p = c.plotted[i];
        if (Number.isFinite(p)) {
          if (p < minV) minV = p;
          if (p > maxV) maxV = p;
        }
      }
    }
    if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
      drawMessageCanvas(ctx, width, height, "No finite profile values to plot.", true);
      return null;
    }
    const scaleMag = Math.max(Math.abs(minV), Math.abs(maxV));
    if (scaleMag === 0 || Math.abs(maxV - minV) <= 1e-15 * scaleMag) {
      const span = scaleMag > 0 ? 0.15 * scaleMag : 1;
      autoVLo = minV - span;
      autoVHi = maxV + span;
    } else {
      const span = maxV - minV;
      autoVLo = minV >= 0 && minV <= 0.12 * maxV ? 0 : minV - 0.06 * span;
      autoVHi = maxV + 0.06 * span;
    }
  }

  const autoValPhysLo = scale === "log-abs" ? 10 ** autoVLo : autoVLo;
  const autoValPhysHi = scale === "log-abs" ? 10 ** autoVHi : autoVHi;
  const autoBounds = orientation === "r-x"
    ? { xMin: autoRLo, xMax: autoRHi, yMin: autoValPhysLo, yMax: autoValPhysHi }
    : { xMin: autoValPhysLo, xMax: autoValPhysHi, yMin: autoRLo, yMax: autoRHi };
  if (typeof payload?.onAutoBounds === "function") payload.onAutoBounds(autoBounds);

  const manualR = orientation === "r-x"
    ? (payload?.autoX === false ? [Number(payload.xMin), Number(payload.xMax), "X"] : null)
    : (payload?.autoY === false ? [Number(payload.yMin), Number(payload.yMax), "Y"] : null);
  const manualV = orientation === "r-x"
    ? (payload?.autoY === false ? [Number(payload.yMin), Number(payload.yMax), "Y"] : null)
    : (payload?.autoX === false ? [Number(payload.xMin), Number(payload.xMax), "X"] : null);

  let rLo = autoRLo;
  let rHi = autoRHi;
  if (manualR) {
    const [mLo, mHi, axisName] = manualR;
    if (!Number.isFinite(mLo) || !Number.isFinite(mHi) || !(mHi > mLo)) {
      drawMessageCanvas(ctx, width, height, `Manual ${axisName} axis bounds require finite min < max.`, true);
      return null;
    }
    rLo = mLo;
    rHi = mHi;
  }

  let vLo = autoVLo;
  let vHi = autoVHi;
  if (manualV) {
    const [mLo, mHi, axisName] = manualV;
    if (scale === "log-abs") {
      if (!Number.isFinite(mLo) || !Number.isFinite(mHi) || !(mLo > 0) || !(mHi > mLo)) {
        drawMessageCanvas(ctx, width, height, `Manual ${axisName} axis on Log₁₀|f| scale requires 0 < min < max.`, true);
        return null;
      }
      vLo = Math.log10(mLo);
      vHi = Math.log10(mHi);
    } else {
      if (!Number.isFinite(mLo) || !Number.isFinite(mHi) || !(mHi > mLo)) {
        drawMessageCanvas(ctx, width, height, `Manual ${axisName} axis bounds require finite min < max.`, true);
        return null;
      }
      vLo = mLo;
      vHi = mHi;
    }
  }

  // Layout with dedicated top legend strip so curves are never obscured
  const legendRows = prepared.length;
  const compactX = width < 300;
  const compactY = height < 200;
  const compact = compactX || compactY;
  const legendLineH = compact ? 11 : 14;
  const pad = compact
    ? {
      top: (compactY ? 4 : 8) + legendRows * legendLineH + 4,
      right: compactX ? 6 : 14,
      bottom: compactY ? 20 : (compactX ? 28 : 40),
      left: compactX ? Math.max(28, Math.min(46, Math.round(width * 0.28))) : 64,
    }
    : {
      top: 10 + legendRows * legendLineH + 6,
      right: 18,
      bottom: 40,
      left: 64,
    };
  const plotW = Math.max(compact ? 24 : 80, width - pad.left - pad.right);
  const plotH = Math.max(compact ? 24 : 80, height - pad.top - pad.bottom);

  const rSpan = rHi - rLo;
  const vSpan = vHi - vLo;
  const mapR = r => {
    const f = rSpan > 0 ? (r - rLo) / rSpan : 0.5;
    return orientation === "r-x"
      ? pad.left + f * plotW
      : pad.top + (1 - f) * plotH;
  };
  const mapV = v => {
    const f = vSpan > 0 ? (v - vLo) / vSpan : 0.5;
    return orientation === "r-x"
      ? pad.top + (1 - f) * plotH
      : pad.left + f * plotW;
  };
  const pointXY = (r, v) => (orientation === "r-x" ? [mapR(r), mapV(v)] : [mapV(v), mapR(r)]);

  // White publication background
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  // Legend rows above plot box
  const showRangeInLegend = distinctRanges.size > 1;
  ctx.font = compact ? "9.5px system-ui, -apple-system, sans-serif" : "11px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const legendStartY = compactY ? 4 : 8;
  const legendBarLen = compactX ? 9 : 14;
  const legendTextOffset = compactX ? 13 : 19;
  prepared.forEach((c, i) => {
    const ly = legendStartY + i * legendLineH + legendLineH / 2;
    ctx.strokeStyle = c.color;
    ctx.lineWidth = compact ? 1.8 : 2.4;
    ctx.beginPath();
    ctx.moveTo(pad.left, ly);
    ctx.lineTo(pad.left + legendBarLen, ly);
    ctx.stroke();
    let text = `P${c.slotNumber}: ${c.baseDesc}`;
    if (showRangeInLegend) {
      text += ` [${c.rMin.toFixed(2)}, ${c.rMax.toFixed(2)}]`;
    }
    if (normalize === "max-abs") {
      text += ` (max |f| = ${formatSci(c.entry.result.maxAbs, 3)})`;
    } else if (c.entry.displayUnit && entries.length > 1) {
      text += ` [${c.entry.displayUnit}]`;
    }
    ctx.fillStyle = "#0f172a";
    ctx.fillText(text, pad.left + legendTextOffset, ly, Math.max(24, width - pad.left - pad.right - legendTextOffset - 2));
  });

  // Grid & ticks
  const rTickCount = compact ? 3 : (orientation === "r-x" ? 6 : 5);
  const vTickCount = compact ? 3 : 5;
  const rTicks = singleGlobalShell ? [rMin] : niceLinearTicks(rLo, rHi, rTickCount);
  let vTicks;
  if (scale === "log-abs") {
    vTicks = niceLogTicks(vLo, vHi);
    if (vTicks.length < 2) {
      vTicks = niceLinearTicks(vLo, vHi, compact ? 3 : 4);
    }
  } else {
    vTicks = niceLinearTicks(vLo, vHi, vTickCount);
  }
  const vScaleMag = Math.max(Math.abs(vLo), Math.abs(vHi));
  const linearVDigits = (scale !== "log-abs" && vSpan > 0 && vScaleMag > 0)
    ? Math.max(3, Math.min(10, Math.ceil(Math.log10(vScaleMag / vSpan)) + 2))
    : 3;
  const allIntegerLogTicks = scale === "log-abs"
    && vTicks.length > 0
    && vTicks.every(t => Math.abs(t - Math.round(t)) < 1e-6);
  let logVDigits = 3;
  if (scale === "log-abs" && !allIntegerLogTicks && vTicks.length >= 2) {
    let minRelStep = Infinity;
    for (let i = 1; i < vTicks.length; i++) {
      const dt = Math.abs(vTicks[i] - vTicks[i - 1]);
      if (!(dt > 0)) continue;
      // Exact relative difference (10^b - 10^a) / 10^b = 1 - 10^(-dt) without overflow/underflow.
      const rel = -Math.expm1(-dt * Math.LN10);
      if (rel > 0 && rel < minRelStep) minRelStep = rel;
    }
    if (Number.isFinite(minRelStep) && minRelStep > 0) {
      logVDigits = Math.max(3, Math.min(12, Math.ceil(-Math.log10(minRelStep)) + 1));
    }
  }
  const formatVTick = t => {
    if (scale === "log-abs") {
      if (allIntegerLogTicks) return formatPowerTick(Math.round(t));
      return formatSci(10 ** t, logVDigits);
    }
    return formatSci(t, linearVDigits);
  };

  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const rt of rTicks) {
    const p = mapR(rt);
    if (orientation === "r-x") {
      ctx.moveTo(p, pad.top);
      ctx.lineTo(p, pad.top + plotH);
    } else {
      ctx.moveTo(pad.left, p);
      ctx.lineTo(pad.left + plotW, p);
    }
  }
  for (const vt of vTicks) {
    const p = mapV(vt);
    if (orientation === "r-x") {
      ctx.moveTo(pad.left, p);
      ctx.lineTo(pad.left + plotW, p);
    } else {
      ctx.moveTo(p, pad.top);
      ctx.lineTo(p, pad.top + plotH);
    }
  }
  ctx.stroke();

  // Zero reference line in linear mode
  if (scale === "linear" && vLo < 0 && vHi > 0) {
    const p0 = mapV(0);
    ctx.save();
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    if (orientation === "r-x") {
      ctx.moveTo(pad.left, p0);
      ctx.lineTo(pad.left + plotW, p0);
    } else {
      ctx.moveTo(p0, pad.top);
      ctx.lineTo(p0, pad.top + plotH);
    }
    ctx.stroke();
    ctx.restore();
  }

  // ICB guide line when inside radial span
  if (rIcbNorm !== null && rIcbNorm > rLo + 1e-4 && rIcbNorm < rHi - 1e-4) {
    const pIcb = mapR(rIcbNorm);
    ctx.save();
    ctx.strokeStyle = "#d97706";
    ctx.lineWidth = 1.1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    if (orientation === "r-x") {
      ctx.moveTo(pIcb, pad.top);
      ctx.lineTo(pIcb, pad.top + plotH);
    } else {
      ctx.moveTo(pad.left, pIcb);
      ctx.lineTo(pad.left + plotW, pIcb);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#b45309";
    ctx.font = compact ? "8.5px system-ui, sans-serif" : "10px system-ui, sans-serif";
    if (orientation === "r-x") {
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText("ICB", Math.min(pad.left + plotW - 22, pIcb + 3), pad.top + 3);
    } else {
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText("ICB", pad.left + plotW - 4, Math.max(pad.top + 12, pIcb - 2));
    }
    ctx.restore();
  }

  // Clip & draw profile curves
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad.left, pad.top, plotW, plotH);
  ctx.clip();
  for (const c of prepared) {
    const rn = c.entry.result.rNorm;
    const pts = c.plotted;
    const n = rn.length;
    ctx.strokeStyle = c.color;
    ctx.fillStyle = c.color;
    ctx.lineWidth = compact ? 1.5 : 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    if (n > 1) {
      let inPath = false;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const v = pts[i];
        if (v === null || !Number.isFinite(v)) {
          if (inPath) { ctx.stroke(); ctx.beginPath(); inPath = false; }
          continue;
        }
        const [px, py] = pointXY(rn[i], v);
        if (!inPath) {
          ctx.moveTo(px, py);
          inPath = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      if (inPath) ctx.stroke();
    }

    const drawAllDots = n <= 32 && !compact;
    for (let i = 0; i < n; i++) {
      const v = pts[i];
      if (v === null || !Number.isFinite(v)) continue;
      const prevNull = i === 0 || pts[i - 1] === null || !Number.isFinite(pts[i - 1]);
      const nextNull = i === n - 1 || pts[i + 1] === null || !Number.isFinite(pts[i + 1]);
      if (drawAllDots || (prevNull && nextNull)) {
        const [px, py] = pointXY(rn[i], v);
        ctx.beginPath();
        ctx.arc(px, py, n === 1 ? (compact ? 3 : 4) : 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();

  // Plot frame
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 1.1;
  ctx.strokeRect(pad.left, pad.top, plotW, plotH);

  // Axis tick labels
  const rDecimals = singleGlobalShell
    ? 3
    : (rSpan >= 0.08 ? 2 : Math.min(7, Math.max(3, rSpan > 0 ? Math.ceil(-Math.log10(rSpan)) + 2 : 3)));
  ctx.fillStyle = "#334155";
  ctx.font = compact ? "8.5px system-ui, sans-serif" : "10.5px system-ui, sans-serif";
  const showXTitle = width >= 170 && height >= 120;
  const showYTitle = width >= 180 && height >= 120;
  const yTickMaxW = Math.max(18, pad.left - (showYTitle ? 20 : 6));
  if (orientation === "r-x") {
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    let lastLabelRight = -Infinity;
    for (const rt of rTicks) {
      const px = mapR(rt);
      if (px < pad.left - 2 || px > pad.left + plotW + 2) continue;
      const label = rt.toFixed(rDecimals);
      if (compact) {
        const halfW = ctx.measureText(label).width / 2;
        if (px - halfW < lastLabelRight + 4) continue;
        lastLabelRight = px + halfW;
      }
      ctx.fillText(label, px, pad.top + plotH + (compact ? 3 : 6));
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    let lastLabelY = Infinity;
    for (const vt of vTicks) {
      const py = mapV(vt);
      if (py < pad.top - 2 || py > pad.top + plotH + 2) continue;
      if (compact && Math.abs(py - lastLabelY) < 11) continue;
      lastLabelY = py;
      ctx.fillText(formatVTick(vt), pad.left - (compact ? 4 : 6), py, yTickMaxW);
    }
  } else {
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    let lastLabelY = Infinity;
    for (const rt of rTicks) {
      const py = mapR(rt);
      if (py < pad.top - 2 || py > pad.top + plotH + 2) continue;
      if (compact && Math.abs(py - lastLabelY) < 11) continue;
      lastLabelY = py;
      ctx.fillText(rt.toFixed(rDecimals), pad.left - (compact ? 4 : 6), py, yTickMaxW);
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    let lastLabelRight = -Infinity;
    for (const vt of vTicks) {
      const px = mapV(vt);
      if (px < pad.left - 2 || px > pad.left + plotW + 2) continue;
      const label = formatVTick(vt);
      const halfW = ctx.measureText(label).width / 2;
      if (px - halfW < lastLabelRight + (compact ? 4 : 6)) continue;
      ctx.fillText(label, px, pad.top + plotH + (compact ? 3 : 6));
      lastLabelRight = px + halfW;
    }
  }

  // Axis titles
  const valAxisTitle = radialValueAxisLabel(entries, { scale, normalize });
  const xTitle = orientation === "r-x" ? "Radius r / r_o" : valAxisTitle;
  const yTitle = orientation === "r-x" ? valAxisTitle : "Radius r / r_o";

  if (showXTitle) {
    ctx.fillStyle = "#1e293b";
    ctx.font = compact ? "500 10px system-ui, sans-serif" : "500 11.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(xTitle, pad.left + plotW / 2, height - (compact ? 3 : 6), plotW + 30);
  }

  if (showYTitle) {
    ctx.save();
    ctx.translate(compact ? 10 : 13, pad.top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = "#1e293b";
    ctx.font = compact ? "500 10px system-ui, sans-serif" : "500 11.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(yTitle, 0, 0, plotH + 20);
    ctx.restore();
  }

  // Hover crosshair and readings (strictly within each curve's actual radial domain)
  let hoverInfo = null;
  if (
    hoverPx
    && hoverPx.x >= pad.left && hoverPx.x <= pad.left + plotW
    && hoverPx.y >= pad.top && hoverPx.y <= pad.top + plotH
  ) {
    const rf = orientation === "r-x"
      ? (hoverPx.x - pad.left) / plotW
      : 1 - (hoverPx.y - pad.top) / plotH;
    const targetR = rLo + rf * (rHi - rLo);
    const singleShellTolR = Math.max(1e-4, ((rHi - rLo) / Math.max(1, orientation === "r-x" ? plotW : plotH)) * 14);

    const readings = [];
    let snapR = targetR;
    let bestSnapDist = Infinity;

    for (const c of prepared) {
      const rn = c.entry.result.rNorm;
      const vals = c.entry.result.values;
      const n = rn.length;
      const domainTol = n === 1 ? singleShellTolR : 1e-6;
      if (targetR < c.rMin - domainTol || targetR > c.rMax + domainTol) continue;

      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < n; i++) {
        const d = Math.abs(rn[i] - targetR);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestDist < bestSnapDist) {
        bestSnapDist = bestDist;
        snapR = rn[bestIdx];
      }
      const pVal = c.plotted[bestIdx];
      if (pVal !== null && Number.isFinite(pVal)) {
        const [px, py] = pointXY(rn[bestIdx], pVal);
        if (px >= pad.left && px <= pad.left + plotW && py >= pad.top && py <= pad.top + plotH) {
          ctx.fillStyle = "#ffffff";
          ctx.strokeStyle = c.color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(px, py, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      readings.push({
        slot: c.slotNumber,
        name: `P${c.slotNumber} (${c.entry.label || "field"})`,
        color: c.color,
        rOverRo: rn[bestIdx],
        value: vals[bestIdx],
        normalizedValue: vals[bestIdx] / c.normFactor,
        unit: c.entry.displayUnit || "",
      });
    }

    if (readings.length > 0) {
      const pGuide = mapR(snapR);
      ctx.save();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.32)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      if (orientation === "r-x") {
        ctx.moveTo(pGuide, pad.top);
        ctx.lineTo(pGuide, pad.top + plotH);
      } else {
        ctx.moveTo(pad.left, pGuide);
        ctx.lineTo(pad.left + plotW, pGuide);
      }
      ctx.stroke();
      ctx.restore();

      hoverInfo = {
        rOverRo: snapR,
        readings,
      };
    }
  }

  return hoverInfo;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Floating, draggable, resizable Radial Profile panel with HiDPI canvas, hover readout,
// and one-click CSV / PNG export. Self-contained so the feature can be reverted cleanly.
export function createRadialOverlay({ onClose, onLayoutChange, document: doc = document } = {}) {
  const DEFAULT_WIDTH = 540;
  const DEFAULT_PLOT_HEIGHT = 320;
  const win = doc.defaultView || (typeof window !== "undefined" ? window : { innerWidth: 1200, innerHeight: 800 });
  const panel = doc.createElement("div");
  panel.className = "radial-panel";
  panel.hidden = true;
  panel.style.right = "24px";
  panel.style.bottom = "24px";
  panel.style.width = `${DEFAULT_WIDTH}px`;

  const header = doc.createElement("div");
  header.className = "radial-panel-header";

  const titleWrap = doc.createElement("div");
  titleWrap.className = "radial-panel-title-wrap";
  const titleEl = doc.createElement("span");
  titleEl.className = "radial-panel-title";
  titleEl.textContent = "Radial profiles";
  const badgeEl = doc.createElement("span");
  badgeEl.className = "radial-panel-badge";
  titleWrap.append(titleEl, badgeEl);

  const actions = doc.createElement("div");
  actions.className = "radial-panel-actions";
  const csvBtn = doc.createElement("button");
  csvBtn.type = "button"; csvBtn.textContent = "CSV"; csvBtn.title = "Download radial profiles as CSV";
  const pngBtn = doc.createElement("button");
  pngBtn.type = "button"; pngBtn.textContent = "PNG"; pngBtn.title = "Download high-resolution radial plot PNG";
  const collapseBtn = doc.createElement("button");
  collapseBtn.type = "button"; collapseBtn.textContent = "−"; collapseBtn.title = "Collapse / expand";
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button"; closeBtn.textContent = "×"; closeBtn.title = "Hide radial profile panel";
  actions.append(csvBtn, pngBtn, collapseBtn, closeBtn);
  header.append(titleWrap, actions);

  const body = doc.createElement("div");
  body.className = "radial-panel-body";
  const canvas = doc.createElement("canvas");
  canvas.className = "radial-panel-canvas";
  const readoutEl = doc.createElement("div");
  readoutEl.className = "radial-panel-readout";
  readoutEl.textContent = "Hover over the plot to inspect radial shell values.";
  const metaEl = doc.createElement("div");
  metaEl.className = "radial-panel-meta";
  body.append(canvas, readoutEl, metaEl);

  const resizeHandle = doc.createElement("div");
  resizeHandle.className = "radial-panel-resize";
  resizeHandle.title = "Drag to resize";

  panel.append(header, body, resizeHandle);
  doc.body.appendChild(panel);

  let latestPayload = null;
  let lastAutoBounds = null;
  let hoverPx = null;
  let plotHeight = DEFAULT_PLOT_HEIGHT;
  let collapsed = false;
  let needsPositionApply = false;
  const layoutState = {
    panelLayoutVersion: PANEL_LAYOUT_VERSION,
    panelCustomPos: false,
    panelX: 0,
    panelY: 0,
    panelWidth: 0,
    panelPlotHeight: 0,
    panelCollapsed: false,
  };

  function sizeBounds() {
    const vw = win.innerWidth || 1200;
    const vh = win.innerHeight || 800;
    const minW = Math.max(60, Math.round(vw * 0.10));
    const maxW = Math.max(minW, Math.min(960, vw - 16));
    const minH = Math.max(80, Math.round(vh * 0.10));
    const maxH = Math.max(minH, Math.min(680, vh - 110));
    return { vw, vh, minW, maxW, minH, maxH };
  }

  function syncCompactClass(widthPx) {
    panel.classList.toggle("is-compact", widthPx > 0 && widthPx < 280);
    panel.classList.toggle("is-tiny", widthPx > 0 && widthPx < 190);
  }

  function positionBounds(widthPx) {
    const vw = win.innerWidth || 1200;
    const vh = win.innerHeight || 800;
    const w = widthPx > 0 ? widthPx : (panel.offsetWidth || layoutState.panelWidth || DEFAULT_WIDTH);
    return {
      minLeft: 4,
      maxLeft: Math.max(4, vw - w - 4),
      minTop: 4,
      maxTop: Math.max(4, vh - 40),
    };
  }

  function emitLayout() {
    onLayoutChange?.({ ...layoutState });
  }

  function recordDomPosition(leftPx, topPx, widthPx) {
    const bounds = positionBounds(widthPx);
    const spanX = Math.max(1, bounds.maxLeft - bounds.minLeft);
    const spanY = Math.max(1, bounds.maxTop - bounds.minTop);
    layoutState.panelLayoutVersion = PANEL_LAYOUT_VERSION;
    layoutState.panelCustomPos = true;
    layoutState.panelX = Math.round(clamp((leftPx - bounds.minLeft) / spanX, 0, 1) * 1e6) / 1e6;
    layoutState.panelY = Math.round(clamp((topPx - bounds.minTop) / spanY, 0, 1) * 1e6) / 1e6;
  }

  function applyPositionToDom() {
    if (layoutState.panelCustomPos) {
      if (panel.hidden) {
        needsPositionApply = true;
        return;
      }
      const w = panel.offsetWidth || (layoutState.panelWidth > 0 ? layoutState.panelWidth : DEFAULT_WIDTH);
      const bounds = positionBounds(w);
      const left = Math.round(bounds.minLeft + clamp(layoutState.panelX, 0, 1) * Math.max(0, bounds.maxLeft - bounds.minLeft));
      let top;
      if (layoutState.panelLayoutVersion < 2) {
        // Legacy pre-v2 layout scaled panelY against the full panel height.
        const vh = win.innerHeight || 800;
        const h = panel.offsetHeight || (collapsed ? 36 : plotHeight + 92);
        top = Math.round(4 + clamp(layoutState.panelY, 0, 1) * Math.max(0, vh - Math.max(40, h) - 8));
      } else {
        top = Math.round(bounds.minTop + clamp(layoutState.panelY, 0, 1) * Math.max(0, bounds.maxTop - bounds.minTop));
      }
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.right = "";
      panel.style.bottom = "";
      needsPositionApply = false;
    } else {
      panel.style.right = "24px";
      panel.style.bottom = "24px";
      panel.style.top = "";
      panel.style.left = "";
      needsPositionApply = false;
    }
  }

  function applyLayout(next = {}) {
    if (typeof next.panelLayoutVersion === "number" && Number.isInteger(next.panelLayoutVersion) && next.panelLayoutVersion >= 1) {
      layoutState.panelLayoutVersion = next.panelLayoutVersion >= PANEL_LAYOUT_VERSION ? PANEL_LAYOUT_VERSION : 1;
    } else if (next.panelCustomPos === true) {
      layoutState.panelLayoutVersion = 1;
    } else if (next.panelCustomPos === false) {
      layoutState.panelLayoutVersion = PANEL_LAYOUT_VERSION;
    } else if (typeof next.panelY === "number" && Number.isFinite(next.panelY)) {
      layoutState.panelLayoutVersion = 1;
    }
    if (typeof next.panelCustomPos === "boolean") layoutState.panelCustomPos = next.panelCustomPos;
    if (typeof next.panelX === "number" && Number.isFinite(next.panelX)) layoutState.panelX = clamp(next.panelX, 0, 1);
    if (typeof next.panelY === "number" && Number.isFinite(next.panelY)) layoutState.panelY = clamp(next.panelY, 0, 1);
    if (typeof next.panelWidth === "number" && Number.isFinite(next.panelWidth) && next.panelWidth >= 0) {
      layoutState.panelWidth = Math.round(next.panelWidth);
    }
    if (typeof next.panelPlotHeight === "number" && Number.isFinite(next.panelPlotHeight) && next.panelPlotHeight >= 0) {
      layoutState.panelPlotHeight = Math.round(next.panelPlotHeight);
    }
    if (typeof next.panelCollapsed === "boolean") layoutState.panelCollapsed = next.panelCollapsed;

    collapsed = layoutState.panelCollapsed;
    body.hidden = collapsed;
    resizeHandle.hidden = collapsed;
    collapseBtn.textContent = collapsed ? "+" : "−";

    const { minW, maxW, minH, maxH } = sizeBounds();
    const targetW = layoutState.panelWidth > 0 ? Math.round(clamp(layoutState.panelWidth, minW, maxW)) : DEFAULT_WIDTH;
    plotHeight = layoutState.panelPlotHeight > 0 ? Math.round(clamp(layoutState.panelPlotHeight, minH, maxH)) : DEFAULT_PLOT_HEIGHT;
    panel.style.width = `${targetW}px`;
    syncCompactClass(targetW);
    canvas.style.height = `${plotHeight}px`;
    applyPositionToDom();
    if (!panel.hidden && !collapsed) render();
  }

  function render() {
    if (panel.hidden || collapsed || !latestPayload) return;
    const bodyPad = panel.classList.contains("is-compact") ? 8 : 16;
    const panelW = panel.clientWidth || parseFloat(panel.style.width) || layoutState.panelWidth || DEFAULT_WIDTH;
    const width = Math.max(48, Math.round(panelW - bodyPad));
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const hoverInfo = paintRadialCanvas(canvas, {
      ...latestPayload,
      width,
      height: plotHeight,
      dpr,
      hoverPx,
      onAutoBounds: b => { lastAutoBounds = b; },
    });
    canvas.style.width = `${width}px`;
    canvas.style.height = `${plotHeight}px`;

    if (hoverInfo && hoverInfo.readings.length > 0) {
      const normalized = latestPayload.normalize === "max-abs";
      const parts = hoverInfo.readings.map(r => {
        const u = r.unit ? ` ${r.unit}` : "";
        const rTag = Math.abs(r.rOverRo - hoverInfo.rOverRo) > 5e-4 ? ` @r=${r.rOverRo.toFixed(3)}` : "";
        return normalized
          ? `${r.name}${rTag}: ${formatSci(r.value, 4)}${u} (norm ${formatSci(r.normalizedValue, 3)})`
          : `${r.name}${rTag}: ${formatSci(r.value, 4)}${u}`;
      });
      readoutEl.textContent = `r/r_o = ${hoverInfo.rOverRo.toFixed(4)}  ·  ${parts.join("  |  ")}`;
    } else if (latestPayload.entries?.length > 0) {
      readoutEl.textContent = "Hover over the plot to inspect radial shell values.";
    } else {
      readoutEl.textContent = "";
    }
  }

  function updateMetadata(payload) {
    const entries = payload?.entries || [];
    if (!entries.length) {
      badgeEl.textContent = payload?.loadingMessage ? "computing…" : "";
      metaEl.textContent = "";
      return;
    }
    badgeEl.textContent = formatRadialBadge(entries, payload);
    metaEl.textContent = formatRadialSummary(payload);
  }

  canvas.addEventListener("pointermove", event => {
    const rect = canvas.getBoundingClientRect();
    hoverPx = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    render();
  });
  canvas.addEventListener("pointerleave", () => {
    hoverPx = null;
    render();
  });

  // Drag panel by header
  let drag = null;
  header.addEventListener("pointerdown", event => {
    if (event.target.closest("button") || event.button !== 0) return;
    event.preventDefault();
    const rect = panel.getBoundingClientRect();
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.bottom = "";
    panel.style.right = "";
    drag = { id: event.pointerId, x0: event.clientX, y0: event.clientY, left: rect.left, top: rect.top };
    header.setPointerCapture?.(event.pointerId);
  });
  header.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.id) return;
    const bounds = positionBounds(panel.offsetWidth);
    const left = clamp(drag.left + (event.clientX - drag.x0), bounds.minLeft, bounds.maxLeft);
    const top = clamp(drag.top + (event.clientY - drag.y0), bounds.minTop, bounds.maxTop);
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    recordDomPosition(left, top, panel.offsetWidth);
    emitLayout();
  });
  const endDrag = event => {
    if (drag && event.pointerId === drag.id) {
      header.releasePointerCapture?.(drag.id);
      drag = null;
      emitLayout();
    }
  };
  header.addEventListener("pointerup", endDrag);
  header.addEventListener("pointercancel", endDrag);

  // Resize panel by bottom-right corner
  let resize = null;
  resizeHandle.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = panel.getBoundingClientRect();
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.bottom = "";
    panel.style.right = "";
    resize = { id: event.pointerId, x0: event.clientX, y0: event.clientY, w0: rect.width, h0: plotHeight, left: rect.left, top: rect.top };
    resizeHandle.setPointerCapture?.(event.pointerId);
  });
  resizeHandle.addEventListener("pointermove", event => {
    if (!resize || event.pointerId !== resize.id) return;
    const { minW, maxW, minH, maxH } = sizeBounds();
    const nextW = Math.round(clamp(resize.w0 + (event.clientX - resize.x0), minW, maxW));
    plotHeight = Math.round(clamp(resize.h0 + (event.clientY - resize.y0), minH, maxH));
    panel.style.width = `${nextW}px`;
    syncCompactClass(nextW);
    canvas.style.height = `${plotHeight}px`;
    layoutState.panelWidth = nextW;
    layoutState.panelPlotHeight = plotHeight;
    render();
    recordDomPosition(resize.left, resize.top, nextW);
    emitLayout();
  });
  const endResize = event => {
    if (resize && event.pointerId === resize.id) {
      recordDomPosition(resize.left, resize.top, layoutState.panelWidth || panel.offsetWidth);
      resizeHandle.releasePointerCapture?.(resize.id);
      resize = null;
      emitLayout();
    }
  };
  resizeHandle.addEventListener("pointerup", endResize);
  resizeHandle.addEventListener("pointercancel", endResize);

  const handleWindowResize = () => {
    if (!panel.hidden && layoutState.panelCustomPos) applyPositionToDom();
  };
  win.addEventListener?.("resize", handleWindowResize);

  csvBtn.addEventListener("click", () => {
    if (!latestPayload?.entries?.length) return;
    const csv = radialProfilesToCsv(latestPayload.entries);
    if (!csv) return;
    const safe = String(latestPayload.entries[0]?.label || "radial").replace(/[^a-z0-9._-]+/gi, "_");
    triggerDownload(new Blob([csv], { type: "text/csv;charset=utf-8" }), `deepscope_radial_${safe}.csv`);
  });

  pngBtn.addEventListener("click", () => {
    if (!latestPayload?.entries?.length) return;
    const exportCanvas = doc.createElement("canvas");
    paintRadialCanvas(exportCanvas, {
      ...latestPayload,
      width: 1100,
      height: 680,
      dpr: 2,
      hoverPx: null,
    });
    exportCanvas.toBlob(blob => {
      if (!blob) return;
      const safe = String(latestPayload.entries[0]?.label || "radial").replace(/[^a-z0-9._-]+/gi, "_");
      triggerDownload(blob, `deepscope_radial_${safe}.png`);
    }, "image/png");
  });

  collapseBtn.addEventListener("click", () => {
    const parsedLeft = parseFloat(panel.style.left);
    const parsedTop = parseFloat(panel.style.top);
    const rect = panel.getBoundingClientRect();
    const curLeft = Number.isFinite(parsedLeft) ? parsedLeft : rect.left;
    const curTop = Number.isFinite(parsedTop) ? parsedTop : rect.top;
    collapsed = !collapsed;
    layoutState.panelCollapsed = collapsed;
    body.hidden = collapsed;
    resizeHandle.hidden = collapsed;
    collapseBtn.textContent = collapsed ? "+" : "−";
    if (!collapsed) render();
    if (layoutState.panelCustomPos) {
      recordDomPosition(curLeft, curTop, panel.offsetWidth);
    }
    emitLayout();
  });

  closeBtn.addEventListener("click", () => {
    panel.hidden = true;
    onClose?.();
  });

  return {
    setVisible(visible) {
      panel.hidden = !visible;
      if (visible && needsPositionApply) applyPositionToDom();
      if (visible && !collapsed) render();
    },
    getLayout() {
      return { ...layoutState };
    },
    setLayout(next) {
      applyLayout(next);
    },
    update(payload) {
      latestPayload = payload;
      updateMetadata(payload);
      if (!panel.hidden && needsPositionApply) applyPositionToDom();
      if (!panel.hidden && !collapsed) render();
    },
    clear() {
      latestPayload = null;
      lastAutoBounds = null;
      hoverPx = null;
      badgeEl.textContent = "";
      readoutEl.textContent = "";
      metaEl.textContent = "";
    },
    getLastAutoBounds() {
      return lastAutoBounds ? { ...lastAutoBounds } : null;
    },
    dispose() {
      win.removeEventListener?.("resize", handleWindowResize);
      panel.remove();
    },
  };
}

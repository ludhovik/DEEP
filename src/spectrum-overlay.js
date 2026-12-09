import { isLowesApplicable, spectrumToCsv } from "./spherical-spectrum.js";

export { isLowesApplicable };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const PANEL_LAYOUT_VERSION = 2;

export function createSpectrumState() {
  return {
    show: false,
    field: "Br",
    compareField: "",
    scope: "surface",        // "surface" | "volume"
    radiusRo: 1.0,
    rMinRo: 0.0,
    rMaxRo: 1.0,
    plotMode: "degree",      // "degree" | "order" | "both" | "symmetry" | "depth-degree" | "depth-order"
    normalization: "power",  // "power" | "rms" | "fraction" | "lowes"
    scale: "log-log",        // "log-log" | "semilog-y" | "linear"
    excludeZero: false,
    maxDegree: 0,            // 0 = auto
    panelLayoutVersion: PANEL_LAYOUT_VERSION,
    panelCustomPos: false,
    panelX: 0,
    panelY: 0,
    panelWidth: 0,
    panelPlotHeight: 0,
    panelCollapsed: false,
  };
}

// Perceptually uniform inferno-like stops for 2-D depth-spectrum heatmaps.
const HEATMAP_STOPS = [
  [0.00, [10, 8, 28]],
  [0.20, [74, 16, 108]],
  [0.42, [148, 38, 103]],
  [0.64, [215, 76, 60]],
  [0.82, [249, 152, 24]],
  [1.00, [252, 250, 164]],
];

function sampleHeatmapRgb(t) {
  const u = clamp(t, 0, 1);
  for (let i = 1; i < HEATMAP_STOPS.length; i++) {
    const [t1, c1] = HEATMAP_STOPS[i];
    if (u <= t1 || i === HEATMAP_STOPS.length - 1) {
      const [t0, c0] = HEATMAP_STOPS[i - 1];
      const f = t1 > t0 ? (u - t0) / (t1 - t0) : 0;
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return HEATMAP_STOPS[HEATMAP_STOPS.length - 1][1];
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

function formatSquaredUnit(unitText) {
  const u = unitText ? String(unitText).trim() : "";
  if (!u) return "";
  return /[\/\s]/.test(u) ? `(${u})²` : `${u}²`;
}

export function spectrumYAxisLabel(
  normalization, plotMode, unitText = "", energyKind = null,
  unitText2 = null, energyKind2 = null, incompleteFraction = false,
) {
  const u1 = unitText ? String(unitText).trim() : "";
  const hasSecond = unitText2 !== null && unitText2 !== undefined;
  const u2 = hasSecond ? String(unitText2).trim() : u1;
  const mixedUnits = hasSecond && u1 !== u2;
  const sq1 = formatSquaredUnit(u1);
  const sq2 = formatSquaredUnit(u2);
  const unitTag = mixedUnits
    ? `${u1 || "dimless"} vs ${u2 || "dimless"}`
    : u1;
  const sqTag = mixedUnits
    ? `${sq1 || "dimless"} vs ${sq2 || "dimless"}`
    : sq1;
  const isVec1 = Boolean(energyKind);
  const isVec2 = hasSecond ? Boolean(energyKind2) : isVec1;
  const mixedVecKind = hasSecond && (isVec1 !== isVec2 || (isVec1 && isVec2 && energyKind !== energyKind2));

  if (normalization === "fraction") {
    if (incompleteFraction) {
      return isVec1 || isVec2 ? "Fraction of sampled ½⟨|v|²⟩ est." : "Fraction of sampled ⟨f²⟩ est.";
    }
    return isVec1 || isVec2 ? "Fraction of total ½⟨|v|²⟩" : "Fraction of total power";
  }
  if (normalization === "lowes" && (plotMode === "degree" || plotMode === "symmetry")) {
    const lowesBase = isVec1 ? "Mauersberger–Lowes R(ℓ) (potential from B_r)" : "Mauersberger–Lowes R(ℓ)";
    return sqTag ? `${lowesBase} [${sqTag}]` : lowesBase;
  }
  if (normalization === "rms") {
    if (isVec1 || isVec2) return unitTag ? `RMS amplitude √⟨|v|²⟩ [${unitTag}]` : "RMS amplitude √⟨|v|²⟩";
    return unitTag ? `RMS amplitude √P [${unitTag}]` : "RMS amplitude √P";
  }
  if (mixedVecKind) {
    return sqTag ? `Raw ½⟨|v|²⟩ / P [${sqTag}]` : "Raw ½⟨|v|²⟩ (native units)";
  }
  if (energyKind === "KE") return sqTag ? `Raw ½⟨|u|²⟩ [${sqTag}]` : "Raw ½⟨|u|²⟩ (native units)";
  if (energyKind === "ME") return sqTag ? `Raw ½⟨|B|²⟩ [${sqTag}]` : "Raw ½⟨|B|²⟩ (native units)";
  if (energyKind) return sqTag ? `Raw ½⟨|v|²⟩ [${sqTag}]` : "Raw ½⟨|v|²⟩ (native units)";
  return sqTag ? `Mean-square power P [${sqTag}]` : "Mean-square power P";
}

// Pure series builder: applies normalization, Mauersberger-Lowes conversion
// (strictly potential-field R(l) from radial B_r, never 2*E on KE or toroidal B),
// vector RMS/raw half-mean-square conventions, and full-field spatialMeanSq for "fraction"
// (which uses the exact full-order harmonic-fit energy when !ordersTruncated, or the full-field
// sampled estimate when incomplete — never silently renormalizing to truncated modes or clipping).
export function buildSpectrumSeries(result, {
  axis = "degree",
  component = "total", // "total" | "sym" | "asym" | "pol" | "tor" | "pol-tor-total"
  normalization = "power",
  fractionBasis = "total", // "total" (spatialMeanSq) | "fitted" (fittedMeanSq / spectralSumM)
  excludeZero = false,
  logX = false,
} = {}) {
  if (!result) return [];
  const isDegree = axis === "degree";
  const start = excludeZero || logX ? 1 : 0;

  if (normalization === "lowes") {
    if (!isDegree) return [];
    if (result.vector) {
      if (result.energyKind !== "ME") return [];
      const lowesArr = component === "sym"
        ? result.RlLowesSym
        : component === "asym"
          ? result.RlLowesAsym
          : component === "total"
            ? result.RlLowes
            : null;
      if (!lowesArr) return [];
      const points = [];
      for (let k = start; k < lowesArr.length; k++) {
        points.push({ x: k, y: Math.max(0, lowesArr[k]) });
      }
      return points;
    }
  }

  let end;
  let readRaw;

  if (isDegree) {
    const rawArr = component === "pol"
      ? result.PlPol
      : component === "tor"
        ? result.PlTor
        : component === "sym"
          ? result.PlSym
          : component === "asym"
            ? result.PlAsym
            : result.Pl;
    if (!rawArr) return [];
    end = rawArr.length;
    readRaw = k => rawArr[k];
  } else if (component === "pol" || component === "tor" || component === "pol-tor-total") {
    if (!result.PmPol || !result.PmTor) return [];
    const shtLimit = Number.isInteger(result.shtMmax) ? result.shtMmax : result.lmax;
    end = Math.min(result.Pm.length, shtLimit + 1);
    readRaw = component === "pol"
      ? k => result.PmPol[k]
      : component === "tor"
        ? k => result.PmTor[k]
        : k => result.PmPol[k] + result.PmTor[k];
  } else if (component === "sym" || component === "asym") {
    const rawArr = component === "sym" ? result.PmSym : result.PmAsym;
    if (!rawArr || !result.PmSym || !result.PmAsym) return [];
    const shtLimit = Number.isInteger(result.shtMmax) ? result.shtMmax : result.lmax;
    end = Math.min(result.Pm.length, shtLimit + 1);
    readRaw = k => rawArr[k];
  } else {
    if (!result.Pm) return [];
    end = result.Pm.length;
    readRaw = k => result.Pm[k];
  }

  let denom = 1;
  if (normalization === "fraction") {
    if (fractionBasis === "fitted") {
      if (Number.isFinite(result.fittedMeanSq) && result.fittedMeanSq > 0) {
        denom = result.fittedMeanSq;
      } else if (Number.isFinite(result.spectralSumM) && result.spectralSumM > 0) {
        denom = result.spectralSumM;
      } else if (Number.isFinite(result.spectralSumL) && result.spectralSumL > 0) {
        denom = result.spectralSumL;
      }
    } else if (Number.isFinite(result.spatialMeanSq) && result.spatialMeanSq > 0) {
      denom = result.spatialMeanSq;
    } else if (Number.isFinite(result.spectralSumM) && result.spectralSumM > 0) {
      denom = result.spectralSumM;
    } else if (Number.isFinite(result.spectralSumL) && result.spectralSumL > 0) {
      denom = result.spectralSumL;
    }
  }

  const points = [];
  for (let k = start; k < end; k++) {
    let y = Math.max(0, readRaw(k));
    if (normalization === "lowes" && isDegree) {
      y = y * ((2 * k + 1) / (k + 1));
    } else if (normalization === "rms") {
      y = Math.sqrt(result.vector ? 2 * y : y);
    } else if (normalization === "fraction") {
      y /= denom;
    }
    points.push({ x: k, y });
  }
  return points;
}

function niceLinearTicks(min, max, count = 5) {
  if (!(max > min)) return [min];
  const rawStep = (max - min) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const mult = norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10;
  const step = mult * mag;
  const start = Math.ceil(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  }
  return ticks;
}

function niceLogTicks(minExp, maxExp) {
  const lo = Math.floor(minExp);
  const hi = Math.ceil(maxExp);
  const span = hi - lo;
  const step = span <= 7 ? 1 : span <= 14 ? 2 : Math.ceil(span / 6);
  const ticks = [];
  for (let e = lo; e <= hi; e += step) ticks.push(e);
  return ticks;
}

export function paintSpectrumCanvas(canvas, payload) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const dpr = payload.dpr || 1;
  const width = payload.width || 540;
  const height = payload.height || 340;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Clean light-paper plot background so PNG exports drop directly into papers/slides.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  const {
    primary, secondary, label1, label2, unit1, unit2, scopeLabel1, scopeLabel2,
    lowesValid1, lowesValid2,
    plotMode, normalization, scale, excludeZero, hoverPx, loadingMessage, errorMessage,
  } = payload;

  if (errorMessage) {
    ctx.fillStyle = "#b42318";
    ctx.font = "13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(errorMessage, width / 2, height / 2, width - 32);
    return null;
  }

  if (loadingMessage || !primary) {
    ctx.fillStyle = "#475467";
    ctx.font = "13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(loadingMessage || "Select a field to compute its spherical spectrum…", width / 2, height / 2, width - 32);
    return null;
  }

  if (normalization === "lowes") {
    if (plotMode !== "degree" && plotMode !== "symmetry") {
      ctx.fillStyle = "#475467";
      ctx.font = "12.5px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        "Mauersberger–Lowes R(ℓ) is a surface degree-ℓ potential-field diagnostic from B_r. Switch Plot to Degree or Symmetry.",
        width / 2, height / 2, width - 32
      );
      return null;
    }
    const invalid1 = lowesValid1 === false || (lowesValid1 === undefined && primary.scope !== "surface");
    const invalid2 = Boolean(secondary) && (lowesValid2 === false || (lowesValid2 === undefined && secondary.scope !== "surface"));
    if (invalid1 || invalid2) {
      ctx.fillStyle = "#475467";
      ctx.font = "12.5px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        "Mauersberger–Lowes R(ℓ) applies only to surface radial B_r or surface ½|B|² (potential from B_r), not KE or volume averages.",
        width / 2, height / 2, width - 32
      );
      return null;
    }
  }

  if (plotMode === "depth-degree" || plotMode === "depth-order") {
    return paintDepthHeatmap(ctx, width, height, payload);
  }

  return paint1DCurves(ctx, width, height, payload);
}

function paint1DCurves(ctx, width, height, payload) {
  const {
    primary, secondary, label1, label2, unit1, unit2, scopeLabel1, scopeLabel2,
    plotMode, normalization, scale, excludeZero, hoverPx,
  } = payload;

  if ((plotMode === "pol-tor" || plotMode === "pol-tor-m") && !primary.vector) {
    ctx.fillStyle = "#475467";
    ctx.font = "12.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      "Poloidal / toroidal split requires a vector energy field (KE or ME).",
      width / 2, height / 2, width - 32
    );
    return null;
  }

  const logX = scale === "log-log";
  const logY = scale !== "linear";
  const sym1 = primary.vector ? "E" : "P";
  const sym2 = secondary?.vector ? "E" : "P";

  const u1 = unit1 ? String(unit1).trim() : "";
  const u2 = unit2 ? String(unit2).trim() : "";
  const mixedUnits = Boolean(secondary) && normalization !== "fraction" && u1 !== u2;
  const formatUnitSuffix = (u) => {
    if (!mixedUnits) return "";
    if (!u) return " [dimless]";
    return normalization === "rms" ? ` [${u}]` : ` [${formatSquaredUnit(u)}]`;
  };
  const disp1 = `${label1}${formatUnitSuffix(u1)}`;
  const disp2 = `${label2}${formatUnitSuffix(u2)}`;

  const degreeMeta = spec => (spec?.incompleteDegrees && Number.isInteger(spec.completeLmax)
    ? { incompleteAbove: spec.completeLmax, incompleteMmax: spec.shtMmax ?? spec.completeLmax }
    : {});

  const curves = [];
  if (plotMode === "degree") {
    curves.push({
      name: disp1,
      color: "#1d4ed8",
      dash: [],
      ...degreeMeta(primary),
      points: buildSpectrumSeries(primary, { axis: "degree", normalization, excludeZero, logX }),
    });
    if (secondary) {
      curves.push({
        name: disp2,
        color: "#dc2626",
        dash: [],
        ...degreeMeta(secondary),
        points: buildSpectrumSeries(secondary, { axis: "degree", normalization, excludeZero, logX }),
      });
    }
  } else if (plotMode === "order") {
    curves.push({
      name: disp1,
      color: "#1d4ed8",
      dash: [],
      points: buildSpectrumSeries(primary, { axis: "order", normalization, excludeZero, logX }),
    });
    if (secondary) {
      curves.push({
        name: disp2,
        color: "#dc2626",
        dash: [],
        points: buildSpectrumSeries(secondary, { axis: "order", normalization, excludeZero, logX }),
      });
    }
  } else if (plotMode === "both") {
    curves.push({
      name: `${disp1} ${sym1}(ℓ)`,
      color: "#1d4ed8",
      dash: [],
      ...degreeMeta(primary),
      points: buildSpectrumSeries(primary, { axis: "degree", normalization, excludeZero, logX }),
    });
    curves.push({
      name: `${disp1} ${sym1}(m)`,
      color: "#0d9488",
      dash: [5, 3],
      points: buildSpectrumSeries(primary, { axis: "order", normalization, excludeZero, logX }),
    });
    if (secondary) {
      curves.push({
        name: `${disp2} ${sym2}(ℓ)`,
        color: "#dc2626",
        dash: [],
        ...degreeMeta(secondary),
        points: buildSpectrumSeries(secondary, { axis: "degree", normalization, excludeZero, logX }),
      });
      curves.push({
        name: `${disp2} ${sym2}(m)`,
        color: "#d97706",
        dash: [5, 3],
        points: buildSpectrumSeries(secondary, { axis: "order", normalization, excludeZero, logX }),
      });
    }
  } else if (plotMode === "pol-tor" || plotMode === "pol-tor-m") {
    const axis = plotMode === "pol-tor-m" ? "order" : "degree";
    const totalComponent = axis === "order" ? "pol-tor-total" : "total";
    const bandSuffix = axis === "order" ? ` (ℓ≤${primary.lmax})` : "";
    const meta1 = axis === "degree" ? degreeMeta(primary) : {};
    curves.push({
      name: `${disp1} total${bandSuffix}`,
      color: "#111827",
      dash: [],
      ...meta1,
      points: buildSpectrumSeries(primary, { axis, component: totalComponent, normalization, excludeZero, logX }),
    });
    curves.push({
      name: `Poloidal${bandSuffix}`,
      color: "#1d4ed8",
      dash: [],
      ...meta1,
      points: buildSpectrumSeries(primary, { axis, component: "pol", normalization, excludeZero, logX }),
    });
    curves.push({
      name: `Toroidal${bandSuffix}`,
      color: "#dc2626",
      dash: [5, 3],
      ...meta1,
      points: buildSpectrumSeries(primary, { axis, component: "tor", normalization, excludeZero, logX }),
    });
    if (secondary) {
      const secBand = axis === "order" && secondary.vector ? ` (ℓ≤${secondary.lmax})` : "";
      curves.push({
        name: `${disp2} total${secBand}`,
        color: "#059669",
        dash: [2, 2],
        ...(axis === "degree" ? degreeMeta(secondary) : {}),
        points: buildSpectrumSeries(secondary, {
          axis,
          component: axis === "order" && secondary.vector ? "pol-tor-total" : "total",
          normalization,
          excludeZero,
          logX,
        }),
      });
    }
  } else if (plotMode === "symmetry") {
    const symName = primary.vector
      ? (primary.energyKind === "ME" ? "Quadrupole-family parity (B_r sym)" : "ES parity (u_r sym)")
      : "Sym parity (ℓ+m even)";
    const asymName = primary.vector
      ? (primary.energyKind === "ME" ? "Dipole-family parity (B_r asym)" : "EA parity (u_r asym)")
      : "Antisym parity (ℓ+m odd)";
    const meta1 = degreeMeta(primary);
    curves.push({
      name: `${disp1} total`,
      color: "#111827",
      dash: [],
      ...meta1,
      points: buildSpectrumSeries(primary, { axis: "degree", component: "total", normalization, excludeZero, logX }),
    });
    curves.push({
      name: symName,
      color: "#1d4ed8",
      dash: [],
      ...meta1,
      points: buildSpectrumSeries(primary, { axis: "degree", component: "sym", normalization, excludeZero, logX }),
    });
    curves.push({
      name: asymName,
      color: "#dc2626",
      dash: [5, 3],
      ...meta1,
      points: buildSpectrumSeries(primary, { axis: "degree", component: "asym", normalization, excludeZero, logX }),
    });
    if (secondary) {
      curves.push({
        name: `${disp2} total`,
        color: "#059669",
        dash: [2, 2],
        ...degreeMeta(secondary),
        points: buildSpectrumSeries(secondary, { axis: "degree", component: "total", normalization, excludeZero, logX }),
      });
    }
  }

  let xMin = Infinity, xMax = -Infinity;
  let yMax = 0, yMinPos = Infinity;
  for (const curve of curves) {
    for (const pt of curve.points) {
      if (pt.x < xMin) xMin = pt.x;
      if (pt.x > xMax) xMax = pt.x;
      if (pt.y > yMax) yMax = pt.y;
      if (pt.y > 0 && pt.y < yMinPos) yMinPos = pt.y;
    }
  }
  if (!Number.isFinite(xMin) || xMax <= xMin) { xMin = logX ? 1 : 0; xMax = Math.max(2, xMin + 1); }

  const compactX = width < 300;
  const compactY = height < 200;
  const compact = compactX || compactY;
  const pad = compact
    ? {
      left: compactX ? Math.max(28, Math.min(46, Math.round(width * 0.28))) : 66,
      right: compactX ? 6 : 14,
      top: compactY ? 18 : 26,
      bottom: compactY ? 20 : (compactX ? 28 : 44),
    }
    : { left: 66, right: 18, top: 34, bottom: 44 };
  const plotW = Math.max(compact ? 24 : 80, width - pad.left - pad.right);
  const plotH = Math.max(compact ? 24 : 80, height - pad.top - pad.bottom);

  const xLo = logX ? Math.log10(Math.max(1, xMin)) : xMin;
  const xHi = logX ? Math.log10(Math.max(xMin + 1, xMax)) : xMax;
  let yLo, yHi;
  if (logY) {
    if (yMax <= 0) {
      yHi = 0; yLo = -6;
    } else {
      const topExp = Math.ceil(Math.log10(yMax * 1.15));
      const floorCandidate = Number.isFinite(yMinPos) ? Math.floor(Math.log10(yMinPos)) : topExp - 6;
      yHi = topExp;
      yLo = Math.max(floorCandidate, topExp - 10);
      if (yHi - yLo < 2) yLo = yHi - 2;
    }
  } else {
    yLo = 0;
    yHi = yMax > 0 ? yMax * 1.08 : 1;
  }

  const mapX = x => pad.left + ((logX ? Math.log10(Math.max(1, x)) : x) - xLo) / Math.max(1e-12, xHi - xLo) * plotW;
  const mapY = y => {
    if (logY) {
      if (!(y > 0)) return pad.top + plotH + 20;
      const ly = Math.log10(y);
      return pad.top + (1 - (ly - yLo) / Math.max(1e-12, yHi - yLo)) * plotH;
    }
    return pad.top + (1 - (y - yLo) / Math.max(1e-12, yHi - yLo)) * plotH;
  };

  // Title
  ctx.fillStyle = "#0f172a";
  ctx.font = compact ? "600 10px system-ui, sans-serif" : "600 12.5px system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const headerText = secondary
    ? (scopeLabel2 && scopeLabel2 !== scopeLabel1
      ? `${label1} (${scopeLabel1}) vs ${label2} (${scopeLabel2})`
      : `${label1} vs ${label2} · ${scopeLabel1}`)
    : `${label1} · ${scopeLabel1}`;
  ctx.fillText(headerText, pad.left, compactY ? 4 : 10, plotW);

  // Gridlines & ticks
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1;
  ctx.font = compact ? "8.5px system-ui, sans-serif" : "11px system-ui, sans-serif";
  ctx.fillStyle = "#334155";
  const showXTitle = width >= 170 && height >= 120;
  const showYTitle = width >= 180 && height >= 120;
  const yTickMaxW = Math.max(18, pad.left - (showYTitle ? 20 : 6));

  // X ticks
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  let lastXLabelRight = -Infinity;
  if (logX) {
    const minE = Math.floor(xLo);
    const maxE = Math.ceil(xHi);
    for (let e = minE; e <= maxE; e++) {
      for (const mult of [1, 2, 3, 5]) {
        const val = mult * (10 ** e);
        if (val < xMin || val > xMax) continue;
        const px = mapX(val);
        ctx.strokeStyle = mult === 1 ? "#cbd5e1" : "#f1f5f9";
        ctx.beginPath(); ctx.moveTo(px, pad.top); ctx.lineTo(px, pad.top + plotH); ctx.stroke();
        if (mult === 1 || (!compact && maxE - minE <= 1 && (mult === 2 || mult === 5))) {
          const label = String(val);
          if (compact) {
            const halfW = ctx.measureText(label).width / 2;
            if (px - halfW < lastXLabelRight + 4) continue;
            lastXLabelRight = px + halfW;
          }
          ctx.fillText(label, px, pad.top + plotH + (compact ? 3 : 6));
        }
      }
    }
  } else {
    for (const tick of niceLinearTicks(xLo, xHi, compact ? 3 : 6)) {
      if (tick < xLo - 1e-9 || tick > xHi + 1e-9) continue;
      const px = mapX(tick);
      ctx.strokeStyle = "#e2e8f0";
      ctx.beginPath(); ctx.moveTo(px, pad.top); ctx.lineTo(px, pad.top + plotH); ctx.stroke();
      const label = String(Math.round(tick));
      if (compact) {
        const halfW = ctx.measureText(label).width / 2;
        if (px - halfW < lastXLabelRight + 4) continue;
        lastXLabelRight = px + halfW;
      }
      ctx.fillText(label, px, pad.top + plotH + (compact ? 3 : 6));
    }
  }

  // Y ticks
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  let lastYLabel = Infinity;
  if (logY) {
    for (const e of niceLogTicks(yLo, yHi)) {
      if (e < yLo - 1e-9 || e > yHi + 1e-9) continue;
      const py = pad.top + (1 - (e - yLo) / Math.max(1e-12, yHi - yLo)) * plotH;
      ctx.strokeStyle = "#e2e8f0";
      ctx.beginPath(); ctx.moveTo(pad.left, py); ctx.lineTo(pad.left + plotW, py); ctx.stroke();
      if (compact && Math.abs(py - lastYLabel) < 11) continue;
      lastYLabel = py;
      ctx.fillText(formatPowerTick(e), pad.left - (compact ? 4 : 7), py, yTickMaxW);
    }
  } else {
    for (const tick of niceLinearTicks(yLo, yHi, compact ? 3 : 5)) {
      if (tick < yLo - 1e-9 || tick > yHi + 1e-9) continue;
      const py = mapY(tick);
      ctx.strokeStyle = "#e2e8f0";
      ctx.beginPath(); ctx.moveTo(pad.left, py); ctx.lineTo(pad.left + plotW, py); ctx.stroke();
      if (compact && Math.abs(py - lastYLabel) < 11) continue;
      lastYLabel = py;
      ctx.fillText(formatSci(tick, 2), pad.left - (compact ? 4 : 7), py, yTickMaxW);
    }
  }

  // Plot frame
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 1.2;
  ctx.strokeRect(pad.left, pad.top, plotW, plotH);

  // Axis labels
  if (showXTitle) {
    ctx.fillStyle = "#1e293b";
    ctx.font = compact ? "500 10px system-ui, sans-serif" : "500 11.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const xLabel = plotMode === "order" || plotMode === "pol-tor-m"
      ? "Azimuthal order m"
      : plotMode === "both"
        ? "Harmonic index (ℓ or m)"
        : "Spherical harmonic degree ℓ";
    ctx.fillText(xLabel, pad.left + plotW / 2, height - (compact ? 3 : 6), plotW + 24);
  }

  if (showYTitle) {
    ctx.save();
    ctx.translate(compact ? 10 : 15, pad.top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = "#1e293b";
    ctx.font = compact ? "500 10px system-ui, sans-serif" : "500 11.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const yLabel = spectrumYAxisLabel(
      normalization,
      plotMode,
      unit1,
      primary.vector ? primary.energyKind : null,
      secondary ? (unit2 || "") : null,
      secondary?.vector ? secondary.energyKind : null,
      Boolean(primary.ordersTruncated || secondary?.ordersTruncated),
    );
    ctx.fillText(yLabel, 0, 0, plotH + 20);
    ctx.restore();
  }

  // Clip & draw curves
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad.left, pad.top, plotW, plotH);
  ctx.clip();

  // If nonuniform longitude fitting truncated m below lmax, mark the incomplete degree region l > completeLmax.
  const incompleteCutoffs = [];
  for (const curve of curves) {
    if (Number.isInteger(curve.incompleteAbove) && curve.incompleteAbove >= xMin && curve.incompleteAbove < xMax) {
      if (!incompleteCutoffs.some(c => c.completeLmax === curve.incompleteAbove && c.mmax === curve.incompleteMmax)) {
        incompleteCutoffs.push({ completeLmax: curve.incompleteAbove, mmax: curve.incompleteMmax });
      }
    }
  }
  for (const cut of incompleteCutoffs) {
    const xCut = mapX(cut.completeLmax + 0.5);
    if (xCut > pad.left && xCut < pad.left + plotW) {
      ctx.fillStyle = "rgba(245, 158, 11, 0.08)";
      ctx.fillRect(xCut, pad.top, pad.left + plotW - xCut, plotH);
      ctx.strokeStyle = "#d97706";
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(xCut, pad.top);
      ctx.lineTo(xCut, pad.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#b45309";
      ctx.font = "10px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`ℓ>${cut.completeLmax} incomplete (m≤${cut.mmax})`, xCut + 4, pad.top + 4, Math.max(20, pad.left + plotW - xCut - 8));
    }
  }

  const floorY = logY ? 10 ** (yLo - 1) : -Infinity;
  for (const curve of curves) {
    ctx.strokeStyle = curve.color;
    ctx.lineWidth = compact ? 1.5 : 1.9;
    ctx.setLineDash(curve.dash);
    ctx.beginPath();
    let started = false;
    for (const pt of curve.points) {
      if (logY && !(pt.y > floorY)) {
        started = false;
        continue;
      }
      const px = mapX(pt.x);
      const py = mapY(pt.y);
      if (!started) { ctx.moveTo(px, py); started = true; }
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Small dots when curve has <= 48 points (e.g. lmax=13 CMB maps)
    if (curve.points.length <= 48 && !compact) {
      ctx.setLineDash([]);
      ctx.fillStyle = curve.color;
      for (const pt of curve.points) {
        if (logY && !(pt.y > floorY)) continue;
        ctx.beginPath();
        ctx.arc(mapX(pt.x), mapY(pt.y), 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.setLineDash([]);
  ctx.restore();

  // Legend (top-right inside plot when space permits)
  if (curves.length > 1 && plotW >= 120 && plotH >= 75) {
    ctx.font = compact ? "9.5px system-ui, sans-serif" : "11px system-ui, sans-serif";
    const lineH = compact ? 13 : 16;
    const maxW = Math.max(...curves.map(c => ctx.measureText(c.name).width));
    const boxW = Math.min(plotW - 12, maxW + 34);
    const boxH = curves.length * lineH + 10;
    const lx = pad.left + plotW - boxW - 6;
    const ly = pad.top + 6;
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, boxW, boxH);
    ctx.strokeRect(lx, ly, boxW, boxH);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    curves.forEach((curve, i) => {
      const cy = ly + 5 + i * lineH + lineH / 2;
      ctx.strokeStyle = curve.color;
      ctx.lineWidth = 2;
      ctx.setLineDash(curve.dash);
      ctx.beginPath(); ctx.moveTo(lx + 7, cy); ctx.lineTo(lx + 23, cy); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#0f172a";
      ctx.fillText(curve.name, lx + 28, cy, Math.max(10, boxW - 34));
    });
  }

  // Interactive hover crosshair & readout
  let hoverInfo = null;
  if (hoverPx && hoverPx.x >= pad.left && hoverPx.x <= pad.left + plotW
    && hoverPx.y >= pad.top && hoverPx.y <= pad.top + plotH) {
    const frac = (hoverPx.x - pad.left) / plotW;
    const xRaw = logX ? 10 ** (xLo + frac * (xHi - xLo)) : xLo + frac * (xHi - xLo);
    const k = clamp(Math.round(xRaw), Math.round(xMin), Math.round(xMax));
    const px = mapX(k);
    ctx.save();
    ctx.strokeStyle = "rgba(15, 23, 42, 0.35)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(px, pad.top); ctx.lineTo(px, pad.top + plotH); ctx.stroke();
    ctx.setLineDash([]);

    const readings = [];
    for (const curve of curves) {
      const pt = curve.points.find(p => p.x === k);
      if (!pt) continue;
      const incomplete = Number.isInteger(curve.incompleteAbove) && k > curve.incompleteAbove;
      readings.push({
        name: curve.name,
        color: curve.color,
        value: pt.y,
        ...(incomplete ? { incomplete: true, incompleteMmax: curve.incompleteMmax } : {}),
      });
      if (!logY || pt.y > floorY) {
        const py = mapY(pt.y);
        if (py >= pad.top && py <= pad.top + plotH) {
          ctx.fillStyle = curve.color;
          ctx.beginPath(); ctx.arc(px, py, 3.8, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
    const sym = plotMode === "order" || plotMode === "pol-tor-m" ? "m" : plotMode === "both" ? "ℓ/m" : "ℓ";
    hoverInfo = { symbol: sym, index: k, readings };
  }

  return hoverInfo;
}

function paintDepthHeatmap(ctx, width, height, payload) {
  const {
    primary, secondary, label1, label2, unit1, unit2, scopeLabel1, scopeLabel2,
    plotMode, normalization, scale, excludeZero, hoverPx,
  } = payload;
  const isOrder = plotMode === "depth-order";
  const hasMap1 = primary && primary.radii && (isOrder ? primary.radialPm : primary.radialPl);
  if (!hasMap1) {
    ctx.fillStyle = "#475467";
    ctx.font = "12.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      "Depth–spectrum map requires Region → Volume mean (r²-weighted) on a 3-D volume field.",
      width / 2, height / 2, width - 32
    );
    return null;
  }

  const hasMap2 = secondary && secondary.radii && (isOrder ? secondary.radialPm : secondary.radialPl);
  const panels = hasMap2
    ? [
      { data: primary, title: label1, unit: unit1 || "", scopeLabel: scopeLabel1 || "" },
      { data: secondary, title: label2, unit: unit2 || "", scopeLabel: scopeLabel2 || "" },
    ]
    : [{ data: primary, title: label1, unit: unit1 || "", scopeLabel: scopeLabel1 || "" }];

  const logX = scale === "log-log";
  const logC = scale !== "linear";
  const startK = excludeZero || logX ? 1 : 0;

  const cellValue = (data, arr, cols, s, k) => {
    let v = Math.max(0, arr[s * cols + k]);
    if (normalization === "rms") {
      v = Math.sqrt(data.vector ? 2 * v : v);
    } else if (normalization === "fraction") {
      const shellTotal = data.radialMeanSq?.[s] || 0;
      v = shellTotal > 0 ? v / shellTotal : 0;
    }
    return v;
  };

  // Shared colour scale across panels so comparison differences are visually direct.
  let maxVal = 0;
  for (const panel of panels) {
    const arr = isOrder ? panel.data.radialPm : panel.data.radialPl;
    const cols = isOrder ? panel.data.mmax + 1 : panel.data.lmax + 1;
    const rows = panel.data.radii.length;
    for (let s = 0; s < rows; s++) {
      for (let k = startK; k < cols; k++) {
        const v = cellValue(panel.data, arr, cols, s, k);
        if (v > maxVal) maxVal = v;
      }
    }
  }
  const cHi = logC ? (maxVal > 0 ? Math.log10(maxVal) : 0) : (maxVal || 1);
  const cLo = logC ? cHi - 6 : 0;

  const compactX = width < 300;
  const compactY = height < 200;
  const compact = compactX || compactY;
  const pad = compact
    ? {
      left: compactX ? Math.max(26, Math.min(42, Math.round(width * 0.25))) : 56,
      right: compactX ? Math.max(30, Math.min(48, Math.round(width * 0.30))) : 64,
      top: compactY ? 18 : 24,
      bottom: compactY ? 20 : (compactX ? 28 : 42),
    }
    : { left: 56, right: 64, top: 28, bottom: 42 };
  const gap = panels.length > 1 ? (compactY ? 16 : 26) : 0;
  const plotW = Math.max(compact ? 24 : 80, width - pad.left - pad.right);
  const totalH = Math.max(compact ? 24 : 80, height - pad.top - pad.bottom - gap);
  const panelH = totalH / panels.length;

  // Share one horizontal degree/order scale across panels so matching pixels represent
  // the exact same harmonic index; panels with lower cutoff leave unavailable bins blank.
  const sharedKMax = Math.max(
    startK + 1,
    ...panels.map(panel => (isOrder ? panel.data.mmax : panel.data.lmax)),
  );
  const xLo = logX ? Math.log10(Math.max(1, startK)) : startK;
  const xHi = logX ? Math.log10(Math.max(startK + 1, sharedKMax)) : sharedKMax;
  const mapX = k => pad.left + ((logX ? Math.log10(Math.max(1, k)) : k) - xLo) / Math.max(1e-12, xHi - xLo) * plotW;

  let hoverInfo = null;
  const showXTitle = width >= 170 && height >= 120;
  const showYTitle = width >= 180 && height >= 120;

  panels.forEach((panel, pIdx) => {
    const top = pad.top + pIdx * (panelH + gap);
    const { data, title, unit, scopeLabel } = panel;
    const arr = isOrder ? data.radialPm : data.radialPl;
    const cols = isOrder ? data.mmax + 1 : data.lmax + 1;
    const rows = data.radii.length;
    const rOuter = data.rOuter || 1;
    const rMin = data.radii[0] / rOuter;
    const rMax = data.radii[rows - 1] / rOuter;
    const singleShell = rows === 1 || Math.abs(rMax - rMin) <= 1e-12;
    const bandH = singleShell
      ? Math.min(Math.max(12, panelH - 12), Math.max(18, Math.min(36, Math.round(panelH * 0.28))))
      : panelH;
    const bandTop = singleShell ? top + (panelH - bandH) / 2 : top;
    const bandBottom = bandTop + bandH;

    // Panel title
    ctx.fillStyle = "#0f172a";
    ctx.font = compact ? "600 9.5px system-ui, sans-serif" : "600 12px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    const mapSym = data.vector ? "E" : "P";
    const unitNote = normalization === "fraction"
      ? (data.ordersTruncated ? " (of sampled est.)" : "")
      : unit
        ? (normalization === "rms" ? ` [${unit}]` : ` [${formatSquaredUnit(unit)}]`)
        : "";
    const truncNote = isOrder && data.ordersTruncated
      ? ` (m≤${data.mmax}/${data.gridMmax})`
      : !isOrder && data.incompleteDegrees
        ? ` (complete ℓ≤${data.completeLmax})`
        : "";
    const scopeSuffix = scopeLabel ? ` · ${scopeLabel}` : "";
    ctx.fillText(
      `${title}${unitNote} · ${isOrder ? `${mapSym}(r, m)` : `${mapSym}(r, ℓ)`}${truncNote}${scopeSuffix}`,
      pad.left, top - (compactY ? 2 : 4), plotW
    );

    // Light background so unavailable high-k bins and blank margins around a single shell stay clear.
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(pad.left, top, plotW, panelH);

    // Render cells on the shared horizontal harmonic scale
    if (singleShell) {
      for (let k = startK; k < cols; k++) {
        const v = cellValue(data, arr, cols, 0, k);
        const t = logC
          ? (v > 0 ? (Math.log10(v) - cLo) / Math.max(1e-9, cHi - cLo) : 0)
          : (v - cLo) / Math.max(1e-9, cHi - cLo);
        const rgb = sampleHeatmapRgb(t);
        const x1 = k === startK ? pad.left : mapX(k - 0.5);
        const x2 = k === sharedKMax ? pad.left + plotW : Math.min(pad.left + plotW, mapX(k + 0.5));
        ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
        ctx.fillRect(x1, bandTop, Math.max(1, x2 - x1 + 0.5), bandH);
      }
      const bandW = cols - 1 < sharedKMax ? Math.max(1, Math.min(plotW, mapX(cols - 0.5) - pad.left)) : plotW;
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 0.9;
      ctx.strokeRect(pad.left, bandTop, bandW, bandH);
      if (top + panelH - bandBottom >= 18) {
        ctx.fillStyle = "#475569";
        ctx.font = compact ? "9px system-ui, sans-serif" : "11px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(
          `Single radial shell at r/r_o = ${rMin.toFixed(3)} — use 1-D View for full curve detail`,
          pad.left + plotW / 2, Math.min(top + panelH - 14, bandBottom + 8), Math.max(20, plotW - 12)
        );
      }
    } else {
      for (let s = 0; s < rows; s++) {
        const rLo = s === 0 ? rMin : 0.5 * (data.radii[s - 1] + data.radii[s]) / rOuter;
        const rHi = s === rows - 1 ? rMax : 0.5 * (data.radii[s] + data.radii[s + 1]) / rOuter;
        const y1 = top + (1 - (rHi - rMin) / Math.max(1e-9, rMax - rMin)) * panelH;
        const y2 = top + (1 - (rLo - rMin) / Math.max(1e-9, rMax - rMin)) * panelH;
        const cellH = Math.max(1, y2 - y1 + 0.5);

        for (let k = startK; k < cols; k++) {
          const v = cellValue(data, arr, cols, s, k);
          const t = logC
            ? (v > 0 ? (Math.log10(v) - cLo) / Math.max(1e-9, cHi - cLo) : 0)
            : (v - cLo) / Math.max(1e-9, cHi - cLo);
          const rgb = sampleHeatmapRgb(t);
          const x1 = k === startK ? pad.left : mapX(k - 0.5);
          const x2 = k === sharedKMax ? pad.left + plotW : Math.min(pad.left + plotW, mapX(k + 0.5));
          ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
          ctx.fillRect(x1, y1, Math.max(1, x2 - x1 + 0.5), cellH);
        }
      }
    }

    if (cols - 1 < sharedKMax) {
      const xCut = Math.min(pad.left + plotW, mapX(cols - 0.5));
      ctx.save();
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(xCut, top);
      ctx.lineTo(xCut, top + panelH);
      ctx.stroke();
      ctx.restore();
    }

    if (!isOrder && data.incompleteDegrees && Number.isInteger(data.completeLmax) && data.completeLmax < cols - 1) {
      const xInc = Math.min(pad.left + plotW, mapX(data.completeLmax + 0.5));
      if (xInc > pad.left && xInc < pad.left + plotW) {
        ctx.save();
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(xInc, bandTop);
        ctx.lineTo(xInc, bandBottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#b45309";
        ctx.font = "9.5px system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(`ℓ>${data.completeLmax} inc. (m≤${data.shtMmax})`, xInc + 3, top + 3, Math.max(20, pad.left + plotW - xInc - 6));
        ctx.restore();
      }
    }

    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.left, top, plotW, panelH);

    // Y ticks (r / r_o)
    ctx.fillStyle = "#334155";
    ctx.font = compact ? "8.5px system-ui, sans-serif" : "10.5px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const yTickMaxW = Math.max(16, pad.left - (showYTitle ? 18 : 6));
    if (singleShell) {
      const midY = bandTop + bandH / 2;
      ctx.beginPath();
      ctx.moveTo(pad.left - 4, midY);
      ctx.lineTo(pad.left, midY);
      ctx.stroke();
      ctx.fillText(rMin.toFixed(3), pad.left - (compact ? 4 : 6), midY, yTickMaxW);
    } else {
      const fracs = compact && panelH < 60 ? [0, 1] : [0, 0.5, 1];
      for (const frac of fracs) {
        const rv = rMin + frac * (rMax - rMin);
        const py = top + (1 - frac) * panelH;
        ctx.fillText(rv.toFixed(2), pad.left - (compact ? 4 : 6), py, yTickMaxW);
      }
    }

    // X ticks on bottom panel (shared across all panels)
    if (pIdx === panels.length - 1) {
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      let lastXLabelRight = -Infinity;
      if (logX) {
        const minE = Math.floor(xLo);
        const maxE = Math.ceil(xHi);
        for (let e = minE; e <= maxE; e++) {
          for (const mult of [1, 2, 5]) {
            const val = mult * (10 ** e);
            if (val < startK || val > sharedKMax) continue;
            if (mult !== 1 && (compact || maxE - minE > 1)) continue;
            const px = mapX(val);
            const label = String(val);
            if (compact) {
              const halfW = ctx.measureText(label).width / 2;
              if (px - halfW < lastXLabelRight + 4) continue;
              lastXLabelRight = px + halfW;
            }
            ctx.fillText(label, px, top + panelH + (compact ? 3 : 6));
          }
        }
      } else {
        for (const tick of niceLinearTicks(startK, sharedKMax, compact ? 3 : 6)) {
          const k = Math.round(tick);
          if (k < startK || k > sharedKMax) continue;
          const px = mapX(k);
          const label = String(k);
          if (compact) {
            const halfW = ctx.measureText(label).width / 2;
            if (px - halfW < lastXLabelRight + 4) continue;
            lastXLabelRight = px + halfW;
          }
          ctx.fillText(label, px, top + panelH + (compact ? 3 : 6));
        }
      }
      if (showXTitle) {
        ctx.fillStyle = "#1e293b";
        ctx.font = compact ? "500 10px system-ui, sans-serif" : "500 11.5px system-ui, sans-serif";
        ctx.textBaseline = "bottom";
        ctx.fillText(isOrder ? "Azimuthal order m" : "Spherical harmonic degree ℓ", pad.left + plotW / 2, height - (compact ? 3 : 6), plotW + 24);
      }
    }

    // Hover readout inside plotted data only (blank margins around a single shell or past cutoff return no reading)
    const yInData = hoverPx && hoverPx.y >= bandTop && hoverPx.y <= bandBottom;
    if (hoverPx && hoverPx.x >= pad.left && hoverPx.x <= pad.left + plotW && yInData) {
      const xf = (hoverPx.x - pad.left) / plotW;
      const kRaw = logX ? 10 ** (xLo + xf * (xHi - xLo)) : xLo + xf * (xHi - xLo);
      const k = clamp(Math.round(kRaw), startK, sharedKMax);
      if (k < cols) {
        let bestS = 0;
        if (!singleShell) {
          const yf = 1 - (hoverPx.y - top) / panelH;
          const targetR = rMin + yf * (rMax - rMin);
          let bestDist = Infinity;
          for (let s = 0; s < rows; s++) {
            const d = Math.abs(data.radii[s] / rOuter - targetR);
            if (d < bestDist) { bestDist = d; bestS = s; }
          }
        }
        const v = cellValue(data, arr, cols, bestS, k);
        const incomplete = !isOrder && data.incompleteDegrees && Number.isInteger(data.completeLmax) && k > data.completeLmax;
        hoverInfo = {
          symbol: isOrder ? "m" : "ℓ",
          index: k,
          rOverRo: data.radii[bestS] / rOuter,
          readings: [{
            name: title,
            color: "#1d4ed8",
            value: v,
            ...(incomplete ? { incomplete: true, incompleteMmax: data.shtMmax ?? data.completeLmax } : {}),
          }],
        };
      }
    }
  });

  // Y-axis label
  if (showYTitle) {
    ctx.save();
    ctx.translate(compact ? 10 : 14, pad.top + totalH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = "#1e293b";
    ctx.font = compact ? "500 10px system-ui, sans-serif" : "500 11.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText("Radius r / r_o", 0, 0, totalH + 16);
    ctx.restore();
  }

  // Right vertical colourbar with ticks placed at their exact actual values
  const cbGap = compactX ? 4 : 12;
  const cbX = pad.left + plotW + cbGap;
  const cbW = compactX ? 7 : 12;
  const cbTop = pad.top;
  const cbH = totalH + gap;
  const cbLabelX = cbX + cbW + (compactX ? 3 : 5);
  const cbLabelMaxW = Math.max(14, width - cbLabelX - 2);
  for (let y = 0; y < Math.ceil(cbH); y++) {
    const t = 1 - y / Math.max(1, cbH - 1);
    const rgb = sampleHeatmapRgb(t);
    ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.fillRect(cbX, cbTop + y, cbW, 1.5);
  }
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 1;
  ctx.strokeRect(cbX, cbTop, cbW, cbH);
  ctx.fillStyle = "#334155";
  ctx.font = compact ? "8.5px system-ui, sans-serif" : "10px system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (logC) {
    const span = Math.max(1e-9, cHi - cLo);
    const mapCbY = expVal => cbTop + (1 - (expVal - cLo) / span) * cbH;
    const exactTop = Math.abs(cHi - Math.round(cHi)) <= 1e-3;
    const minExp = Math.ceil(cLo - 1e-9);
    const maxExp = Math.floor(cHi + 1e-9);
    const intTicks = [];
    for (let e = minExp; e <= maxExp; e++) {
      if (e >= cLo - 1e-9 && e <= cHi + 1e-9) intTicks.push(e);
    }
    let lastPy = -Infinity;
    if (!exactTop) {
      ctx.beginPath();
      ctx.moveTo(cbX + cbW, cbTop);
      ctx.lineTo(cbX + cbW + 3, cbTop);
      ctx.stroke();
      ctx.fillText(formatSci(10 ** cHi, 2), cbLabelX, cbTop, cbLabelMaxW);
      lastPy = cbTop;
    }
    for (let i = intTicks.length - 1; i >= 0; i--) {
      const e = intTicks[i];
      const py = mapCbY(e);
      if (py - lastPy < 13) continue;
      ctx.beginPath();
      ctx.moveTo(cbX + cbW, py);
      ctx.lineTo(cbX + cbW + 3, py);
      ctx.stroke();
      ctx.fillText(formatPowerTick(e), cbLabelX, py, cbLabelMaxW);
      lastPy = py;
    }
  } else {
    for (const frac of [0, 0.5, 1]) {
      const val = cLo + frac * (cHi - cLo);
      const py = cbTop + (1 - frac) * cbH;
      ctx.fillText(formatSci(val, 2), cbLabelX, py, cbLabelMaxW);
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

export function isComparableScale(payload) {
  if (!payload?.primary || !payload?.secondary) return true;
  if (payload.normalization === "fraction") return true;
  const u1 = payload.unit1 ? String(payload.unit1).trim() : "";
  const u2 = payload.unit2 ? String(payload.unit2).trim() : "";
  if (u1 !== u2) return false;
  const p = payload.primary;
  const s = payload.secondary;
  if (Boolean(p.vector) !== Boolean(s.vector)) return false;
  if (p.vector && s.vector && p.energyKind !== s.energyKind) return false;
  return true;
}

export function formatSpectrumBadge(p) {
  if (!p) return "";
  const quadNames = {
    "gauss-legendre": "Gauss–Legendre",
    "clenshaw-curtis": "Clenshaw–Curtis",
    "fejer-1": "Fejér-1",
    "cell-cos-theta": "Δ(−cosθ)",
  };
  const qLabel = quadNames[p.quadrature] || p.quadrature;
  const approxNotes = [];
  if (p.phiUniform === false) approxNotes.push("nonuniform φ");
  if (p.approximate) approxNotes.push("approx");
  const qFull = approxNotes.length ? `${qLabel} (${approxNotes.join(", ")})` : qLabel;
  let lTag = p.lmaxCapped ? `ℓ≤${p.lmax} (capped)` : `ℓ≤${p.lmax}`;
  if (p.incompleteDegrees && Number.isInteger(p.completeLmax)) {
    lTag += ` (complete ℓ≤${p.completeLmax})`;
  }
  const mTag = p.ordersTruncated && Number.isInteger(p.gridMmax)
    ? ` · m≤${p.mmax}/${p.gridMmax} (fit cutoff)`
    : "";
  const parseval = Number.isFinite(p.parsevalRatioL) ? p.parsevalRatioL.toFixed(4) : "—";
  return `${qFull} · ${lTag}${mTag} · Parseval ${parseval}`;
}

export function formatSpectrumSummary(payload) {
  const p = payload?.primary;
  if (!p) return "";
  const sqUnit = formatSquaredUnit(payload.unit1);
  const uSq = sqUnit ? ` ${sqUnit}` : "";
  const hasPower = p.spatialMeanSq > 0 && p.spectralSumL > 0;
  const hasOrderPower = p.spatialMeanSq > 0 && p.spectralSumM > 0;
  const fmtPct = (frac, valid) => (valid && Number.isFinite(frac) ? `${(frac * 100).toFixed(1)}%` : "—");
  const asymFrac = Number.isFinite(p.asymFraction) ? p.asymFraction : (hasPower ? 1 - p.symFraction : 0);
  const volPrefix = p.scope === "volume" ? "vol mean " : "";
  const integralNote = p.scope === "volume" && p.shellCount > 1 && Number.isFinite(p.totalVolumeFactor) && p.totalVolumeFactor > 0
    ? ` (∫dV = ${formatSci(4 * Math.PI * p.totalVolumeFactor * p.spatialMeanSq, 4)})`
    : "";
  const fittedVal = Number.isFinite(p.fittedMeanSq) ? p.fittedMeanSq : p.spectralSumM;
  const sampledNote = !p.ordersTruncated && p.phiUniform === false && Number.isFinite(p.sampledMeanSq)
    && Math.abs(p.sampledMeanSq - p.spatialMeanSq) > 0.01 * Math.max(1e-30, p.spatialMeanSq)
    ? ` (sampled grid: ${formatSci(p.sampledMeanSq, 4)})`
    : "";
  const fittedZonal = Number.isFinite(p.fittedZonalFraction)
    ? p.fittedZonalFraction
    : (p.spectralSumM > 0 ? p.Pm[0] / p.spectralSumM : 0);
  const zonalLabel = p.ordersTruncated
    ? `m=0 (fitted m≤${p.mmax}): ${fmtPct(fittedZonal, hasOrderPower)}`
    : `m=0: ${fmtPct(p.zonalFraction, hasOrderPower)}`;

  let parts;
  if (p.vector) {
    const rawPrefix = p.energyKind === "KE"
      ? `${volPrefix}½⟨|u|²⟩`
      : p.energyKind === "ME"
        ? `${volPrefix}½⟨|B|²⟩`
        : `${volPrefix}½⟨|v|²⟩`;
    const totalText = p.ordersTruncated
      ? `${rawPrefix} sampled ≈ ${formatSci(p.spatialMeanSq, 4)}${uSq}${integralNote} (fitted m≤${p.mmax}: ${formatSci(fittedVal, 4)})`
      : `${rawPrefix} = ${formatSci(p.spatialMeanSq, 4)}${uSq}${integralNote}${sampledNote}`;
    const parityText = p.energyKind === "ME"
      ? `dipole-family parity (ℓ≤${p.lmax}): ${fmtPct(asymFrac, hasPower)}`
      : `ES parity (ℓ≤${p.lmax}): ${fmtPct(p.symFraction, hasPower)}`;
    parts = [
      totalText,
      `pol: ${fmtPct(p.poloidalFraction, hasPower)}`,
      `tor: ${fmtPct(p.toroidalFraction, hasPower)}`,
      zonalLabel,
      parityText,
    ];
    if (p.lmax >= 0 && payload.scale === "log-log" && p.Pl[0] > 1e-12 * Math.max(1e-30, p.spatialMeanSq)) {
      parts.push(`E(ℓ=0) = ${formatSci(p.Pl[0], 3)}`);
    }
  } else {
    const totalText = p.ordersTruncated
      ? `${volPrefix}sampled ⟨f²⟩ ≈ ${formatSci(p.spatialMeanSq, 4)}${uSq}${integralNote} (fitted m≤${p.mmax}: ${formatSci(fittedVal, 4)})`
      : `${volPrefix}⟨f²⟩ = ${formatSci(p.spatialMeanSq, 4)}${uSq}${integralNote}${sampledNote}`;
    parts = [
      totalText,
      zonalLabel,
      `sym (ℓ≤${p.lmax}): ${fmtPct(p.symFraction, hasPower)}`,
      `asym (ℓ≤${p.lmax}): ${fmtPct(asymFrac, hasPower)}`,
    ];
    if (p.lmax >= 0 && payload.scale === "log-log" && p.Pl[0] > 0) {
      parts.push(`P(ℓ=0) = ${formatSci(p.Pl[0], 3)}`);
    }
  }
  if (p.ordersTruncated) {
    const gridCap = Number.isInteger(p.gridMmax) ? `/${p.gridMmax}` : "";
    const degNote = p.incompleteDegrees && Number.isInteger(p.completeLmax)
      ? `; degrees ℓ>${p.completeLmax} incomplete`
      : "";
    const fracNote = payload.normalization === "fraction" ? "; Fraction uses sampled full-field estimate" : "";
    parts.push(`⚠ nonuniform φ fit cutoff m≤${p.mmax}${gridCap} (orders m>${p.mmax} unavailable${degNote}${fracNote})`);
  }
  if (payload.secondary) {
    const s = payload.secondary;
    if (s.ordersTruncated) {
      const gridCap = Number.isInteger(s.gridMmax) ? `/${s.gridMmax}` : "";
      const degNote = s.incompleteDegrees && Number.isInteger(s.completeLmax)
        ? `; ℓ>${s.completeLmax} incomplete`
        : "";
      parts.push(`⚠ ${payload.label2 || "compare"} nonuniform φ fit cutoff m≤${s.mmax}${gridCap}${degNote}`);
    }
    const u1 = payload.unit1 ? String(payload.unit1).trim() : "";
    const u2 = payload.unit2 ? String(payload.unit2).trim() : "";
    const diffVecKinds = Boolean(p.vector && s.vector && p.energyKind !== s.energyKind);
    const mixedVecScalar = Boolean(p.vector) !== Boolean(s.vector);
    if (payload.normalization !== "fraction") {
      if (diffVecKinds) {
        parts.push("⚠ raw ½⟨|u|²⟩ vs ½⟨|B|²⟩ (native units, not solver energy ratio — use Fraction for shapes)");
      } else if (u1 !== u2) {
        parts.push(`⚠ unlike units (${u1 || "dimless"} vs ${u2 || "dimless"}) — use Fraction to compare shapes`);
      } else if (mixedVecScalar) {
        parts.push("⚠ vector ½⟨|v|²⟩ vs scalar ⟨f²⟩ — use Fraction to compare shapes");
      }
    }
    if (payload.scopeLabel1 && payload.scopeLabel2 && payload.scopeLabel1 !== payload.scopeLabel2) {
      parts.push(`⚠ different radial support (${payload.scopeLabel1} vs ${payload.scopeLabel2})`);
    }
    const pHasNyq = p.nphi % 2 === 0 && p.mmax === p.gridMmax && p.nyquistConvention;
    const sHasNyq = s.nphi % 2 === 0 && s.mmax === s.gridMmax && s.nyquistConvention;
    const isOrderView = ["order", "both", "pol-tor-m", "depth-order"].includes(payload.plotMode);
    if (isOrderView && pHasNyq && sHasNyq && p.nyquistConvention !== s.nyquistConvention) {
      parts.push(`⚠ Nyquist m=N/2 convention differs (${p.nyquistConvention} vs ${s.nyquistConvention})`);
    }
  }
  const pHasNyqSingle = p.nphi % 2 === 0 && p.mmax === p.gridMmax && p.nyquistConvention;
  if (pHasNyqSingle && p.Pm && p.Pm[p.gridMmax] > 1e-6 * Math.max(1e-30, p.spatialMeanSq)) {
    const nyqText = p.nyquistConvention === "discrete-uniform" ? "discrete A²" : "continuous A²/2";
    parts.push(`Nyquist m=${p.gridMmax}: ${nyqText}`);
  }
  return parts.join("  ·  ");
}

// Floating, draggable, resizable Spectrum panel with HiDPI canvas, hover readout,
// and one-click CSV / PNG export. Self-contained so the feature can be reverted cleanly.
export function createSpectrumOverlay({ onClose, onLayoutChange, document: doc = document } = {}) {
  const DEFAULT_WIDTH = 540;
  const DEFAULT_PLOT_HEIGHT = 320;
  const win = doc.defaultView || (typeof window !== "undefined" ? window : { innerWidth: 1200, innerHeight: 800 });
  const panel = doc.createElement("div");
  panel.className = "spectrum-panel";
  panel.hidden = true;
  panel.style.left = "24px";
  panel.style.bottom = "24px";
  panel.style.width = `${DEFAULT_WIDTH}px`;

  const header = doc.createElement("div");
  header.className = "spectrum-panel-header";

  const titleWrap = doc.createElement("div");
  titleWrap.className = "spectrum-panel-title-wrap";
  const titleEl = doc.createElement("span");
  titleEl.className = "spectrum-panel-title";
  titleEl.textContent = "Spectrum";
  const badgeEl = doc.createElement("span");
  badgeEl.className = "spectrum-panel-badge";
  titleWrap.append(titleEl, badgeEl);

  const actions = doc.createElement("div");
  actions.className = "spectrum-panel-actions";
  const csvBtn = doc.createElement("button");
  csvBtn.type = "button"; csvBtn.textContent = "CSV"; csvBtn.title = "Download spectrum table as CSV";
  const pngBtn = doc.createElement("button");
  pngBtn.type = "button"; pngBtn.textContent = "PNG"; pngBtn.title = "Download high-resolution spectrum PNG";
  const collapseBtn = doc.createElement("button");
  collapseBtn.type = "button"; collapseBtn.textContent = "−"; collapseBtn.title = "Collapse / expand";
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button"; closeBtn.textContent = "×"; closeBtn.title = "Hide spectrum panel";
  actions.append(csvBtn, pngBtn, collapseBtn, closeBtn);
  header.append(titleWrap, actions);

  const body = doc.createElement("div");
  body.className = "spectrum-panel-body";
  const canvas = doc.createElement("canvas");
  canvas.className = "spectrum-panel-canvas";
  const readoutEl = doc.createElement("div");
  readoutEl.className = "spectrum-panel-readout";
  readoutEl.textContent = "Hover over the plot to inspect individual harmonic modes.";
  const metaEl = doc.createElement("div");
  metaEl.className = "spectrum-panel-meta";
  body.append(canvas, readoutEl, metaEl);

  const resizeHandle = doc.createElement("div");
  resizeHandle.className = "spectrum-panel-resize";
  resizeHandle.title = "Drag to resize";

  panel.append(header, body, resizeHandle);
  doc.body.appendChild(panel);

  let latestPayload = null;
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
      panel.style.left = "24px";
      panel.style.bottom = "24px";
      panel.style.top = "";
      panel.style.right = "";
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
    const hoverInfo = paintSpectrumCanvas(canvas, {
      ...latestPayload,
      width,
      height: plotHeight,
      dpr,
      hoverPx,
    });
    canvas.style.width = `${width}px`;
    canvas.style.height = `${plotHeight}px`;

    if (hoverInfo && hoverInfo.readings.length > 0) {
      const prefix = hoverInfo.rOverRo !== undefined
        ? `r/r_o = ${hoverInfo.rOverRo.toFixed(3)}, ${hoverInfo.symbol} = ${hoverInfo.index}`
        : `${hoverInfo.symbol} = ${hoverInfo.index}`;
      const parts = hoverInfo.readings.map(r => (
        r.incomplete
          ? `${r.name}: ${formatSci(r.value, 4)} (incomplete: m≤${r.incompleteMmax})`
          : `${r.name}: ${formatSci(r.value, 4)}`
      ));
      if (hoverInfo.readings.length === 2 && hoverInfo.readings[0].value > 0 && isComparableScale(latestPayload)) {
        const ratio = hoverInfo.readings[1].value / hoverInfo.readings[0].value;
        parts.push(`ratio: ${formatSci(ratio, 3)}×`);
      }
      readoutEl.textContent = `${prefix}  ·  ${parts.join("  |  ")}`;
    } else if (latestPayload.primary) {
      readoutEl.textContent = "Hover over the plot to inspect harmonic modes.";
    } else {
      readoutEl.textContent = "";
    }
  }

  function updateMetadata(payload) {
    const p = payload?.primary;
    if (!p) {
      badgeEl.textContent = payload?.loadingMessage ? "computing…" : "";
      metaEl.textContent = "";
      return;
    }
    badgeEl.textContent = formatSpectrumBadge(p);
    metaEl.textContent = formatSpectrumSummary(payload);
  }

  // Hover tracking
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

  // Actions
  csvBtn.addEventListener("click", () => {
    if (!latestPayload?.primary) return;
    const csv = spectrumToCsv(latestPayload.primary, {
      mode: latestPayload.plotMode,
      secondary: latestPayload.secondary,
      label1: latestPayload.label1,
      label2: latestPayload.label2,
      lowesValid1: latestPayload.lowesValid1,
      lowesValid2: latestPayload.lowesValid2,
    });
    const safe = String(latestPayload.label1 || "spectrum").replace(/[^a-z0-9._-]+/gi, "_");
    triggerDownload(new Blob([csv], { type: "text/csv;charset=utf-8" }), `deepscope_spectrum_${safe}.csv`);
  });

  pngBtn.addEventListener("click", () => {
    if (!latestPayload?.primary) return;
    const exportCanvas = doc.createElement("canvas");
    paintSpectrumCanvas(exportCanvas, {
      ...latestPayload,
      width: 1100,
      height: 680,
      dpr: 2,
      hoverPx: null,
    });
    exportCanvas.toBlob(blob => {
      if (!blob) return;
      const safe = String(latestPayload.label1 || "spectrum").replace(/[^a-z0-9._-]+/gi, "_");
      triggerDownload(blob, `deepscope_spectrum_${safe}.png`);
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
      hoverPx = null;
      badgeEl.textContent = "";
      readoutEl.textContent = "";
      metaEl.textContent = "";
    },
    dispose() {
      win.removeEventListener?.("resize", handleWindowResize);
      panel.remove();
    },
  };
}

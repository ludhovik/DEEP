import { createPolarSliceSampler, regularPoleField, stencilValue } from "./slice-sampling.js";
import { longitudeWeights, volumeDisplayValue } from "./longitude-average.js";

const TWO_PI = 2 * Math.PI;
const RAD_TO_DEG = 180 / Math.PI;

function bracketAxis(axis, value) {
  const n = axis.length;
  if (n <= 1 || value <= axis[0]) return [0, 0, 0];
  if (value >= axis[n - 1]) return [n - 1, n - 1, 0];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] <= value) lo = mid;
    else hi = mid;
  }
  const span = axis[hi] - axis[lo];
  return [lo, hi, span > 0 ? (value - axis[lo]) / span : 0];
}

export function cartesianToSpherical(x, y, z) {
  const r = Math.hypot(x, y, z);
  const cosTheta = r > 0 ? Math.max(-1, Math.min(1, z / r)) : 1;
  const theta = Math.acos(cosTheta);
  const rawPhi = Math.atan2(y, x);
  const phi = ((rawPhi % TWO_PI) + TWO_PI) % TWO_PI;
  const thetaDeg = theta * RAD_TO_DEG;
  const latDeg = 90 - thetaDeg;
  const phiDeg = phi * RAD_TO_DEG;
  return { r, theta, phi, thetaDeg, latDeg, phiDeg };
}

export function resolveGridAxes(meta, coords) {
  const nr = Math.max(0, Number(meta?.nr) || 0);
  const nt = Math.max(0, Number(meta?.ntheta) || 0);
  const np = Math.max(0, Number(meta?.nphi) || 0);
  const rInner = Number.isFinite(Number(meta?.r_inner)) ? Number(meta.r_inner) : 0;
  const rOuter = Number.isFinite(Number(meta?.r_outer)) ? Number(meta.r_outer) : 1;

  const r = coords?.r?.length && (!nr || coords.r.length === nr)
    ? coords.r
    : (nr === 1
      ? [rOuter]
      : (nr > 1
        ? Array.from({ length: nr }, (_, i) => rInner + ((rOuter - rInner) * i) / (nr - 1))
        : []));
  const theta = coords?.theta?.length && (!nt || coords.theta.length === nt)
    ? coords.theta
    : (nt === 1
      ? [Math.PI / 2]
      : (nt > 1
        ? Array.from({ length: nt }, (_, i) => (Math.PI * i) / (nt - 1))
        : []));
  const phi = coords?.phi?.length && (!np || coords.phi.length === np)
    ? coords.phi
    : (np > 0
      ? Array.from({ length: np }, (_, i) => (TWO_PI * i) / np)
      : []);
  return { r, theta, phi };
}

export function sampleSurfaceAtAngles(surfaceData, thetaAxis, phiAxis, theta, phi, readAt = null) {
  if ((!surfaceData && typeof readAt !== "function") || !thetaAxis?.length || !phiAxis?.length) return NaN;
  const nt = thetaAxis.length;
  const np = phiAxis.length;
  if (!readAt && surfaceData.length < nt * np) return NaN;
  const getCell = typeof readAt === "function"
    ? readAt
    : (it, ip) => surfaceData[it * np + ip];

  const p = phi >= phiAxis[0] && phi < phiAxis[0] + TWO_PI
    ? phi
    : ((phi - phiAxis[0]) % TWO_PI + TWO_PI) % TWO_PI + phiAxis[0];
  const [ip0, ip1, fp] = p > phiAxis[np - 1]
    ? [np - 1, 0, (p - phiAxis[np - 1]) / (phiAxis[0] + TWO_PI - phiAxis[np - 1])]
    : bracketAxis(phiAxis, p);

  const ringSample = (it) => {
    const v0 = getCell(it, ip0);
    const v1 = getCell(it, ip1);
    if (!Number.isFinite(v0) || !Number.isFinite(v1)) return NaN;
    return v0 + fp * (v1 - v0);
  };

  const ringMean = (it) => {
    const weights = longitudeWeights(phiAxis, np);
    let sum = 0;
    let wsum = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = getCell(it, ip);
      if (!Number.isFinite(v)) continue;
      sum += weights[ip] * v;
      wsum += weights[ip];
    }
    return wsum > 0 ? sum / wsum : NaN;
  };

  if (theta <= thetaAxis[0] && thetaAxis[0] > 1e-12) {
    const t = Math.max(0, Math.min(1, theta / thetaAxis[0]));
    const ring = ringSample(0);
    const pole = ringMean(0);
    return Number.isFinite(ring) && Number.isFinite(pole) ? pole + t * (ring - pole) : NaN;
  }
  if (theta >= thetaAxis[nt - 1] && Math.PI - thetaAxis[nt - 1] > 1e-12) {
    const t = Math.max(0, Math.min(1, (Math.PI - theta) / (Math.PI - thetaAxis[nt - 1])));
    const ring = ringSample(nt - 1);
    const pole = ringMean(nt - 1);
    return Number.isFinite(ring) && Number.isFinite(pole) ? pole + t * (ring - pole) : NaN;
  }

  const [it0, it1, ft] = bracketAxis(thetaAxis, theta);
  const v0 = ringSample(it0);
  const v1 = ringSample(it1);
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return NaN;
  return v0 + ft * (v1 - v0);
}

export function sampleFieldAtPoint(point, {
  coords,
  meta,
  field = null,
  surfaceData = null,
  domain = null,
  rawName = "",
  fixedRadius = null,
  fixedRadialIndex = null,
  clampToDomain = false,
} = {}) {
  if (!point) return null;
  const axes = resolveGridAxes(meta, coords);
  if (!axes.theta.length || !axes.phi.length) return null;
  const sph = cartesianToSpherical(point.x, point.y, point.z);
  let sampleRadius = Number.isFinite(fixedRadius) ? fixedRadius : sph.r;
  let value = NaN;
  if (surfaceData) {
    value = sampleSurfaceAtAngles(surfaceData, axes.theta, axes.phi, sph.theta, sph.phi);
  } else if (field && Number.isInteger(fixedRadialIndex) && fixedRadialIndex >= 0) {
    const nt = axes.theta.length;
    const np = axes.phi.length;
    const baseOffset = fixedRadialIndex * nt * np;
    value = sampleSurfaceAtAngles(
      null,
      axes.theta,
      axes.phi,
      sph.theta,
      sph.phi,
      (it, ip) => volumeDisplayValue(field, baseOffset + it * np + ip)
    );
  } else if (field && axes.r.length) {
    const effectiveDomain = domain || {
      start: 0,
      end: axes.r.length - 1,
      rMin: axes.r[0],
      rMax: axes.r[axes.r.length - 1],
      empty: false,
    };
    if (clampToDomain && !effectiveDomain.empty) {
      sampleRadius = Math.max(effectiveDomain.rMin, Math.min(effectiveDomain.rMax, sampleRadius));
    }
    const sampler = createPolarSliceSampler(
      axes.r,
      axes.theta,
      axes.phi,
      effectiveDomain,
      (idx) => volumeDisplayValue(field, idx),
      regularPoleField(rawName)
    );
    const entries = sampler(sampleRadius, sph.theta, sph.phi);
    value = stencilValue(entries, sampler.valueAt);
  }
  const rOuter = Number(meta?.r_outer) || axes.r[axes.r.length - 1] || 1;
  return {
    ...sph,
    r: sampleRadius,
    rNorm: rOuter > 0 ? sampleRadius / rOuter : sampleRadius,
    value,
  };
}

export function formatProbeValue(value, unit = "") {
  if (!Number.isFinite(value)) return "NaN / masked";
  const abs = Math.abs(value);
  let num;
  if (abs === 0) num = "0";
  else if (abs < 1e-3 || abs >= 1e5) num = value.toExponential(4);
  else num = Number(value.toPrecision(5)).toString();
  return unit ? `${num} ${unit}` : num;
}

export function formatProbeReadout({
  slotLabel,
  fieldLabel,
  rNorm,
  thetaDeg,
  latDeg,
  phiDeg,
  value,
  unit = "",
}) {
  const latStr = `${Math.abs(latDeg).toFixed(1)}°${latDeg >= 0 ? "N" : "S"}`;
  const valStr = formatProbeValue(value, unit);
  const header = `${slotLabel} · ${fieldLabel}`;
  const valueLine = `Value: ${valStr}`;
  const coordsLine = `r/ro = ${Number(rNorm).toFixed(3)} · θ = ${thetaDeg.toFixed(1)}° (${latStr}) · φ = ${phiDeg.toFixed(1)}°`;
  const statusText = `Probe [${header}]: ${valStr} at ${coordsLine}`;
  return { header, valueLine, coordsLine, statusText };
}

export function clampTooltipPosition(clientX, clientY, boxW, boxH, viewW, viewH, offset = 16) {
  const margin = 10;
  let left = clientX + offset;
  let top = clientY + offset;
  if (left + boxW + margin > viewW) left = Math.max(margin, clientX - boxW - offset);
  if (top + boxH + margin > viewH) top = Math.max(margin, clientY - boxH - offset);
  left = Math.max(margin, Math.min(Math.max(margin, viewW - boxW - margin), left));
  top = Math.max(margin, Math.min(Math.max(margin, viewH - boxH - margin), top));
  return { left: Math.round(left), top: Math.round(top) };
}

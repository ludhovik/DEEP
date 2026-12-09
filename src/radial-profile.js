// Pure spherical radial-profile analyzer (no DOM / Three.js dependencies).
// Evaluates up to 3 radial profiles on exact native radial shells inside each field's
// validated radial domain:
//   - "point"          : f(r, theta, phi) or (1/2)|v(r, theta, phi)|^2 with coordinate-space
//                        angular interpolation and polar regularity handling
//   - "phi-mean"       : azimuthal mean <f>_phi(r, theta) at colatitude theta
//   - "spherical-mean" : quadrature-weighted spherical surface mean <f>(r) or (1/2)<|v|^2>(r)
//   - "spherical-rms"  : quadrature-weighted spherical surface RMS sqrt(<f^2>)(r) or sqrt(<|v|^2>)(r)
import { longitudeWeights, volumeDisplayValue } from "./longitude-average.js";
import { createAzimuthalPlan, detectLatitudeQuadrature, radialVolumeWeights } from "./spherical-spectrum.js";
import { regularPoleField } from "./slice-sampling.js";

const TAU = 2 * Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const POLE_NODE_TOL = 1e-6;

export const RADIAL_PROFILE_MODES = ["point", "phi-mean", "spherical-mean", "spherical-rms"];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function resolvePolarBracket(thetaAxis, thetaRad) {
  const ntheta = thetaAxis.length;
  const [it0, it1, wt] = bracketAxis(thetaAxis, thetaRad);
  const northNode = Math.abs(thetaAxis[0]) <= POLE_NODE_TOL;
  const southNode = Math.abs(Math.PI - thetaAxis[ntheta - 1]) <= POLE_NODE_TOL;
  const atNorthPole = thetaRad <= 1e-12;
  const atSouthPole = Math.PI - thetaRad <= 1e-12;
  // Determine hemisphere from the requested colatitude so float32-rounded pi
  // (3.1415927410125732 > Math.PI) at the last node never flips 180 deg to the north pole.
  const south = thetaRad >= 0.5 * Math.PI;
  const outsidePole = south
    ? (thetaRad >= thetaAxis[ntheta - 1] || atSouthPole)
    : (thetaRad <= thetaAxis[0] || atNorthPole);
  const exactPoleNode = (atNorthPole && northNode) || (atSouthPole && southNode);
  const poleFirst = south ? ntheta - 1 : 0;
  const poleSecond = ntheta < 2 ? poleFirst : (south ? ntheta - 2 : 1);
  const poleMu0 = Math.cos(thetaAxis[poleFirst]);
  const poleMu1 = Math.cos(thetaAxis[poleSecond]);
  const poleTarget = south ? -1 : 1;
  const poleMuGap = poleMu1 - poleMu0;
  const poleGap = Math.max(0, south ? Math.PI - thetaAxis[ntheta - 1] : thetaAxis[0]);
  const poleDist = Math.max(0, south ? Math.PI - thetaRad : thetaRad);
  const poleBlendT = (exactPoleNode || poleGap <= POLE_NODE_TOL) ? 0 : clamp(poleDist / poleGap, 0, 1);
  return {
    it0, it1, wt,
    south, outsidePole, exactPoleNode,
    poleFirst, poleSecond,
    poleMu0, poleMu1, poleTarget, poleMuGap,
    poleGap, poleBlendT,
  };
}

function bracketAxis(axis, value) {
  const last = axis.length - 1;
  if (value <= axis[0]) return [0, 0, 0];
  if (value >= axis[last]) return [last, last, 0];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] <= value) lo = mid;
    else hi = mid;
  }
  const span = axis[hi] - axis[lo];
  return [lo, hi, span > 0 ? (value - axis[lo]) / span : 0];
}

function bracketPeriodicPhi(phiAxis, phiRad) {
  const np = phiAxis.length;
  const p0 = phiAxis[0];
  const p = phiRad >= p0 && phiRad < p0 + TAU
    ? phiRad
    : (((phiRad - p0) % TAU) + TAU) % TAU + p0;
  if (p > phiAxis[np - 1]) {
    const span = p0 + TAU - phiAxis[np - 1];
    return [np - 1, 0, span > 0 ? (p - phiAxis[np - 1]) / span : 0];
  }
  return bracketAxis(phiAxis, p);
}

function buildCoordinateAxes(metadata, coords) {
  const { nr, ntheta, nphi } = metadata || {};
  if (![nr, ntheta, nphi].every(n => Number.isInteger(n) && n >= 2)) {
    throw new Error("Radial profile requires valid (nr, ntheta, nphi) dimensions.");
  }
  const rAxis = coords?.r
    ? Float64Array.from(coords.r, Number)
    : Float64Array.from({ length: nr }, (_, ir) => {
        const ri = Number(metadata.r_inner ?? 0);
        const ro = Number(metadata.r_outer ?? 1);
        return ri + ((ro - ri) * ir) / (nr - 1);
      });
  const thetaAxis = coords?.theta
    ? Float64Array.from(coords.theta, Number)
    : Float64Array.from({ length: ntheta }, (_, it) => {
        const tMin = Number(metadata.theta_min ?? 0);
        const tMax = Number(metadata.theta_max ?? Math.PI);
        return tMin + ((tMax - tMin) * it) / (ntheta - 1);
      });
  const phiAxis = coords?.phi
    ? Float64Array.from(coords.phi, Number)
    : Float64Array.from({ length: nphi }, (_, ip) => (TAU * ip) / nphi);
  if (rAxis.length !== nr || thetaAxis.length !== ntheta || phiAxis.length !== nphi) {
    throw new Error("Coordinate array lengths do not match metadata dimensions.");
  }
  return { rAxis, thetaAxis, phiAxis };
}

function selectRadialProfileShells(rAxis, rMin, rMax, indexStart = null, indexEnd = null) {
  const nr = rAxis.length;
  const shellIndices = [];
  const shellRadii = [];
  if (Number.isInteger(indexStart) && Number.isInteger(indexEnd)) {
    const lo = Math.max(0, indexStart);
    const hi = Math.min(nr - 1, indexEnd);
    for (let ir = lo; ir <= hi; ir++) {
      shellIndices.push(ir);
      shellRadii.push(rAxis[ir]);
    }
  } else {
    const rScale = Math.max(1, Math.abs(rAxis[nr - 1]) || 1);
    const tol = 1e-6 * rScale;
    if (Number.isFinite(rMin) && Number.isFinite(rMax) && Math.abs(rMax - rMin) <= 1e-12 * rScale) {
      const target = 0.5 * (rMin + rMax);
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let ir = 0; ir < nr; ir++) {
        const dist = Math.abs(rAxis[ir] - target);
        if (dist <= tol && dist < bestDist) {
          bestDist = dist;
          bestIdx = ir;
        }
      }
      if (bestIdx >= 0) {
        shellIndices.push(bestIdx);
        shellRadii.push(rAxis[bestIdx]);
      }
    } else {
      for (let ir = 0; ir < nr; ir++) {
        const r = rAxis[ir];
        if (r >= rMin - tol && r <= rMax + tol) {
          shellIndices.push(ir);
          shellRadii.push(r);
        }
      }
    }
  }
  if (shellIndices.length === 0) {
    throw new Error("No radial shells fall inside the requested radial range.");
  }
  return { shellIndices, radii: Float64Array.from(shellRadii) };
}

function validateFieldLength(field, expected, label = "Field") {
  const len = field?.mode
    ? (field.mode === "mean" ? field.mean?.length * field.nphi : field.source?.length)
    : field?.length;
  if (len !== expected) {
    throw new Error(`${label} dimensions do not match (nr, ntheta, nphi).`);
  }
}

function readFinite(field, index) {
  const v = volumeDisplayValue(field, index);
  if (!Number.isFinite(v)) {
    throw new Error("Cannot compute radial profile of a field containing non-finite values.");
  }
  return v;
}

function normalizeAngleInputs(thetaDeg, phiDeg) {
  const rawTheta = Number(thetaDeg);
  const rawPhi = Number(phiDeg);
  const clampedThetaDeg = Number.isFinite(rawTheta) ? clamp(rawTheta, 0, 180) : 90;
  const wrappedPhiDeg = Number.isFinite(rawPhi) ? (((rawPhi % 360) + 360) % 360) : 0;
  return {
    thetaDeg: clampedThetaDeg,
    phiDeg: wrappedPhiDeg,
    thetaRad: clampedThetaDeg * DEG_TO_RAD,
    phiRad: wrappedPhiDeg * DEG_TO_RAD,
  };
}

function summarizeRadialValues(radii, values, rOuter, rIcb) {
  const n = radii.length;
  const rNorm = new Float64Array(n);
  let min = Infinity;
  let max = -Infinity;
  let maxAbs = 0;
  let minAtRo = NaN;
  let maxAtRo = NaN;
  let hasNegative = false;
  let hasPositive = false;
  for (let i = 0; i < n; i++) {
    const rn = radii[i] / rOuter;
    const v = values[i];
    rNorm[i] = rn;
    if (v < min) { min = v; minAtRo = rn; }
    if (v > max) { max = v; maxAtRo = rn; }
    const av = Math.abs(v);
    if (av > maxAbs) maxAbs = av;
    if (v < 0) hasNegative = true;
    if (v > 0) hasPositive = true;
  }
  const { weights: rWeights } = radialVolumeWeights(radii);
  let volumeMean = 0;
  let volumeMeanSq = 0;
  for (let i = 0; i < n; i++) {
    volumeMean += rWeights[i] * values[i];
    volumeMeanSq += rWeights[i] * values[i] * values[i];
  }
  const volumeRms = Math.sqrt(Math.max(0, volumeMeanSq));
  return {
    rNorm,
    min,
    max,
    maxAbs,
    minAtRo,
    maxAtRo,
    hasNegative,
    hasPositive,
    volumeMean,
    volumeRms,
    rIcbNorm: Number.isFinite(rIcb) && rIcb > 0 && rIcb < rOuter ? rIcb / rOuter : null,
  };
}

// Compute a 1-D radial profile of a scalar (or virtual phi-average) 3-D volume field.
export function computeRadialProfile({
  field,
  metadata,
  coords,
  mode = "point",
  thetaDeg = 90,
  phiDeg = 0,
  rawFieldName = "",
  regularPole = null,
  estimator = "auto",
  rMin = -Infinity,
  rMax = Infinity,
  indexStart = null,
  indexEnd = null,
}) {
  if (!RADIAL_PROFILE_MODES.includes(mode)) {
    throw new Error(`Unsupported radial profile mode: ${mode}`);
  }
  const { nr, ntheta, nphi } = metadata || {};
  const { rAxis, thetaAxis, phiAxis } = buildCoordinateAxes(metadata, coords);
  validateFieldLength(field, nr * ntheta * nphi, "Field");

  const { shellIndices, radii } = selectRadialProfileShells(rAxis, rMin, rMax, indexStart, indexEnd);
  const rOuter = Number(metadata.r_outer) || rAxis[nr - 1] || 1;
  const rIcb = Number(metadata.r_icb ?? metadata.r_fluid_inner);
  const angles = normalizeAngleInputs(thetaDeg, phiDeg);
  const isRegularPole = typeof regularPole === "boolean" ? regularPole : regularPoleField(rawFieldName);
  const stride = ntheta * nphi;
  const values = new Float64Array(shellIndices.length);
  const phiW = longitudeWeights(phiAxis, nphi);

  let quadrature = null;
  let phiUniform = null;
  let resolvedEstimator = mode === "point" ? "point-interpolation" : "phi-quadrature";
  let sampledValues = null;

  if (mode === "spherical-mean" || mode === "spherical-rms") {
    const quad = detectLatitudeQuadrature(thetaAxis, ntheta);
    quadrature = quad.kind;
    const isRms = mode === "spherical-rms";
    const azPlan = createAzimuthalPlan(coords?.phi ? phiAxis : null, nphi);
    phiUniform = azPlan.uniform;
    const gridMmax = Math.floor(nphi / 2);
    const fitMmax = Number.isInteger(azPlan.fitMmax) ? Math.min(gridMmax, Math.max(0, azPlan.fitMmax)) : gridMmax;
    const ordersTruncated = fitMmax < gridMmax;
    const useHarmonicFit = !azPlan.uniform && estimator !== "sampled" && !ordersTruncated;
    resolvedEstimator = azPlan.uniform ? "uniform-grid" : (useHarmonicFit ? "harmonic-fit" : "sampled-estimate");

    const rowBuf = useHarmonicFit ? new Float64Array(nphi) : null;
    const pmCount = useHarmonicFit ? (isRms ? fitMmax + 1 : 1) : 0;
    const fftRe = useHarmonicFit ? new Float64Array(pmCount) : null;
    const fftIm = useHarmonicFit ? new Float64Array(pmCount) : null;
    sampledValues = useHarmonicFit ? new Float64Array(shellIndices.length) : null;

    for (let s = 0; s < shellIndices.length; s++) {
      const shellBase = shellIndices[s] * stride;
      let accSampled = 0;
      let accFitted = 0;
      for (let it = 0; it < ntheta; it++) {
        const wLatHalf = 0.5 * quad.weights[it];
        const rowOff = shellBase + it * nphi;
        let rowSum = 0;
        for (let ip = 0; ip < nphi; ip++) {
          const v = readFinite(field, rowOff + ip);
          if (useHarmonicFit) rowBuf[ip] = v;
          rowSum += phiW[ip] * (isRms ? v * v : v);
        }
        accSampled += wLatHalf * rowSum;
        if (useHarmonicFit) {
          azPlan.transform(rowBuf, fftRe, fftIm, pmCount);
          if (isRms) {
            let rowSq = 0;
            for (let m = 0; m < pmCount; m++) {
              const mu = m === 0 ? 1 : (nphi % 2 === 0 && m === gridMmax ? 0.5 : 2);
              rowSq += mu * (fftRe[m] * fftRe[m] + fftIm[m] * fftIm[m]);
            }
            accFitted += wLatHalf * rowSq;
          } else {
            accFitted += wLatHalf * fftRe[0];
          }
        }
      }
      const sVal = isRms ? Math.sqrt(Math.max(0, accSampled)) : accSampled;
      if (useHarmonicFit) {
        sampledValues[s] = sVal;
        values[s] = isRms ? Math.sqrt(Math.max(0, accFitted)) : accFitted;
      } else {
        values[s] = sVal;
      }
    }
  } else {
    const polar = resolvePolarBracket(thetaAxis, angles.thetaRad);
    const [ip0, ip1, wp] = bracketPeriodicPhi(phiAxis, angles.phiRad);

    const ringMean = (shellBase, it) => {
      const rowOff = shellBase + it * nphi;
      let sum = 0;
      for (let ip = 0; ip < nphi; ip++) sum += phiW[ip] * readFinite(field, rowOff + ip);
      return sum;
    };

    const poleValue = (shellBase) => {
      const a = ringMean(shellBase, polar.poleFirst);
      if (
        polar.exactPoleNode
        || polar.poleGap <= POLE_NODE_TOL
        || Math.abs(polar.poleTarget - polar.poleMu0) < 1e-14
        || Math.abs(polar.poleMuGap) < 1e-14
      ) {
        return a;
      }
      const b = ringMean(shellBase, polar.poleSecond);
      return a + ((b - a) * (polar.poleTarget - polar.poleMu0)) / polar.poleMuGap;
    };

    if (mode === "phi-mean") {
      for (let s = 0; s < shellIndices.length; s++) {
        const shellBase = shellIndices[s] * stride;
        if (isRegularPole && (polar.outsidePole || polar.exactPoleNode)) {
          const pVal = poleValue(shellBase);
          if (polar.exactPoleNode || polar.poleBlendT === 0) {
            values[s] = pVal;
          } else {
            values[s] = (1 - polar.poleBlendT) * pVal + polar.poleBlendT * ringMean(shellBase, polar.poleFirst);
          }
        } else if (polar.exactPoleNode) {
          values[s] = ringMean(shellBase, polar.poleFirst);
        } else if (polar.it0 === polar.it1 || polar.wt === 0) {
          values[s] = ringMean(shellBase, polar.it0);
        } else if (polar.wt === 1) {
          values[s] = ringMean(shellBase, polar.it1);
        } else {
          values[s] = (1 - polar.wt) * ringMean(shellBase, polar.it0) + polar.wt * ringMean(shellBase, polar.it1);
        }
      }
    } else {
      // mode === "point"
      const interpPhi = (shellBase, it) => {
        const rowOff = shellBase + it * nphi;
        const v0 = readFinite(field, rowOff + ip0);
        if (ip0 === ip1 || wp === 0) return v0;
        const v1 = readFinite(field, rowOff + ip1);
        return (1 - wp) * v0 + wp * v1;
      };
      for (let s = 0; s < shellIndices.length; s++) {
        const shellBase = shellIndices[s] * stride;
        if (isRegularPole && (polar.outsidePole || polar.exactPoleNode)) {
          const pVal = poleValue(shellBase);
          if (polar.exactPoleNode || polar.poleBlendT === 0) {
            values[s] = pVal;
          } else {
            values[s] = (1 - polar.poleBlendT) * pVal + polar.poleBlendT * interpPhi(shellBase, polar.poleFirst);
          }
        } else if (polar.exactPoleNode) {
          values[s] = interpPhi(shellBase, polar.poleFirst);
        } else if (polar.it0 === polar.it1 || polar.wt === 0) {
          values[s] = interpPhi(shellBase, polar.it0);
        } else if (polar.wt === 1) {
          values[s] = interpPhi(shellBase, polar.it1);
        } else {
          values[s] = (1 - polar.wt) * interpPhi(shellBase, polar.it0) + polar.wt * interpPhi(shellBase, polar.it1);
        }
      }
    }
  }

  const stats = summarizeRadialValues(radii, values, rOuter, rIcb);
  return {
    radialProfile: true,
    vector: false,
    energyKind: null,
    mode,
    estimator: resolvedEstimator,
    phiUniform,
    thetaDeg: angles.thetaDeg,
    phiDeg: angles.phiDeg,
    quadrature,
    shellCount: shellIndices.length,
    rOuter,
    radii,
    values,
    ...(sampledValues ? { sampledValues } : {}),
    ...stats,
  };
}

// Compute a 1-D radial profile of vector kinetic or magnetic energy density (1/2)|v|^2
// (or spherical RMS sqrt(<|v|^2>) in native velocity / magnetic units).
export function computeVectorRadialProfile({
  vr,
  vt,
  vp,
  metadata,
  coords,
  mode = "point",
  thetaDeg = 90,
  phiDeg = 0,
  energyKind = "vector",
  estimator = "auto",
  rMin = -Infinity,
  rMax = Infinity,
  indexStart = null,
  indexEnd = null,
}) {
  if (!RADIAL_PROFILE_MODES.includes(mode)) {
    throw new Error(`Unsupported radial profile mode: ${mode}`);
  }
  const { nr, ntheta, nphi } = metadata || {};
  const { rAxis, thetaAxis, phiAxis } = buildCoordinateAxes(metadata, coords);
  const expected = nr * ntheta * nphi;
  validateFieldLength(vr, expected, "Vector radial component");
  validateFieldLength(vt, expected, "Vector theta component");
  validateFieldLength(vp, expected, "Vector phi component");

  const { shellIndices, radii } = selectRadialProfileShells(rAxis, rMin, rMax, indexStart, indexEnd);
  const rOuter = Number(metadata.r_outer) || rAxis[nr - 1] || 1;
  const rIcb = Number(metadata.r_icb ?? metadata.r_fluid_inner);
  const angles = normalizeAngleInputs(thetaDeg, phiDeg);
  const stride = ntheta * nphi;
  const values = new Float64Array(shellIndices.length);
  const phiW = longitudeWeights(phiAxis, nphi);

  let quadrature = null;
  let phiUniform = null;
  let resolvedEstimator = mode === "point" ? "point-interpolation" : "phi-quadrature";
  let sampledValues = null;

  if (mode === "spherical-mean" || mode === "spherical-rms") {
    const quad = detectLatitudeQuadrature(thetaAxis, ntheta);
    quadrature = quad.kind;
    const isRms = mode === "spherical-rms";
    const azPlan = createAzimuthalPlan(coords?.phi ? phiAxis : null, nphi);
    phiUniform = azPlan.uniform;
    const gridMmax = Math.floor(nphi / 2);
    const fitMmax = Number.isInteger(azPlan.fitMmax) ? Math.min(gridMmax, Math.max(0, azPlan.fitMmax)) : gridMmax;
    const ordersTruncated = fitMmax < gridMmax;
    const useHarmonicFit = !azPlan.uniform && estimator !== "sampled" && !ordersTruncated;
    resolvedEstimator = azPlan.uniform ? "uniform-grid" : (useHarmonicFit ? "harmonic-fit" : "sampled-estimate");

    const pmCount = useHarmonicFit ? fitMmax + 1 : 0;
    const rowR = useHarmonicFit ? new Float64Array(nphi) : null;
    const rowT = useHarmonicFit ? new Float64Array(nphi) : null;
    const rowP = useHarmonicFit ? new Float64Array(nphi) : null;
    const fftRRe = useHarmonicFit ? new Float64Array(pmCount) : null;
    const fftRIm = useHarmonicFit ? new Float64Array(pmCount) : null;
    const fftTRe = useHarmonicFit ? new Float64Array(pmCount) : null;
    const fftTIm = useHarmonicFit ? new Float64Array(pmCount) : null;
    const fftPRe = useHarmonicFit ? new Float64Array(pmCount) : null;
    const fftPIm = useHarmonicFit ? new Float64Array(pmCount) : null;
    sampledValues = useHarmonicFit ? new Float64Array(shellIndices.length) : null;

    for (let s = 0; s < shellIndices.length; s++) {
      const shellBase = shellIndices[s] * stride;
      let accSampled = 0;
      let accFitted = 0;
      for (let it = 0; it < ntheta; it++) {
        const wLatHalf = 0.5 * quad.weights[it];
        const rowOff = shellBase + it * nphi;
        let rowSum = 0;
        for (let ip = 0; ip < nphi; ip++) {
          const idx = rowOff + ip;
          const rVal = readFinite(vr, idx);
          const tVal = readFinite(vt, idx);
          const pVal = readFinite(vp, idx);
          if (useHarmonicFit) {
            rowR[ip] = rVal;
            rowT[ip] = tVal;
            rowP[ip] = pVal;
          }
          rowSum += phiW[ip] * (rVal * rVal + tVal * tVal + pVal * pVal);
        }
        accSampled += wLatHalf * rowSum;
        if (useHarmonicFit) {
          azPlan.transform(rowR, fftRRe, fftRIm, pmCount);
          azPlan.transform(rowT, fftTRe, fftTIm, pmCount);
          azPlan.transform(rowP, fftPRe, fftPIm, pmCount);
          let rowFitNorm2 = 0;
          for (let m = 0; m < pmCount; m++) {
            const mu = m === 0 ? 1 : (nphi % 2 === 0 && m === gridMmax ? 0.5 : 2);
            rowFitNorm2 += mu * (
              fftRRe[m] * fftRRe[m] + fftRIm[m] * fftRIm[m]
              + fftTRe[m] * fftTRe[m] + fftTIm[m] * fftTIm[m]
              + fftPRe[m] * fftPRe[m] + fftPIm[m] * fftPIm[m]
            );
          }
          accFitted += wLatHalf * rowFitNorm2;
        }
      }
      const sVal = isRms ? Math.sqrt(Math.max(0, accSampled)) : 0.5 * accSampled;
      if (useHarmonicFit) {
        sampledValues[s] = sVal;
        values[s] = isRms ? Math.sqrt(Math.max(0, accFitted)) : 0.5 * accFitted;
      } else {
        values[s] = sVal;
      }
    }
  } else {
    const polar = resolvePolarBracket(thetaAxis, angles.thetaRad);
    const [ip0, ip1, wp] = bracketPeriodicPhi(phiAxis, angles.phiRad);

    const cosPhi = Float64Array.from(phiAxis, Math.cos);
    const sinPhi = Float64Array.from(phiAxis, Math.sin);

    const ringCartMean = (shellBase, it) => {
      const sinT = Math.sin(thetaAxis[it]);
      const cosT = Math.cos(thetaAxis[it]);
      const rowOff = shellBase + it * nphi;
      let vx = 0;
      let vy = 0;
      let vz = 0;
      for (let ip = 0; ip < nphi; ip++) {
        const idx = rowOff + ip;
        const rVal = readFinite(vr, idx);
        const tVal = readFinite(vt, idx);
        const pVal = readFinite(vp, idx);
        const cp = cosPhi[ip];
        const sp = sinPhi[ip];
        const w = phiW[ip];
        vx += w * (rVal * sinT * cp + tVal * cosT * cp - pVal * sp);
        vy += w * (rVal * sinT * sp + tVal * cosT * sp + pVal * cp);
        vz += w * (rVal * cosT - tVal * sinT);
      }
      return [vx, vy, vz];
    };

    const poleCartVec = (shellBase) => {
      const a = ringCartMean(shellBase, polar.poleFirst);
      if (
        polar.exactPoleNode
        || polar.poleGap <= POLE_NODE_TOL
        || Math.abs(polar.poleTarget - polar.poleMu0) < 1e-14
        || Math.abs(polar.poleMuGap) < 1e-14
      ) {
        return a;
      }
      const b = ringCartMean(shellBase, polar.poleSecond);
      const scale = (polar.poleTarget - polar.poleMu0) / polar.poleMuGap;
      return [
        a[0] + (b[0] - a[0]) * scale,
        a[1] + (b[1] - a[1]) * scale,
        a[2] + (b[2] - a[2]) * scale,
      ];
    };

    if (mode === "phi-mean") {
      const ringEnergyMean = (shellBase, it) => {
        const rowOff = shellBase + it * nphi;
        let sum = 0;
        for (let ip = 0; ip < nphi; ip++) {
          const idx = rowOff + ip;
          const rVal = readFinite(vr, idx);
          const tVal = readFinite(vt, idx);
          const pVal = readFinite(vp, idx);
          sum += phiW[ip] * 0.5 * (rVal * rVal + tVal * tVal + pVal * pVal);
        }
        return sum;
      };
      for (let s = 0; s < shellIndices.length; s++) {
        const shellBase = shellIndices[s] * stride;
        if (polar.outsidePole || polar.exactPoleNode) {
          const pv = poleCartVec(shellBase);
          const poleE = 0.5 * (pv[0] * pv[0] + pv[1] * pv[1] + pv[2] * pv[2]);
          if (polar.exactPoleNode || polar.poleBlendT === 0) {
            values[s] = poleE;
          } else {
            values[s] = (1 - polar.poleBlendT) * poleE + polar.poleBlendT * ringEnergyMean(shellBase, polar.poleFirst);
          }
        } else if (polar.it0 === polar.it1 || polar.wt === 0) {
          values[s] = ringEnergyMean(shellBase, polar.it0);
        } else if (polar.wt === 1) {
          values[s] = ringEnergyMean(shellBase, polar.it1);
        } else {
          values[s] = (1 - polar.wt) * ringEnergyMean(shellBase, polar.it0) + polar.wt * ringEnergyMean(shellBase, polar.it1);
        }
      }
    } else {
      // mode === "point": local (1/2)|v(r, theta, phi)|^2
      const interpCompPhi = (comp, shellBase, it) => {
        const rowOff = shellBase + it * nphi;
        const v0 = readFinite(comp, rowOff + ip0);
        if (ip0 === ip1 || wp === 0) return v0;
        const v1 = readFinite(comp, rowOff + ip1);
        return (1 - wp) * v0 + wp * v1;
      };
      const interpComp = (comp, shellBase) => {
        if (polar.it0 === polar.it1 || polar.wt === 0) return interpCompPhi(comp, shellBase, polar.it0);
        if (polar.wt === 1) return interpCompPhi(comp, shellBase, polar.it1);
        return (1 - polar.wt) * interpCompPhi(comp, shellBase, polar.it0) + polar.wt * interpCompPhi(comp, shellBase, polar.it1);
      };
      const ringCartAtPhi = (shellBase, it) => {
        const sinT = Math.sin(thetaAxis[it]);
        const cosT = Math.cos(thetaAxis[it]);
        const rVal = interpCompPhi(vr, shellBase, it);
        const tVal = interpCompPhi(vt, shellBase, it);
        const pVal = interpCompPhi(vp, shellBase, it);
        const cp = Math.cos(angles.phiRad);
        const sp = Math.sin(angles.phiRad);
        return [
          rVal * sinT * cp + tVal * cosT * cp - pVal * sp,
          rVal * sinT * sp + tVal * cosT * sp + pVal * cp,
          rVal * cosT - tVal * sinT,
        ];
      };
      for (let s = 0; s < shellIndices.length; s++) {
        const shellBase = shellIndices[s] * stride;
        if (polar.outsidePole || polar.exactPoleNode) {
          const pv = poleCartVec(shellBase);
          if (polar.exactPoleNode || polar.poleBlendT === 0) {
            values[s] = 0.5 * (pv[0] * pv[0] + pv[1] * pv[1] + pv[2] * pv[2]);
          } else {
            const rv = ringCartAtPhi(shellBase, polar.poleFirst);
            const vx = (1 - polar.poleBlendT) * pv[0] + polar.poleBlendT * rv[0];
            const vy = (1 - polar.poleBlendT) * pv[1] + polar.poleBlendT * rv[1];
            const vz = (1 - polar.poleBlendT) * pv[2] + polar.poleBlendT * rv[2];
            values[s] = 0.5 * (vx * vx + vy * vy + vz * vz);
          }
        } else {
          const rVal = interpComp(vr, shellBase);
          const tVal = interpComp(vt, shellBase);
          const pVal = interpComp(vp, shellBase);
          values[s] = 0.5 * (rVal * rVal + tVal * tVal + pVal * pVal);
        }
      }
    }
  }

  const stats = summarizeRadialValues(radii, values, rOuter, rIcb);
  return {
    radialProfile: true,
    vector: true,
    energyKind,
    mode,
    estimator: resolvedEstimator,
    phiUniform,
    thetaDeg: angles.thetaDeg,
    phiDeg: angles.phiDeg,
    quadrature,
    shellCount: shellIndices.length,
    rOuter,
    radii,
    values,
    ...(sampledValues ? { sampledValues } : {}),
    ...stats,
  };
}

export function formatProfileDescriptor(profile, fieldLabel = "") {
  const lbl = String(fieldLabel || "field");
  if (!profile) return lbl;
  if (profile.mode === "spherical-mean") {
    return profile.vector ? `${lbl} ⟨½|v|²⟩(r)` : `⟨${lbl}⟩(r)`;
  }
  if (profile.mode === "spherical-rms") {
    return profile.vector ? `${lbl} RMS √⟨|v|²⟩(r)` : `RMS(${lbl})(r)`;
  }
  if (profile.mode === "phi-mean") {
    return `⟨${lbl}⟩φ(θ=${Number(profile.thetaDeg.toFixed(1))}°)`;
  }
  return `${lbl}(θ=${Number(profile.thetaDeg.toFixed(1))}°,φ=${Number(profile.phiDeg.toFixed(1))}°)`;
}

// Export 1..3 radial profiles to CSV. Uses exact aligned rows when all active profiles share
// the same radial grid, or merges on the sorted union of r/r_o leaving empty cells ("") where
// a profile has no shell (never interpolating outside a field's radial domain).
export function radialProfilesToCsv(entries = []) {
  const valid = entries.filter(e => e?.result?.rNorm?.length > 0);
  if (valid.length === 0) return "";

  const colNames = valid.map((e, i) => {
    const clean = formatProfileDescriptor(e.result, e.label || `profile${i + 1}`)
      .replace(/[\r\n]+/g, " ")
      .replace(/,/g, ";");
    const estTag = e.result.phiUniform === false && (e.result.mode === "spherical-mean" || e.result.mode === "spherical-rms") && e.result.estimator
      ? ` (${e.result.estimator})`
      : "";
    const u = e.displayUnit ? ` [${String(e.displayUnit).replace(/[\r\n]+/g, " ").replace(/,/g, ";")}]` : "";
    return `${clean}${estTag}${u}`;
  });

  const ref = valid[0].result;
  const sameGrid = valid.every(e => {
    const rn = e.result.rNorm;
    if (rn.length !== ref.rNorm.length) return false;
    for (let i = 0; i < rn.length; i++) {
      if (Math.abs(rn[i] - ref.rNorm[i]) > 1e-9) return false;
    }
    return true;
  });
  const sameNativeGrid = sameGrid && valid.every(e => {
    const rr = e.result.radii;
    if (rr.length !== ref.radii.length) return false;
    for (let i = 0; i < rr.length; i++) {
      if (Math.abs(rr[i] - ref.radii[i]) > 1e-9 * Math.max(1, Math.abs(ref.radii[i]))) return false;
    }
    return true;
  });

  const lines = [];
  if (sameGrid) {
    lines.push((sameNativeGrid ? ["r_over_ro", "r_native", ...colNames] : ["r_over_ro", ...colNames]).join(","));
    for (let i = 0; i < ref.rNorm.length; i++) {
      const row = sameNativeGrid
        ? [ref.rNorm[i].toPrecision(8), ref.radii[i].toPrecision(8)]
        : [ref.rNorm[i].toPrecision(8)];
      for (const e of valid) row.push(e.result.values[i].toExponential(8));
      lines.push(row.join(","));
    }
    return lines.join("\n") + "\n";
  }

  // Merge distinct radial grids on sorted unique r_over_ro (within 1e-9 tolerance).
  const allR = [];
  for (const e of valid) {
    for (let i = 0; i < e.result.rNorm.length; i++) allR.push(e.result.rNorm[i]);
  }
  allR.sort((a, b) => a - b);
  const grid = [];
  for (const rv of allR) {
    if (grid.length === 0 || Math.abs(rv - grid[grid.length - 1]) > 1e-9) grid.push(rv);
  }
  const cursors = valid.map(() => 0);
  lines.push(["r_over_ro", ...colNames].join(","));
  for (const rv of grid) {
    const row = [rv.toPrecision(8)];
    for (let k = 0; k < valid.length; k++) {
      const rn = valid[k].result.rNorm;
      const vals = valid[k].result.values;
      let idx = cursors[k];
      while (idx < rn.length && rn[idx] < rv - 1e-9) idx++;
      if (idx < rn.length && Math.abs(rn[idx] - rv) <= 1e-9) {
        row.push(vals[idx].toExponential(8));
        cursors[k] = idx + 1;
      } else {
        row.push("");
        cursors[k] = idx;
      }
    }
    lines.push(row.join(","));
  }
  return lines.join("\n") + "\n";
}

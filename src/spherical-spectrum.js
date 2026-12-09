import { longitudeWeights, volumeDisplayValue } from "./longitude-average.js";

const TAU = 2 * Math.PI;
const SCALE = 1e280;
const INV_SCALE = 1e-280;
const LOG_SCALE = Math.log(SCALE);

function isPowerOfTwo(n) {
  return n > 0 && (n & (n - 1)) === 0;
}

function nextPowerOfTwo(n) {
  let m = 1;
  while (m < n) m <<= 1;
  return m;
}

// Exact n-point Gauss-Legendre quadrature on [-1, 1], sorted descending
// (north pole x ~ +1 to south pole x ~ -1) to match colatitude theta in [0, pi].
export function gaussLegendreNodesWeights(n) {
  if (!Number.isInteger(n) || n < 1) {
    throw new Error("Gauss-Legendre quadrature requires a positive integer node count.");
  }
  const nodes = new Float64Array(n);
  const weights = new Float64Array(n);
  const half = Math.floor((n + 1) / 2);

  for (let i = 0; i < half; i++) {
    if (n % 2 === 1 && i === half - 1) {
      let pPrev = 1;
      let pCur = 0;
      for (let k = 2; k <= n; k++) {
        const pNext = -((k - 1) * pPrev) / k;
        pPrev = pCur;
        pCur = pNext;
      }
      const dPn = n * pPrev;
      nodes[i] = 0;
      weights[i] = 2 / (dPn * dPn);
      continue;
    }

    let x = Math.cos(Math.PI * (i + 0.75) / (n + 0.5));
    let dPn = 1;
    for (let iter = 0; iter < 20; iter++) {
      let pPrev = 1;
      let pCur = x;
      for (let k = 2; k <= n; k++) {
        const pNext = ((2 * k - 1) * x * pCur - (k - 1) * pPrev) / k;
        pPrev = pCur;
        pCur = pNext;
      }
      dPn = (n * (pPrev - x * pCur)) / (1 - x * x);
      const dx = pCur / dPn;
      x -= dx;
      if (Math.abs(dx) <= 1e-15 && Math.abs(pCur) <= 1e-15) break;
    }
    const w = 2 / ((1 - x * x) * dPn * dPn);
    nodes[i] = x;
    nodes[n - 1 - i] = -x;
    weights[i] = w;
    weights[n - 1 - i] = w;
  }

  return { nodes, weights };
}

function clenshawCurtisWeights(n) {
  const N = n - 1;
  const weights = new Float64Array(n);
  const half = Math.floor(N / 2);
  for (let j = 0; j < n; j++) {
    const tj = (Math.PI * j) / N;
    let sum = 0;
    for (let k = 1; k <= half; k++) {
      const bk = 2 * k === N ? 1 : 2;
      sum += (bk / (4 * k * k - 1)) * Math.cos(2 * k * tj);
    }
    const cj = j === 0 || j === N ? 1 : 2;
    weights[j] = (cj / N) * (1 - sum);
  }
  return weights;
}

function fejer1Weights(n) {
  const weights = new Float64Array(n);
  const half = Math.floor((n - 1) / 2);
  for (let j = 0; j < n; j++) {
    const tj = (Math.PI * (j + 0.5)) / n;
    let sum = 0;
    for (let k = 1; k <= half; k++) {
      sum += (2 / (4 * k * k - 1)) * Math.cos(2 * k * tj);
    }
    weights[j] = (2 / n) * (1 - sum);
  }
  return weights;
}

// Auto-detect latitude quadrature on colatitudes theta in [0, pi]:
// 1. Gauss-Legendre -> exact SHT up to lmax = n - 1
// 2. Clenshaw-Curtis (uniform including poles) -> exact up to floor((n - 1) / 2)
// 3. Fejer-1 (midpoint uniform, poles excluded) -> exact up to floor((n - 1) / 2)
// 4. General positive cell-boundary Delta(-cos theta) weights summing to 2.
export function detectLatitudeQuadrature(thetaInput, nthetaFallback = null) {
  let theta;
  if (thetaInput == null) {
    if (!Number.isInteger(nthetaFallback) || nthetaFallback < 2) {
      throw new Error("Latitude coordinates require at least two colatitude points.");
    }
    theta = Float64Array.from({ length: nthetaFallback }, (_, j) => (Math.PI * j) / (nthetaFallback - 1));
  } else {
    theta = Float64Array.from(thetaInput, Number);
  }
  const n = theta.length;
  if (n < 2) throw new Error("Latitude coordinates require at least two colatitude points.");
  for (let j = 0; j < n; j++) {
    if (!Number.isFinite(theta[j]) || theta[j] < -1e-6 || theta[j] > Math.PI + 1e-6) {
      throw new Error("Latitude coordinates must be finite colatitudes in [0, pi].");
    }
    if (j > 0 && !(theta[j] > theta[j - 1])) {
      throw new Error("Latitude coordinates must be strictly increasing from north to south.");
    }
  }

  const gl = gaussLegendreNodesWeights(n);
  let maxErrGL = 0;
  for (let j = 0; j < n; j++) {
    const err = Math.abs(theta[j] - Math.acos(gl.nodes[j]));
    if (err > maxErrGL) maxErrGL = err;
  }
  if (maxErrGL < 1e-4) {
    const sinTheta = Float64Array.from(gl.nodes, x => Math.sqrt(Math.max(0, 1 - x * x)));
    return {
      kind: "gauss-legendre",
      cosTheta: gl.nodes,
      sinTheta,
      weights: gl.weights,
      symmetric: true,
      exactLmax: n - 1,
    };
  }

  if (n >= 3) {
    let maxErrCC = 0;
    for (let j = 0; j < n; j++) {
      const err = Math.abs(theta[j] - (Math.PI * j) / (n - 1));
      if (err > maxErrCC) maxErrCC = err;
    }
    if (maxErrCC < 1e-4) {
      const cosTheta = Float64Array.from({ length: n }, (_, j) => Math.cos((Math.PI * j) / (n - 1)));
      cosTheta[0] = 1;
      cosTheta[n - 1] = -1;
      if (n % 2 === 1) cosTheta[(n - 1) / 2] = 0;
      const sinTheta = Float64Array.from(cosTheta, x => Math.sqrt(Math.max(0, 1 - x * x)));
      return {
        kind: "clenshaw-curtis",
        cosTheta,
        sinTheta,
        weights: clenshawCurtisWeights(n),
        symmetric: true,
        exactLmax: Math.floor((n - 1) / 2),
      };
    }
  }

  let maxErrF1 = 0;
  for (let j = 0; j < n; j++) {
    const err = Math.abs(theta[j] - (Math.PI * (j + 0.5)) / n);
    if (err > maxErrF1) maxErrF1 = err;
  }
  if (maxErrF1 < 1e-4) {
    const cosTheta = Float64Array.from({ length: n }, (_, j) => Math.cos((Math.PI * (j + 0.5)) / n));
    if (n % 2 === 1) cosTheta[(n - 1) / 2] = 0;
    const sinTheta = Float64Array.from(cosTheta, x => Math.sqrt(Math.max(0, 1 - x * x)));
    return {
      kind: "fejer-1",
      cosTheta,
      sinTheta,
      weights: fejer1Weights(n),
      symmetric: true,
      exactLmax: Math.floor((n - 1) / 2),
    };
  }

  // General positive cell-boundary Delta(-cos theta) weights summing to 2.
  const cosTheta = Float64Array.from(theta, t => Math.cos(t));
  const sinTheta = Float64Array.from(theta, t => Math.sin(Math.max(0, Math.min(Math.PI, t))));
  const weights = new Float64Array(n);
  let upper = 1;
  for (let j = 0; j < n; j++) {
    const lower = j + 1 < n ? Math.cos(0.5 * (theta[j] + theta[j + 1])) : -1;
    weights[j] = Math.max(0, upper - lower);
    upper = lower;
  }
  let symmetric = true;
  for (let j = 0; j < Math.floor(n / 2); j++) {
    const k = n - 1 - j;
    if (Math.abs(theta[j] + theta[k] - Math.PI) > 1e-5
      || Math.abs(weights[j] - weights[k]) > 1e-5 * Math.max(weights[j], weights[k], 1e-12)) {
      symmetric = false;
      break;
    }
  }
  if (symmetric && n % 2 === 1 && Math.abs(theta[(n - 1) / 2] - Math.PI / 2) > 1e-5) {
    symmetric = false;
  }
  return {
    kind: "cell-cos-theta",
    cosTheta,
    sinTheta,
    weights,
    symmetric,
    exactLmax: Math.floor((n - 1) / 2),
  };
}

// Exact piecewise-linear integration of g(r) * r^2 dr over sorted radii r_0 < ... < r_{K-1}.
// Exact for g(r) = 1 (total = (r_max^3 - r_min^3) / 3) and g(r) = r (total = (r_max^4 - r_min^4) / 4).
export function radialVolumeWeights(radii) {
  const n = radii.length;
  if (n === 0) throw new Error("Radial volume integration requires at least one radius.");
  const raw = new Float64Array(n);
  if (n === 1) {
    raw[0] = 1;
    return { weights: new Float64Array([1]), rawWeights: raw, totalVolumeFactor: 1 };
  }
  for (let k = 0; k < n - 1; k++) {
    const a = Number(radii[k]);
    const b = Number(radii[k + 1]);
    const h = b - a;
    if (!(h > 0)) throw new Error("Radial coordinates must be strictly increasing.");
    raw[k] += (h / 12) * (3 * a * a + 2 * a * b + b * b);
    raw[k + 1] += (h / 12) * (a * a + 2 * a * b + 3 * b * b);
  }
  let total = 0;
  for (let k = 0; k < n; k++) total += raw[k];
  const weights = Float64Array.from(raw, w => w / total);
  return { weights, rawWeights: raw, totalVolumeFactor: total };
}

function fftRadix2(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * TAU) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let start = 0; start < n; start += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const i = start + k;
        const j = i + half;
        const uRe = re[i];
        const uIm = im[i];
        const vRe = re[j] * wRe - im[j] * wIm;
        const vIm = re[j] * wIm + im[j] * wRe;
        re[i] = uRe + vRe;
        im[i] = uIm + vIm;
        re[j] = uRe - vRe;
        im[j] = uIm - vIm;
        const nextRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextRe;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

// Exact O(N log N) real-to-complex average Fourier transform for any N >= 2:
// out[m] = (1 / N) * sum_{k=0}^{N-1} row[k] * exp(-i * 2*pi*m*k / N), m = 0..mCount-1.
export function createRealFftPlan(n) {
  if (!Number.isInteger(n) || n < 2) {
    throw new Error("Azimuthal FFT requires at least two longitude points.");
  }
  const invN = 1 / n;
  const pairMax = Math.floor((n - 1) / 2);
  const even = n % 2 === 0;
  if (isPowerOfTwo(n)) {
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    return {
      n,
      transform(row, outRe, outIm, mCount) {
        for (let k = 0; k < n; k++) {
          re[k] = row[k];
          im[k] = 0;
        }
        fftRadix2(re, im, false);
        for (let m = 0; m < mCount; m++) {
          outRe[m] = re[m] * invN;
          outIm[m] = im[m] * invN;
        }
      },
      // Synthesize real signal out[k] = inRe[0] + sum_{m=1}^{pairMax} 2 Re(in[m] e^{+i 2pi m k / n}) + even*inRe[n/2]*(-1)^k
      inverse(inRe, inIm, out) {
        re.fill(0);
        im.fill(0);
        re[0] = inRe[0];
        for (let m = 1; m <= pairMax; m++) {
          re[m] = inRe[m];
          im[m] = -inIm[m];
          re[n - m] = inRe[m];
          im[n - m] = inIm[m];
        }
        if (even) re[n >> 1] = inRe[n >> 1];
        fftRadix2(re, im, false);
        for (let k = 0; k < n; k++) out[k] = re[k];
      },
    };
  }

  // Bluestein chirp-z algorithm for arbitrary non-power-of-2 N.
  const mLen = nextPowerOfTwo(2 * n - 1);
  const chirpRe = new Float64Array(n);
  const chirpIm = new Float64Array(n);
  const bRe = new Float64Array(mLen);
  const bIm = new Float64Array(mLen);
  const aRe = new Float64Array(mLen);
  const aIm = new Float64Array(mLen);
  const fullRe = new Float64Array(n);
  const fullIm = new Float64Array(n);

  for (let k = 0; k < n; k++) {
    const mod = (k * k) % (2 * n);
    const angle = (Math.PI * mod) / n;
    chirpRe[k] = Math.cos(angle);
    chirpIm[k] = -Math.sin(angle);
  }
  bRe[0] = 1;
  bIm[0] = 0;
  for (let k = 1; k < n; k++) {
    bRe[k] = chirpRe[k];
    bIm[k] = -chirpIm[k];
    bRe[mLen - k] = chirpRe[k];
    bIm[mLen - k] = -chirpIm[k];
  }
  fftRadix2(bRe, bIm, false);

  return {
    n,
    transform(row, outRe, outIm, mCount) {
      aRe.fill(0);
      aIm.fill(0);
      for (let k = 0; k < n; k++) {
        const v = row[k];
        aRe[k] = v * chirpRe[k];
        aIm[k] = v * chirpIm[k];
      }
      fftRadix2(aRe, aIm, false);
      for (let i = 0; i < mLen; i++) {
        const tRe = aRe[i] * bRe[i] - aIm[i] * bIm[i];
        const tIm = aRe[i] * bIm[i] + aIm[i] * bRe[i];
        aRe[i] = tRe;
        aIm[i] = tIm;
      }
      fftRadix2(aRe, aIm, true);
      for (let m = 0; m < mCount; m++) {
        const cRe = aRe[m];
        const cIm = aIm[m];
        outRe[m] = (cRe * chirpRe[m] - cIm * chirpIm[m]) * invN;
        outIm[m] = (cRe * chirpIm[m] + cIm * chirpRe[m]) * invN;
      }
    },
    inverse(inRe, inIm, out) {
      fullRe.fill(0);
      fullIm.fill(0);
      fullRe[0] = inRe[0];
      for (let m = 1; m <= pairMax; m++) {
        fullRe[m] = inRe[m];
        fullIm[m] = -inIm[m];
        fullRe[n - m] = inRe[m];
        fullIm[n - m] = inIm[m];
      }
      if (even) fullRe[n >> 1] = inRe[n >> 1];
      aRe.fill(0);
      aIm.fill(0);
      for (let k = 0; k < n; k++) {
        aRe[k] = fullRe[k] * chirpRe[k] - fullIm[k] * chirpIm[k];
        aIm[k] = fullRe[k] * chirpIm[k] + fullIm[k] * chirpRe[k];
      }
      fftRadix2(aRe, aIm, false);
      for (let i = 0; i < mLen; i++) {
        const tRe = aRe[i] * bRe[i] - aIm[i] * bIm[i];
        const tIm = aRe[i] * bIm[i] + aIm[i] * bRe[i];
        aRe[i] = tRe;
        aIm[i] = tIm;
      }
      fftRadix2(aRe, aIm, true);
      for (let k = 0; k < n; k++) {
        out[k] = aRe[k] * chirpRe[k] - aIm[k] * chirpIm[k];
      }
    },
  };
}

// Partial-pivoted Gaussian elimination solving A * X = B for n x n matrix A and n x m RHS B.
// Returns X (n x m Float64Array) or null if A is numerically singular.
function solveLinearSystem(A, B, n, m) {
  const mat = new Float64Array(A);
  const rhs = new Float64Array(B);
  let maxAbs = 0;
  for (let i = 0; i < n * n; i++) {
    const v = Math.abs(mat[i]);
    if (v > maxAbs) maxAbs = v;
  }
  const eps = 1e-12 * Math.max(1, maxAbs);

  for (let col = 0; col < n; col++) {
    let pivRow = col;
    let pivAbs = Math.abs(mat[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(mat[r * n + col]);
      if (v > pivAbs) { pivAbs = v; pivRow = r; }
    }
    if (!(pivAbs > eps)) return null;
    if (pivRow !== col) {
      for (let j = col; j < n; j++) {
        const tmp = mat[col * n + j];
        mat[col * n + j] = mat[pivRow * n + j];
        mat[pivRow * n + j] = tmp;
      }
      for (let j = 0; j < m; j++) {
        const tmp = rhs[col * m + j];
        rhs[col * m + j] = rhs[pivRow * m + j];
        rhs[pivRow * m + j] = tmp;
      }
    }
    const invPiv = 1 / mat[col * n + col];
    const pivOff = col * n;
    const rhsPivOff = col * m;
    for (let r = col + 1; r < n; r++) {
      const factor = mat[r * n + col] * invPiv;
      if (factor === 0) continue;
      const rOff = r * n;
      for (let j = col + 1; j < n; j++) mat[rOff + j] -= factor * mat[pivOff + j];
      const rhsROff = r * m;
      for (let j = 0; j < m; j++) rhs[rhsROff + j] -= factor * rhs[rhsPivOff + j];
    }
  }

  for (let r = n - 1; r >= 0; r--) {
    const invDiag = 1 / mat[r * n + r];
    const rOff = r * n;
    const rhsROff = r * m;
    for (let j = 0; j < m; j++) {
      let sum = rhs[rhsROff + j];
      for (let c = r + 1; c < n; c++) sum -= mat[rOff + c] * rhs[c * m + j];
      rhs[rhsROff + j] = sum * invDiag;
    }
  }
  return rhs;
}

function maxMatrixAmplification(C, rows, cols) {
  let maxNorm2 = 0;
  for (let i = 0; i < rows; i++) {
    let norm2 = 0;
    const off = i * cols;
    for (let k = 0; k < cols; k++) {
      const v = C[off + k];
      norm2 += v * v;
    }
    if (norm2 > maxNorm2) maxNorm2 = norm2;
  }
  return Math.sqrt(cols * maxNorm2);
}

function wrapAnglePi(a) {
  let x = (a + Math.PI) % TAU;
  if (x < 0) x += TAU;
  return x - Math.PI;
}

// Precomputed-twiddle radix-2 forward FFT for power-of-2 lengths.
function createRadix2ForwardFft(n) {
  const bitRev = new Int32Array(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    bitRev[i] = j;
  }
  const halfN = n >> 1;
  const cosTab = new Float64Array(halfN);
  const sinTab = new Float64Array(halfN);
  for (let k = 0; k < halfN; k++) {
    const ang = (-TAU * k) / n;
    cosTab[k] = Math.cos(ang);
    sinTab[k] = Math.sin(ang);
  }
  return function runForward(re, im) {
    for (let i = 1; i < n; i++) {
      const j = bitRev[i];
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        for (let k = 0, idx = 0; k < half; k++, idx += step) {
          const wRe = cosTab[idx];
          const wIm = sinTab[idx];
          const i = start + k;
          const j = i + half;
          const uRe = re[i];
          const uIm = im[i];
          const vRe = re[j] * wRe - im[j] * wIm;
          const vIm = re[j] * wIm + im[j] * wRe;
          re[i] = uRe + vRe;
          im[i] = uIm + vIm;
          re[j] = uRe - vRe;
          im[j] = uIm - vIm;
        }
      }
    }
  };
}

// 1-D Gaussian-windowed NUFFT (Greengard & Lee 2004, R >= 2 oversampling, 31-tap spread)
// paired with weighted CGLS on the exact adjoint A^* W. Solves smooth drifts, alternating
// offsets, and large nonuniform grids (N = 513, 520, 4096, ...) in O(N log N) to ~1e-14.
function createNufftCglsPlan(phiArr, phiRef, weights, fitMmax) {
  const n = phiArr.length;
  const gridMmax = Math.floor(n / 2);
  const evenFull = n % 2 === 0 && fitMmax === gridMmax;
  const pairMax = evenFull ? fitMmax - 1 : fitMmax;
  const full = fitMmax + 1;
  const Nf = nextPowerOfTwo(Math.max(64, 2 * n));
  const mask = Nf - 1;
  const h = TAU / Nf;
  const halfW = 15;
  const width = 2 * halfW + 1;
  const tau = (Math.SQRT2 * Math.PI * halfW) / (Nf * Nf);
  const inv4tau = 1 / (4 * tau);
  const scaleKer = h / Math.sqrt(4 * Math.PI * tau);

  const deconv = new Float64Array(full);
  for (let m = 0; m < full; m++) deconv[m] = Math.exp(tau * m * m);

  const baseIdx = new Int32Array(n);
  const kerW = new Float64Array(n * width);
  for (let k = 0; k < n; k++) {
    let psi = (phiArr[k] - phiRef) % TAU;
    if (psi < 0) psi += TAU;
    const pos = psi / h;
    const j0 = Math.round(pos);
    baseIdx[k] = (j0 - halfW) & mask;
    const off = k * width;
    for (let t = -halfW; t <= halfW; t++) {
      const dx = (pos - (j0 + t)) * h;
      kerW[off + (t + halfW)] = scaleKer * Math.exp(-dx * dx * inv4tau);
    }
  }

  const fft = createRadix2ForwardFft(Nf);
  const gridRe = new Float64Array(Nf);
  const gridIm = new Float64Array(Nf);

  const applyA = (cRe, cIm, out) => {
    gridRe.fill(0);
    gridIm.fill(0);
    gridRe[0] = cRe[0] * deconv[0];
    for (let m = 1; m <= pairMax; m++) {
      const dc = deconv[m];
      const cr = cRe[m] * dc;
      const ci = cIm[m] * dc;
      gridRe[m] = cr;
      gridIm[m] = -ci;
      gridRe[Nf - m] = cr;
      gridIm[Nf - m] = ci;
    }
    if (evenFull) {
      const val = 0.5 * cRe[fitMmax] * deconv[fitMmax];
      gridRe[fitMmax] = val;
      gridRe[Nf - fitMmax] = val;
    }
    fft(gridRe, gridIm);
    for (let k = 0; k < n; k++) {
      const b = baseIdx[k];
      const off = k * width;
      let sum = 0;
      if (b + width <= Nf) {
        for (let t = 0; t < width; t++) sum += kerW[off + t] * gridRe[b + t];
      } else {
        for (let t = 0; t < width; t++) sum += kerW[off + t] * gridRe[(b + t) & mask];
      }
      out[k] = sum;
    }
  };

  const applyAtW = (r, oRe, oIm) => {
    gridRe.fill(0);
    gridIm.fill(0);
    for (let k = 0; k < n; k++) {
      const y = weights[k] * r[k];
      if (y === 0) continue;
      const b = baseIdx[k];
      const off = k * width;
      if (b + width <= Nf) {
        for (let t = 0; t < width; t++) gridRe[b + t] += kerW[off + t] * y;
      } else {
        for (let t = 0; t < width; t++) gridRe[(b + t) & mask] += kerW[off + t] * y;
      }
    }
    fft(gridRe, gridIm);
    oRe[0] = gridRe[0] * deconv[0];
    oIm[0] = 0;
    for (let m = 1; m <= pairMax; m++) {
      const dc = deconv[m];
      oRe[m] = gridRe[m] * dc;
      oIm[m] = gridIm[m] * dc;
    }
    if (evenFull) {
      oRe[fitMmax] = gridRe[fitMmax] * deconv[fitMmax];
      oIm[fitMmax] = 0;
    }
  };

  const normC2 = (aRe, aIm) => {
    let s = aRe[0] * aRe[0];
    for (let m = 1; m <= pairMax; m++) s += 2 * (aRe[m] * aRe[m] + aIm[m] * aIm[m]);
    if (evenFull) s += aRe[fitMmax] * aRe[fitMmax];
    return s;
  };

  const cRe = new Float64Array(full);
  const cIm = new Float64Array(full);
  const res = new Float64Array(n);
  const gRe = new Float64Array(full);
  const gIm = new Float64Array(full);
  const pRe = new Float64Array(full);
  const pIm = new Float64Array(full);
  const q = new Float64Array(n);

  const solve = (row, outRe, outIm, mCount, maxIters = 40) => {
    let bNorm2 = 0;
    for (let k = 0; k < n; k++) bNorm2 += weights[k] * row[k] * row[k];
    if (bNorm2 === 0) {
      for (let m = 0; m < mCount; m++) { outRe[m] = 0; outIm[m] = 0; }
      return { converged: true, iters: 0, cNorm2: 0, bNorm2: 0 };
    }
    cRe.fill(0);
    cIm.fill(0);
    res.set(row);
    applyAtW(res, gRe, gIm);
    pRe.set(gRe);
    pIm.set(gIm);
    const gamma0 = normC2(gRe, gIm);
    if (!(gamma0 > 0)) {
      for (let m = 0; m < mCount; m++) { outRe[m] = 0; outIm[m] = 0; }
      return { converged: true, iters: 0, cNorm2: 0, bNorm2 };
    }
    let gamma = gamma0;
    let converged = false;
    let iters = 0;
    for (let it = 0; it < maxIters; it++) {
      iters = it + 1;
      applyA(pRe, pIm, q);
      let qWq = 0;
      for (let k = 0; k < n; k++) qWq += weights[k] * q[k] * q[k];
      if (!(qWq > 0)) break;
      const alpha = gamma / qWq;
      for (let m = 0; m < full; m++) {
        cRe[m] += alpha * pRe[m];
        cIm[m] += alpha * pIm[m];
      }
      let resW2 = 0;
      for (let k = 0; k < n; k++) {
        res[k] -= alpha * q[k];
        resW2 += weights[k] * res[k] * res[k];
      }
      if (resW2 <= 1e-26 * bNorm2) { converged = true; break; }
      applyAtW(res, gRe, gIm);
      const gammaNew = normC2(gRe, gIm);
      if (gammaNew <= 1e-26 * gamma0) { converged = true; break; }
      const beta = gammaNew / gamma;
      for (let m = 0; m < full; m++) {
        pRe[m] = gRe[m] + beta * pRe[m];
        pIm[m] = gIm[m] + beta * pIm[m];
      }
      gamma = gammaNew;
    }
    const limit = Math.min(mCount, full);
    for (let m = 0; m < limit; m++) {
      outRe[m] = cRe[m];
      outIm[m] = m === 0 || (evenFull && m === fitMmax) ? 0 : cIm[m];
    }
    for (let m = limit; m < mCount; m++) {
      outRe[m] = 0;
      outIm[m] = 0;
    }
    return { converged, iters, cNorm2: normC2(cRe, cIm), bNorm2 };
  };

  return { fitMmax, pairMax, evenFull, full, applyA, normC2, solve };
}

function verifyNufftCglsPlan(plan, nphi, maxAmp) {
  const { fitMmax, pairMax, evenFull, full, applyA, normC2, solve } = plan;
  const cTrueRe = new Float64Array(full);
  const cTrueIm = new Float64Array(full);
  cTrueRe[0] = 0.5;
  if (pairMax >= 1) { cTrueRe[1] = 0.35; cTrueIm[1] = -0.25; }
  const mMid = Math.floor(pairMax / 2);
  if (mMid >= 2) { cTrueRe[mMid] = -0.3; cTrueIm[mMid] = 0.4; }
  if (pairMax >= 2) { cTrueRe[pairMax] = 0.4; cTrueIm[pairMax] = 0.3; }
  if (pairMax >= 3) { cTrueRe[pairMax - 1] = -0.2; cTrueIm[pairMax - 1] = 0.35; }
  if (evenFull) cTrueRe[fitMmax] = 0.45;

  const probeRow = new Float64Array(nphi);
  const solRe = new Float64Array(full);
  const solIm = new Float64Array(full);
  applyA(cTrueRe, cTrueIm, probeRow);
  const stA = solve(probeRow, solRe, solIm, full, 30);
  if (!stA.converged) return false;
  for (let m = 0; m < full; m++) {
    solRe[m] -= cTrueRe[m];
    solIm[m] -= cTrueIm[m];
  }
  const relErr = Math.sqrt(normC2(solRe, solIm) / Math.max(1e-30, normC2(cTrueRe, cTrueIm)));
  if (!(relErr <= 1e-10)) return false;

  const noiseRow = new Float64Array(nphi);
  for (let k = 0; k < nphi; k++) {
    noiseRow[k] = Math.sin(1234.5678 * (k + 1)) + 0.5 * Math.cos(987.6543 * (k + 1));
  }
  const stB = solve(noiseRow, solRe, solIm, full, 35);
  if (!stB.converged || !(stB.bNorm2 > 0)) return false;
  return Math.sqrt(stB.cNorm2 / stB.bNorm2) <= maxAmp;
}

const _f32UlpBuf = new Float32Array(1);
const _u32UlpBuf = new Uint32Array(_f32UlpBuf.buffer);

function float32Ulp(x) {
  const ax = Math.abs(x);
  if (!Number.isFinite(ax) || ax === 0) return 1.401298464324817e-45;
  _f32UlpBuf[0] = ax;
  const f0 = _f32UlpBuf[0];
  _u32UlpBuf[0] += 1;
  return _f32UlpBuf[0] - f0;
}

function isFloat32RoundedRegularGrid(phiArr, step, phiMean, phiMid, maxDelta) {
  const n = phiArr.length;
  // Genuine float32 rounding of a uniform grid on [-2*pi, 2*pi] has <= 0.5 ulp(2*pi) ~= 2.38e-7 rad
  // (or <= ~3.5e-7 rad for float32-stepped k * f32(step)).
  if (!(maxDelta <= 5e-7)) return false;
  for (let k = 0; k < n; k++) {
    if (Math.fround(phiArr[k]) !== phiArr[k]) return false;
  }
  const exactOrigins = [phiArr[0]];
  for (const base of [0, 0.5 * step, -Math.PI, -Math.PI + 0.5 * step]) {
    if (Math.abs(wrapAnglePi(phiMid - base)) <= 1e-5 && !exactOrigins.includes(base)) {
      exactOrigins.push(base);
    }
  }
  const stepF32 = Math.fround(step);
  // Exact bit-for-bit float32 match against regular origins (exact step or float32 step).
  for (const origin of exactOrigins) {
    for (const s of [step, stepF32]) {
      let allExact = true;
      for (let k = 0; k < n; k++) {
        const uk = phiArr[k] - wrapAnglePi(phiArr[k] - (origin + s * k));
        if (phiArr[k] !== Math.fround(uk)) {
          allExact = false;
          break;
        }
      }
      if (allExact) return true;
    }
  }
  // Arbitrary constant offset rounded to float32: every node stays within float32 rounding error
  // (0.55 ULP + small origin-estimation slack) and within 1 ULP of Math.fround(uk).
  for (const origin of [phiMid, phiMean]) {
    let withinRounding = true;
    for (let k = 0; k < n; k++) {
      const uk = phiArr[k] - wrapAnglePi(phiArr[k] - (origin + step * k));
      const u = float32Ulp(uk);
      if (Math.abs(phiArr[k] - uk) > 0.55 * u + 2e-8 || Math.abs(phiArr[k] - Math.fround(uk)) > 1.0001 * u) {
        withinRounding = false;
        break;
      }
    }
    if (withinRounding) return true;
  }
  return false;
}

export function createAzimuthalPlan(phi, nphi) {
  const weights = longitudeWeights(phi, nphi);
  const maxM = Math.floor(nphi / 2);
  if (phi == null) {
    const fft = createRealFftPlan(nphi);
    return {
      uniform: true,
      weights,
      fitMmax: maxM,
      transform: fft.transform,
    };
  }

  const phiArr = Float64Array.from(phi, Number);
  const step = TAU / nphi;
  let minGap = Infinity;
  let maxGap = 0;
  for (let k = 0; k < nphi; k++) {
    const gap = k + 1 < nphi ? phiArr[k + 1] - phiArr[k] : phiArr[0] + TAU - phiArr[k];
    if (gap < minGap) minGap = gap;
    if (gap > maxGap) maxGap = gap;
  }

  // Global uniformity check: remove the best-fitting constant longitude offset (circular mean
  // plus minimax centering), then accept the ordinary FFT ONLY for genuinely uniform float64
  // grids (maxDelta <= 1e-12 rad) or coordinates matching a float32-rounded regular grid.
  // Any distinguishable coherent drift is routed through the nonuniform harmonic solver so weak
  // spectral tails are not contaminated by FFT phase leakage.
  let sumCos = 0;
  let sumSin = 0;
  for (let k = 0; k < nphi; k++) {
    const r = phiArr[k] - step * k;
    sumCos += Math.cos(r);
    sumSin += Math.sin(r);
  }
  const phiMean = (sumCos !== 0 || sumSin !== 0) ? Math.atan2(sumSin, sumCos) : phiArr[0];
  let minRes = Infinity;
  let maxRes = -Infinity;
  for (let k = 0; k < nphi; k++) {
    const d = wrapAnglePi(phiArr[k] - phiMean - step * k);
    if (d < minRes) minRes = d;
    if (d > maxRes) maxRes = d;
  }
  const phiRef = phiMean;
  const phiMid = phiMean + 0.5 * (minRes + maxRes);
  const maxDelta = 0.5 * (maxRes - minRes);

  const isUniform = minGap > 0 && (
    maxDelta <= 1e-12
    || isFloat32RoundedRegularGrid(phiArr, step, phiMean, phiMid, maxDelta)
  );
  if (isUniform) {
    const fft = createRealFftPlan(nphi);
    return {
      uniform: true,
      weights,
      fitMmax: maxM,
      transform: fft.transform,
    };
  }

  const pairMmax = Math.floor((nphi - 1) / 2);
  const hasNyquist = nphi % 2 === 0;
  const MAX_AMP = 50;

  // Tier 1: O(N log N) 1-D Gaussian NUFFT + weighted CGLS for medium/large well-spaced
  // nonuniform grids of ANY size (smooth drifts, alternating offsets, single-node shifts, etc.).
  // Verified via deterministic harmonic-recovery and amplification probes before acceptance.
  let bestNufft = null;
  if (nphi > 64 && minGap > 0) {
    const candidates = [];
    const pushCand = m => {
      if (Number.isInteger(m) && m >= 1 && m <= maxM && !candidates.includes(m)) candidates.push(m);
    };
    if (maxGap <= 1.4 * step && minGap >= 0.3 * step) {
      pushCand(maxM);
      if (hasNyquist) pushCand(pairMmax);
    }
    if (maxGap < Math.PI) {
      pushCand(Math.min(pairMmax, Math.floor((0.92 * Math.PI) / maxGap)));
      pushCand(Math.min(pairMmax, Math.floor((0.75 * Math.PI) / maxGap)));
    }
    for (const mCand of candidates) {
      const plan = createNufftCglsPlan(phiArr, phiRef, weights, mCand);
      if (verifyNufftCglsPlan(plan, nphi, MAX_AMP)) {
        bestNufft = plan;
        break;
      }
    }
    if (bestNufft && (bestNufft.fitMmax === maxM || nphi > 512)) {
      return {
        uniform: false,
        weights,
        fitMmax: bestNufft.fitMmax,
        transform(row, outRe, outIm, mCount) {
          bestNufft.solve(row, outRe, outIm, mCount, 40);
        },
      };
    }
  }

  // Tier 2 & 3: Dense trigonometric harmonic fit for small/irregular grids (nphi <= 512)
  // or extreme-gap ill-conditioned grids. Reports the exact fitted cutoff fitMmax.
  const psi = new Float64Array(nphi);
  for (let k = 0; k < nphi; k++) psi[k] = phiArr[k] - phiRef;

  const buildBasis = (mPair, includeNyquist) => {
    const ncols = 1 + 2 * mPair + (includeNyquist ? 1 : 0);
    const A = new Float64Array(nphi * ncols);
    for (let k = 0; k < nphi; k++) {
      const off = k * ncols;
      A[off] = 1;
      for (let m = 1; m <= mPair; m++) {
        const ang = m * psi[k];
        A[off + 2 * m - 1] = 2 * Math.cos(ang);
        A[off + 2 * m] = -2 * Math.sin(ang);
      }
      if (includeNyquist) A[off + ncols - 1] = Math.cos(maxM * psi[k]);
    }
    return { A, ncols };
  };

  let coeffsMat = null;
  let fitPairM = 0;
  let fitNyquist = false;

  if (nphi <= 512) {
    const { A } = buildBasis(pairMmax, hasNyquist);
    const I = new Float64Array(nphi * nphi);
    for (let i = 0; i < nphi; i++) I[i * nphi + i] = 1;
    const inv = solveLinearSystem(A, I, nphi, nphi);
    if (inv && maxMatrixAmplification(inv, nphi, nphi) <= MAX_AMP) {
      coeffsMat = inv;
      fitPairM = pairMmax;
      fitNyquist = hasNyquist;
    }
  }

  if (!coeffsMat && bestNufft) {
    return {
      uniform: false,
      weights,
      fitMmax: bestNufft.fitMmax,
      transform(row, outRe, outIm, mCount) {
        bestNufft.solve(row, outRe, outIm, mCount, 40);
      },
    };
  }

  if (!coeffsMat) {
    let mTry = Math.min(pairMmax, 128);
    while (mTry >= 1) {
      const { A, ncols } = buildBasis(mTry, false);
      const G = new Float64Array(ncols * ncols);
      const R = new Float64Array(ncols * nphi);
      for (let k = 0; k < nphi; k++) {
        const wk = weights[k];
        const aOff = k * ncols;
        for (let i = 0; i < ncols; i++) {
          const wAi = wk * A[aOff + i];
          R[i * nphi + k] = wAi;
          const gOff = i * ncols;
          for (let j = i; j < ncols; j++) {
            G[gOff + j] += wAi * A[aOff + j];
          }
        }
      }
      for (let i = 0; i < ncols; i++) {
        for (let j = 0; j < i; j++) G[i * ncols + j] = G[j * ncols + i];
      }
      const sol = solveLinearSystem(G, R, ncols, nphi);
      if (sol && maxMatrixAmplification(sol, ncols, nphi) <= MAX_AMP) {
        coeffsMat = sol;
        fitPairM = mTry;
        fitNyquist = false;
        break;
      }
      mTry = mTry > 1 ? Math.floor(mTry * 0.7) : 0;
    }
  }

  const fitMmax = fitNyquist ? maxM : fitPairM;
  const wRe = new Float64Array((fitMmax + 1) * nphi);
  const wIm = new Float64Array((fitMmax + 1) * nphi);
  if (coeffsMat) {
    for (let k = 0; k < nphi; k++) wRe[k] = coeffsMat[k];
    for (let m = 1; m <= fitPairM; m++) {
      const dstOff = m * nphi;
      const reOff = (2 * m - 1) * nphi;
      const imOff = (2 * m) * nphi;
      for (let k = 0; k < nphi; k++) {
        wRe[dstOff + k] = coeffsMat[reOff + k];
        wIm[dstOff + k] = coeffsMat[imOff + k];
      }
    }
    if (fitNyquist) {
      const dstOff = maxM * nphi;
      const srcOff = (nphi - 1) * nphi;
      for (let k = 0; k < nphi; k++) wRe[dstOff + k] = coeffsMat[srcOff + k];
    }
  } else {
    for (let k = 0; k < nphi; k++) wRe[k] = weights[k];
  }

  return {
    uniform: false,
    weights,
    fitMmax,
    transform(row, outRe, outIm, mCount) {
      const limit = Math.min(mCount, fitMmax + 1);
      let sum0 = 0;
      for (let k = 0; k < nphi; k++) sum0 += wRe[k] * row[k];
      outRe[0] = sum0;
      outIm[0] = 0;
      for (let m = 1; m < limit; m++) {
        let re = 0;
        let im = 0;
        const rowOff = m * nphi;
        for (let k = 0; k < nphi; k++) {
          const v = row[k];
          re += wRe[rowOff + k] * v;
          im += wIm[rowOff + k] * v;
        }
        outRe[m] = re;
        outIm[m] = im;
      }
      for (let m = limit; m < mCount; m++) {
        outRe[m] = 0;
        outIm[m] = 0;
      }
    },
  };
}

// Precompute log-constants for the diagonal seed P_m^m(x) = exp(seedLog[m]) * sin(theta)^m
// normalized so (1/2) * int_{-1}^1 [P_l^m(x)]^2 dx = 1.
function makeSeedLogConstants(mmax) {
  const seedLog = new Float64Array(mmax + 1);
  seedLog[0] = 0;
  for (let m = 1; m <= mmax; m++) {
    seedLog[m] = seedLog[m - 1] + 0.5 * Math.log((2 * m + 1) / (2 * m));
  }
  return seedLog;
}

// Compute unit-sphere-orthonormal P_l^m(x) for l = m..lmax at a single latitude (x, sinTheta)
// using Holmes-Featherstone scaling to prevent underflow at large m near the poles.
// Returns the first index k where P_{m+k}^m is non-zero (or len if all underflowed).
function fillLegendreColumn(m, lmax, x, sinTheta, seedLogM, aCoeff, bCoeff, out) {
  const len = lmax - m + 1;
  out.fill(0, 0, len);
  if (m > 0 && sinTheta <= 0) return len;

  let ex = 0;
  let firstNz = len;
  let pPrev;
  if (m === 0) {
    pPrev = 1;
  } else {
    const lnVal = seedLogM + m * Math.log(sinTheta);
    if (lnVal >= -600) {
      pPrev = Math.exp(lnVal);
    } else {
      ex = Math.ceil((-lnVal - 600) / LOG_SCALE);
      pPrev = Math.exp(lnVal + ex * LOG_SCALE);
    }
  }
  if (ex === 0) {
    out[0] = pPrev;
    firstNz = 0;
  }
  if (len === 1) return firstNz;

  let pCur = Math.sqrt(2 * m + 3) * x * pPrev;
  while (ex > 0 && Math.max(Math.abs(pCur), Math.abs(pPrev)) > 1e100) {
    pCur *= INV_SCALE;
    pPrev *= INV_SCALE;
    ex -= 1;
  }
  if (ex === 0) {
    out[1] = pCur;
    if (firstNz === len) firstNz = 1;
  }

  for (let k = 2; k < len; k++) {
    const pNext = aCoeff[k] * x * pCur - bCoeff[k] * pPrev;
    pPrev = pCur;
    pCur = pNext;
    while (ex > 0 && Math.max(Math.abs(pCur), Math.abs(pPrev)) > 1e100) {
      pCur *= INV_SCALE;
      pPrev *= INV_SCALE;
      ex -= 1;
    }
    if (ex === 0) {
      out[k] = pCur;
      if (firstNz === len) firstNz = k;
    }
  }
  return firstNz;
}

function buildRecurrenceCoeffs(m, lmax, aCoeff, bCoeff) {
  const len = lmax - m + 1;
  for (let k = 2; k < len; k++) {
    const l = m + k;
    const denom = (l - m) * (l + m);
    aCoeff[k] = Math.sqrt(((2 * l - 1) * (2 * l + 1)) / denom);
    bCoeff[k] = Math.sqrt(((2 * l + 1) * (l - m - 1) * (l + m - 1)) / ((2 * l - 3) * denom));
  }
}

function buildVectorRecurrenceCoeffs(m, lmax, aCoeff, bCoeff, cCoeff, invSqrtLL1) {
  buildRecurrenceCoeffs(m, lmax, aCoeff, bCoeff);
  const len = lmax - m + 1;
  for (let k = 0; k < len; k++) {
    const l = m + k;
    cCoeff[k] = k === 0 ? 0 : Math.sqrt(((2 * l + 1) * (l - m) * (l + m)) / (2 * l - 1));
    invSqrtLL1[k] = l > 0 ? 1 / Math.sqrt(l * (l + 1)) : 0;
  }
}

// Evaluate unit-sphere-orthonormal P_l^m(cos theta), D_l^m = dP_l^m/dtheta,
// and H_l^m = (m / sin theta) * P_l^m for l = m..lmax at one latitude,
// including exact finite pole limits at sin(theta) = 0 for m = 1.
function fillVectorBasisColumn(m, lmax, x, sinTheta, seedLogM, aCoeff, bCoeff, cCoeff, pCol, dCol, hCol) {
  const len = lmax - m + 1;
  dCol.fill(0, 0, len);
  hCol.fill(0, 0, len);

  if (sinTheta <= 0) {
    if (m === 0) {
      return fillLegendreColumn(0, lmax, x, 0, seedLogM, aCoeff, bCoeff, pCol);
    }
    pCol.fill(0, 0, len);
    if (m === 1) {
      const south = x < 0;
      for (let k = 0; k < len; k++) {
        const l = 1 + k;
        const mag = 0.5 * Math.sqrt((2 * l + 1) * l * (l + 1));
        if (south) {
          hCol[k] = (k & 1) ? -mag : mag;
          dCol[k] = (k & 1) ? mag : -mag;
        } else {
          hCol[k] = mag;
          dCol[k] = mag;
        }
      }
      return 0;
    }
    return len;
  }

  const firstNz = fillLegendreColumn(m, lmax, x, sinTheta, seedLogM, aCoeff, bCoeff, pCol);
  if (firstNz >= len) return len;
  const invSin = 1 / sinTheta;
  const mInvSin = m * invSin;
  for (let k = firstNz; k < len; k++) {
    const l = m + k;
    if (l === 0) continue;
    const pk = pCol[k];
    hCol[k] = mInvSin * pk;
    const pPrev = k === 0 ? 0 : pCol[k - 1];
    dCol[k] = (l * x * pk - cCoeff[k] * pPrev) * invSin;
  }
  return firstNz;
}

export function resolveSpectrumLmax(ntheta, nphi, quad, requestedLmax = 0) {
  const nyquistPhi = Math.floor((nphi - 1) / 2);
  const maxExact = Math.max(0, Math.min(quad.exactLmax, nyquistPhi));
  const req = Math.round(Number(requestedLmax) || 0);
  if (req <= 0) return maxExact;
  return Math.max(1, Math.min(req, maxExact));
}

// Core multi-shell spherical harmonic analyzer. Evaluates associated Legendre functions
// once per (m, latitude) across a chunk of radial shells for high speed and low memory.
function computeShellsSpectrum({
  ntheta, nphi, shellCount, readValue, quad, azPlan, lmax, radialWeights, includeRadialMaps = false,
}, report = () => {}) {
  const gridMmax = Math.floor(nphi / 2);
  const fitMmax = Number.isInteger(azPlan.fitMmax) ? Math.min(gridMmax, Math.max(0, azPlan.fitMmax)) : gridMmax;
  const pmMax = fitMmax;
  const pmCount = pmMax + 1;
  const shtMmax = Math.min(lmax, Math.floor((nphi - 1) / 2), fitMmax);
  const shtMCount = shtMmax + 1;
  const lCount = lmax + 1;
  const completeLmax = Math.min(lmax, shtMmax);
  const ordersTruncated = pmMax < gridMmax;
  const incompleteDegrees = lmax > completeLmax;

  const Pl = new Float64Array(lCount);
  const PlSym = new Float64Array(lCount);
  const PlAsym = new Float64Array(lCount);
  const Pm = new Float64Array(pmCount);
  const radialMeanSq = new Float64Array(shellCount);
  const radialSampledMeanSq = new Float64Array(shellCount);
  const radialFittedMeanSq = new Float64Array(shellCount);
  const radialPl = includeRadialMaps ? new Float64Array(shellCount * lCount) : null;
  const radialPm = includeRadialMaps ? new Float64Array(shellCount * pmCount) : null;

  let sampledMeanSq = 0;
  let fittedMeanSq = 0;
  let zonalPower = 0;

  const { cosTheta, sinTheta, weights: latWeights, symmetric } = quad;
  const nPairs = Math.floor(ntheta / 2);
  const hasMid = symmetric && ntheta % 2 === 1;
  const latRows = symmetric ? nPairs + (hasMid ? 1 : 0) : ntheta;

  const CHUNK = Math.min(shellCount, 32);
  const rowBuf = new Float64Array(nphi);
  const fftRe = new Float64Array(pmCount);
  const fftIm = new Float64Array(pmCount);

  // Per-chunk storage of azimuthal Fourier coefficients indexed by [m][chunkShell][latRow].
  const chunkSize = CHUNK * latRows;
  const evenRe = new Float64Array(shtMCount * chunkSize);
  const evenIm = new Float64Array(shtMCount * chunkSize);
  const oddRe = symmetric ? new Float64Array(shtMCount * nPairs * CHUNK) : null;
  const oddIm = symmetric ? new Float64Array(shtMCount * nPairs * CHUNK) : null;
  const tempRe = symmetric ? new Float64Array(ntheta * shtMCount) : null;
  const tempIm = symmetric ? new Float64Array(ntheta * shtMCount) : null;

  const seedLog = makeSeedLogConstants(shtMmax);
  const aCoeff = new Float64Array(lCount);
  const bCoeff = new Float64Array(lCount);
  const pCol = new Float64Array(lCount);
  const cReChunk = new Float64Array(CHUNK * lCount);
  const cImChunk = new Float64Array(CHUNK * lCount);
  const phiWeights = azPlan.weights;
  // On uniform even-N grids, the Nyquist mode cos(M*phi_k) = (-1)^k has discrete mean square A^2
  // (mu = 1, matching discrete Parseval). On nonuniform even-N grids, the harmonic fit represents
  // the continuous cosine A*cos(M*psi), whose continuous longitude mean square is A^2 / 2 (mu = 0.5).
  const nyquistMu = azPlan.uniform ? 1 : 0.5;

  const totalSteps = Math.ceil(shellCount / CHUNK) * shtMCount;
  let completedSteps = 0;

  for (let s0 = 0; s0 < shellCount; s0 += CHUNK) {
    const sLen = Math.min(CHUNK, shellCount - s0);

    // Pass 1: Azimuthal transform, sampled & fitted angular mean-square, and P(m) for shells [s0 .. s0 + sLen - 1].
    for (let cs = 0; cs < sLen; cs++) {
      const s = s0 + cs;
      const rw = radialWeights[s];
      let shellSampledMeanSq = 0;
      let shellFittedMeanSq = 0;
      const shellPmOffset = includeRadialMaps ? s * pmCount : 0;

      for (let it = 0; it < ntheta; it++) {
        const wLatHalf = 0.5 * latWeights[it];
        let rowSq = 0;
        for (let ip = 0; ip < nphi; ip++) {
          const v = readValue(s, it, ip);
          if (!Number.isFinite(v)) {
            throw new Error("Cannot compute spectrum of a field containing non-finite values.");
          }
          rowBuf[ip] = v;
          rowSq += phiWeights[ip] * v * v;
        }
        shellSampledMeanSq += wLatHalf * rowSq;
        azPlan.transform(rowBuf, fftRe, fftIm, pmCount);

        for (let m = 0; m < pmCount; m++) {
          const mu = m === 0 ? 1 : (nphi % 2 === 0 && m === gridMmax ? nyquistMu : 2);
          const p = mu * wLatHalf * (fftRe[m] * fftRe[m] + fftIm[m] * fftIm[m]);
          shellFittedMeanSq += p;
          Pm[m] += rw * p;
          if (includeRadialMaps) radialPm[shellPmOffset + m] += p;
        }

        if (symmetric) {
          const base = it * shtMCount;
          for (let m = 0; m < shtMCount; m++) {
            tempRe[base + m] = fftRe[m];
            tempIm[base + m] = fftIm[m];
          }
        } else {
          for (let m = 0; m < shtMCount; m++) {
            const dst = (m * sLen + cs) * latRows + it;
            evenRe[dst] = fftRe[m];
            evenIm[dst] = fftIm[m];
          }
        }
      }

      radialSampledMeanSq[s] = shellSampledMeanSq;
      radialFittedMeanSq[s] = shellFittedMeanSq;
      radialMeanSq[s] = ordersTruncated ? shellSampledMeanSq : shellFittedMeanSq;
      sampledMeanSq += rw * shellSampledMeanSq;
      fittedMeanSq += rw * shellFittedMeanSq;

      if (symmetric) {
        for (let m = 0; m < shtMCount; m++) {
          const evenShellBase = (m * sLen + cs) * latRows;
          const oddShellBase = (m * sLen + cs) * nPairs;
          for (let j = 0; j < nPairs; j++) {
            const k = ntheta - 1 - j;
            const nRe = tempRe[j * shtMCount + m];
            const nIm = tempIm[j * shtMCount + m];
            const sRe = tempRe[k * shtMCount + m];
            const sIm = tempIm[k * shtMCount + m];
            evenRe[evenShellBase + j] = nRe + sRe;
            evenIm[evenShellBase + j] = nIm + sIm;
            oddRe[oddShellBase + j] = nRe - sRe;
            oddIm[oddShellBase + j] = nIm - sIm;
          }
          if (hasMid) {
            evenRe[evenShellBase + nPairs] = tempRe[nPairs * shtMCount + m];
            evenIm[evenShellBase + nPairs] = tempIm[nPairs * shtMCount + m];
          }
        }
      }
    }

    // Pass 2: Shared-Legendre projection across all shells in this chunk.
    for (let m = 0; m < shtMCount; m++) {
      const len = lmax - m + 1;
      const mu = m === 0 ? 1 : 2;
      buildRecurrenceCoeffs(m, lmax, aCoeff, bCoeff);
      cReChunk.fill(0, 0, sLen * len);
      cImChunk.fill(0, 0, sLen * len);

      for (let j = 0; j < latRows; j++) {
        const firstNz = fillLegendreColumn(m, lmax, cosTheta[j], sinTheta[j], seedLog[m], aCoeff, bCoeff, pCol);
        if (firstNz >= len) continue;
        const wHalf = 0.5 * latWeights[j];

        if (symmetric) {
          const isMid = hasMid && j === nPairs;
          const firstEven = firstNz + (firstNz & 1);
          const firstOdd = firstNz + ((firstNz & 1) ? 0 : 1);
          for (let cs = 0; cs < sLen; cs++) {
            const evenIdx = (m * sLen + cs) * latRows + j;
            const eRe = wHalf * evenRe[evenIdx];
            const eIm = wHalf * evenIm[evenIdx];
            const cBase = cs * len;
            for (let k = firstEven; k < len; k += 2) {
              const p = pCol[k];
              cReChunk[cBase + k] += eRe * p;
              cImChunk[cBase + k] += eIm * p;
            }
            if (!isMid) {
              const oddIdx = (m * sLen + cs) * nPairs + j;
              const oRe = wHalf * oddRe[oddIdx];
              const oIm = wHalf * oddIm[oddIdx];
              for (let k = firstOdd; k < len; k += 2) {
                const p = pCol[k];
                cReChunk[cBase + k] += oRe * p;
                cImChunk[cBase + k] += oIm * p;
              }
            }
          }
        } else {
          for (let cs = 0; cs < sLen; cs++) {
            const idx = (m * sLen + cs) * latRows + j;
            const fRe = wHalf * evenRe[idx];
            const fIm = wHalf * evenIm[idx];
            const cBase = cs * len;
            for (let k = firstNz; k < len; k++) {
              const p = pCol[k];
              cReChunk[cBase + k] += fRe * p;
              cImChunk[cBase + k] += fIm * p;
            }
          }
        }
      }

      for (let cs = 0; cs < sLen; cs++) {
        const s = s0 + cs;
        const rw = radialWeights[s];
        const cBase = cs * len;
        const rPlOffset = includeRadialMaps ? s * lCount : 0;
        for (let k = 0; k < len; k++) {
          const l = m + k;
          const cr = cReChunk[cBase + k];
          const ci = cImChunk[cBase + k];
          const p = mu * (cr * cr + ci * ci);
          const wp = rw * p;
          Pl[l] += wp;
          if ((k & 1) === 0) PlSym[l] += wp;
          else PlAsym[l] += wp;
          if (m === 0) zonalPower += wp;
          if (includeRadialMaps) radialPl[rPlOffset + l] += p;
        }
      }

      completedSteps++;
      if (completedSteps % 8 === 0 || completedSteps === totalSteps) {
        report({ label: "Computing spectrum", fraction: completedSteps / Math.max(1, totalSteps) });
      }
    }
  }

  // Mauersberger-Lowes potential-field conversion: R(l) = ((2l + 1) / (l + 1)) * P_Br(l).
  const RlLowes = new Float64Array(lCount);
  let spectralSumL = 0;
  let symTotal = 0;
  let asymTotal = 0;
  for (let l = 0; l < lCount; l++) {
    spectralSumL += Pl[l];
    symTotal += PlSym[l];
    asymTotal += PlAsym[l];
    RlLowes[l] = ((2 * l + 1) / (l + 1)) * Pl[l];
  }
  let spectralSumM = 0;
  for (let m = 0; m < pmCount; m++) spectralSumM += Pm[m];

  // When the full azimuthal fit is available (!ordersTruncated), use the exact angular mean square
  // of that fitted representation (independent of lmax) so energy fractions stay consistent on
  // nonuniform grids where sampled node weights alias high-m amplitudes. When the fit is incomplete,
  // keep the full-field sampled estimate (never silently renormalizing to truncated modes).
  const spatialMeanSq = ordersTruncated ? sampledMeanSq : fittedMeanSq;
  const totalEnergyBasis = azPlan.uniform
    ? "uniform-grid"
    : ordersTruncated
      ? "sampled-estimate"
      : "harmonic-fit";

  const parsevalRatioL = spatialMeanSq > 0 ? spectralSumL / spatialMeanSq : 1;
  const parsevalRatioM = spatialMeanSq > 0 ? spectralSumM / spatialMeanSq : 1;
  // Full-field m=0 fraction agrees with P(m=0)/total regardless of manual lmax truncation.
  // Never clip fractions to 100% when an incomplete fit uses a sampled full-field estimate.
  const zonalFraction = spatialMeanSq > 0 ? Pm[0] / spatialMeanSq : 0;
  const fittedZonalFraction = spectralSumM > 0 ? Pm[0] / spectralSumM : 0;
  const retainedZonalFraction = spectralSumL > 0 ? zonalPower / spectralSumL : 0;
  const symFraction = spectralSumL > 0 ? symTotal / spectralSumL : 0;
  const asymFraction = spectralSumL > 0 ? asymTotal / spectralSumL : 0;
  const approximate = !azPlan.uniform || quad.kind === "cell-cos-theta";

  return {
    spectrum: true,
    vector: false,
    lmax,
    mmax: pmMax,
    gridMmax,
    shtMmax,
    completeLmax,
    ordersTruncated,
    incompleteDegrees,
    quadrature: quad.kind,
    phiUniform: azPlan.uniform,
    approximate,
    totalEnergyBasis,
    nyquistConvention: azPlan.uniform ? "discrete-uniform" : "continuous-cosine",
    ntheta,
    nphi,
    Pl,
    PlSym,
    PlAsym,
    RlLowes,
    Pm,
    spatialMeanSq,
    sampledMeanSq,
    fittedMeanSq,
    spectralSumL,
    spectralSumM,
    parsevalRatioL,
    parsevalRatioM,
    zonalFraction,
    fittedZonalFraction,
    retainedZonalFraction,
    symFraction,
    asymFraction,
    radialMeanSq,
    radialSampledMeanSq,
    radialFittedMeanSq,
    radialPl,
    radialPm,
  };
}

// Core multi-shell Vector Spherical Harmonic (VSH) energy analyzer for v = (v_r, v_theta, v_phi).
// Decomposes E = (1/2) <|v|^2> into exact orthonormal (Q, S, T) modes:
//   Poloidal E_pol(l, m) = (1/2) * mu_m * (|q_lm|^2 + |s_lm|^2)
//   Toroidal E_tor(l, m) = (1/2) * mu_m * |t_lm|^2
// Equatorial reflection parity (z -> -z):
//   Sym  (ES flow / quadrupole B): poloidal (l+m even) + toroidal (l+m odd)
//   Asym (EA flow / dipole B):     poloidal (l+m odd)  + toroidal (l+m even)
function computeVectorShellsSpectrum({
  ntheta, nphi, shellCount, readR, readT, readP, quad, azPlan, lmax, radialWeights,
  includeRadialMaps = false, energyKind = "vector",
}, report = () => {}) {
  const gridMmax = Math.floor(nphi / 2);
  const fitMmax = Number.isInteger(azPlan.fitMmax) ? Math.min(gridMmax, Math.max(0, azPlan.fitMmax)) : gridMmax;
  const pmMax = fitMmax;
  const pmCount = pmMax + 1;
  const shtMmax = Math.min(lmax, Math.floor((nphi - 1) / 2), fitMmax);
  const shtMCount = shtMmax + 1;
  const lCount = lmax + 1;
  const completeLmax = Math.min(lmax, shtMmax);
  const ordersTruncated = pmMax < gridMmax;
  const incompleteDegrees = lmax > completeLmax;

  const Pl = new Float64Array(lCount);
  const PlPol = new Float64Array(lCount);
  const PlTor = new Float64Array(lCount);
  const PlSym = new Float64Array(lCount);
  const PlAsym = new Float64Array(lCount);
  const computeLowesFromBr = energyKind === "ME";
  const RlLowes = computeLowesFromBr ? new Float64Array(lCount) : null;
  const RlLowesSym = computeLowesFromBr ? new Float64Array(lCount) : null;
  const RlLowesAsym = computeLowesFromBr ? new Float64Array(lCount) : null;
  const Pm = new Float64Array(pmCount);
  const PmPol = new Float64Array(pmCount);
  const PmTor = new Float64Array(pmCount);
  const PmSym = new Float64Array(pmCount);
  const PmAsym = new Float64Array(pmCount);
  const radialMeanSq = new Float64Array(shellCount);
  const radialSampledMeanSq = new Float64Array(shellCount);
  const radialFittedMeanSq = new Float64Array(shellCount);
  const radialPl = includeRadialMaps ? new Float64Array(shellCount * lCount) : null;
  const radialPm = includeRadialMaps ? new Float64Array(shellCount * pmCount) : null;

  let sampledMeanSq = 0;
  let fittedMeanSq = 0;
  let zonalPower = 0;

  const { cosTheta, sinTheta, weights: latWeights, symmetric } = quad;
  const nPairs = Math.floor(ntheta / 2);
  const hasMid = symmetric && ntheta % 2 === 1;
  const latRows = symmetric ? nPairs + (hasMid ? 1 : 0) : ntheta;

  const CHUNK = Math.min(shellCount, 16);
  const rowR = new Float64Array(nphi);
  const rowT = new Float64Array(nphi);
  const rowP = new Float64Array(nphi);
  const fftRRe = new Float64Array(pmCount);
  const fftRIm = new Float64Array(pmCount);
  const fftTRe = new Float64Array(pmCount);
  const fftTIm = new Float64Array(pmCount);
  const fftPRe = new Float64Array(pmCount);
  const fftPIm = new Float64Array(pmCount);

  const chunkEvenSize = CHUNK * latRows;
  const chunkOddSize = CHUNK * nPairs;
  const rEvenRe = new Float64Array(shtMCount * chunkEvenSize);
  const rEvenIm = new Float64Array(shtMCount * chunkEvenSize);
  const tEvenRe = new Float64Array(shtMCount * chunkEvenSize);
  const tEvenIm = new Float64Array(shtMCount * chunkEvenSize);
  const pEvenRe = new Float64Array(shtMCount * chunkEvenSize);
  const pEvenIm = new Float64Array(shtMCount * chunkEvenSize);

  const rOddRe = symmetric ? new Float64Array(shtMCount * chunkOddSize) : null;
  const rOddIm = symmetric ? new Float64Array(shtMCount * chunkOddSize) : null;
  const tOddRe = symmetric ? new Float64Array(shtMCount * chunkOddSize) : null;
  const tOddIm = symmetric ? new Float64Array(shtMCount * chunkOddSize) : null;
  const pOddRe = symmetric ? new Float64Array(shtMCount * chunkOddSize) : null;
  const pOddIm = symmetric ? new Float64Array(shtMCount * chunkOddSize) : null;

  const tempRRe = symmetric ? new Float64Array(ntheta * shtMCount) : null;
  const tempRIm = symmetric ? new Float64Array(ntheta * shtMCount) : null;
  const tempTRe = symmetric ? new Float64Array(ntheta * shtMCount) : null;
  const tempTIm = symmetric ? new Float64Array(ntheta * shtMCount) : null;
  const tempPRe = symmetric ? new Float64Array(ntheta * shtMCount) : null;
  const tempPIm = symmetric ? new Float64Array(ntheta * shtMCount) : null;

  const seedLog = makeSeedLogConstants(shtMmax);
  const aCoeff = new Float64Array(lCount);
  const bCoeff = new Float64Array(lCount);
  const cCoeff = new Float64Array(lCount);
  const invSqrtLL1 = new Float64Array(lCount);
  const pCol = new Float64Array(lCount);
  const dCol = new Float64Array(lCount);
  const hCol = new Float64Array(lCount);

  const qReChunk = new Float64Array(CHUNK * lCount);
  const qImChunk = new Float64Array(CHUNK * lCount);
  const sReChunk = new Float64Array(CHUNK * lCount);
  const sImChunk = new Float64Array(CHUNK * lCount);
  const tReChunk = new Float64Array(CHUNK * lCount);
  const tImChunk = new Float64Array(CHUNK * lCount);
  const phiWeights = azPlan.weights;
  // Continuous cosine A*cos(M*psi) on nonuniform even-N grids has mean square A^2 / 2 (mu = 0.5);
  // discrete uniform-grid Parseval retains mu = 1.
  const nyquistMu = azPlan.uniform ? 1 : 0.5;

  const totalSteps = Math.ceil(shellCount / CHUNK) * shtMCount;
  let completedSteps = 0;

  for (let s0 = 0; s0 < shellCount; s0 += CHUNK) {
    const sLen = Math.min(CHUNK, shellCount - s0);

    // Pass 1: Azimuthal transform on (v_r, v_theta, v_phi), sampled & fitted energy (1/2)<|v|^2>, and E(m).
    for (let cs = 0; cs < sLen; cs++) {
      const s = s0 + cs;
      const rw = radialWeights[s];
      let shellSampledEnergy = 0;
      let shellFittedEnergy = 0;
      const shellPmOffset = includeRadialMaps ? s * pmCount : 0;

      for (let it = 0; it < ntheta; it++) {
        const wLatHalf = 0.5 * latWeights[it];
        let rowSq = 0;
        for (let ip = 0; ip < nphi; ip++) {
          const vr = readR(s, it, ip);
          const vt = readT(s, it, ip);
          const vp = readP(s, it, ip);
          if (!Number.isFinite(vr) || !Number.isFinite(vt) || !Number.isFinite(vp)) {
            throw new Error("Cannot compute vector energy spectrum of a field containing non-finite values.");
          }
          rowR[ip] = vr;
          rowT[ip] = vt;
          rowP[ip] = vp;
          rowSq += phiWeights[ip] * (vr * vr + vt * vt + vp * vp);
        }
        shellSampledEnergy += 0.5 * wLatHalf * rowSq;
        azPlan.transform(rowR, fftRRe, fftRIm, pmCount);
        azPlan.transform(rowT, fftTRe, fftTIm, pmCount);
        azPlan.transform(rowP, fftPRe, fftPIm, pmCount);

        for (let m = 0; m < pmCount; m++) {
          const mu = m === 0 ? 1 : (nphi % 2 === 0 && m === gridMmax ? nyquistMu : 2);
          const e = 0.5 * mu * wLatHalf * (
            fftRRe[m] * fftRRe[m] + fftRIm[m] * fftRIm[m]
            + fftTRe[m] * fftTRe[m] + fftTIm[m] * fftTIm[m]
            + fftPRe[m] * fftPRe[m] + fftPIm[m] * fftPIm[m]
          );
          shellFittedEnergy += e;
          Pm[m] += rw * e;
          if (includeRadialMaps) radialPm[shellPmOffset + m] += e;
        }

        if (symmetric) {
          const base = it * shtMCount;
          for (let m = 0; m < shtMCount; m++) {
            tempRRe[base + m] = fftRRe[m];
            tempRIm[base + m] = fftRIm[m];
            tempTRe[base + m] = fftTRe[m];
            tempTIm[base + m] = fftTIm[m];
            tempPRe[base + m] = fftPRe[m];
            tempPIm[base + m] = fftPIm[m];
          }
        } else {
          for (let m = 0; m < shtMCount; m++) {
            const dst = (m * sLen + cs) * latRows + it;
            rEvenRe[dst] = fftRRe[m];
            rEvenIm[dst] = fftRIm[m];
            tEvenRe[dst] = fftTRe[m];
            tEvenIm[dst] = fftTIm[m];
            pEvenRe[dst] = fftPRe[m];
            pEvenIm[dst] = fftPIm[m];
          }
        }
      }

      radialSampledMeanSq[s] = shellSampledEnergy;
      radialFittedMeanSq[s] = shellFittedEnergy;
      radialMeanSq[s] = ordersTruncated ? shellSampledEnergy : shellFittedEnergy;
      sampledMeanSq += rw * shellSampledEnergy;
      fittedMeanSq += rw * shellFittedEnergy;

      if (symmetric) {
        for (let m = 0; m < shtMCount; m++) {
          const evenBase = (m * sLen + cs) * latRows;
          const oddBase = (m * sLen + cs) * nPairs;
          for (let j = 0; j < nPairs; j++) {
            const k = ntheta - 1 - j;
            const nIdx = j * shtMCount + m;
            const sIdx = k * shtMCount + m;
            rEvenRe[evenBase + j] = tempRRe[nIdx] + tempRRe[sIdx];
            rEvenIm[evenBase + j] = tempRIm[nIdx] + tempRIm[sIdx];
            rOddRe[oddBase + j] = tempRRe[nIdx] - tempRRe[sIdx];
            rOddIm[oddBase + j] = tempRIm[nIdx] - tempRIm[sIdx];

            tEvenRe[evenBase + j] = tempTRe[nIdx] + tempTRe[sIdx];
            tEvenIm[evenBase + j] = tempTIm[nIdx] + tempTIm[sIdx];
            tOddRe[oddBase + j] = tempTRe[nIdx] - tempTRe[sIdx];
            tOddIm[oddBase + j] = tempTIm[nIdx] - tempTIm[sIdx];

            pEvenRe[evenBase + j] = tempPRe[nIdx] + tempPRe[sIdx];
            pEvenIm[evenBase + j] = tempPIm[nIdx] + tempPIm[sIdx];
            pOddRe[oddBase + j] = tempPRe[nIdx] - tempPRe[sIdx];
            pOddIm[oddBase + j] = tempPIm[nIdx] - tempPIm[sIdx];
          }
          if (hasMid) {
            const mIdx = nPairs * shtMCount + m;
            rEvenRe[evenBase + nPairs] = tempRRe[mIdx];
            rEvenIm[evenBase + nPairs] = tempRIm[mIdx];
            tEvenRe[evenBase + nPairs] = tempTRe[mIdx];
            tEvenIm[evenBase + nPairs] = tempTIm[mIdx];
            pEvenRe[evenBase + nPairs] = tempPRe[mIdx];
            pEvenIm[evenBase + nPairs] = tempPIm[mIdx];
          }
        }
      }
    }

    // Pass 2: Shared VSH basis (P_l^m, D_l^m, H_l^m) projection across all shells in this chunk.
    for (let m = 0; m < shtMCount; m++) {
      const len = lmax - m + 1;
      const mu = m === 0 ? 1 : 2;
      buildVectorRecurrenceCoeffs(m, lmax, aCoeff, bCoeff, cCoeff, invSqrtLL1);
      qReChunk.fill(0, 0, sLen * len);
      qImChunk.fill(0, 0, sLen * len);
      sReChunk.fill(0, 0, sLen * len);
      sImChunk.fill(0, 0, sLen * len);
      tReChunk.fill(0, 0, sLen * len);
      tImChunk.fill(0, 0, sLen * len);

      for (let j = 0; j < latRows; j++) {
        const firstNz = fillVectorBasisColumn(
          m, lmax, cosTheta[j], sinTheta[j], seedLog[m], aCoeff, bCoeff, cCoeff, pCol, dCol, hCol,
        );
        if (firstNz >= len) continue;
        const wHalf = 0.5 * latWeights[j];

        if (symmetric) {
          const isMid = hasMid && j === nPairs;
          const firstEven = firstNz + (firstNz & 1);
          const firstOdd = firstNz + ((firstNz & 1) ? 0 : 1);
          for (let cs = 0; cs < sLen; cs++) {
            const eIdx = (m * sLen + cs) * latRows + j;
            const rER = wHalf * rEvenRe[eIdx];
            const rEI = wHalf * rEvenIm[eIdx];
            const tER = wHalf * tEvenRe[eIdx];
            const tEI = wHalf * tEvenIm[eIdx];
            const pER = wHalf * pEvenRe[eIdx];
            const pEI = wHalf * pEvenIm[eIdx];
            const cBase = cs * len;

            if (isMid) {
              // At equator (theta = pi/2): even k has P, H nonzero (D = 0); odd k has D nonzero (P = H = 0).
              for (let k = firstEven; k < len; k += 2) {
                const P = pCol[k];
                const H = hCol[k];
                const ci = cBase + k;
                qReChunk[ci] += rER * P;
                qImChunk[ci] += rEI * P;
                sReChunk[ci] += pEI * H;
                sImChunk[ci] -= pER * H;
                tReChunk[ci] -= tEI * H;
                tImChunk[ci] += tER * H;
              }
              for (let k = firstOdd; k < len; k += 2) {
                const D = dCol[k];
                const ci = cBase + k;
                sReChunk[ci] += tER * D;
                sImChunk[ci] += tEI * D;
                tReChunk[ci] += pER * D;
                tImChunk[ci] += pEI * D;
              }
            } else {
              const oIdx = (m * sLen + cs) * nPairs + j;
              const rOR = wHalf * rOddRe[oIdx];
              const rOI = wHalf * rOddIm[oIdx];
              const tOR = wHalf * tOddRe[oIdx];
              const tOI = wHalf * tOddIm[oIdx];
              const pOR = wHalf * pOddRe[oIdx];
              const pOI = wHalf * pOddIm[oIdx];

              // Even k (l+m even): P, H are even in x; D is odd in x.
              for (let k = firstEven; k < len; k += 2) {
                const P = pCol[k];
                const D = dCol[k];
                const H = hCol[k];
                const ci = cBase + k;
                qReChunk[ci] += rER * P;
                qImChunk[ci] += rEI * P;
                sReChunk[ci] += tOR * D + pEI * H;
                sImChunk[ci] += tOI * D - pER * H;
                tReChunk[ci] += pOR * D - tEI * H;
                tImChunk[ci] += pOI * D + tER * H;
              }
              // Odd k (l+m odd): P, H are odd in x; D is even in x.
              for (let k = firstOdd; k < len; k += 2) {
                const P = pCol[k];
                const D = dCol[k];
                const H = hCol[k];
                const ci = cBase + k;
                qReChunk[ci] += rOR * P;
                qImChunk[ci] += rOI * P;
                sReChunk[ci] += tER * D + pOI * H;
                sImChunk[ci] += tEI * D - pOR * H;
                tReChunk[ci] += pER * D - tOI * H;
                tImChunk[ci] += pEI * D + tOR * H;
              }
            }
          }
        } else {
          for (let cs = 0; cs < sLen; cs++) {
            const idx = (m * sLen + cs) * latRows + j;
            const rR = wHalf * rEvenRe[idx];
            const rI = wHalf * rEvenIm[idx];
            const tR = wHalf * tEvenRe[idx];
            const tI = wHalf * tEvenIm[idx];
            const pR = wHalf * pEvenRe[idx];
            const pI = wHalf * pEvenIm[idx];
            const cBase = cs * len;
            for (let k = firstNz; k < len; k++) {
              const P = pCol[k];
              const D = dCol[k];
              const H = hCol[k];
              const ci = cBase + k;
              qReChunk[ci] += rR * P;
              qImChunk[ci] += rI * P;
              sReChunk[ci] += tR * D + pI * H;
              sImChunk[ci] += tI * D - pR * H;
              tReChunk[ci] += pR * D - tI * H;
              tImChunk[ci] += pI * D + tR * H;
            }
          }
        }
      }

      for (let cs = 0; cs < sLen; cs++) {
        const s = s0 + cs;
        const rw = radialWeights[s];
        const cBase = cs * len;
        const rPlOffset = includeRadialMaps ? s * lCount : 0;
        for (let k = 0; k < len; k++) {
          const l = m + k;
          const ci = cBase + k;
          const inv = invSqrtLL1[k];
          const qr = qReChunk[ci];
          const qi = qImChunk[ci];
          const sr = sReChunk[ci] * inv;
          const si = sImChunk[ci] * inv;
          const tr = tReChunk[ci] * inv;
          const ti = tImChunk[ci] * inv;

          const ePol = 0.5 * mu * (qr * qr + qi * qi + sr * sr + si * si);
          const eTor = 0.5 * mu * (tr * tr + ti * ti);
          const eTot = ePol + eTor;
          const wPol = rw * ePol;
          const wTor = rw * eTor;
          const wTot = wPol + wTor;

          Pl[l] += wTot;
          PlPol[l] += wPol;
          PlTor[l] += wTor;
          PmPol[m] += wPol;
          PmTor[m] += wTor;

          if ((k & 1) === 0) {
            PlSym[l] += wPol;
            PlAsym[l] += wTor;
            PmSym[m] += wPol;
            PmAsym[m] += wTor;
          } else {
            PlAsym[l] += wPol;
            PlSym[l] += wTor;
            PmAsym[m] += wPol;
            PmSym[m] += wTor;
          }

          if (RlLowes) {
            // Exterior potential-field Mauersberger-Lowes spectrum inferred from radial B_r:
            // R(l) = ((2l + 1) / (l + 1)) * P_l(B_r). Zero for purely toroidal B, and matches
            // full-vector 2*E_M(l) identically when B = -grad(Phi) is an exterior potential field.
            const wLowes = rw * mu * (qr * qr + qi * qi) * ((2 * l + 1) / (l + 1));
            RlLowes[l] += wLowes;
            if ((k & 1) === 0) RlLowesSym[l] += wLowes;
            else RlLowesAsym[l] += wLowes;
          }

          if (m === 0) zonalPower += wTot;
          if (includeRadialMaps) radialPl[rPlOffset + l] += eTot;
        }
      }

      completedSteps++;
      if (completedSteps % 8 === 0 || completedSteps === totalSteps) {
        report({ label: `Computing ${energyKind} spectrum`, fraction: completedSteps / Math.max(1, totalSteps) });
      }
    }
  }

  let spectralSumL = 0;
  let polTotal = 0;
  let torTotal = 0;
  let symTotal = 0;
  let asymTotal = 0;
  for (let l = 0; l < lCount; l++) {
    spectralSumL += Pl[l];
    polTotal += PlPol[l];
    torTotal += PlTor[l];
    symTotal += PlSym[l];
    asymTotal += PlAsym[l];
  }
  let spectralSumM = 0;
  for (let m = 0; m < pmCount; m++) spectralSumM += Pm[m];

  // When the full azimuthal fit is available (!ordersTruncated), use the exact angular energy
  // of that fitted representation (independent of lmax) so fractions stay consistent on
  // nonuniform grids. When the fit is incomplete, keep the full-field sampled estimate.
  const spatialMeanSq = ordersTruncated ? sampledMeanSq : fittedMeanSq;
  const totalEnergyBasis = azPlan.uniform
    ? "uniform-grid"
    : ordersTruncated
      ? "sampled-estimate"
      : "harmonic-fit";

  const parsevalRatioL = spatialMeanSq > 0 ? spectralSumL / spatialMeanSq : 1;
  const parsevalRatioM = spatialMeanSq > 0 ? spectralSumM / spatialMeanSq : 1;
  const poloidalFraction = spectralSumL > 0 ? polTotal / spectralSumL : 0;
  const toroidalFraction = spectralSumL > 0 ? torTotal / spectralSumL : 0;
  // Full-field m=0 fraction agrees with E(m=0)/E_total regardless of manual lmax truncation.
  // Never clip fractions to 100% when an incomplete fit uses a sampled full-field estimate.
  const zonalFraction = spatialMeanSq > 0 ? Pm[0] / spatialMeanSq : 0;
  const fittedZonalFraction = spectralSumM > 0 ? Pm[0] / spectralSumM : 0;
  const retainedZonalFraction = spectralSumL > 0 ? zonalPower / spectralSumL : 0;
  const symFraction = spectralSumL > 0 ? symTotal / spectralSumL : 0;
  const asymFraction = spectralSumL > 0 ? asymTotal / spectralSumL : 0;
  const approximate = !azPlan.uniform || quad.kind === "cell-cos-theta";

  return {
    spectrum: true,
    vector: true,
    energyKind,
    lmax,
    mmax: pmMax,
    gridMmax,
    shtMmax,
    completeLmax,
    ordersTruncated,
    incompleteDegrees,
    quadrature: quad.kind,
    phiUniform: azPlan.uniform,
    approximate,
    totalEnergyBasis,
    nyquistConvention: azPlan.uniform ? "discrete-uniform" : "continuous-cosine",
    ntheta,
    nphi,
    Pl,
    PlPol,
    PlTor,
    PlSym,
    PlAsym,
    RlLowes,
    RlLowesSym,
    RlLowesAsym,
    Pm,
    PmPol,
    PmTor,
    PmSym,
    PmAsym,
    spatialMeanSq,
    sampledMeanSq,
    fittedMeanSq,
    spectralSumL,
    spectralSumM,
    parsevalRatioL,
    parsevalRatioM,
    poloidalFraction,
    toroidalFraction,
    zonalFraction,
    fittedZonalFraction,
    retainedZonalFraction,
    symFraction,
    asymFraction,
    radialMeanSq,
    radialSampledMeanSq,
    radialFittedMeanSq,
    radialPl,
    radialPm,
  };
}

function selectVolumeRadialShells(metadata, coords, rMin, rMax, indexStart = null, indexEnd = null) {
  const { nr } = metadata;
  const rAxis = coords?.r
    ? Float64Array.from(coords.r, Number)
    : Float64Array.from({ length: nr }, (_, ir) => {
        const ri = Number(metadata.r_inner ?? 0);
        const ro = Number(metadata.r_outer ?? 1);
        return ri + ((ro - ri) * ir) / (nr - 1);
      });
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
    const rScale = Math.max(1, Math.abs(rAxis[rAxis.length - 1]) || 1);
    const tol = 1e-6 * rScale;
    if (Number.isFinite(rMin) && Number.isFinite(rMax) && Math.abs(rMax - rMin) <= 1e-12 * rScale) {
      // Explicit single-radius request: snap to the single nearest shell within tolerance.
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
  const radii = Float64Array.from(shellRadii);
  const { weights: rWeights, totalVolumeFactor } = radialVolumeWeights(radii);
  return { shellIndices, radii, rWeights, totalVolumeFactor };
}

function annotateCutoffMetadata(result, nt, np, quad, requestedLmax) {
  const maxExactLmax = Math.max(0, Math.min(quad.exactLmax, Math.floor((np - 1) / 2)));
  const req = Math.round(Number(requestedLmax) || 0);
  result.maxExactLmax = maxExactLmax;
  result.lmaxCapped = req > 0 && req > maxExactLmax;
  return result;
}

export function computeSurfaceSpectrum({ values, theta, phi, ntheta, nphi, lmax = 0 }, report = () => {}) {
  const nt = Number.isInteger(ntheta) ? ntheta : theta?.length;
  const np = Number.isInteger(nphi) ? nphi : phi?.length;
  if (!Number.isInteger(nt) || !Number.isInteger(np) || nt < 2 || np < 2) {
    throw new Error("Surface spectrum requires valid (ntheta, nphi) dimensions.");
  }
  if (!values || values.length !== nt * np) {
    throw new Error("Surface array length does not match ntheta * nphi.");
  }
  const quad = detectLatitudeQuadrature(theta, nt);
  const azPlan = createAzimuthalPlan(phi, np);
  const resolvedLmax = resolveSpectrumLmax(nt, np, quad, lmax);
  const result = computeShellsSpectrum({
    ntheta: nt,
    nphi: np,
    shellCount: 1,
    readValue: (_s, it, ip) => values[it * np + ip],
    quad,
    azPlan,
    lmax: resolvedLmax,
    radialWeights: new Float64Array([1]),
    includeRadialMaps: false,
  }, report);
  result.scope = "surface";
  return annotateCutoffMetadata(result, nt, np, quad, lmax);
}

export function computeVolumeSpectrum({
  field, metadata, coords, rMin = -Infinity, rMax = Infinity, indexStart = null, indexEnd = null,
  lmax = 0, includeRadialMaps = true,
}, report = () => {}) {
  const { nr, ntheta, nphi } = metadata || {};
  if (![nr, ntheta, nphi].every(n => Number.isInteger(n) && n >= 2)) {
    throw new Error("Volume spectrum requires valid (nr, ntheta, nphi) dimensions.");
  }
  const expected = nr * ntheta * nphi;
  const sourceLen = field?.mode
    ? (field.mode === "mean" ? field.mean?.length * field.nphi : field.source?.length)
    : field?.length;
  if (sourceLen !== expected) {
    throw new Error("Volume dimensions do not match the field.");
  }

  const { shellIndices, radii, rWeights, totalVolumeFactor } = selectVolumeRadialShells(
    metadata, coords, rMin, rMax, indexStart, indexEnd,
  );
  const quad = detectLatitudeQuadrature(coords?.theta ?? null, ntheta);
  const azPlan = createAzimuthalPlan(coords?.phi ?? null, nphi);
  const resolvedLmax = resolveSpectrumLmax(ntheta, nphi, quad, lmax);
  const stride = ntheta * nphi;

  const result = computeShellsSpectrum({
    ntheta,
    nphi,
    shellCount: shellIndices.length,
    readValue: (s, it, ip) => volumeDisplayValue(field, shellIndices[s] * stride + it * nphi + ip),
    quad,
    azPlan,
    lmax: resolvedLmax,
    radialWeights: rWeights,
    includeRadialMaps,
  }, report);
  result.scope = "volume";
  result.radii = radii;
  result.rOuter = Number(metadata.r_outer) || radii[radii.length - 1] || 1;
  result.shellCount = shellIndices.length;
  result.totalVolumeFactor = totalVolumeFactor;
  return annotateCutoffMetadata(result, ntheta, nphi, quad, lmax);
}

export function computeVectorSurfaceSpectrum({
  vr, vt, vp, theta, phi, ntheta, nphi, lmax = 0, energyKind = "vector",
}, report = () => {}) {
  const nt = Number.isInteger(ntheta) ? ntheta : theta?.length;
  const np = Number.isInteger(nphi) ? nphi : phi?.length;
  if (!Number.isInteger(nt) || !Number.isInteger(np) || nt < 2 || np < 2) {
    throw new Error("Vector surface spectrum requires valid (ntheta, nphi) dimensions.");
  }
  const expected = nt * np;
  if (!vr || !vt || !vp || vr.length !== expected || vt.length !== expected || vp.length !== expected) {
    throw new Error("Vector surface component lengths do not match ntheta * nphi.");
  }
  const quad = detectLatitudeQuadrature(theta, nt);
  const azPlan = createAzimuthalPlan(phi, np);
  const resolvedLmax = resolveSpectrumLmax(nt, np, quad, lmax);
  const result = computeVectorShellsSpectrum({
    ntheta: nt,
    nphi: np,
    shellCount: 1,
    readR: (_s, it, ip) => vr[it * np + ip],
    readT: (_s, it, ip) => vt[it * np + ip],
    readP: (_s, it, ip) => vp[it * np + ip],
    quad,
    azPlan,
    lmax: resolvedLmax,
    radialWeights: new Float64Array([1]),
    includeRadialMaps: false,
    energyKind,
  }, report);
  result.scope = "surface";
  return annotateCutoffMetadata(result, nt, np, quad, lmax);
}

export function computeVectorVolumeSpectrum({
  vr, vt, vp, metadata, coords, rMin = -Infinity, rMax = Infinity, indexStart = null, indexEnd = null,
  lmax = 0, includeRadialMaps = true, energyKind = "vector",
}, report = () => {}) {
  const { nr, ntheta, nphi } = metadata || {};
  if (![nr, ntheta, nphi].every(n => Number.isInteger(n) && n >= 2)) {
    throw new Error("Vector volume spectrum requires valid (nr, ntheta, nphi) dimensions.");
  }
  const expected = nr * ntheta * nphi;
  for (const comp of [vr, vt, vp]) {
    const len = comp?.mode
      ? (comp.mode === "mean" ? comp.mean?.length * comp.nphi : comp.source?.length)
      : comp?.length;
    if (len !== expected) {
      throw new Error("Vector volume dimensions do not match the component fields.");
    }
  }

  const { shellIndices, radii, rWeights, totalVolumeFactor } = selectVolumeRadialShells(
    metadata, coords, rMin, rMax, indexStart, indexEnd,
  );
  const quad = detectLatitudeQuadrature(coords?.theta ?? null, ntheta);
  const azPlan = createAzimuthalPlan(coords?.phi ?? null, nphi);
  const resolvedLmax = resolveSpectrumLmax(ntheta, nphi, quad, lmax);
  const stride = ntheta * nphi;

  const result = computeVectorShellsSpectrum({
    ntheta,
    nphi,
    shellCount: shellIndices.length,
    readR: (s, it, ip) => volumeDisplayValue(vr, shellIndices[s] * stride + it * nphi + ip),
    readT: (s, it, ip) => volumeDisplayValue(vt, shellIndices[s] * stride + it * nphi + ip),
    readP: (s, it, ip) => volumeDisplayValue(vp, shellIndices[s] * stride + it * nphi + ip),
    quad,
    azPlan,
    lmax: resolvedLmax,
    radialWeights: rWeights,
    includeRadialMaps,
    energyKind,
  }, report);
  result.scope = "volume";
  result.radii = radii;
  result.rOuter = Number(metadata.r_outer) || radii[radii.length - 1] || 1;
  result.shellCount = shellIndices.length;
  result.totalVolumeFactor = totalVolumeFactor;
  return annotateCutoffMetadata(result, ntheta, nphi, quad, lmax);
}

// Mauersberger-Lowes R(l) is physically defined only for radial magnetic B_r
// or full vector ME (inferred from its radial B_r component) on a spherical surface.
export function isLowesApplicable(result, rawFieldName = "") {
  if (!result || result.scope !== "surface") return false;
  if (result.vector) return result.energyKind === "ME";
  const clean = String(rawFieldName || "").trim();
  const base = clean.includes(":") ? clean.slice(clean.lastIndexOf(":") + 1).trim() : clean;
  return /^Br(?:_|$)/.test(base);
}

export function spectrumToCsv(primary, options = {}) {
  const mode = options.mode || "degree";
  const secondary = options.secondary || null;
  const label1 = String(options.label1 || "field1").replace(/,/g, ";");
  const label2 = String(options.label2 || "field2").replace(/,/g, ";");

  const lines = [];
  if (mode === "depth-degree" && primary.radialPl && primary.radii) {
    const hasSecondaryMap = Boolean(secondary?.radialPl && secondary?.radii);
    const anyIncomplete = Boolean(primary.incompleteDegrees || (hasSecondaryMap && secondary.incompleteDegrees));
    const maxL = Math.max(primary.lmax, hasSecondaryMap ? secondary.lmax : 0);
    const cols = hasSecondaryMap ? ["field", "r_over_ro"] : ["r_over_ro"];
    if (anyIncomplete) cols.push("complete_lmax");
    for (let l = 0; l <= maxL; l++) cols.push(`l_${l}`);
    lines.push(cols.join(","));
    const appendDepthRows = (spec, lbl) => {
      const rOuter = spec.rOuter || 1;
      const lCount = spec.lmax + 1;
      const compLmax = Number.isInteger(spec.completeLmax) ? spec.completeLmax : spec.lmax;
      for (let s = 0; s < spec.radii.length; s++) {
        const row = hasSecondaryMap ? [lbl, (spec.radii[s] / rOuter).toPrecision(8)] : [(spec.radii[s] / rOuter).toPrecision(8)];
        if (anyIncomplete) row.push(String(compLmax));
        for (let l = 0; l <= maxL; l++) {
          row.push(l < lCount ? spec.radialPl[s * lCount + l].toExponential(8) : "");
        }
        lines.push(row.join(","));
      }
    };
    appendDepthRows(primary, label1);
    if (hasSecondaryMap) appendDepthRows(secondary, label2);
    return lines.join("\n") + "\n";
  }

  const hasEvenNyquist = spec => Boolean(
    spec && spec.nphi % 2 === 0 && spec.mmax === spec.gridMmax && spec.nyquistConvention
  );

  if (mode === "depth-order" && primary.radialPm && primary.radii) {
    const hasSecondaryMap = Boolean(secondary?.radialPm && secondary?.radii);
    const maxM = Math.max(primary.mmax, hasSecondaryMap ? secondary.mmax : 0);
    const anyEvenNyquist = hasEvenNyquist(primary) || (hasSecondaryMap && hasEvenNyquist(secondary));
    const cols = hasSecondaryMap ? ["field", "r_over_ro"] : ["r_over_ro"];
    if (anyEvenNyquist) cols.push("nyquist_convention");
    for (let m = 0; m <= maxM; m++) cols.push(`m_${m}`);
    lines.push(cols.join(","));
    const appendDepthRows = (spec, lbl) => {
      const rOuter = spec.rOuter || 1;
      const mCount = spec.mmax + 1;
      const nyqTag = hasEvenNyquist(spec) ? spec.nyquistConvention : "";
      for (let s = 0; s < spec.radii.length; s++) {
        const row = hasSecondaryMap ? [lbl, (spec.radii[s] / rOuter).toPrecision(8)] : [(spec.radii[s] / rOuter).toPrecision(8)];
        if (anyEvenNyquist) row.push(nyqTag);
        for (let m = 0; m <= maxM; m++) {
          row.push(m < mCount ? spec.radialPm[s * mCount + m].toExponential(8) : "");
        }
        lines.push(row.join(","));
      }
    };
    appendDepthRows(primary, label1);
    if (hasSecondaryMap) appendDepthRows(secondary, label2);
    return lines.join("\n") + "\n";
  }

  const orderColsFor = (spec, lbl) => {
    const cols = spec.vector
      ? [
          `E_m_full(${lbl})`,
          `E_m_retained_lmax${spec.lmax}(${lbl})`,
          `E_m_pol_lmax${spec.lmax}(${lbl})`,
          `E_m_tor_lmax${spec.lmax}(${lbl})`,
          `E_m_sym_lmax${spec.lmax}(${lbl})`,
          `E_m_asym_lmax${spec.lmax}(${lbl})`,
        ]
      : [`P_m(${lbl})`];
    if (hasEvenNyquist(spec)) cols.push(`nyquist_convention(${lbl})`);
    return cols;
  };
  const orderValsFor = (spec, m) => {
    const nyqVal = hasEvenNyquist(spec) ? [m === spec.gridMmax ? spec.nyquistConvention : ""] : [];
    if (spec.vector) {
      const shtLimit = spec.shtMmax ?? spec.lmax;
      const inBand = m <= shtLimit && Boolean(spec.PmPol) && Boolean(spec.PmTor);
      return [
        m <= spec.mmax ? spec.Pm[m].toExponential(8) : "",
        inBand ? (spec.PmPol[m] + spec.PmTor[m]).toExponential(8) : "",
        inBand ? spec.PmPol[m].toExponential(8) : "",
        inBand ? spec.PmTor[m].toExponential(8) : "",
        m <= shtLimit && spec.PmSym ? spec.PmSym[m].toExponential(8) : "",
        m <= shtLimit && spec.PmAsym ? spec.PmAsym[m].toExponential(8) : "",
        ...nyqVal,
      ];
    }
    return [m <= spec.mmax ? spec.Pm[m].toExponential(8) : "", ...nyqVal];
  };

  if (mode === "order" || mode === "pol-tor-m") {
    const header = ["m", ...orderColsFor(primary, label1)];
    if (secondary) header.push(...orderColsFor(secondary, label2));
    lines.push(header.join(","));
    const maxM = Math.max(primary.mmax, secondary ? secondary.mmax : 0);
    for (let m = 0; m <= maxM; m++) {
      const row = [String(m), ...orderValsFor(primary, m)];
      if (secondary) row.push(...orderValsFor(secondary, m));
      lines.push(row.join(","));
    }
    return lines.join("\n") + "\n";
  }

  const lowesEligible = (spec, explicitFlag, lbl) => {
    if (!spec || !spec.RlLowes) return false;
    if (typeof explicitFlag === "boolean") {
      return explicitFlag && spec.scope === "surface" && (!spec.vector || spec.energyKind === "ME");
    }
    return isLowesApplicable(spec, lbl);
  };
  const includeLowes1 = lowesEligible(primary, options.lowesValid1, label1);
  const includeLowes2 = secondary ? lowesEligible(secondary, options.lowesValid2, label2) : false;

  const degreeColsFor = (spec, lbl, withLowes) => {
    if (spec.vector) {
      const cols = [`E_l(${lbl})`, `E_l_pol(${lbl})`, `E_l_tor(${lbl})`, `E_l_sym(${lbl})`, `E_l_asym(${lbl})`];
      if (withLowes) cols.push(`R_l_lowes_Br(${lbl})`);
      if (spec.incompleteDegrees) cols.push(`complete(${lbl})`);
      return cols;
    }
    const cols = [`P_l(${lbl})`, `P_l_sym(${lbl})`, `P_l_asym(${lbl})`];
    if (withLowes) cols.push(`R_l_lowes(${lbl})`);
    if (spec.incompleteDegrees) cols.push(`complete(${lbl})`);
    return cols;
  };
  const degreeValsFor = (spec, l, withLowes) => {
    const compLmax = Number.isInteger(spec.completeLmax) ? spec.completeLmax : spec.lmax;
    const compVal = l > spec.lmax
      ? ""
      : l <= compLmax
        ? "true"
        : `false(m<=${spec.shtMmax ?? compLmax})`;
    if (spec.vector) {
      const vals = [
        l <= spec.lmax ? spec.Pl[l].toExponential(8) : "",
        l <= spec.lmax && spec.PlPol ? spec.PlPol[l].toExponential(8) : "",
        l <= spec.lmax && spec.PlTor ? spec.PlTor[l].toExponential(8) : "",
        l <= spec.lmax ? spec.PlSym[l].toExponential(8) : "",
        l <= spec.lmax ? spec.PlAsym[l].toExponential(8) : "",
      ];
      if (withLowes) {
        vals.push(l <= spec.lmax ? spec.RlLowes[l].toExponential(8) : "");
      }
      if (spec.incompleteDegrees) vals.push(compVal);
      return vals;
    }
    const vals = [
      l <= spec.lmax ? spec.Pl[l].toExponential(8) : "",
      l <= spec.lmax ? spec.PlSym[l].toExponential(8) : "",
      l <= spec.lmax ? spec.PlAsym[l].toExponential(8) : "",
    ];
    if (withLowes) {
      vals.push(l <= spec.lmax ? spec.RlLowes[l].toExponential(8) : "");
    }
    if (spec.incompleteDegrees) vals.push(compVal);
    return vals;
  };

  if (mode === "both") {
    const header = ["l", ...degreeColsFor(primary, label1, includeLowes1)];
    if (secondary) header.push(...degreeColsFor(secondary, label2, includeLowes2));
    header.push("m", ...orderColsFor(primary, label1));
    if (secondary) header.push(...orderColsFor(secondary, label2));
    lines.push(header.join(","));
    const maxL = Math.max(primary.lmax, secondary ? secondary.lmax : 0);
    const maxM = Math.max(primary.mmax, secondary ? secondary.mmax : 0);
    const rows = Math.max(maxL, maxM);
    for (let k = 0; k <= rows; k++) {
      const row = [k <= maxL ? String(k) : "", ...degreeValsFor(primary, k, includeLowes1)];
      if (secondary) row.push(...degreeValsFor(secondary, k, includeLowes2));
      row.push(k <= maxM ? String(k) : "", ...orderValsFor(primary, k));
      if (secondary) row.push(...orderValsFor(secondary, k));
      lines.push(row.join(","));
    }
    return lines.join("\n") + "\n";
  }

  const header = ["l", ...degreeColsFor(primary, label1, includeLowes1)];
  if (secondary) header.push(...degreeColsFor(secondary, label2, includeLowes2));
  lines.push(header.join(","));
  const maxL = Math.max(primary.lmax, secondary ? secondary.lmax : 0);
  for (let l = 0; l <= maxL; l++) {
    const row = [String(l), ...degreeValsFor(primary, l, includeLowes1)];
    if (secondary) row.push(...degreeValsFor(secondary, l, includeLowes2));
    lines.push(row.join(","));
  }
  return lines.join("\n") + "\n";
}

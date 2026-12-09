import assert from "node:assert/strict";
import test from "node:test";
import {
  gaussLegendreNodesWeights,
  detectLatitudeQuadrature,
  radialVolumeWeights,
  createRealFftPlan,
  computeSurfaceSpectrum,
  computeVolumeSpectrum,
  spectrumToCsv,
} from "../src/spherical-spectrum.js";
import { computeLongitudeAverage, longitudeDisplayField } from "../src/longitude-average.js";

function directDft(row, mCount) {
  const n = row.length;
  const re = new Float64Array(mCount);
  const im = new Float64Array(mCount);
  for (let m = 0; m < mCount; m++) {
    let sr = 0;
    let si = 0;
    for (let k = 0; k < n; k++) {
      const ang = (2 * Math.PI * m * k) / n;
      sr += row[k] * Math.cos(ang);
      si -= row[k] * Math.sin(ang);
    }
    re[m] = sr / n;
    im[m] = si / n;
  }
  return { re, im };
}

test("Gauss-Legendre nodes and weights match textbook values and integrate polynomials to degree 2n-1", () => {
  const gl2 = gaussLegendreNodesWeights(2);
  assert.ok(Math.abs(gl2.nodes[0] - Math.SQRT1_2 * Math.sqrt(2 / 3)) < 1e-15);
  assert.ok(Math.abs(gl2.nodes[1] + Math.SQRT1_2 * Math.sqrt(2 / 3)) < 1e-15);
  assert.ok(Math.abs(gl2.weights[0] - 1) < 1e-15);
  assert.ok(Math.abs(gl2.weights[1] - 1) < 1e-15);

  const gl3 = gaussLegendreNodesWeights(3);
  assert.ok(Math.abs(gl3.nodes[0] - Math.sqrt(3 / 5)) < 1e-15);
  assert.equal(gl3.nodes[1], 0);
  assert.ok(Math.abs(gl3.nodes[2] + Math.sqrt(3 / 5)) < 1e-15);
  assert.ok(Math.abs(gl3.weights[0] - 5 / 9) < 1e-15);
  assert.ok(Math.abs(gl3.weights[1] - 8 / 9) < 1e-15);
  assert.ok(Math.abs(gl3.weights[2] - 5 / 9) < 1e-15);

  // Exact integration of x^(2k) for 2k <= 2n - 1 on n = 16
  const n = 16;
  const gl16 = gaussLegendreNodesWeights(n);
  for (let p = 0; p <= 2 * n - 1; p++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += gl16.weights[j] * (gl16.nodes[j] ** p);
    const exact = p % 2 === 1 ? 0 : 2 / (p + 1);
    assert.ok(Math.abs(sum - exact) < 1e-13, `x^${p}: got ${sum}, expected ${exact}`);
  }
});

test("latitude quadrature auto-detects Gauss-Legendre, Clenshaw-Curtis, Fejer-1, and general grids", () => {
  // 1. Float32-rounded Gauss-Legendre nodes
  const gl = gaussLegendreNodesWeights(16);
  const thetaGLf32 = Float32Array.from(gl.nodes, x => Math.acos(x));
  const qGL = detectLatitudeQuadrature(thetaGLf32);
  assert.equal(qGL.kind, "gauss-legendre");
  assert.equal(qGL.exactLmax, 15);
  assert.equal(qGL.symmetric, true);

  // 2. Clenshaw-Curtis (uniform including poles) — exact up to degree n - 1
  for (const n of [16, 17]) {
    const thetaCC = Array.from({ length: n }, (_, j) => (Math.PI * j) / (n - 1));
    const qCC = detectLatitudeQuadrature(thetaCC);
    assert.equal(qCC.kind, "clenshaw-curtis");
    assert.equal(qCC.symmetric, true);
    for (let p = 0; p <= n - 1; p++) {
      let sum = 0;
      for (let j = 0; j < n; j++) sum += qCC.weights[j] * (qCC.cosTheta[j] ** p);
      const exact = p % 2 === 1 ? 0 : 2 / (p + 1);
      assert.ok(Math.abs(sum - exact) < 1e-13, `CC n=${n} x^${p}`);
    }
  }

  // 3. Fejer-1 (midpoint uniform, poles excluded) — exact up to degree n - 1
  for (const n of [16, 17]) {
    const thetaF1 = Array.from({ length: n }, (_, j) => (Math.PI * (j + 0.5)) / n);
    const qF1 = detectLatitudeQuadrature(thetaF1);
    assert.equal(qF1.kind, "fejer-1");
    assert.equal(qF1.symmetric, true);
    for (let p = 0; p <= n - 1; p++) {
      let sum = 0;
      for (let j = 0; j < n; j++) sum += qF1.weights[j] * (qF1.cosTheta[j] ** p);
      const exact = p % 2 === 1 ? 0 : 2 / (p + 1);
      assert.ok(Math.abs(sum - exact) < 1e-13, `Fejer-1 n=${n} x^${p}`);
    }
  }

  // 4. General asymmetric grid -> cell-cos-theta weights summing to 2
  const thetaCustom = [0.15, 0.5, 1.2, 2.0, 2.9];
  const qCustom = detectLatitudeQuadrature(thetaCustom);
  assert.equal(qCustom.kind, "cell-cos-theta");
  assert.equal(qCustom.symmetric, false);
  const wSum = qCustom.weights.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(wSum - 2) < 1e-14);
  assert.ok(Array.from(qCustom.weights).every(w => w > 0));
});

test("mixed-radix and Bluestein FFT matches direct DFT for power-of-2, composite, and prime lengths", () => {
  for (const n of [8, 11, 12, 15, 17, 24, 30, 31, 36, 48]) {
    const row = Float64Array.from({ length: n }, (_, k) =>
      Math.sin(0.37 * k + 0.2) + 0.7 * Math.cos(1.9 * k) - 0.3 * (k % 3));
    const mCount = Math.floor(n / 2) + 1;
    const plan = createRealFftPlan(n);
    const outRe = new Float64Array(mCount);
    const outIm = new Float64Array(mCount);
    plan.transform(row, outRe, outIm, mCount);
    const ref = directDft(row, mCount);
    for (let m = 0; m < mCount; m++) {
      assert.ok(Math.abs(outRe[m] - ref.re[m]) < 1e-13, `N=${n} m=${m} re`);
      assert.ok(Math.abs(outIm[m] - ref.im[m]) < 1e-13, `N=${n} m=${m} im`);
    }
  }
});

test("exact analytical superposition of 7 orthogonal Y_l^m modes matches closed-form power, parity, and Parseval across GL, CC, and Fejer-1 grids", () => {
  // Exact closed-form components:
  // l=0,m=0 (even): 2.5                           -> P = 6.25
  // l=1,m=0 (odd):  3 cos(t)                      -> P = 3
  // l=1,m=1 (even): 3 sin(t) cos(p - 0.7)         -> P = 3  (rotational invariance vs l=1,m=0!)
  // l=2,m=0 (even): 2 * 0.5*(3 cos^2(t) - 1)      -> P = 4/5 = 0.8
  // l=2,m=1 (odd):  1.5 * 3 sin(t) cos(t) sin(p)  -> P = (3/5) * 2.25 = 1.35
  // l=2,m=2 (even): 0.5 * 3 sin^2(t) cos(2p+0.4)  -> P = (12/5) * 0.25 = 0.6
  // l=3,m=2 (odd):  0.5 * 15 sin^2(t) cos(t) sin(2p) -> P = (60/7) * 0.25 = 15/7
  const evalField = (t, p) => {
    const c = Math.cos(t);
    const s = Math.sin(t);
    return 2.5
      + 3 * c
      + 3 * s * Math.cos(p - 0.7)
      + 2 * 0.5 * (3 * c * c - 1)
      + 1.5 * 3 * s * c * Math.sin(p)
      + 0.5 * 3 * s * s * Math.cos(2 * p + 0.4)
      + 0.5 * 15 * s * s * c * Math.sin(2 * p);
  };

  const exactPl = [6.25, 6.0, 0.8 + 1.35 + 0.6, 15 / 7];
  const exactPlSym = [6.25, 3.0, 0.8 + 0.6, 0.0];
  const exactPlAsym = [0.0, 3.0, 1.35, 15 / 7];
  const exactPm = [6.25 + 3.0 + 0.8, 3.0 + 1.35, 0.6 + 15 / 7];
  const exactTotal = exactPl.reduce((a, b) => a + b, 0);

  const grids = [
    { name: "GL even (n=12, nphi=24, phi0=0.19)", theta: Array.from(gaussLegendreNodesWeights(12).nodes, Math.acos), nphi: 24, phi0: 0.19, kind: "gauss-legendre" },
    { name: "GL odd (n=11, nphi=15, phi0=0)", theta: Array.from(gaussLegendreNodesWeights(11).nodes, Math.acos), nphi: 15, phi0: 0, kind: "gauss-legendre" },
    { name: "Clenshaw-Curtis even (n=16, nphi=24)", theta: Array.from({ length: 16 }, (_, j) => (Math.PI * j) / 15), nphi: 24, phi0: 0.3, kind: "clenshaw-curtis" },
    { name: "Clenshaw-Curtis odd (n=15, nphi=20)", theta: Array.from({ length: 15 }, (_, j) => (Math.PI * j) / 14), nphi: 20, phi0: 0, kind: "clenshaw-curtis" },
    { name: "Fejer-1 even (n=16, nphi=24)", theta: Array.from({ length: 16 }, (_, j) => (Math.PI * (j + 0.5)) / 16), nphi: 24, phi0: 0, kind: "fejer-1" },
    { name: "Fejer-1 odd (n=15, nphi=18)", theta: Array.from({ length: 15 }, (_, j) => (Math.PI * (j + 0.5)) / 15), nphi: 18, phi0: 0.11, kind: "fejer-1" },
  ];

  for (const g of grids) {
    const nt = g.theta.length;
    const phi = Array.from({ length: g.nphi }, (_, k) => g.phi0 + (2 * Math.PI * k) / g.nphi);
    const values = new Float64Array(nt * g.nphi);
    for (let it = 0; it < nt; it++) {
      for (let ip = 0; ip < g.nphi; ip++) {
        values[it * g.nphi + ip] = evalField(g.theta[it], phi[ip]);
      }
    }
    const res = computeSurfaceSpectrum({ values, theta: g.theta, phi, ntheta: nt, nphi: g.nphi });
    assert.equal(res.quadrature, g.kind, g.name);
    assert.ok(Math.abs(res.spatialMeanSq - exactTotal) < 1e-12, `${g.name} spatialMeanSq`);
    assert.ok(Math.abs(res.parsevalRatioL - 1) < 1e-12, `${g.name} Parseval L`);
    assert.ok(Math.abs(res.parsevalRatioM - 1) < 1e-12, `${g.name} Parseval M`);

    for (let l = 0; l <= res.lmax; l++) {
      const expL = l < exactPl.length ? exactPl[l] : 0;
      const expSym = l < exactPlSym.length ? exactPlSym[l] : 0;
      const expAsym = l < exactPlAsym.length ? exactPlAsym[l] : 0;
      assert.ok(Math.abs(res.Pl[l] - expL) < 1e-12, `${g.name} P(l=${l}): ${res.Pl[l]} vs ${expL}`);
      assert.ok(Math.abs(res.PlSym[l] - expSym) < 1e-12, `${g.name} PlSym(l=${l})`);
      assert.ok(Math.abs(res.PlAsym[l] - expAsym) < 1e-12, `${g.name} PlAsym(l=${l})`);
    }
    for (let m = 0; m <= res.mmax; m++) {
      const expM = m < exactPm.length ? exactPm[m] : 0;
      assert.ok(Math.abs(res.Pm[m] - expM) < 1e-12, `${g.name} P(m=${m}): ${res.Pm[m]} vs ${expM}`);
    }
    assert.ok(Math.abs(res.zonalFraction - exactPm[0] / exactTotal) < 1e-12, `${g.name} zonalFraction`);
    assert.ok(Math.abs(res.symFraction - exactPlSym.reduce((a, b) => a + b, 0) / exactTotal) < 1e-12, `${g.name} symFraction`);
  }
});

test("Nyquist azimuthal mode m = nphi/2 uses multiplicity 1 so discrete Parseval holds exactly", () => {
  const ntheta = 8;
  const nphi = 8;
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  // Pure Nyquist cosine: cos(4 * phi_k) = (-1)^k -> mean-square = 1
  const values = new Float64Array(ntheta * nphi);
  for (let it = 0; it < ntheta; it++) {
    for (let ip = 0; ip < nphi; ip++) values[it * nphi + ip] = Math.cos(4 * phi[ip]);
  }
  const res = computeSurfaceSpectrum({ values, theta, phi, ntheta, nphi });
  assert.ok(Math.abs(res.spatialMeanSq - 1) < 1e-14);
  assert.ok(Math.abs(res.Pm[4] - 1) < 1e-14, "Nyquist mode has power 1, not 2");
  assert.ok(Math.abs(res.parsevalRatioM - 1) < 1e-14);
});

test("Mauersberger-Lowes spectrum R(l) matches exact geomagnetic Gauss coefficients at CMB", () => {
  // Earth radius a = 6371 km, CMB radius c = 3480 km
  const aOverC = 6371 / 3480;
  // Exact Schmidt semi-normalized Gauss coefficients (nT):
  const g10 = -29400, g11 = -1450, h11 = 4650;
  const g20 = -2500, g21 = 2980, h21 = -2990, g22 = 1680, h22 = -730;
  const g30 = 1360;

  // Textbook Schmidt semi-normalized P_l^{m,Sch}(cos t):
  // P_1^0 = c, P_1^1 = s
  // P_2^0 = (3c^2 - 1)/2, P_2^1 = sqrt(3) s c, P_2^2 = (sqrt(3)/2) s^2
  // P_3^0 = (5c^3 - 3c)/2
  const evalBrCmb = (t, p) => {
    const c = Math.cos(t);
    const s = Math.sin(t);
    const f1 = 2 * (aOverC ** 3) * (g10 * c + s * (g11 * Math.cos(p) + h11 * Math.sin(p)));
    const f2 = 3 * (aOverC ** 4) * (
      g20 * 0.5 * (3 * c * c - 1)
      + Math.sqrt(3) * s * c * (g21 * Math.cos(p) + h21 * Math.sin(p))
      + (Math.sqrt(3) / 2) * s * s * (g22 * Math.cos(2 * p) + h22 * Math.sin(2 * p))
    );
    const f3 = 4 * (aOverC ** 5) * g30 * 0.5 * (5 * c * c * c - 3 * c);
    return f1 + f2 + f3;
  };

  const ntheta = 16;
  const nphi = 32;
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  const values = new Float64Array(ntheta * nphi);
  for (let it = 0; it < ntheta; it++) {
    for (let ip = 0; ip < nphi; ip++) values[it * nphi + ip] = evalBrCmb(theta[it], phi[ip]);
  }
  const res = computeSurfaceSpectrum({ values, theta, phi, ntheta, nphi });

  const exactR1 = 2 * (aOverC ** 6) * (g10 * g10 + g11 * g11 + h11 * h11);
  const exactR2 = 3 * (aOverC ** 8) * (g20 * g20 + g21 * g21 + h21 * h21 + g22 * g22 + h22 * h22);
  const exactR3 = 4 * (aOverC ** 10) * (g30 * g30);

  assert.ok(res.RlLowes[0] / exactR1 < 1e-26, "monopole l=0 vanishes for potential B_r");
  assert.ok(Math.abs(res.RlLowes[1] - exactR1) / exactR1 < 1e-13, "dipole Mauersberger-Lowes exact");
  assert.ok(Math.abs(res.RlLowes[2] - exactR2) / exactR2 < 1e-13, "quadrupole Mauersberger-Lowes exact");
  assert.ok(Math.abs(res.RlLowes[3] - exactR3) / exactR3 < 1e-13, "octupole Mauersberger-Lowes exact");
});

test("radialVolumeWeights and computeVolumeSpectrum integrate r^2 dr exactly on Chebyshev shells and exclude inner core", () => {
  const nr = 17;
  const ri = 0.35;
  const ro = 1.0;
  // Chebyshev-Lobatto radial grid on [0.35, 1.0] plus 4 zero-padded inner-core shells at r < 0.35
  const rInner = [0.0, 0.1, 0.2, 0.3];
  const rFluid = Array.from({ length: nr }, (_, k) =>
    0.5 * (ri + ro) - 0.5 * (ro - ri) * Math.cos((Math.PI * k) / (nr - 1)));
  const rAll = [...rInner, ...rFluid];

  // Check exactness of radialVolumeWeights on rFluid for g(r) = 1 and g(r) = r
  const { rawWeights, totalVolumeFactor } = radialVolumeWeights(rFluid);
  const exactVol = (ro ** 3 - ri ** 3) / 3;
  const exactR1 = (ro ** 4 - ri ** 4) / 4;
  assert.ok(Math.abs(totalVolumeFactor - exactVol) < 1e-14);
  let intR1 = 0;
  for (let k = 0; k < rFluid.length; k++) intR1 += rawWeights[k] * rFluid[k];
  assert.ok(Math.abs(intR1 - exactR1) < 1e-14);

  // Build 3-D volume: f(r, t, p) = sqrt(r) * sqrt(3)*cos(t) + 2 * sqrt(5)*0.5*(3cos^2(t)-1)
  // On each shell r: P(r, l=1) = r (linear in r!), P(r, l=2) = 4 (constant in r!).
  // Put giant garbage inside r < 0.35 to verify [rMin, rMax] excludes inner core!
  const ntheta = 10;
  const nphi = 18;
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  const metadata = { nr: rAll.length, ntheta, nphi, r_inner: 0.0, r_outer: ro };
  const field = new Float64Array(rAll.length * ntheta * nphi);
  for (let ir = 0; ir < rAll.length; ir++) {
    const r = rAll[ir];
    for (let it = 0; it < ntheta; it++) {
      const c = Math.cos(theta[it]);
      for (let ip = 0; ip < nphi; ip++) {
        field[(ir * ntheta + it) * nphi + ip] = r < ri - 1e-6
          ? 1e6
          : Math.sqrt(r) * Math.sqrt(3) * c + 2 * Math.sqrt(5) * 0.5 * (3 * c * c - 1);
      }
    }
  }

  const vol = computeVolumeSpectrum({
    field,
    metadata,
    coords: { r: rAll, theta, phi },
    rMin: ri,
    rMax: ro,
    includeRadialMaps: true,
  });

  const exactVolPl1 = exactR1 / exactVol;
  const exactVolPl2 = 4.0;
  assert.equal(vol.shellCount, nr);
  assert.ok(Math.abs(vol.Pl[1] - exactVolPl1) < 1e-12, `Pl[1] = ${vol.Pl[1]} vs ${exactVolPl1}`);
  assert.ok(Math.abs(vol.Pl[2] - exactVolPl2) < 1e-12, `Pl[2] = ${vol.Pl[2]} vs ${exactVolPl2}`);
  assert.ok(Math.abs(vol.parsevalRatioL - 1) < 1e-12);

  // Per-shell radial heatmap values match P(r_s, l=1) = r_s and P(r_s, l=2) = 4 exactly
  const lCount = vol.lmax + 1;
  for (let s = 0; s < vol.shellCount; s++) {
    assert.ok(Math.abs(vol.radialPl[s * lCount + 1] - vol.radii[s]) < 1e-12);
    assert.ok(Math.abs(vol.radialPl[s * lCount + 2] - 4.0) < 1e-12);
  }
});

test("asymmetric non-uniform latitude grid exercises non-folded Legendre path cleanly", () => {
  // Asymmetric dense colatitude grid (shifted slightly north so theta[j] + theta[n-1-j] != pi)
  const ntheta = 64;
  const nphi = 32;
  const theta = Array.from({ length: ntheta }, (_, j) => {
    const u = (j + 0.5) / ntheta;
    return Math.PI * (u + 0.08 * u * (1 - u));
  });
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  const quad = detectLatitudeQuadrature(theta);
  assert.equal(quad.kind, "cell-cos-theta");
  assert.equal(quad.symmetric, false);

  const values = new Float64Array(ntheta * nphi);
  for (let it = 0; it < ntheta; it++) {
    const c = Math.cos(theta[it]);
    const s = Math.sin(theta[it]);
    for (let ip = 0; ip < nphi; ip++) {
      values[it * nphi + ip] = 3 * c + 3 * s * Math.cos(phi[ip]);
    }
  }
  const res = computeSurfaceSpectrum({ values, theta, phi, ntheta, nphi, lmax: 12 });
  // Exact: P(1) = 6, PlSym(1) = 3, PlAsym(1) = 3, P(m=0) = 3, P(m=1) = 3
  assert.ok(Math.abs(res.Pl[1] - 6) < 0.02, `asymmetric Pl[1] = ${res.Pl[1]}`);
  assert.ok(Math.abs(res.PlSym[1] - 3) < 0.01);
  assert.ok(Math.abs(res.PlAsym[1] - 3) < 0.01);
  assert.ok(Math.abs(res.parsevalRatioL - 1) < 0.01);
});

test("virtual longitudeDisplayField mean and fluctuation split raw volume spectrum additively", () => {
  const nr = 6, ntheta = 10, nphi = 20;
  const r = [0.35, 0.48, 0.61, 0.74, 0.87, 1.0];
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  const metadata = { nr, ntheta, nphi, r_inner: 0.35, r_outer: 1.0 };
  const raw = new Float32Array(nr * ntheta * nphi);
  for (let ir = 0; ir < nr; ir++) {
    for (let it = 0; it < ntheta; it++) {
      const c = Math.cos(theta[it]);
      const s = Math.sin(theta[it]);
      for (let ip = 0; ip < nphi; ip++) {
        const p = phi[ip];
        raw[(ir * ntheta + it) * nphi + ip] =
          (1 + r[ir]) * c + 2 * s * Math.cos(p) + 0.5 * s * s * Math.sin(2 * p);
      }
    }
  }
  const mean = computeLongitudeAverage({ field: raw, metadata, phi });
  const meanView = longitudeDisplayField(raw, mean, "mean", nphi);
  const fluctView = longitudeDisplayField(raw, mean, "fluctuation", nphi);

  const specRaw = computeVolumeSpectrum({ field: raw, metadata, coords: { r, theta, phi } });
  const specMean = computeVolumeSpectrum({ field: meanView, metadata, coords: { r, theta, phi } });
  const specFluct = computeVolumeSpectrum({ field: fluctView, metadata, coords: { r, theta, phi } });

  assert.ok(specFluct.Pm[0] < 1e-12, "fluctuation has zero m=0 power");
  for (let m = 1; m <= specMean.mmax; m++) {
    assert.ok(specMean.Pm[m] < 1e-12, `mean has zero m=${m} power`);
  }
  for (let l = 0; l <= specRaw.lmax; l++) {
    assert.ok(Math.abs((specMean.Pl[l] + specFluct.Pl[l]) - specRaw.Pl[l]) < 1e-6, `additive Pl[${l}]`);
  }
});

test("high-degree sectoral harmonic l=m=180 has zero underflow via Holmes-Featherstone scaling", () => {
  // Build normalized P_180^180(cos t) * cos(180 * phi) on GL ntheta=192, nphi=384:
  // Exact unit-sphere mean-square = (1/2) * int [P_180^180]^2 dx * (1/2) = 1 * 0.5 = 0.5.
  const m = 180;
  const ntheta = 192;
  const nphi = 384;
  const gl = gaussLegendreNodesWeights(ntheta);
  const theta = Array.from(gl.nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);

  let logConst = 0;
  for (let k = 1; k <= m; k++) logConst += 0.5 * Math.log((2 * k + 1) / (2 * k));

  const values = new Float64Array(ntheta * nphi);
  for (let it = 0; it < ntheta; it++) {
    const s = Math.sqrt(Math.max(0, 1 - gl.nodes[it] * gl.nodes[it]));
    const lnAmp = logConst + m * Math.log(s);
    const amp = lnAmp < -700 ? 0 : Math.exp(lnAmp);
    for (let ip = 0; ip < nphi; ip++) {
      values[it * nphi + ip] = amp * Math.cos(m * phi[ip]);
    }
  }

  const res = computeSurfaceSpectrum({ values, theta, phi, ntheta, nphi, lmax: 185 });
  assert.ok(Number.isFinite(res.Pl[180]));
  assert.ok(Math.abs(res.Pl[180] - 0.5) < 1e-11, `P(180) = ${res.Pl[180]} vs 0.5`);
  assert.ok(Math.abs(res.Pm[180] - 0.5) < 1e-11, `Pm(180) = ${res.Pm[180]} vs 0.5`);
  assert.ok(Math.abs(res.parsevalRatioL - 1) < 1e-11);
});

test("nonuniform longitude grid and CSV export work cleanly and NaN inputs fail explicitly", () => {
  const ntheta = 10;
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = [0, 0.25, 0.7, 1.3, 2.0, 2.7, 3.6, 4.4, 5.2, 5.9];
  const values = new Float64Array(ntheta * phi.length);
  for (let it = 0; it < ntheta; it++) {
    for (let ip = 0; ip < phi.length; ip++) {
      values[it * phi.length + ip] = 3 * Math.cos(theta[it]);
    }
  }
  const res = computeSurfaceSpectrum({ values, theta, phi, ntheta, nphi: phi.length });
  assert.equal(res.phiUniform, false);
  assert.ok(Math.abs(res.Pl[1] - 3) < 1e-12);

  const csv = spectrumToCsv(res, { mode: "degree", label1: "Br" });
  const rows = csv.trim().split("\n");
  assert.equal(rows[0], "l,P_l(Br),P_l_sym(Br),P_l_asym(Br),R_l_lowes(Br)");
  assert.equal(rows.length, res.lmax + 2);

  values[0] = NaN;
  assert.throws(() => computeSurfaceSpectrum({ values, theta, phi, ntheta, nphi: phi.length }), /non-finite/);
});

test("zero field, worker executeGeometryJob/transferList, series normalizations, and depth CSV work cleanly", async () => {
  const { executeGeometryJob, geometryTransferList } = await import("../src/geometry-jobs.js");
  const { buildSpectrumSeries, spectrumYAxisLabel } = await import("../src/spectrum-overlay.js");

  const ntheta = 8, nphi = 16;
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);

  // Zero field has no NaN or division by zero
  const zeros = new Float32Array(ntheta * nphi);
  const zRes = executeGeometryJob("surface-spectrum", { values: zeros, theta, phi, ntheta, nphi });
  assert.equal(zRes.spatialMeanSq, 0);
  assert.equal(zRes.parsevalRatioL, 1);
  assert.equal(zRes.zonalFraction, 0);
  assert.ok(geometryTransferList(zRes).length >= 5, "spectrum typed arrays transfer zero-copy");

  // Volume worker job + depth-degree CSV + comparison CSV + symmetry fraction additivity
  const nr = 4;
  const r = [0.35, 0.55, 0.78, 1.0];
  const vol1 = new Float32Array(nr * ntheta * nphi);
  const vol2 = new Float32Array(nr * ntheta * nphi);
  for (let ir = 0; ir < nr; ir++) {
    for (let it = 0; it < ntheta; it++) {
      const c = Math.cos(theta[it]);
      const s = Math.sin(theta[it]);
      for (let ip = 0; ip < nphi; ip++) {
        vol1[(ir * ntheta + it) * nphi + ip] = 3 * c + 3 * s * Math.cos(phi[ip]);
        vol2[(ir * ntheta + it) * nphi + ip] = 6 * c;
      }
    }
  }
  const vRes1 = executeGeometryJob("volume-spectrum", {
    field: vol1, metadata: { nr, ntheta, nphi, r_inner: 0.35, r_outer: 1 }, coords: { r, theta, phi },
  });
  const vRes2 = executeGeometryJob("volume-spectrum", {
    field: vol2, metadata: { nr, ntheta, nphi, r_inner: 0.35, r_outer: 1 }, coords: { r, theta, phi },
  });
  assert.ok(geometryTransferList(vRes1).length >= 8);

  // Symmetry split in fraction mode MUST share total-power denominator so sym + asym === total
  const sTot = buildSpectrumSeries(vRes1, { axis: "degree", component: "total", normalization: "fraction", logX: true });
  const sSym = buildSpectrumSeries(vRes1, { axis: "degree", component: "sym", normalization: "fraction", logX: true });
  const sAsym = buildSpectrumSeries(vRes1, { axis: "degree", component: "asym", normalization: "fraction", logX: true });
  assert.ok(Math.abs(sTot[0].y - 1.0) < 1e-6);
  assert.ok(Math.abs(sSym[0].y - 0.5) < 1e-6, "sym fraction is 0.5 of total");
  assert.ok(Math.abs(sAsym[0].y - 0.5) < 1e-6, "asym fraction is 0.5 of total");
  assert.ok(Math.abs((sSym[0].y + sAsym[0].y) - sTot[0].y) < 1e-12);

  // RMS & Mauersberger-Lowes series check at l=1: P(1) = 6 -> RMS = sqrt(6), Lowes = (3/2)*6 = 9
  const sRms = buildSpectrumSeries(vRes1, { axis: "degree", normalization: "rms", logX: true });
  const sLowes = buildSpectrumSeries(vRes1, { axis: "degree", normalization: "lowes", logX: true });
  assert.ok(Math.abs(sRms[0].y - Math.sqrt(6)) < 1e-5);
  assert.ok(Math.abs(sLowes[0].y - 9.0) < 1e-4);
  assert.match(spectrumYAxisLabel("lowes", "degree", "mT"), /Mauersberger–Lowes R\(ℓ\) \[mT²\]/);
  assert.match(spectrumYAxisLabel("rms", "order", "K"), /RMS amplitude √P \[K\]/);

  // Depth-degree CSV & dual comparison CSV
  const depthCsv = spectrumToCsv(vRes1, { mode: "depth-degree", label1: "Br" });
  const depthRows = depthCsv.trim().split("\n");
  assert.equal(depthRows.length, nr + 1);
  assert.ok(depthRows[0].startsWith("r_over_ro,l_0,l_1,"));

  const cmpCsv = spectrumToCsv(vRes1, { mode: "degree", secondary: vRes2, label1: "DC02:Br", label2: "DC08:Br" });
  assert.ok(cmpCsv.startsWith("l,P_l(DC02:Br),P_l_sym(DC02:Br),P_l_asym(DC02:Br),R_l_lowes(DC02:Br),P_l(DC08:Br),"));
});

test("real geometry worker runs surface-spectrum and volume-spectrum without detaching cached volumes", async () => {
  const { Worker } = await import("node:worker_threads");
  const { GeometryClient } = await import("../src/geometry-client.js");
  const client = new GeometryClient(() => {
    const worker = new Worker(new URL("./helpers/geometry-node-worker.mjs", import.meta.url));
    const adapter = { postMessage: data => worker.postMessage(data), terminate: () => worker.terminate() };
    worker.on("message", data => adapter.onmessage?.({ data }));
    worker.on("error", error => adapter.onerror?.({ message: error.message }));
    return adapter;
  });

  const nr = 4, ntheta = 8, nphi = 16;
  const r = [0.35, 0.55, 0.78, 1.0];
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  const field = new Float32Array(nr * ntheta * nphi);
  for (let ir = 0; ir < nr; ir++) {
    for (let it = 0; it < ntheta; it++) {
      const c = Math.cos(theta[it]);
      for (let ip = 0; ip < nphi; ip++) {
        field[(ir * ntheta + it) * nphi + ip] = 3 * c;
      }
    }
  }
  const original = field.slice();
  const progress = [];
  try {
    const res = await client.run("volume-spectrum", {
      field,
      metadata: { nr, ntheta, nphi, r_inner: 0.35, r_outer: 1 },
      coords: { r, theta, phi },
      includeRadialMaps: true,
    }, { onProgress: p => progress.push(p) });

    assert.equal(field.length, original.length, "source volume buffer is not detached");
    assert.deepEqual(field, original, "source volume buffer is unmodified");
    assert.ok(res.Pl instanceof Float64Array);
    assert.ok(res.radialPl instanceof Float64Array);
    assert.ok(Math.abs(res.Pl[1] - 3) < 1e-5);
    assert.ok(Math.abs(res.parsevalRatioL - 1) < 1e-6);
    assert.ok(progress.some(p => p.fraction === 1));
  } finally {
    client.cancelAll();
  }
});

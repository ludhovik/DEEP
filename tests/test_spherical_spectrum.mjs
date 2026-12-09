import assert from "node:assert/strict";
import test from "node:test";
import {
  gaussLegendreNodesWeights,
  detectLatitudeQuadrature,
  radialVolumeWeights,
  createRealFftPlan,
  computeSurfaceSpectrum,
  computeVolumeSpectrum,
  computeVectorSurfaceSpectrum,
  computeVectorVolumeSpectrum,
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
  assert.ok(cmpCsv.startsWith("l,P_l(DC02:Br),P_l_sym(DC02:Br),P_l_asym(DC02:Br),P_l(DC08:Br),P_l_sym(DC08:Br),P_l_asym(DC08:Br)\n"));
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

test("vector VSH spectrum of uniform Cartesian field matches exact l=1 poloidal energy across GL, Clenshaw-Curtis (with poles), and Fejer-1", () => {
  // v = a x_hat + b y_hat + c z_hat is purely l=1 poloidal with E = (1/2)(a^2 + b^2 + c^2).
  // Crucially, at the poles (theta = 0, pi), v_theta and v_phi are non-zero m=1 components!
  const a = 2.0, b = -1.5, c = 3.0;
  const exactTotal = 0.5 * (a * a + b * b + c * c);
  const exactM0 = 0.5 * c * c;
  const exactM1 = 0.5 * (a * a + b * b);

  const grids = [
    { name: "GL even (12x24)", theta: Array.from(gaussLegendreNodesWeights(12).nodes, Math.acos), nphi: 24, phi0: 0.17 },
    { name: "GL odd (11x15)", theta: Array.from(gaussLegendreNodesWeights(11).nodes, Math.acos), nphi: 15, phi0: 0 },
    { name: "CC even w/ poles (16x24)", theta: Array.from({ length: 16 }, (_, j) => (Math.PI * j) / 15), nphi: 24, phi0: 0.25 },
    { name: "CC odd w/ poles & mid (15x20)", theta: Array.from({ length: 15 }, (_, j) => (Math.PI * j) / 14), nphi: 20, phi0: 0 },
    { name: "Fejer-1 even (16x24)", theta: Array.from({ length: 16 }, (_, j) => (Math.PI * (j + 0.5)) / 16), nphi: 24, phi0: 0.1 },
    { name: "Fejer-1 odd (15x18)", theta: Array.from({ length: 15 }, (_, j) => (Math.PI * (j + 0.5)) / 15), nphi: 18, phi0: 0 },
  ];

  for (const g of grids) {
    const nt = g.theta.length;
    const phi = Array.from({ length: g.nphi }, (_, k) => g.phi0 + (2 * Math.PI * k) / g.nphi);
    const vr = new Float64Array(nt * g.nphi);
    const vt = new Float64Array(nt * g.nphi);
    const vp = new Float64Array(nt * g.nphi);
    for (let it = 0; it < nt; it++) {
      const ct = Math.cos(g.theta[it]);
      const st = Math.sin(g.theta[it]);
      for (let ip = 0; ip < g.nphi; ip++) {
        const cp = Math.cos(phi[ip]);
        const sp = Math.sin(phi[ip]);
        const idx = it * g.nphi + ip;
        vr[idx] = (a * cp + b * sp) * st + c * ct;
        vt[idx] = (a * cp + b * sp) * ct - c * st;
        vp[idx] = -a * sp + b * cp;
      }
    }
    const res = computeVectorSurfaceSpectrum({ vr, vt, vp, theta: g.theta, phi, ntheta: nt, nphi: g.nphi, energyKind: "KE" });
    assert.equal(res.vector, true);
    assert.equal(res.energyKind, "KE");
    assert.ok(Math.abs(res.spatialMeanSq - exactTotal) < 1e-12, `${g.name} spatial energy`);
    assert.ok(Math.abs(res.parsevalRatioL - 1) < 1e-12, `${g.name} Parseval L: ${res.parsevalRatioL}`);
    assert.ok(Math.abs(res.parsevalRatioM - 1) < 1e-12, `${g.name} Parseval M: ${res.parsevalRatioM}`);
    assert.ok(Math.abs(res.Pl[1] - exactTotal) < 1e-12, `${g.name} E(l=1)`);
    assert.ok(Math.abs(res.PlPol[1] - exactTotal) < 1e-12, `${g.name} E_pol(l=1)`);
    assert.ok(res.PlTor[1] < 1e-24, `${g.name} E_tor(l=1) = 0`);
    assert.ok(Math.abs(res.PlSym[1] - exactM1) < 1e-12, `${g.name} E_sym(l=1) = (a^2+b^2)/2`);
    assert.ok(Math.abs(res.PlAsym[1] - exactM0) < 1e-12, `${g.name} E_asym(l=1) = c^2/2`);
    assert.ok(Math.abs(res.Pm[0] - exactM0) < 1e-12, `${g.name} E(m=0)`);
    assert.ok(Math.abs(res.Pm[1] - exactM1) < 1e-12, `${g.name} E(m=1)`);
    assert.ok(Math.abs(res.PmPol[0] - exactM0) < 1e-12, `${g.name} E_pol(m=0)`);
    assert.ok(Math.abs(res.PmPol[1] - exactM1) < 1e-12, `${g.name} E_pol(m=1)`);
    assert.ok(Math.abs(res.poloidalFraction - 1) < 1e-12);
    assert.ok(res.toroidalFraction < 1e-24);
    for (let l = 0; l <= res.lmax; l++) {
      if (l !== 1) assert.ok(res.Pl[l] < 1e-24, `${g.name} E(l=${l}) = 0`);
    }
  }
});

test("exact 7-mode orthogonal Q/S/T vector superposition matches closed-form E(l), E(m), poloidal/toroidal, and symmetry across all grids", () => {
  // Mode 1: l=0,m=0 Q (pol, sym): 1.2 e_r                                -> E = 0.72
  // Mode 2: l=1,m=0 T (tor, sym): 2 sin(t) e_phi                         -> E = 4/3
  // Mode 3: l=2,m=0 T (tor, asym): 3 cos(t)sin(t) e_phi                  -> E = 0.6
  // Mode 4: l=2,m=1 S (pol, asym): grad_H [sin(t)cos(t) cos(p-0.5)]      -> E = 0.2
  // Mode 5: l=2,m=2 T (tor, asym): e_r x grad_H [sin^2(t) sin(2p+0.3)]   -> E = 0.8
  // Mode 6: l=3,m=2 Q+S (pol, asym): 2 Y e_r + 0.5 grad_H Y, Y=s^2 c cos2p -> E = 8/105 + 6/105 = 2/15
  // Mode 7: l=3,m=2 T (tor, sym): 0.5 e_r x grad_H [s^2 c sin(2p-0.4)]   -> E = 6/105 = 2/35
  const evalVec = (t, p) => {
    const c = Math.cos(t);
    const s = Math.sin(t);
    const c2t = Math.cos(2 * t);
    const vr = 1.2 + 2.0 * s * s * c * Math.cos(2 * p);
    const vt = c2t * Math.cos(p - 0.5)
      - 2 * s * Math.cos(2 * p + 0.3)
      + 0.5 * (2 * s * c * c - s * s * s) * Math.cos(2 * p)
      - s * c * Math.cos(2 * p - 0.4);
    const vp = 2.0 * s
      + 3.0 * c * s
      - c * Math.sin(p - 0.5)
      + 2 * s * c * Math.sin(2 * p + 0.3)
      - s * c * Math.sin(2 * p)
      + 0.5 * (2 * s * c * c - s * s * s) * Math.sin(2 * p - 0.4);
    return [vr, vt, vp];
  };

  const expPlPol = [0.72, 0.0, 0.2, 2 / 15];
  const expPlTor = [0.0, 4 / 3, 1.4, 2 / 35];
  const expPl = expPlPol.map((v, i) => v + expPlTor[i]);
  const expPlSym = [0.72, 4 / 3, 0.0, 2 / 35];
  const expPlAsym = [0.0, 0.0, 1.6, 2 / 15];
  const expPmPol = [0.72, 0.2, 2 / 15];
  const expPmTor = [4 / 3 + 0.6, 0.0, 0.8 + 2 / 35];
  const expPm = expPmPol.map((v, i) => v + expPmTor[i]);
  const expPmSym = [0.72 + 4 / 3, 0.0, 2 / 35];
  const expPmAsym = [0.6, 0.2, 0.8 + 2 / 15];
  const exactTotal = expPl.reduce((a, b) => a + b, 0);

  const grids = [
    { name: "GL even (14x24)", theta: Array.from(gaussLegendreNodesWeights(14).nodes, Math.acos), nphi: 24, phi0: 0.13 },
    { name: "GL odd (13x15)", theta: Array.from(gaussLegendreNodesWeights(13).nodes, Math.acos), nphi: 15, phi0: 0 },
    { name: "CC even (18x24)", theta: Array.from({ length: 18 }, (_, j) => (Math.PI * j) / 17), nphi: 24, phi0: 0.2 },
    { name: "CC odd (17x20)", theta: Array.from({ length: 17 }, (_, j) => (Math.PI * j) / 16), nphi: 20, phi0: 0 },
    { name: "Fejer-1 even (18x24)", theta: Array.from({ length: 18 }, (_, j) => (Math.PI * (j + 0.5)) / 18), nphi: 24, phi0: 0 },
    { name: "Fejer-1 odd (17x18)", theta: Array.from({ length: 17 }, (_, j) => (Math.PI * (j + 0.5)) / 17), nphi: 18, phi0: 0.07 },
  ];

  for (const g of grids) {
    const nt = g.theta.length;
    const phi = Array.from({ length: g.nphi }, (_, k) => g.phi0 + (2 * Math.PI * k) / g.nphi);
    const vr = new Float64Array(nt * g.nphi);
    const vt = new Float64Array(nt * g.nphi);
    const vp = new Float64Array(nt * g.nphi);
    for (let it = 0; it < nt; it++) {
      for (let ip = 0; ip < g.nphi; ip++) {
        const [r, t, p] = evalVec(g.theta[it], phi[ip]);
        const idx = it * g.nphi + ip;
        vr[idx] = r; vt[idx] = t; vp[idx] = p;
      }
    }
    const res = computeVectorSurfaceSpectrum({ vr, vt, vp, theta: g.theta, phi, ntheta: nt, nphi: g.nphi, energyKind: "ME" });
    assert.ok(Math.abs(res.spatialMeanSq - exactTotal) < 1e-12, `${g.name} total E`);
    assert.ok(Math.abs(res.parsevalRatioL - 1) < 1e-12, `${g.name} Parseval L`);
    assert.ok(Math.abs(res.parsevalRatioM - 1) < 1e-12, `${g.name} Parseval M`);

    for (let l = 0; l <= res.lmax; l++) {
      assert.ok(Math.abs(res.Pl[l] - (expPl[l] || 0)) < 1e-12, `${g.name} Pl[${l}]`);
      assert.ok(Math.abs(res.PlPol[l] - (expPlPol[l] || 0)) < 1e-12, `${g.name} PlPol[${l}]`);
      assert.ok(Math.abs(res.PlTor[l] - (expPlTor[l] || 0)) < 1e-12, `${g.name} PlTor[${l}]`);
      assert.ok(Math.abs(res.PlSym[l] - (expPlSym[l] || 0)) < 1e-12, `${g.name} PlSym[${l}]`);
      assert.ok(Math.abs(res.PlAsym[l] - (expPlAsym[l] || 0)) < 1e-12, `${g.name} PlAsym[${l}]`);
    }
    for (let m = 0; m <= res.shtMmax; m++) {
      assert.ok(Math.abs(res.Pm[m] - (expPm[m] || 0)) < 1e-12, `${g.name} Pm[${m}]`);
      assert.ok(Math.abs(res.PmPol[m] - (expPmPol[m] || 0)) < 1e-12, `${g.name} PmPol[${m}]`);
      assert.ok(Math.abs(res.PmTor[m] - (expPmTor[m] || 0)) < 1e-12, `${g.name} PmTor[${m}]`);
      assert.ok(Math.abs(res.PmSym[m] - (expPmSym[m] || 0)) < 1e-12, `${g.name} PmSym[${m}]`);
      assert.ok(Math.abs(res.PmAsym[m] - (expPmAsym[m] || 0)) < 1e-12, `${g.name} PmAsym[${m}]`);
    }
  }
});

test("potential exterior magnetic field B = -grad(Phi) satisfies 2*E_M(l) === Mauersberger-Lowes R(l) from B_r with zero toroidal energy", () => {
  // Phi(r,t,p) = g1 r^-2 cos(t) + g2 r^-3 sin(t)cos(t)cos(p-0.3) + g3 r^-4 sin^3(t)sin(3p) at r = 1
  const g1 = 4.0, g2 = 2.5, g3 = 1.8;
  const ntheta = 16, nphi = 32;
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  const Br = new Float64Array(ntheta * nphi);
  const Bt = new Float64Array(ntheta * nphi);
  const Bp = new Float64Array(ntheta * nphi);

  for (let it = 0; it < ntheta; it++) {
    const c = Math.cos(theta[it]);
    const s = Math.sin(theta[it]);
    const c2t = Math.cos(2 * theta[it]);
    for (let ip = 0; ip < nphi; ip++) {
      const p = phi[ip];
      const idx = it * nphi + ip;
      // B_r = -dPhi/dr at r=1
      Br[idx] = 2 * g1 * c + 3 * g2 * s * c * Math.cos(p - 0.3) + 4 * g3 * s * s * s * Math.sin(3 * p);
      // B_theta = -dPhi/dtheta at r=1
      Bt[idx] = g1 * s - g2 * c2t * Math.cos(p - 0.3) - 3 * g3 * s * s * c * Math.sin(3 * p);
      // B_phi = -(1/sin t) dPhi/dphi at r=1
      Bp[idx] = g2 * c * Math.sin(p - 0.3) - 3 * g3 * s * s * Math.cos(3 * p);
    }
  }

  const scalarBr = computeSurfaceSpectrum({ values: Br, theta, phi, ntheta, nphi });
  const vecME = computeVectorSurfaceSpectrum({ vr: Br, vt: Bt, vp: Bp, theta, phi, ntheta, nphi, energyKind: "ME" });

  assert.ok(vecME.toroidalFraction < 1e-26, "potential magnetic field has zero toroidal energy");
  assert.ok(Math.abs(vecME.parsevalRatioL - 1) < 1e-13);
  for (let l = 1; l <= 3; l++) {
    assert.ok(Math.abs(2 * vecME.Pl[l] - scalarBr.RlLowes[l]) < 1e-12, `2*E_M(${l}) === R_Lowes(${l})`);
    assert.ok(Math.abs(vecME.RlLowes[l] - scalarBr.RlLowes[l]) < 1e-12);
  }
  // Axial dipole (l=1,m=0) and (l=2,m=1) belong to dipole family (PlAsym); (l=3,m=3) belongs to quadrupole family (PlSym).
  assert.ok(vecME.PlSym[1] < 1e-26 && vecME.PlAsym[1] > 1);
  assert.ok(vecME.PlSym[2] < 1e-26 && vecME.PlAsym[2] > 0.1);
  assert.ok(vecME.PlAsym[3] < 1e-26 && vecME.PlSym[3] > 0.1);
});

test("vector volume spectrum integrates Chebyshev shell kinetic energy exactly and excludes inner core", () => {
  const ri = 0.35, ro = 1.0, nrFluid = 17;
  const rInner = [0.0, 0.1, 0.2, 0.3];
  const rFluid = Array.from({ length: nrFluid }, (_, k) =>
    0.5 * (ri + ro) - 0.5 * (ro - ri) * Math.cos((Math.PI * k) / (nrFluid - 1)));
  const rAll = [...rInner, ...rFluid];

  const ntheta = 10, nphi = 20;
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  const metadata = { nr: rAll.length, ntheta, nphi, r_inner: 0.0, r_outer: ro };

  // u = sqrt(r) * sin(t) e_phi (pure toroidal l=1, m=0, ES flow):
  // Shell energy E(r) = (1/2) <r sin^2(t)> = r / 3 (linear in r -> exact under radialVolumeWeights!).
  const ur = new Float64Array(rAll.length * ntheta * nphi);
  const ut = new Float64Array(rAll.length * ntheta * nphi);
  const up = new Float64Array(rAll.length * ntheta * nphi);
  for (let ir = 0; ir < rAll.length; ir++) {
    const r = rAll[ir];
    for (let it = 0; it < ntheta; it++) {
      const s = Math.sin(theta[it]);
      for (let ip = 0; ip < nphi; ip++) {
        const idx = (ir * ntheta + it) * nphi + ip;
        if (r < ri - 1e-6) {
          ur[idx] = ut[idx] = up[idx] = 1e6;
        } else {
          up[idx] = Math.sqrt(r) * s;
        }
      }
    }
  }

  const vol = computeVectorVolumeSpectrum({
    vr: ur, vt: ut, vp: up, metadata, coords: { r: rAll, theta, phi },
    rMin: ri, rMax: ro, includeRadialMaps: true, energyKind: "KE",
  });

  const exactVol = (ro ** 3 - ri ** 3) / 3;
  const exactR1 = (ro ** 4 - ri ** 4) / 4;
  const exactMeanE = (exactR1 / exactVol) / 3;

  assert.equal(vol.shellCount, nrFluid);
  assert.ok(Math.abs(vol.spatialMeanSq - exactMeanE) < 1e-13, `mean KE = ${vol.spatialMeanSq} vs ${exactMeanE}`);
  assert.ok(Math.abs(vol.Pl[1] - exactMeanE) < 1e-13);
  assert.ok(Math.abs(vol.PlTor[1] - exactMeanE) < 1e-13);
  assert.ok(vol.PlPol[1] < 1e-26);
  assert.ok(Math.abs(vol.Pm[0] - exactMeanE) < 1e-13);
  assert.ok(Math.abs(vol.PmTor[0] - exactMeanE) < 1e-13);
  assert.ok(Math.abs(vol.toroidalFraction - 1) < 1e-13);
  assert.ok(Math.abs(vol.zonalFraction - 1) < 1e-13);
  assert.ok(Math.abs(vol.symFraction - 1) < 1e-13, "solid-body-type rotation is 100% equatorially symmetric");
  assert.ok(Math.abs(vol.parsevalRatioL - 1) < 1e-13);

  const lCount = vol.lmax + 1;
  for (let s = 0; s < vol.shellCount; s++) {
    assert.ok(Math.abs(vol.radialPl[s * lCount + 1] - vol.radii[s] / 3) < 1e-13);
    assert.ok(Math.abs(vol.radialMeanSq[s] - vol.radii[s] / 3) < 1e-13);
  }
});

test("high-degree l=m=180 poloidal+toroidal VSH mode has zero underflow and exact energy split", () => {
  const m = 180;
  const ntheta = 192, nphi = 384;
  const gl = gaussLegendreNodesWeights(ntheta);
  const theta = Array.from(gl.nodes, Math.acos);
  const phi = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);

  let logConst = 0;
  for (let k = 1; k <= m; k++) logConst += 0.5 * Math.log((2 * k + 1) / (2 * k));
  const invNorm = 1 / Math.sqrt(m * (m + 1));

  // v = Re(2 * Psi_180^180 + 2 * Phi_180^180): exact E_pol(180) = 1.0, E_tor(180) = 1.0, E_total = 2.0.
  const vr = new Float64Array(ntheta * nphi);
  const vt = new Float64Array(ntheta * nphi);
  const vp = new Float64Array(ntheta * nphi);
  for (let it = 0; it < ntheta; it++) {
    const x = gl.nodes[it];
    const s = Math.sqrt(Math.max(0, 1 - x * x));
    const lnP = logConst + m * Math.log(s);
    if (lnP < -700) continue;
    const P = Math.exp(lnP);
    const D = (m * x * P) / s;
    const H = (m * P) / s;
    for (let ip = 0; ip < nphi; ip++) {
      const cp = Math.cos(m * phi[ip]);
      const sp = Math.sin(m * phi[ip]);
      const idx = it * nphi + ip;
      // 2 Re(Psi): (2/sqrt(l(l+1))) * (D cos(m p) e_t - H sin(m p) e_p)
      // 2 Re(Phi): (2/sqrt(l(l+1))) * (H sin(m p) e_t + D cos(m p) e_p)
      vt[idx] = 2 * invNorm * (D * cp + H * sp);
      vp[idx] = 2 * invNorm * (D * cp - H * sp);
    }
  }

  const res = computeVectorSurfaceSpectrum({ vr, vt, vp, theta, phi, ntheta, nphi, lmax: 185, energyKind: "KE" });
  assert.ok(Math.abs(res.PlPol[180] - 1.0) < 1e-11, `E_pol(180) = ${res.PlPol[180]}`);
  assert.ok(Math.abs(res.PlTor[180] - 1.0) < 1e-11, `E_tor(180) = ${res.PlTor[180]}`);
  assert.ok(Math.abs(res.Pl[180] - 2.0) < 1e-11, `E(180) = ${res.Pl[180]}`);
  assert.ok(Math.abs(res.PmPol[180] - 1.0) < 1e-11);
  assert.ok(Math.abs(res.PmTor[180] - 1.0) < 1e-11);
  assert.ok(Math.abs(res.parsevalRatioL - 1.0) < 1e-11);
});

test("asymmetric non-folded vector grid, KE/ME series normalizations, CSV export, and real worker vector round-trip work cleanly", async () => {
  const { buildSpectrumSeries, spectrumYAxisLabel } = await import("../src/spectrum-overlay.js");
  const { Worker } = await import("node:worker_threads");
  const { GeometryClient } = await import("../src/geometry-client.js");

  // 1. Asymmetric non-folded grid check with uniform z-vector + solid-body rotation
  const ntAsym = 64, npAsym = 32;
  const thetaAsym = Array.from({ length: ntAsym }, (_, j) => {
    const u = (j + 0.5) / ntAsym;
    return Math.PI * (u + 0.08 * u * (1 - u));
  });
  const phiAsym = Array.from({ length: npAsym }, (_, k) => (2 * Math.PI * k) / npAsym);
  const vrA = new Float64Array(ntAsym * npAsym);
  const vtA = new Float64Array(ntAsym * npAsym);
  const vpA = new Float64Array(ntAsym * npAsym);
  for (let it = 0; it < ntAsym; it++) {
    const c = Math.cos(thetaAsym[it]);
    const s = Math.sin(thetaAsym[it]);
    for (let ip = 0; ip < npAsym; ip++) {
      const idx = it * npAsym + ip;
      vrA[idx] = 2 * c;
      vtA[idx] = -2 * s;
      vpA[idx] = 3 * s; // pure toroidal l=1, m=0 -> E_tor = 3
    }
  }
  const asymRes = computeVectorSurfaceSpectrum({ vr: vrA, vt: vtA, vp: vpA, theta: thetaAsym, phi: phiAsym, ntheta: ntAsym, nphi: npAsym, lmax: 12, energyKind: "KE" });
  // Exact: E_pol(1) = 2, E_tor(1) = 3, total = 5
  assert.ok(Math.abs(asymRes.PlPol[1] - 2) < 0.02);
  assert.ok(Math.abs(asymRes.PlTor[1] - 3) < 0.02);

  // 2. Real Web Worker round-trip for vector-volume-spectrum without detaching cached Float32Arrays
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
  const vr = new Float32Array(nr * ntheta * nphi);
  const vt = new Float32Array(nr * ntheta * nphi);
  const vp = new Float32Array(nr * ntheta * nphi);
  for (let ir = 0; ir < nr; ir++) {
    for (let it = 0; it < ntheta; it++) {
      const c = Math.cos(theta[it]);
      const s = Math.sin(theta[it]);
      for (let ip = 0; ip < nphi; ip++) {
        const idx = (ir * ntheta + it) * nphi + ip;
        vr[idx] = 2 * c;   // uniform 2 z_hat -> E_pol(1) = 2
        vt[idx] = -2 * s;
        vp[idx] = 3 * s;   // toroidal -> E_tor(1) = 3
      }
    }
  }
  const origR = vr.slice();
  try {
    const res = await client.run("vector-volume-spectrum", {
      vr, vt, vp,
      metadata: { nr, ntheta, nphi, r_inner: 0.35, r_outer: 1 },
      coords: { r, theta, phi },
      includeRadialMaps: true,
      energyKind: "KE",
    });

    assert.equal(vr.length, origR.length, "cached component Float32Array is not detached");
    assert.deepEqual(vr, origR, "cached component Float32Array is unmodified");
    assert.equal(res.vector, true);
    assert.equal(res.energyKind, "KE");
    assert.ok(Math.abs(res.Pl[1] - 5) < 1e-5);
    assert.ok(Math.abs(res.PlPol[1] - 2) < 1e-5);
    assert.ok(Math.abs(res.PlTor[1] - 3) < 1e-5);
    assert.ok(Math.abs(res.parsevalRatioL - 1) < 1e-6);

    // Series normalizations for vector energy:
    // fraction: pol + tor === total === 1; RMS = sqrt(2*E) = sqrt(10); Lowes disabled for KE -> []
    const sPol = buildSpectrumSeries(res, { axis: "degree", component: "pol", normalization: "fraction", logX: true });
    const sTor = buildSpectrumSeries(res, { axis: "degree", component: "tor", normalization: "fraction", logX: true });
    const sRms = buildSpectrumSeries(res, { axis: "degree", normalization: "rms", logX: true });
    const sLowes = buildSpectrumSeries(res, { axis: "degree", normalization: "lowes", logX: true });
    const mPol = buildSpectrumSeries(res, { axis: "order", component: "pol", normalization: "fraction", excludeZero: false });
    const mTor = buildSpectrumSeries(res, { axis: "order", component: "tor", normalization: "fraction", excludeZero: false });

    assert.ok(Math.abs(sPol[0].y - 0.4) < 1e-5);
    assert.ok(Math.abs(sTor[0].y - 0.6) < 1e-5);
    assert.ok(Math.abs(mPol[0].y - 0.4) < 1e-5);
    assert.ok(Math.abs(mTor[0].y - 0.6) < 1e-5);
    assert.ok(Math.abs(sRms[0].y - Math.sqrt(10)) < 1e-4);
    assert.equal(res.RlLowes, null, "KE has no Mauersberger-Lowes potential spectrum");
    assert.equal(sLowes.length, 0, "Lowes series is disabled for KE");

    assert.match(spectrumYAxisLabel("power", "degree", "m/s", "KE"), /Raw ½⟨\|u\|²⟩ \[\(m\/s\)²\]/);
    assert.match(spectrumYAxisLabel("power", "degree", "mT", "ME"), /Raw ½⟨\|B\|²⟩ \[mT²\]/);
    assert.match(spectrumYAxisLabel("rms", "order", "m/s", "KE"), /RMS amplitude √⟨\|v\|²⟩ \[m\/s\]/);

    const degCsv = spectrumToCsv(res, { mode: "pol-tor", label1: "KE" });
    assert.ok(degCsv.startsWith("l,E_l(KE),E_l_pol(KE),E_l_tor(KE),E_l_sym(KE),E_l_asym(KE)\n"));
    const ordCsv = spectrumToCsv(res, { mode: "pol-tor-m", label1: "KE" });
    assert.ok(ordCsv.startsWith(
      `m,E_m_full(KE),E_m_retained_lmax${res.lmax}(KE),E_m_pol_lmax${res.lmax}(KE),E_m_tor_lmax${res.lmax}(KE),E_m_sym_lmax${res.lmax}(KE),E_m_asym_lmax${res.lmax}(KE),nyquist_convention(KE)\n`
    ));
  } finally {
    client.cancelAll();
  }
});

test("review regressions: fraction invariance across axes/cutoffs, lmax quadrature cap, full-field zonal badge, zero-field symmetry, Lowes scope, dual CSV, dual units, and nonuniform phi DC exactness", async () => {
  const {
    buildSpectrumSeries, spectrumYAxisLabel, isLowesApplicable, isComparableScale, formatSpectrumSummary,
  } = await import("../src/spectrum-overlay.js");

  // 1. Power fraction must NOT change between linear and log-log axes or manual lmax truncation
  const thetaCC = Array.from({ length: 17 }, (_, i) => (i * Math.PI) / 16);
  const phiCC = Array.from({ length: 40 }, (_, j) => (j * 2 * Math.PI) / 40);
  const vals = Float64Array.from(thetaCC.flatMap(t => phiCC.map(() => 3 + Math.sqrt(3) * Math.cos(t))));
  const res = computeSurfaceSpectrum({ theta: thetaCC, phi: phiCC, values: vals });
  for (const logX of [false, true]) {
    for (const excludeZero of [false, true]) {
      const pts = buildSpectrumSeries(res, { normalization: "fraction", logX, excludeZero });
      const d1 = pts.find(p => p.x === 1).y;
      assert.ok(Math.abs(d1 - 0.1) < 1e-13, `logX=${logX} excludeZero=${excludeZero}: got ${d1}, expected 0.1`);
    }
  }

  // 2. Manual lmax cannot exceed latitude quadrature exactLmax (17 CC -> capped at 8, never 16)
  const capped = computeSurfaceSpectrum({ theta: thetaCC, phi: phiCC, values: vals, lmax: 16 });
  assert.equal(capped.lmax, 8);
  assert.equal(capped.maxExactLmax, 8);
  assert.equal(capped.lmaxCapped, true);
  assert.equal(res.lmaxCapped, false);

  // 3. Full-field m=0 badge agrees with P(m=0)/<f^2> even when manual lmax excludes a zonal degree-4 mode
  // Mode A: l=4, m=0 -> sqrt(9) * P_4(cos t) has unit mean square
  // Mode B: l=1, m=1 -> sqrt(3) * sin(t) * cos(p) has unit mean square (total = 2, zonal = 0.5)
  const thetaGL = Array.from(gaussLegendreNodesWeights(12).nodes, Math.acos);
  const phiGL = Array.from({ length: 24 }, (_, j) => (j * 2 * Math.PI) / 24);
  const mixed = new Float64Array(thetaGL.length * phiGL.length);
  for (let it = 0; it < thetaGL.length; it++) {
    const c = Math.cos(thetaGL[it]);
    const s = Math.sin(thetaGL[it]);
    const p4 = (35 * c ** 4 - 30 * c * c + 3) / 8;
    for (let ip = 0; ip < phiGL.length; ip++) {
      mixed[it * phiGL.length + ip] = 3 * p4 + Math.sqrt(3) * s * Math.cos(phiGL[ip]);
    }
  }
  const cut1 = computeSurfaceSpectrum({ theta: thetaGL, phi: phiGL, values: mixed, lmax: 1 });
  const cut4 = computeSurfaceSpectrum({ theta: thetaGL, phi: phiGL, values: mixed, lmax: 4 });
  assert.ok(Math.abs(cut1.zonalFraction - 0.5) < 1e-12, `lmax=1 zonalFraction=${cut1.zonalFraction}`);
  assert.ok(Math.abs(cut4.zonalFraction - 0.5) < 1e-12, `lmax=4 zonalFraction=${cut4.zonalFraction}`);
  // Degree 1 fraction under manual lmax=1 is still 0.5 of total spatial mean-square (NOT 1.0!)
  const fCut1 = buildSpectrumSeries(cut1, { normalization: "fraction", logX: true });
  assert.ok(Math.abs(fCut1.find(p => p.x === 1).y - 0.5) < 1e-12);

  // 4. Zero field has explicit asymFraction === 0 and summary shows "—" (never 100% antisymmetric / dipole-family)
  const zeroRes = computeSurfaceSpectrum({ theta: thetaGL, phi: phiGL, values: new Float64Array(mixed.length) });
  assert.equal(zeroRes.symFraction, 0);
  assert.equal(zeroRes.asymFraction, 0);
  assert.equal(zeroRes.zonalFraction, 0);
  const zeroVecME = computeVectorSurfaceSpectrum({
    vr: new Float64Array(mixed.length), vt: new Float64Array(mixed.length), vp: new Float64Array(mixed.length),
    theta: thetaGL, phi: phiGL, energyKind: "ME",
  });
  const zeroSummary = formatSpectrumSummary({ primary: zeroVecME, unit1: "" });
  assert.match(zeroSummary, /dipole-family parity \(ℓ≤\d+\): —/);
  assert.doesNotMatch(zeroSummary, /100\.0%/);

  // 5. Mauersberger-Lowes physical scope guard & purely toroidal magnetic field B_phi = 2 sin(theta) -> R_Lowes === 0
  assert.equal(isLowesApplicable({ scope: "surface", vector: false }, "Br"), true);
  assert.equal(isLowesApplicable({ scope: "surface", vector: false }, "Br_CMB_lmax13"), true);
  assert.equal(isLowesApplicable({ scope: "surface", vector: true, energyKind: "ME" }, "ME"), true);
  assert.equal(isLowesApplicable({ scope: "surface", vector: false }, "T"), false);
  assert.equal(isLowesApplicable({ scope: "surface", vector: false }, "Bt"), false);
  assert.equal(isLowesApplicable({ scope: "surface", vector: true, energyKind: "KE" }, "KE"), false);
  assert.equal(isLowesApplicable({ scope: "volume", vector: false }, "Br"), false);
  assert.equal(isLowesApplicable({ scope: "volume", vector: true, energyKind: "ME" }, "ME"), false);

  const zeros = new Float64Array(thetaGL.length * phiGL.length);
  const bPhiTor = Float64Array.from(thetaGL.flatMap(t => phiGL.map(() => 2 * Math.sin(t))));
  const torME = computeVectorSurfaceSpectrum({ vr: zeros, vt: zeros, vp: bPhiTor, theta: thetaGL, phi: phiGL, energyKind: "ME" });
  assert.ok(Math.abs(torME.Pl[1] - 4 / 3) < 1e-13, "toroidal B_phi has E(1) = 4/3");
  assert.ok(torME.RlLowes[1] < 1e-28, `purely toroidal B has B_r = 0 so Lowes R(1) must be 0, got ${torME.RlLowes[1]}`);
  const torLowesPts = buildSpectrumSeries(torME, { axis: "degree", normalization: "lowes", logX: true });
  assert.ok(torLowesPts.every(pt => pt.y < 1e-28), "Lowes series for purely toroidal B is identically 0");
  const torKE = computeVectorSurfaceSpectrum({ vr: zeros, vt: zeros, vp: bPhiTor, theta: thetaGL, phi: phiGL, energyKind: "KE" });
  assert.equal(torKE.RlLowes, null);
  assert.equal(buildSpectrumSeries(torKE, { axis: "degree", normalization: "lowes", logX: true }).length, 0);

  // 6. Pure axial octupole ME (l=3, m=0) is labeled "dipole-family parity", NOT "dip:"
  const octBr = new Float64Array(thetaGL.length * phiGL.length);
  const octBt = new Float64Array(thetaGL.length * phiGL.length);
  for (let it = 0; it < thetaGL.length; it++) {
    const c = Math.cos(thetaGL[it]);
    const s = Math.sin(thetaGL[it]);
    // P_3(c) = (5c^3 - 3c)/2, dP_3/dt = -s*(15c^2 - 3)/2; potential Phi ~ r^-4 P_3(c) -> B_r = 4 P_3(c), B_t = -dP_3/dt
    const p3 = 0.5 * (5 * c * c * c - 3 * c);
    const dp3dt = -0.5 * s * (15 * c * c - 3);
    for (let ip = 0; ip < phiGL.length; ip++) {
      octBr[it * phiGL.length + ip] = 4 * p3;
      octBt[it * phiGL.length + ip] = -dp3dt;
    }
  }
  const octME = computeVectorSurfaceSpectrum({ vr: octBr, vt: octBt, vp: zeros, theta: thetaGL, phi: phiGL, energyKind: "ME" });
  assert.ok(octME.Pl[3] > 1 && octME.Pl[1] < 1e-26);
  const octSummary = formatSpectrumSummary({ primary: octME, unit1: "" });
  assert.match(octSummary, /dipole-family parity \(ℓ≤\d+\): 100\.0%/);
  assert.doesNotMatch(octSummary, /\bdip:/);

  // 7. Raw KE vs ME comparison flags incompatible scale even when both are dimensionless, and warns on differing radial support
  assert.equal(isComparableScale({ primary: torKE, secondary: torME, unit1: "", unit2: "", normalization: "power" }), false);
  assert.equal(isComparableScale({ primary: torKE, secondary: torME, unit1: "", unit2: "", normalization: "fraction" }), true);
  assert.equal(isComparableScale({ primary: torKE, secondary: torKE, unit1: "", unit2: "", normalization: "power" }), true);
  const keVsMeSummary = formatSpectrumSummary({
    primary: torKE, secondary: torME, unit1: "", unit2: "", normalization: "power",
    scopeLabel1: "volume mean r/r_o ∈ [0.35, 1.00] (10 shells)",
    scopeLabel2: "volume mean r/r_o ∈ [0.00, 1.00] (14 shells)",
  });
  assert.match(keVsMeSummary, /not solver energy ratio/i);
  assert.match(keVsMeSummary, /different radial support/i);
  assert.match(spectrumYAxisLabel("power", "degree", "", "KE", "", "ME"), /Raw ½⟨\|v\|²⟩/);

  // 8. Dual-unit Y-axis labels
  assert.match(spectrumYAxisLabel("power", "degree", "K", null, "mT"), /\[K² vs mT²\]/);
  assert.match(spectrumYAxisLabel("rms", "degree", "K", null, "mT"), /\[K vs mT\]/);
  assert.equal(spectrumYAxisLabel("fraction", "degree", "K", null, "mT"), "Fraction of total power");

  // 9. Vector order-1 fraction is invariant across linear vs log-log, and truncated order CSV separates full vs retained energy
  // u_phi = sin(t) (l=1,m=0 -> E = 1/3) + sqrt(15/2)*cos(t)*sin(t) (l=2,m=0 -> E = 1/2) => E_m_full(0) = 5/6, E_m_retained_lmax1(0) = 1/3
  const truncUp = Float64Array.from(thetaGL.flatMap(t => phiGL.map(() =>
    Math.sin(t) + Math.sqrt(7.5) * Math.cos(t) * Math.sin(t))));
  const truncVec = computeVectorSurfaceSpectrum({ vr: zeros, vt: zeros, vp: truncUp, theta: thetaGL, phi: phiGL, lmax: 1, energyKind: "KE" });
  const truncCsv = spectrumToCsv(truncVec, { mode: "pol-tor-m", label1: "u" });
  const truncLines = truncCsv.trim().split("\n");
  assert.equal(truncLines[0], "m,E_m_full(u),E_m_retained_lmax1(u),E_m_pol_lmax1(u),E_m_tor_lmax1(u),E_m_sym_lmax1(u),E_m_asym_lmax1(u),nyquist_convention(u)");
  const m0Row = truncLines[1].split(",").map(Number);
  assert.ok(Math.abs(m0Row[1] - 5 / 6) < 1e-7, `E_m_full(0) = ${m0Row[1]} vs 5/6`);
  assert.ok(Math.abs(m0Row[2] - 1 / 3) < 1e-7, `E_m_retained_lmax1(0) = ${m0Row[2]} vs 1/3`);
  assert.ok(Math.abs(m0Row[3] + m0Row[4] - m0Row[2]) < 1e-7, "pol + tor === retained");

  // Equal energy in m=0 and m=1: order-1 fraction stays 0.5 on both linear and log-log axes
  const eqM0M1Ur = Float64Array.from(thetaGL.flatMap(t => phiGL.map(p => Math.sqrt(3) * Math.cos(t) + Math.sqrt(3) * Math.sin(t) * Math.cos(p))));
  const eqM0M1 = computeVectorSurfaceSpectrum({ vr: eqM0M1Ur, vt: zeros, vp: zeros, theta: thetaGL, phi: phiGL, energyKind: "KE" });
  for (const logX of [false, true]) {
    const pts = buildSpectrumSeries(eqM0M1, { axis: "order", normalization: "fraction", logX });
    assert.ok(Math.abs(pts.find(p => p.x === 1).y - 0.5) < 1e-12, `vector order-1 fraction logX=${logX}`);
  }

  // 10. Nonuniform longitude: constant field has zero leakage into m > 0 AND sets approximate = true
  const phiIrreg = [0, 0.25, 0.7, 1.3, 2.0, 2.7, 3.6, 4.4, 5.2, 5.9];
  const constIrreg = Float64Array.from({ length: thetaGL.length * phiIrreg.length }, () => 2.5);
  const irregRes = computeSurfaceSpectrum({ theta: thetaGL, phi: phiIrreg, values: constIrreg });
  assert.equal(irregRes.phiUniform, false);
  assert.equal(irregRes.approximate, true);
  assert.ok(Math.abs(irregRes.parsevalRatioM - 1) < 1e-13, `nonuniform constant Parseval M=${irregRes.parsevalRatioM}`);
  for (let m = 1; m <= irregRes.mmax; m++) {
    assert.ok(irregRes.Pm[m] < 1e-26, `nonuniform constant Pm[${m}]=${irregRes.Pm[m]} should be 0`);
  }

  // 11. CSV export includes BOTH degree & order columns in "both" mode and BOTH fields in depth comparison
  const bothCsv = spectrumToCsv(cut4, { mode: "both", secondary: cut1, label1: "F1", label2: "F2" });
  const bothRows = bothCsv.trim().split("\n");
  assert.ok(bothRows[0].includes("P_l(F1)") && bothRows[0].includes("P_l(F2)")
    && bothRows[0].includes(",m,P_m(F1),nyquist_convention(F1),P_m(F2),nyquist_convention(F2)"));
  assert.equal(bothRows.length, Math.max(cut4.lmax, cut4.mmax) + 2);

  const nr = 3;
  const r = [0.5, 0.75, 1.0];
  const vol1 = new Float32Array(nr * thetaGL.length * phiGL.length).fill(1);
  const vol2 = new Float32Array(nr * thetaGL.length * phiGL.length).fill(2);
  const v1 = computeVolumeSpectrum({ field: vol1, metadata: { nr, ntheta: thetaGL.length, nphi: phiGL.length, r_inner: 0.5, r_outer: 1 }, coords: { r, theta: thetaGL, phi: phiGL } });
  const v2 = computeVolumeSpectrum({ field: vol2, metadata: { nr, ntheta: thetaGL.length, nphi: phiGL.length, r_inner: 0.5, r_outer: 1 }, coords: { r, theta: thetaGL, phi: phiGL } });
  const dualDepthCsv = spectrumToCsv(v1, { mode: "depth-degree", secondary: v2, label1: "Br", label2: "T" });
  const dRows = dualDepthCsv.trim().split("\n");
  assert.ok(dRows[0].startsWith("field,r_over_ro,l_0,"));
  assert.equal(dRows.length, 1 + 2 * nr);
  assert.ok(dRows[1].startsWith("Br,") && dRows[1 + nr].startsWith("T,"));
});

test("re-audit regressions: nonuniform longitude preserves high orders continuously, scalar Lowes CSV respects eligibility, and depth heatmaps align axes and log colour ticks", async () => {
  const { paintSpectrumCanvas } = await import("../src/spectrum-overlay.js");

  // 1. Nonuniform longitude continuity: 20 GL x 16 phi with sin^7(theta) cos(7 phi).
  // Shifting one longitude by 2e-5 rad (or 0.05 rad) must preserve exact degree-7 power for scalar AND ME.
  const ntheta = 20, nphi = 16;
  const theta = Array.from(gaussLegendreNodesWeights(ntheta).nodes, Math.acos);
  const phiUniform = Array.from({ length: nphi }, (_, k) => (2 * Math.PI * k) / nphi);
  const phiTinyShift = phiUniform.slice();
  phiTinyShift[3] += 2e-5;
  const phiModShift = phiUniform.slice();
  phiModShift[3] += 0.05;
  phiModShift[11] -= 0.04;

  const evalField = phiGrid => Float64Array.from(
    theta.flatMap(t => {
      const s7 = Math.sin(t) ** 7;
      return phiGrid.map(p => s7 * Math.cos(7 * p));
    }),
  );

  const scalarUnif = computeSurfaceSpectrum({ values: evalField(phiUniform), theta, phi: phiUniform });
  const scalarTiny = computeSurfaceSpectrum({ values: evalField(phiTinyShift), theta, phi: phiTinyShift });
  const scalarMod = computeSurfaceSpectrum({ values: evalField(phiModShift), theta, phi: phiModShift });
  assert.equal(scalarTiny.phiUniform, false);
  assert.ok(Math.abs(scalarTiny.Pl[7] - scalarUnif.Pl[7]) < 1e-12,
    `tiny shift scalar Pl[7]=${scalarTiny.Pl[7]} vs uniform ${scalarUnif.Pl[7]}`);
  assert.ok(Math.abs(scalarMod.Pl[7] - scalarUnif.Pl[7]) < 1e-12,
    `moderate shift scalar Pl[7]=${scalarMod.Pl[7]} vs uniform ${scalarUnif.Pl[7]}`);
  assert.ok(scalarTiny.Pl[0] < 1e-26, "no DC leakage from m=7 on perturbed grid");

  const zeros = new Float64Array(ntheta * nphi);
  const meUnif = computeVectorSurfaceSpectrum({ vr: evalField(phiUniform), vt: zeros, vp: zeros, theta, phi: phiUniform, energyKind: "ME" });
  const meTiny = computeVectorSurfaceSpectrum({ vr: evalField(phiTinyShift), vt: zeros, vp: zeros, theta, phi: phiTinyShift, energyKind: "ME" });
  assert.ok(Math.abs(meTiny.Pl[7] - meUnif.Pl[7]) < 1e-12,
    `tiny shift ME Pl[7]=${meTiny.Pl[7]} vs uniform ${meUnif.Pl[7]}`);

  // Mixed harmonics through m=4 on irregular 10-point longitude grid are also exact, and constants stay exact
  const phiIrreg = [0, 0.25, 0.7, 1.3, 2.0, 2.7, 3.6, 4.4, 5.2, 5.9];
  const mixIrreg = Float64Array.from(theta.flatMap(() =>
    phiIrreg.map(p => 1.5 + 2 * Math.cos(p - 0.2) + Math.sin(3 * p + 0.4) + 0.5 * Math.cos(4 * p))));
  const mixRes = computeSurfaceSpectrum({ values: mixIrreg, theta, phi: phiIrreg });
  // Expected order powers: m=0: 2.25, m=1: 2.0, m=2: 0, m=3: 0.5, m=4: 0.125
  assert.ok(Math.abs(mixRes.Pm[0] - 2.25) < 1e-11);
  assert.ok(Math.abs(mixRes.Pm[1] - 2.0) < 1e-11);
  assert.ok(mixRes.Pm[2] < 1e-24);
  assert.ok(Math.abs(mixRes.Pm[3] - 0.5) < 1e-11);
  assert.ok(Math.abs(mixRes.Pm[4] - 0.125) < 1e-11);

  // Pathological clustered longitude grid falls back cleanly to conditioned WLS without blow-up and preserves constants
  const phiClustered = Array.from({ length: 16 }, (_, k) => (Math.PI * k) / 16);
  const constClustered = Float64Array.from({ length: ntheta * 16 }, () => 3.0);
  const clRes = computeSurfaceSpectrum({ values: constClustered, theta, phi: phiClustered });
  assert.ok(Math.abs(clRes.Pm[0] - 9.0) < 1e-11);
  for (let m = 1; m <= clRes.mmax; m++) assert.ok(Number.isFinite(clRes.Pm[m]) && clRes.Pm[m] < 1e-20);

  // 2. Per-field Lowes CSV eligibility for scalar T, surface Br, volume Br, and mixed exports
  const tVals = Float64Array.from(theta.flatMap(t => phiUniform.map(() => Math.cos(t))));
  const tSurf = computeSurfaceSpectrum({ values: tVals, theta, phi: phiUniform });
  const brSurf = computeSurfaceSpectrum({ values: tVals, theta, phi: phiUniform });
  const tCsv = spectrumToCsv(tSurf, { mode: "degree", label1: "T" });
  assert.equal(tCsv.split("\n")[0], "l,P_l(T),P_l_sym(T),P_l_asym(T)", "temperature CSV omits R_l_lowes");
  const brCsv = spectrumToCsv(brSurf, { mode: "degree", label1: "Br" });
  assert.equal(brCsv.split("\n")[0], "l,P_l(Br),P_l_sym(Br),P_l_asym(Br),R_l_lowes(Br)", "surface Br CSV includes R_l_lowes");
  const mixedCsv = spectrumToCsv(brSurf, { mode: "degree", secondary: tSurf, label1: "Br", label2: "T" });
  assert.equal(
    mixedCsv.split("\n")[0],
    "l,P_l(Br),P_l_sym(Br),P_l_asym(Br),R_l_lowes(Br),P_l(T),P_l_sym(T),P_l_asym(T)",
    "mixed surface Br vs T CSV includes Lowes only for Br"
  );
  const explicitCsv = spectrumToCsv(tSurf, { mode: "degree", secondary: brSurf, label1: "custom1", label2: "custom2", lowesValid1: false, lowesValid2: true });
  assert.equal(
    explicitCsv.split("\n")[0],
    "l,P_l(custom1),P_l_sym(custom1),P_l_asym(custom1),P_l(custom2),P_l_sym(custom2),P_l_asym(custom2),R_l_lowes(custom2)"
  );

  // 3. Dual-panel depth heatmap shares one horizontal degree scale (lmax=8 top, lmax=16 bottom)
  //    and places log colourbar ticks at their actual values (maxVal=0.4 -> "0.4", NOT "10⁰").
  const makeDepthSpec = (lmax, peakVal) => {
    const radii = Float64Array.from([0.4, 0.7, 1.0]);
    const cols = lmax + 1;
    const radialPl = new Float64Array(radii.length * cols);
    for (let s = 0; s < radii.length; s++) {
      for (let l = 0; l < cols; l++) radialPl[s * cols + l] = peakVal * 0.5 ** l;
    }
    return {
      spectrum: true, vector: false, scope: "volume", lmax, mmax: lmax,
      radii, rOuter: 1.0, shellCount: radii.length,
      radialMeanSq: Float64Array.from([peakVal, peakVal, peakVal]),
      radialPl, radialPm: radialPl,
    };
  };
  const makeRecordingCanvas = () => {
    const texts = [];
    const ctx = {
      fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "",
      setTransform() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
      stroke() {}, save() {}, restore() {}, translate() {}, rotate() {}, clip() {}, rect() {},
      arc() {}, fill() {}, setLineDash() {}, measureText: t => ({ width: String(t).length * 6 }),
      fillText(text, x, y) { texts.push({ text: String(text), x, y }); },
    };
    return { canvas: { width: 0, height: 0, getContext: () => ctx }, texts };
  };

  const spec8 = makeDepthSpec(8, 0.4);
  const spec16 = makeDepthSpec(16, 0.4);
  const width = 540, height = 340;
  // pad = { left: 56, right: 64, top: 28, bottom: 42 }, gap = 26 -> plotW = 420, totalH = 244, panelH = 122
  const panel0Y = 28 + 60;
  const panel1Y = 28 + 122 + 26 + 60;
  // At 50% width in linear x over shared [0, 16], BOTH panels must read degree 8!
  const midX = 56 + 0.5 * 420;
  const rec0 = makeRecordingCanvas();
  const h0 = paintSpectrumCanvas(rec0.canvas, {
    primary: spec8, secondary: spec16, label1: "A", label2: "B",
    plotMode: "depth-degree", normalization: "power", scale: "semilog-y", excludeZero: false,
    width, height, dpr: 1, hoverPx: { x: midX, y: panel0Y },
  });
  const rec1 = makeRecordingCanvas();
  const h1 = paintSpectrumCanvas(rec1.canvas, {
    primary: spec8, secondary: spec16, label1: "A", label2: "B",
    plotMode: "depth-degree", normalization: "power", scale: "semilog-y", excludeZero: false,
    width, height, dpr: 1, hoverPx: { x: midX, y: panel1Y },
  });
  assert.equal(h0.index, 8, "top panel (lmax=8) at 50% width reads shared degree 8");
  assert.equal(h1.index, 8, "bottom panel (lmax=16) at 50% width reads shared degree 8");

  // At 75% width (degree 12): top panel (lmax=8) is blank -> null hover; bottom panel reads degree 12
  const hiX = 56 + 0.75 * 420;
  const hBlank = paintSpectrumCanvas(makeRecordingCanvas().canvas, {
    primary: spec8, secondary: spec16, label1: "A", label2: "B",
    plotMode: "depth-degree", normalization: "power", scale: "semilog-y", excludeZero: false,
    width, height, dpr: 1, hoverPx: { x: hiX, y: panel0Y },
  });
  const hBottom = paintSpectrumCanvas(makeRecordingCanvas().canvas, {
    primary: spec8, secondary: spec16, label1: "A", label2: "B",
    plotMode: "depth-degree", normalization: "power", scale: "semilog-y", excludeZero: false,
    width, height, dpr: 1, hoverPx: { x: hiX, y: panel1Y },
  });
  assert.equal(hBlank, null, "hover over blank region past lmax=8 returns null");
  assert.equal(hBottom.index, 12, "bottom panel at 75% width reads degree 12");

  // Log colourbar ticks for maxVal = 0.4 must show exact "0.4" at top, NEVER "10⁰", and place 10−¹ at its exact log pixel
  const cbEntries = rec0.texts.filter(t => t.x > 56 + 420);
  const cbTexts = cbEntries.map(t => t.text);
  assert.ok(cbTexts.includes("0.4"), `colourbar should label actual max 0.4, got ${JSON.stringify(cbTexts)}`);
  assert.ok(!cbTexts.includes("10⁰"), `colourbar must not mislabel 0.4 as 10⁰, got ${JSON.stringify(cbTexts)}`);
  const topTick = cbEntries.find(t => t.text === "0.4");
  const decTick = cbEntries.find(t => t.text === "10−¹");
  assert.ok(decTick, `colourbar should include exact 10−¹ tick, got ${JSON.stringify(cbTexts)}`);
  const cbTop = 28, cbH = 270, cHi = Math.log10(0.4);
  const expectedDecY = cbTop + ((cHi - (-1)) / 6) * cbH;
  assert.equal(topTick.y, cbTop, "max label 0.4 sits at top of colourbar");
  assert.ok(Math.abs(decTick.y - expectedDecY) < 1e-6, `10−¹ tick at y=${decTick.y}, expected ${expectedDecY}`);
});

test("c67adc7 audit regressions: large perturbed longitude preserves high orders via Taylor-FFT, fit truncation propagates everywhere without fake zeros, and single-shell depth heatmap renders a centred band with restricted hover", async () => {
  const {
    paintSpectrumCanvas, formatSpectrumBadge, formatSpectrumSummary,
  } = await import("../src/spectrum-overlay.js");

  // 1. Exact 144 x 513 audit counterexample: f = sin^129(theta) cos(129 phi) with phi[6] shifted by 2e-5 rad.
  //    Taylor-FFT collocation must recover exact Pm[129], Pl[129], and raw ME Pl[129] to ~1e-13.
  const nt513 = 144;
  const np513 = 513;
  const theta144 = Array.from(gaussLegendreNodesWeights(nt513).nodes, Math.acos);
  const phi513Unif = Array.from({ length: np513 }, (_, k) => (2 * Math.PI * k) / np513);
  const phi513Pert = phi513Unif.slice();
  phi513Pert[6] += 2e-5;

  const evalSect129 = phiGrid => {
    const out = new Float64Array(nt513 * np513);
    const cos129 = Float64Array.from(phiGrid, p => Math.cos(129 * p));
    for (let it = 0; it < nt513; it++) {
      const s = Math.sin(theta144[it]) ** 129;
      const off = it * np513;
      for (let ip = 0; ip < np513; ip++) out[off + ip] = s * cos129[ip];
    }
    return out;
  };
  const valsUnif = evalSect129(phi513Unif);
  const valsPert = evalSect129(phi513Pert);

  const scUnif = computeSurfaceSpectrum({ values: valsUnif, theta: theta144, phi: phi513Unif, lmax: 129 });
  const scPert = computeSurfaceSpectrum({ values: valsPert, theta: theta144, phi: phi513Pert, lmax: 129 });
  assert.equal(scPert.phiUniform, false);
  assert.equal(scPert.mmax, 256);
  assert.equal(scPert.gridMmax, 256);
  assert.equal(scPert.ordersTruncated, false);
  assert.equal(scPert.incompleteDegrees, false);
  assert.ok(Math.abs(scPert.Pm[129] - scUnif.Pm[129]) < 1e-12,
    `513-phi perturbed Pm[129]=${scPert.Pm[129]} vs uniform ${scUnif.Pm[129]}`);
  assert.ok(Math.abs(scPert.Pl[129] - scUnif.Pl[129]) < 1e-12,
    `513-phi perturbed Pl[129]=${scPert.Pl[129]} vs uniform ${scUnif.Pl[129]}`);
  assert.ok(scPert.Pm[0] < 1e-26, `513-phi perturbed DC leakage Pm[0]=${scPert.Pm[0]}`);

  const zeros513 = new Float64Array(nt513 * np513);
  const meUnif = computeVectorSurfaceSpectrum({
    vr: valsUnif, vt: zeros513, vp: zeros513, theta: theta144, phi: phi513Unif, lmax: 129, energyKind: "ME",
  });
  const mePert = computeVectorSurfaceSpectrum({
    vr: valsPert, vt: zeros513, vp: zeros513, theta: theta144, phi: phi513Pert, lmax: 129, energyKind: "ME",
  });
  assert.ok(Math.abs(mePert.Pl[129] - meUnif.Pl[129]) < 1e-12,
    `513-phi perturbed raw ME Pl[129]=${mePert.Pl[129]} vs uniform ${meUnif.Pl[129]}`);
  assert.ok(Math.abs(mePert.Pm[129] - meUnif.Pm[129]) < 1e-12);

  // Also test even-nphi > 512 perturbed grid (both high pair modes m=200,259 and grid-aligned Nyquist cosine m=260)
  const np520 = 520;
  const thetaSmall = Array.from(gaussLegendreNodesWeights(16).nodes, Math.acos);
  const phi520 = Array.from({ length: np520 }, (_, k) => (2 * Math.PI * k) / np520);
  phi520[0] += 1.5e-5;
  phi520[17] -= 2e-5;
  const phiRef520 = (1.5e-5 - 2e-5) / np520;
  const vals520 = Float64Array.from(thetaSmall.flatMap(() =>
    phi520.map(p => 0.7 + Math.cos(200 * p) + 0.4 * Math.sin(259 * p) + 0.5 * Math.cos(260 * (p - phiRef520)))));
  const res520 = computeSurfaceSpectrum({ values: vals520, theta: thetaSmall, phi: phi520, lmax: 8 });
  assert.equal(res520.mmax, 260);
  assert.equal(res520.ordersTruncated, false);
  assert.equal(res520.nyquistConvention, "continuous-cosine");
  assert.ok(Math.abs(res520.Pm[0] - 0.49) < 1e-12);
  assert.ok(Math.abs(res520.Pm[200] - 0.5) < 1e-12);
  assert.ok(Math.abs(res520.Pm[259] - 0.08) < 1e-12);
  assert.ok(Math.abs(res520.Pm[260] - 0.125) < 1e-12, "nonuniform even-grid Nyquist cosine 0.5*cos(260*psi) has continuous mean square 0.5^2/2 = 0.125");
  assert.ok(Math.abs(res520.spatialMeanSq - (0.49 + 0.5 + 0.08 + 0.125)) < 1e-12);

  // 2. Ill-conditioned clustered longitude grid where WLS steps down:
  //    fitted cutoff must propagate to mmax, Pm, completeLmax, CSV, summary, badge, and plot hover (never fake zeros).
  const ntheta20 = 20;
  const theta20 = Array.from(gaussLegendreNodesWeights(ntheta20).nodes, Math.acos);
  const phiClustered = Array.from({ length: 16 }, (_, k) => (Math.PI * k) / 16);
  const clVals = Float64Array.from(theta20.flatMap(t => phiClustered.map(p => 2 + Math.cos(t) + Math.sin(t) * Math.cos(p))));
  const clRes = computeSurfaceSpectrum({ values: clVals, theta: theta20, phi: phiClustered });
  assert.equal(clRes.gridMmax, 8);
  assert.ok(clRes.mmax < clRes.gridMmax, `expected truncated mmax < 8, got ${clRes.mmax}`);
  assert.equal(clRes.ordersTruncated, true);
  assert.equal(clRes.Pm.length, clRes.mmax + 1, "unfitted orders must not be stored as numeric zeros");
  assert.equal(clRes.incompleteDegrees, true);
  assert.equal(clRes.completeLmax, clRes.shtMmax);
  assert.ok(clRes.completeLmax < clRes.lmax);

  // Order CSV stops strictly at fitted mmax (no fake zero rows for unfitted orders)
  const clOrderLines = spectrumToCsv(clRes, { mode: "order", label1: "F" }).trim().split("\n");
  assert.equal(clOrderLines.length, clRes.mmax + 2);
  assert.equal(clOrderLines.at(-1).split(",")[0], String(clRes.mmax));

  // Degree CSV explicitly flags complete(F) as true for l <= completeLmax and false(m<=...) for l > completeLmax
  const clDegLines = spectrumToCsv(clRes, { mode: "degree", label1: "F" }).trim().split("\n");
  assert.equal(clDegLines[0], "l,P_l(F),P_l_sym(F),P_l_asym(F),complete(F)");
  assert.equal(clDegLines[1 + clRes.completeLmax].split(",").at(-1), "true");
  assert.equal(clDegLines[1 + clRes.lmax].split(",").at(-1), `false(m<=${clRes.shtMmax})`);

  // Vector spectrum on clustered grid also propagates fitMmax and incompleteDegrees
  const zeros20 = new Float64Array(ntheta20 * 16);
  const clVec = computeVectorSurfaceSpectrum({
    vr: clVals, vt: zeros20, vp: zeros20, theta: theta20, phi: phiClustered, energyKind: "ME",
  });
  assert.equal(clVec.ordersTruncated, true);
  assert.equal(clVec.mmax, clRes.mmax);
  assert.equal(clVec.Pm.length, clVec.mmax + 1);
  assert.equal(clVec.incompleteDegrees, true);
  const clVecOrdLines = spectrumToCsv(clVec, { mode: "order", label1: "ME" }).trim().split("\n");
  assert.equal(clVecOrdLines.length, clVec.mmax + 2);

  // Badge and summary explicitly surface fit cutoff and incomplete degrees
  const badge = formatSpectrumBadge(clRes);
  assert.match(badge, new RegExp(`m≤${clRes.mmax}/${clRes.gridMmax} \\(fit cutoff\\)`));
  assert.match(badge, new RegExp(`complete ℓ≤${clRes.completeLmax}`));
  const summary = formatSpectrumSummary({ primary: clRes, unit1: "" });
  assert.match(summary, /nonuniform φ fit cutoff/i);
  assert.match(summary, /unavailable/i);
  assert.match(summary, /incomplete/i);

  // Volume spectrum on clustered grid exports complete_lmax in depth-degree CSV and omits unfitted orders in depth-order CSV
  const clVolArr = new Float32Array(2 * ntheta20 * 16);
  clVolArr.set(clVals, 0);
  clVolArr.set(clVals, ntheta20 * 16);
  const clVol = computeVolumeSpectrum({
    field: clVolArr,
    metadata: { nr: 2, ntheta: ntheta20, nphi: 16, r_inner: 0.5, r_outer: 1.0 },
    coords: { r: [0.5, 1.0], theta: theta20, phi: phiClustered },
  });
  const clDepthDeg = spectrumToCsv(clVol, { mode: "depth-degree", label1: "F" }).trim().split("\n");
  assert.ok(clDepthDeg[0].startsWith("r_over_ro,complete_lmax,l_0,"));
  assert.equal(clDepthDeg[1].split(",")[1], String(clVol.completeLmax));
  const clDepthOrd = spectrumToCsv(clVol, { mode: "depth-order", label1: "F" }).trim().split("\n");
  assert.equal(clDepthOrd[0].split(",").at(-1), `m_${clVol.mmax}`);

  // Direct computeVolumeSpectrum with tight neighbor [0.35, 0.7, 0.9999995232, 1.0] and rMin=rMax=1 snaps ONLY to r=1
  const rTight = Float32Array.from([0.35, 0.7, 0.9999995232, 1.0]);
  const tightVol = new Float32Array(4 * 4 * 4);
  tightVol.fill(1, 3 * 16, 4 * 16);
  const tightDirect = computeVolumeSpectrum({
    field: tightVol,
    metadata: { nr: 4, ntheta: 4, nphi: 4, r_inner: 0.35, r_outer: 1.0 },
    coords: {
      r: rTight,
      theta: Array.from(gaussLegendreNodesWeights(4).nodes, Math.acos),
      phi: [0, Math.PI / 2, Math.PI, 1.5 * Math.PI],
    },
    rMin: 1, rMax: 1,
  });
  assert.equal(tightDirect.shellCount, 1);
  assert.equal(tightDirect.radii[0], 1);
  assert.ok(Math.abs(tightDirect.spatialMeanSq - 1.0) < 1e-12);

  // 3. Single-shell depth heatmap draws a centred multi-pixel band (not a 1px strip at bottom),
  //    labels the single shell, and restricts hover strictly to the plotted band.
  const makeRecCanvas = () => {
    const rects = [];
    const texts = [];
    const ctx = {
      fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "",
      setTransform() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
      stroke() {}, save() {}, restore() {}, translate() {}, rotate() {}, clip() {}, rect() {},
      arc() {}, fill() {}, setLineDash() {}, measureText: t => ({ width: String(t).length * 6 }),
      fillRect(x, y, w, h) { rects.push({ x, y, w, h, fill: this.fillStyle }); },
      fillText(text, x, y) { texts.push({ text: String(text), x, y }); },
    };
    return { canvas: { width: 0, height: 0, getContext: () => ctx }, rects, texts };
  };

  const singleSpec = {
    spectrum: true, vector: false, scope: "volume", lmax: 8, mmax: 8,
    radii: Float64Array.from([1.0]), rOuter: 1.0, shellCount: 1,
    radialMeanSq: Float64Array.from([1.0]),
    radialPl: Float64Array.from({ length: 9 }, (_, l) => 0.5 ** l),
    radialPm: Float64Array.from({ length: 9 }, (_, l) => 0.5 ** l),
  };
  const width = 540, height = 340;
  // pad = { left: 56, right: 64, top: 28, bottom: 42 } -> plotW = 420, panelH = 270, centerY = 28 + 135 = 163
  const recSingle = makeRecCanvas();
  const hoverBand = paintSpectrumCanvas(recSingle.canvas, {
    primary: singleSpec, label1: "T", scopeLabel1: "r/r_o = 1 (1 shell)",
    plotMode: "depth-degree", normalization: "power", scale: "semilog-y", excludeZero: false,
    width, height, dpr: 1, hoverPx: { x: 56 + 210, y: 28 + 135 },
  });
  // Data cells are rgb(...) rects strictly inside the plot area (excluding right colourbar x >= 56 + 420)
  const cellRects = recSingle.rects.filter(r => r.fill.startsWith("rgb(") && r.x < 56 + 420);
  assert.ok(cellRects.length > 0, "single-shell heatmap renders visible coloured cells");
  assert.ok(cellRects.every(r => r.h >= 18 && r.y > 28 + 80 && r.y + r.h < 28 + 270 - 80),
    `single-shell band must be a centred multi-pixel strip, got y=${cellRects[0].y}, h=${cellRects[0].h}`);
  const yAxisTexts = recSingle.texts.filter(t => t.x < 56 && t.text !== "Radius r / r_o");
  assert.equal(yAxisTexts.length, 1, `single-shell Y-axis should have 1 tick, got ${JSON.stringify(yAxisTexts)}`);
  assert.equal(yAxisTexts[0].text, "1.000");
  assert.ok(recSingle.texts.some(t => /Single radial shell/i.test(t.text)), "single-shell caption is rendered");
  assert.ok(hoverBand && hoverBand.index === 4 && hoverBand.rOverRo === 1, "hover inside centred band returns shell data");

  // Hover in blank space above or below the centred band returns null
  const hoverAbove = paintSpectrumCanvas(makeRecCanvas().canvas, {
    primary: singleSpec, label1: "T", scopeLabel1: "r/r_o = 1 (1 shell)",
    plotMode: "depth-degree", normalization: "power", scale: "semilog-y", excludeZero: false,
    width, height, dpr: 1, hoverPx: { x: 56 + 210, y: 28 + 20 },
  });
  const hoverBelow = paintSpectrumCanvas(makeRecCanvas().canvas, {
    primary: singleSpec, label1: "T", scopeLabel1: "r/r_o = 1 (1 shell)",
    plotMode: "depth-degree", normalization: "power", scale: "semilog-y", excludeZero: false,
    width, height, dpr: 1, hoverPx: { x: 56 + 210, y: 28 + 250 },
  });
  assert.equal(hoverAbove, null, "hover over blank space above single-shell band returns null");
  assert.equal(hoverBelow, null, "hover over blank space below single-shell band returns null");

  // 1-D degree plot marks hovered incomplete degrees (l > completeLmax) with incomplete: true
  const hoverInc = paintSpectrumCanvas(makeRecCanvas().canvas, {
    primary: clRes, label1: "F", scopeLabel1: "surface",
    plotMode: "degree", normalization: "power", scale: "semilog-y", excludeZero: false,
    width, height, dpr: 1, hoverPx: { x: 66 + (540 - 66 - 18) * (clRes.lmax / Math.max(1, clRes.lmax)), y: 120 },
  });
  assert.ok(hoverInc && hoverInc.readings[0].incomplete === true && hoverInc.readings[0].incompleteMmax === clRes.shtMmax);
});

test("c0531ad audit regressions: smooth longitude drift is detected and solved accurately at N=4096, full nonuniform fit uses consistent angular reference energy (Fraction=1.0), and incomplete fits keep sampled estimate unclipped and labelled", async () => {
  const {
    buildSpectrumSeries, formatSpectrumSummary, spectrumYAxisLabel,
  } = await import("../src/spectrum-overlay.js");

  const TAU = 2 * Math.PI;

  // 1. Smooth longitude drift phi_j = u_j + A sin(u_j) on N = 4096 at m = 1800 (A = 0.00015 and A = 0.00060).
  //    Adjacent gap deviations are < 1e-6 rad, yet cumulative phase shift is up to 1.08 rad.
  //    Global best-fit displacement must detect nonuniformity and NUFFT-CGLS must recover exact P_1800 with ~0 sidebands.
  const theta16 = Array.from(gaussLegendreNodesWeights(16).nodes, Math.acos);
  const nphi4096 = 4096;
  const f32UnifPhi = Float32Array.from({ length: nphi4096 }, (_, j) => (TAU * j) / nphi4096);
  const f32Const = new Float32Array(16 * nphi4096).fill(1);
  const f32UnifRes = computeSurfaceSpectrum({ values: f32Const, theta: theta16, phi: f32UnifPhi, lmax: 1 });
  assert.equal(f32UnifRes.phiUniform, true, "genuinely uniform float32 N=4096 grid stays on uniform FFT path");

  for (const A of [0.00015, 0.00060]) {
    const phiDrift = Float64Array.from({ length: nphi4096 }, (_, j) => {
      const u = (TAU * j) / nphi4096;
      return u + A * Math.sin(u);
    });
    const cos1800 = Float64Array.from(phiDrift, p => Math.cos(1800 * p));
    const valsDrift = new Float64Array(16 * nphi4096);
    for (let it = 0; it < 16; it++) valsDrift.set(cos1800, it * nphi4096);

    const driftRes = computeSurfaceSpectrum({ values: valsDrift, theta: theta16, phi: phiDrift, lmax: 1 });
    assert.equal(driftRes.phiUniform, false, `smooth drift A=${A} on N=4096 must be flagged nonuniform`);
    assert.equal(driftRes.mmax, 2048);
    assert.equal(driftRes.ordersTruncated, false);
    assert.ok(Math.abs(driftRes.Pm[1800] - 0.5) < 1e-12,
      `A=${A}: expected exact P_1800 = 0.5, got ${driftRes.Pm[1800]}`);
    assert.ok(driftRes.Pm[1799] < 1e-24 && driftRes.Pm[1801] < 1e-24,
      `A=${A}: sideband leakage must be negligible, got ${driftRes.Pm[1799]}, ${driftRes.Pm[1801]}`);
  }

  // Large smooth warp (A = 0.05 on N = 512) exceeds critical density near Nyquist: steps down cleanly
  // to a well-conditioned Gröchenig cutoff while recovering resolved lower orders (m = 200) accurately.
  const nphi512 = 512;
  const phiLargeWarp = Float64Array.from({ length: nphi512 }, (_, j) => {
    const u = (TAU * j) / nphi512;
    return u + 0.05 * Math.sin(u);
  });
  const cos200Large = Float64Array.from(phiLargeWarp, p => Math.cos(200 * p + 0.2));
  const valsLargeWarp = new Float64Array(16 * nphi512);
  for (let it = 0; it < 16; it++) valsLargeWarp.set(cos200Large, it * nphi512);
  const largeWarpRes = computeSurfaceSpectrum({ values: valsLargeWarp, theta: theta16, phi: phiLargeWarp, lmax: 1 });
  assert.equal(largeWarpRes.phiUniform, false);
  assert.equal(largeWarpRes.ordersTruncated, true);
  assert.ok(largeWarpRes.mmax >= 200 && largeWarpRes.mmax < 256, `expected safe cutoff in [200, 255], got ${largeWarpRes.mmax}`);
  assert.ok(Math.abs(largeWarpRes.Pm[200] - 0.5) < 1e-11, `expected exact P_200 = 0.5, got ${largeWarpRes.Pm[200]}`);

  // 2. Exact 144 GL x 520 phi alternating ±0.0015 rad counterexample: f = sin^130(theta) cos(130 phi + pi/4).
  //    Full harmonic fit recovers exact continuous energy and Fraction === 1.0 (NOT 1.61339),
  //    independently of selected lmax, while preserving sampledMeanSq as a separate diagnostic.
  const nt144 = 144;
  const np520 = 520;
  const theta144 = Array.from(gaussLegendreNodesWeights(nt144).nodes, Math.acos);
  const phi520Alt = Float64Array.from({ length: np520 }, (_, j) => (TAU * j) / np520 + (j % 2 === 0 ? 0.0015 : -0.0015));
  const cos130 = Float64Array.from(phi520Alt, p => Math.cos(130 * p + Math.PI / 4));
  const valsAlt = new Float64Array(nt144 * np520);
  for (let it = 0; it < nt144; it++) {
    const s = Math.sin(theta144[it]) ** 130;
    const off = it * np520;
    for (let ip = 0; ip < np520; ip++) valsAlt[off + ip] = s * cos130[ip];
  }

  const scAlt = computeSurfaceSpectrum({ values: valsAlt, theta: theta144, phi: phi520Alt });
  assert.equal(scAlt.mmax, 260);
  assert.equal(scAlt.ordersTruncated, false);
  assert.equal(scAlt.totalEnergyBasis, "harmonic-fit");
  assert.ok(Math.abs(scAlt.Pl[130] - scAlt.spatialMeanSq) < 1e-13);
  assert.ok(Math.abs(scAlt.spatialMeanSq - scAlt.fittedMeanSq) < 1e-15);
  assert.ok(Math.abs(scAlt.spatialMeanSq / scAlt.sampledMeanSq - 1 / (1 - Math.sin(0.39))) < 1e-9,
    "sampledMeanSq is preserved separately and reflects the aliased node sum");

  const scAltDegFrac = buildSpectrumSeries(scAlt, { axis: "degree", normalization: "fraction", logX: true }).find(p => p.x === 130).y;
  const scAltOrdFrac = buildSpectrumSeries(scAlt, { axis: "order", normalization: "fraction", logX: true }).find(p => p.x === 130).y;
  assert.ok(Math.abs(scAltDegFrac - 1.0) < 1e-12, `scalar degree-130 fraction must be 1.0, got ${scAltDegFrac}`);
  assert.ok(Math.abs(scAltOrdFrac - 1.0) < 1e-12, `scalar order-130 fraction must be 1.0, got ${scAltOrdFrac}`);

  const zerosAlt = new Float64Array(nt144 * np520);
  const meAlt = computeVectorSurfaceSpectrum({
    vr: valsAlt, vt: zerosAlt, vp: zerosAlt, theta: theta144, phi: phi520Alt, energyKind: "ME",
  });
  const meAltLowL = computeVectorSurfaceSpectrum({
    vr: valsAlt, vt: zerosAlt, vp: zerosAlt, theta: theta144, phi: phi520Alt, lmax: 50, energyKind: "ME",
  });
  assert.equal(meAlt.totalEnergyBasis, "harmonic-fit");
  assert.ok(Math.abs(meAlt.Pl[130] - 0.0193759812) < 1e-9);
  assert.ok(Math.abs(meAlt.spatialMeanSq - meAlt.Pl[130]) < 1e-13);
  assert.ok(Math.abs(meAltLowL.spatialMeanSq - meAlt.spatialMeanSq) < 1e-15,
    "reference angular energy must be independent of selected degree cutoff lmax");
  const meAltDegFrac = buildSpectrumSeries(meAlt, { axis: "degree", normalization: "fraction", logX: true }).find(p => p.x === 130).y;
  const meAltOrdFrac = buildSpectrumSeries(meAlt, { axis: "order", normalization: "fraction", logX: true }).find(p => p.x === 130).y;
  assert.ok(Math.abs(meAltDegFrac - 1.0) < 1e-12, `ME degree-130 fraction must be 1.0, got ${meAltDegFrac}`);
  assert.ok(Math.abs(meAltOrdFrac - 1.0) < 1e-12, `ME order-130 fraction must be 1.0, got ${meAltOrdFrac}`);

  const meAltSummary = formatSpectrumSummary({ primary: meAlt, unit1: "" });
  assert.match(meAltSummary, /½⟨\|B\|²⟩ = 0\.01938/);
  assert.match(meAltSummary, /sampled grid: 0\.01201/);

  // 3. Incomplete nonuniform fit (ordersTruncated = true) distinguishes sampled full-field estimate from
  //    fitted-order power, never silently renormalizes to retained modes, and never clips fractions to 100%.
  const theta20 = Array.from(gaussLegendreNodesWeights(20).nodes, Math.acos);
  const phiClustered = Array.from({ length: 16 }, (_, k) => (Math.PI * k) / 16);
  const clVals = Float64Array.from(theta20.flatMap(t => phiClustered.map(p => 2 + Math.cos(t) + Math.sin(t) * Math.cos(p))));
  const clRes = computeSurfaceSpectrum({ values: clVals, theta: theta20, phi: phiClustered });
  assert.equal(clRes.ordersTruncated, true);
  assert.equal(clRes.totalEnergyBasis, "sampled-estimate");
  assert.equal(clRes.spatialMeanSq, clRes.sampledMeanSq);

  assert.equal(spectrumYAxisLabel("fraction", "degree", "", null, null, null, true), "Fraction of sampled ⟨f²⟩ est.");
  assert.equal(spectrumYAxisLabel("fraction", "degree", "", "ME", null, null, true), "Fraction of sampled ½⟨|v|²⟩ est.");
  const clSummary = formatSpectrumSummary({ primary: clRes, unit1: "", normalization: "fraction" });
  assert.match(clSummary, /sampled ⟨f²⟩ ≈/);
  assert.match(clSummary, /fitted m≤\d+:/);
  assert.match(clSummary, /Fraction uses sampled full-field estimate/);

  // Synthetic incomplete-fit spectrum where one fitted mode exceeds sampledMeanSq: default Fraction must NOT clip to 1.0,
  // while fractionBasis="fitted" explicitly divides by fittedMeanSq.
  const synthIncomplete = {
    vector: false, lmax: 2, mmax: 1, ordersTruncated: true,
    Pl: Float64Array.from([0, 1.5, 0.5]),
    Pm: Float64Array.from([0, 2.0]),
    spatialMeanSq: 1.0, sampledMeanSq: 1.0, fittedMeanSq: 2.0, spectralSumM: 2.0, spectralSumL: 2.0,
  };
  const fracSampled = buildSpectrumSeries(synthIncomplete, { axis: "degree", normalization: "fraction" });
  const fracFitted = buildSpectrumSeries(synthIncomplete, { axis: "degree", normalization: "fraction", fractionBasis: "fitted" });
  assert.equal(fracSampled.find(p => p.x === 1).y, 1.5, "incomplete-fit fraction against sampled estimate must not be clipped to 1.0");
  assert.equal(fracFitted.find(p => p.x === 1).y, 0.75, "explicit fractionBasis='fitted' divides by fittedMeanSq");
});

test("ccb7627 audit regressions: nonuniform even-grid Nyquist mode uses continuous cosine A^2/2 across scalar, vector, volume, fractions, and CSV; coherent small drift (1.9e-6 rad) is distinguished from float32 regular grids so weak spectral tails stay uncontaminated", async () => {
  const { buildSpectrumSeries } = await import("../src/spectrum-overlay.js");
  const TAU = 2 * Math.PI;

  // 1. Nonuniform even-grid Nyquist cosine A*cos(M*phi): 96 vs 97 longitudes on 64 GL latitudes.
  const nt64 = 64;
  const { nodes: mu64, weights: w64 } = gaussLegendreNodesWeights(nt64);
  const theta64 = Float64Array.from(mu64, Math.acos);
  let int48 = 0;
  let int1 = 0;
  for (let i = 0; i < nt64; i++) {
    const s2 = 1 - mu64[i] * mu64[i];
    int48 += w64[i] * Math.pow(s2, 48);
    int1 += w64[i] * s2;
  }
  const refScalar48 = 0.25 * int48;   // (1/4) int_{-1}^1 (1 - x^2)^48 dx ~= 0.06346361
  const refVec48 = 0.125 * int48;     // (1/2) * refScalar48 ~= 0.03173181
  const amp1 = Math.sqrt(int48 / int1);

  for (const np of [96, 97]) {
    const phi = Float64Array.from({ length: np }, (_, j) => (TAU * j) / np + 0.002 * Math.sin((TAU * j) / np));
    const f48 = new Float64Array(nt64 * np);
    const fMix = new Float64Array(nt64 * np);
    const zero = new Float64Array(nt64 * np);
    for (let it = 0; it < nt64; it++) {
      const s48 = Math.pow(Math.sin(theta64[it]), 48);
      const s1 = Math.sin(theta64[it]);
      for (let ip = 0; ip < np; ip++) {
        const v48 = s48 * Math.cos(48 * phi[ip]);
        f48[it * np + ip] = v48;
        fMix[it * np + ip] = amp1 * s1 * Math.cos(phi[ip]) + v48;
      }
    }

    const sc = computeSurfaceSpectrum({ values: f48, theta: theta64, phi, ntheta: nt64, nphi: np });
    assert.equal(sc.phiUniform, false);
    assert.equal(sc.nyquistConvention, "continuous-cosine");
    assert.ok(Math.abs(sc.spatialMeanSq - refScalar48) < 1e-12, `N=${np} scalar total: ${sc.spatialMeanSq} vs ${refScalar48}`);
    assert.ok(Math.abs(sc.Pm[48] - refScalar48) < 1e-12, `N=${np} scalar Pm[48]: ${sc.Pm[48]} vs ${refScalar48}`);
    assert.ok(Math.abs(sc.parsevalRatioM - 1) < 1e-12);

    const vc = computeVectorSurfaceSpectrum({ vr: f48, vt: zero, vp: zero, theta: theta64, phi, ntheta: nt64, nphi: np, energyKind: "ME" });
    assert.equal(vc.nyquistConvention, "continuous-cosine");
    assert.ok(Math.abs(vc.spatialMeanSq - refVec48) < 1e-12, `N=${np} raw ME total: ${vc.spatialMeanSq} vs ${refVec48}`);
    assert.ok(Math.abs(vc.Pm[48] - refVec48) < 1e-12);

    // Equal-power m = 1 and m = 48 mixture: total = 2*refVec48, 50% each, and CSV matches
    const mix = computeVectorSurfaceSpectrum({ vr: fMix, vt: zero, vp: zero, theta: theta64, phi, ntheta: nt64, nphi: np, energyKind: "KE" });
    assert.ok(Math.abs(mix.spatialMeanSq - 2 * refVec48) < 1e-12, `N=${np} equal-power mix total`);
    const mixOrdFrac = buildSpectrumSeries(mix, { axis: "order", normalization: "fraction" });
    assert.ok(Math.abs(mixOrdFrac.find(p => p.x === 1).y - 0.5) < 1e-12, `N=${np} m=1 fraction must be 50%`);
    assert.ok(Math.abs(mixOrdFrac.find(p => p.x === 48).y - 0.5) < 1e-12, `N=${np} m=48 fraction must be 50%`);
    const mixCsv = spectrumToCsv(mix, { mode: "order", label1: "KE" }).trim().split("\n");
    assert.ok(Math.abs(Number(mixCsv[1 + 48].split(",")[1]) - refVec48) < 1e-7);

    // 3-shell constant-in-r volume keeps exact continuous energy on every shell
    const r3 = Float64Array.from([0.4, 0.7, 1.0]);
    const volMix = new Float64Array(3 * nt64 * np);
    const volZero = new Float64Array(3 * nt64 * np);
    for (let ir = 0; ir < 3; ir++) volMix.set(fMix, ir * nt64 * np);
    const volRes = computeVectorVolumeSpectrum({
      vr: volMix, vt: volZero, vp: volZero,
      metadata: { nr: 3, ntheta: nt64, nphi: np, r_inner: 0.4, r_outer: 1.0 },
      coords: { r: r3, theta: theta64, phi }, energyKind: "ME",
    });
    assert.ok(Math.abs(volRes.spatialMeanSq - 2 * refVec48) < 1e-12);
    for (let s = 0; s < 3; s++) {
      assert.ok(Math.abs(volRes.radialMeanSq[s] - 2 * refVec48) < 1e-12, `N=${np} shell ${s} energy`);
    }
  }

  // Dense Tier-2 small even nonuniform grid (N=32, m=16) also uses continuous cosine A^2/2,
  // while uniform even grid (N=32, A=0) preserves discrete uniform Parseval (A^2).
  const theta16 = Array.from(gaussLegendreNodesWeights(16).nodes, Math.acos);
  const phi32Nonunif = Float64Array.from({ length: 32 }, (_, j) => (TAU * j) / 32 + 0.01 * Math.sin((TAU * j) / 32));
  const phi32Unif = Float64Array.from({ length: 32 }, (_, j) => (TAU * j) / 32);
  const cos16Nonunif = Float64Array.from(theta16.flatMap(() => Array.from(phi32Nonunif, p => Math.cos(16 * p))));
  const cos16Unif = Float64Array.from(theta16.flatMap(() => Array.from(phi32Unif, p => Math.cos(16 * p))));
  const r32Nonunif = computeSurfaceSpectrum({ values: cos16Nonunif, theta: theta16, phi: phi32Nonunif, lmax: 4 });
  const r32Unif = computeSurfaceSpectrum({ values: cos16Unif, theta: theta16, phi: phi32Unif, lmax: 4 });
  assert.equal(r32Nonunif.nyquistConvention, "continuous-cosine");
  assert.ok(Math.abs(r32Nonunif.Pm[16] - 0.5) < 1e-12);
  assert.ok(Math.abs(r32Nonunif.spatialMeanSq - 0.5) < 1e-12);
  assert.equal(r32Unif.nyquistConvention, "discrete-uniform");
  assert.ok(Math.abs(r32Unif.Pm[16] - 1.0) < 1e-12);
  assert.ok(Math.abs(r32Unif.spatialMeanSq - 1.0) < 1e-12);

  // 2. Weak spectral tail (512 x 205 GL, m=200 amp 1 + m=201 amp -0.0002, float32 values):
  //    coherent warp A = 1.9e-6 rad (float64 or float32) must NOT take the FFT shortcut.
  const nt205 = 205;
  const np512 = 512;
  const { nodes: mu205, weights: w205 } = gaussLegendreNodesWeights(nt205);
  const theta205 = Float64Array.from(mu205, Math.acos);
  let int200 = 0;
  let int201 = 0;
  for (let i = 0; i < nt205; i++) {
    const s2 = 1 - mu205[i] * mu205[i];
    int200 += w205[i] * Math.pow(s2, 200);
    int201 += w205[i] * Math.pow(s2, 201);
  }
  const refP200 = 0.25 * int200;
  const refP201 = 0.25 * 4e-8 * int201; // ~= 1.24787e-9

  const evalWeakTail = (phi) => {
    const vals = new Float32Array(nt205 * np512);
    for (let it = 0; it < nt205; it++) {
      const s200 = Math.pow(Math.sin(theta205[it]), 200);
      const s201 = s200 * Math.sin(theta205[it]);
      for (let ip = 0; ip < np512; ip++) {
        vals[it * np512 + ip] = s200 * Math.cos(200 * phi[ip]) - 0.0002 * s201 * Math.cos(201 * phi[ip]);
      }
    }
    return computeSurfaceSpectrum({ values: vals, theta: theta205, phi, ntheta: nt205, nphi: np512, lmax: 1 });
  };

  const phi512Unif64 = Float64Array.from({ length: np512 }, (_, j) => (TAU * j) / np512);
  const phi512Warp19_64 = Float64Array.from({ length: np512 }, (_, j) => (TAU * j) / np512 + 1.9e-6 * Math.sin((TAU * j) / np512));
  const phi512Warp19_32 = Float32Array.from(phi512Warp19_64);
  const phi512Warp21_64 = Float64Array.from({ length: np512 }, (_, j) => (TAU * j) / np512 + 2.1e-6 * Math.sin((TAU * j) / np512));

  const resUnif = evalWeakTail(phi512Unif64);
  assert.equal(resUnif.phiUniform, true);
  assert.ok(Math.abs(resUnif.Pm[200] - refP200) / refP200 < 1e-6);
  assert.ok(Math.abs(resUnif.Pm[201] - refP201) / refP201 < 1e-4);
  assert.ok(resUnif.Pm[199] < 1e-18);

  for (const [tag, phiW] of [
    ["f64 warp 1.9e-6", phi512Warp19_64],
    ["f32 warp 1.9e-6", phi512Warp19_32],
    ["f64 warp 2.1e-6", phi512Warp21_64],
  ]) {
    const resW = evalWeakTail(phiW);
    assert.equal(resW.phiUniform, false, `${tag} must be classified nonuniform`);
    assert.ok(Math.abs(resW.Pm[200] - refP200) / refP200 < 1e-6, `${tag} P(200)`);
    assert.ok(Math.abs(resW.Pm[201] - refP201) / refP201 < 1e-4, `${tag} P(201) = ${resW.Pm[201]} vs ${refP201}`);
    assert.ok(resW.Pm[199] < 1e-18, `${tag} spurious P(199) = ${resW.Pm[199]}`);
  }

  // Genuine float32-rounded regular longitude grids remain classified as Uniform (fast FFT path).
  const tinyVals = new Float64Array(16 * np512);
  const step512 = TAU / np512;
  for (const [tag, phiF32] of [
    ["f32 [0,2pi)", Float32Array.from({ length: np512 }, (_, k) => k * step512)],
    ["f32 half-step", Float32Array.from({ length: np512 }, (_, k) => (k + 0.5) * step512)],
    ["f32 [-pi,pi)", Float32Array.from({ length: np512 }, (_, k) => -Math.PI + k * step512)],
    ["f32 offset 0.37", Float32Array.from({ length: np512 }, (_, k) => 0.37 + k * step512)],
    ["f32 k*f32(step)", Float32Array.from({ length: np512 }, (_, k) => k * Math.fround(step512))],
  ]) {
    const r = computeSurfaceSpectrum({ values: tinyVals, theta: theta16, phi: phiF32, lmax: 1 });
    assert.equal(r.phiUniform, true, `${tag} must stay uniform`);
  }
});

test("bc98511 export caveat: even-grid order & depth-order CSV export nyquist_convention and summary flags convention mismatch", async () => {
  const { formatSpectrumSummary } = await import("../src/spectrum-overlay.js");
  const TAU = 2 * Math.PI;
  const nt = 32;
  const np = 96;
  const { nodes } = gaussLegendreNodesWeights(nt);
  const theta = Float64Array.from(nodes, x => Math.acos(x));
  const phiUnif = Float64Array.from({ length: np }, (_, j) => (TAU * j) / np);
  const phiWarp = Float64Array.from({ length: np }, (_, j) => (TAU * j) / np + 1.5e-8 * Math.sin((TAU * j) / np));

  const buildM48 = (phi) => {
    const out = new Float64Array(nt * np);
    for (let it = 0; it < nt; it++) {
      const sp = Math.sin(theta[it]) ** 48;
      for (let ip = 0; ip < np; ip++) out[it * np + ip] = sp * Math.cos(48 * phi[ip]);
    }
    return out;
  };

  const resUnif = computeSurfaceSpectrum({ values: buildM48(phiUnif), theta, phi: phiUnif, lmax: 1 });
  const resWarp = computeSurfaceSpectrum({ values: buildM48(phiWarp), theta, phi: phiWarp, lmax: 1 });
  assert.equal(resUnif.nyquistConvention, "discrete-uniform");
  assert.equal(resWarp.nyquistConvention, "continuous-cosine");

  const csvUnif = spectrumToCsv(resUnif, { mode: "order", label1: "U" }).trim().split("\n");
  const csvWarp = spectrumToCsv(resWarp, { mode: "order", label1: "W" }).trim().split("\n");
  assert.equal(csvUnif[0], "m,P_m(U),nyquist_convention(U)");
  assert.equal(csvWarp[0], "m,P_m(W),nyquist_convention(W)");
  assert.ok(csvUnif[1].endsWith(","), "non-Nyquist rows leave nyquist_convention empty");
  assert.ok(csvUnif[49].endsWith(",discrete-uniform"), `Nyquist row: ${csvUnif[49]}`);
  assert.ok(csvWarp[49].endsWith(",continuous-cosine"), `Nyquist row: ${csvWarp[49]}`);

  const csvDual = spectrumToCsv(resUnif, { mode: "order", secondary: resWarp, label1: "U", label2: "W" }).trim().split("\n");
  assert.equal(csvDual[0], "m,P_m(U),nyquist_convention(U),P_m(W),nyquist_convention(W)");
  const nyqCols = csvDual[49].split(",");
  assert.equal(nyqCols[0], "48");
  assert.equal(nyqCols[2], "discrete-uniform");
  assert.equal(nyqCols[4], "continuous-cosine");

  // Depth-order CSV also includes nyquist_convention column on even grids
  const r = [0.5, 1.0];
  const volVals = new Float32Array(2 * nt * np);
  const surf = buildM48(phiUnif);
  volVals.set(surf, 0);
  volVals.set(surf, nt * np);
  const volRes = computeVolumeSpectrum({
    field: volVals,
    metadata: { nr: 2, ntheta: nt, nphi: np, r_inner: 0.5, r_outer: 1.0 },
    coords: { r, theta, phi: phiUnif },
    lmax: 1,
  });
  const depthOrdCsv = spectrumToCsv(volRes, { mode: "depth-order", label1: "U" }).trim().split("\n");
  assert.ok(depthOrdCsv[0].startsWith("r_over_ro,nyquist_convention,m_0,"));
  assert.ok(depthOrdCsv[1].includes(",discrete-uniform,"));

  // Summary reports Nyquist convention when Nyquist carries power and warns on mismatch in order comparisons
  const sumUnif = formatSpectrumSummary({ primary: resUnif, plotMode: "order" });
  const sumWarp = formatSpectrumSummary({ primary: resWarp, plotMode: "order" });
  const sumMix = formatSpectrumSummary({ primary: resUnif, secondary: resWarp, plotMode: "order", label1: "U", label2: "W" });
  assert.match(sumUnif, /Nyquist m=48: discrete A²/);
  assert.match(sumWarp, /Nyquist m=48: continuous A²\/2/);
  assert.match(sumMix, /Nyquist m=N\/2 convention differs/);
});

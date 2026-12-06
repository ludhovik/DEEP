import assert from "node:assert/strict";
import test from "node:test";
import {
  cartesianToSpherical,
  sampleSurfaceAtAngles,
  sampleFieldAtPoint,
  formatProbeValue,
  formatProbeReadout,
  clampTooltipPosition,
} from "../src/data-probe.js";

test("cartesianToSpherical returns accurate spherical radius, colatitude, latitude, and azimuth", () => {
  const eq = cartesianToSpherical(0, 2, 0);
  assert.ok(Math.abs(eq.r - 2) < 1e-12);
  assert.ok(Math.abs(eq.thetaDeg - 90) < 1e-12);
  assert.ok(Math.abs(eq.latDeg - 0) < 1e-12);
  assert.ok(Math.abs(eq.phiDeg - 90) < 1e-12);

  const pole = cartesianToSpherical(0, 0, -1.5);
  assert.ok(Math.abs(pole.r - 1.5) < 1e-12);
  assert.ok(Math.abs(pole.thetaDeg - 180) < 1e-12);
  assert.ok(Math.abs(pole.latDeg - (-90)) < 1e-12);
});

test("sampleSurfaceAtAngles interpolates smoothly across theta, periodic phi seam, and Gauss polar cap", () => {
  const theta = [0.2, Math.PI / 2, Math.PI - 0.2];
  const phi = [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2];
  const surface = new Float32Array(theta.length * phi.length);
  for (let it = 0; it < theta.length; it++) {
    for (let ip = 0; ip < phi.length; ip++) {
      surface[it * phi.length + ip] = Math.cos(theta[it]) + 0.5 * Math.cos(phi[ip]);
    }
  }
  // Mid-longitude between 3pi/2 and 2pi wraps cleanly to phi=0.
  const seam = sampleSurfaceAtAngles(surface, theta, phi, Math.PI / 2, 7 * Math.PI / 4);
  assert.ok(Math.abs(seam - 0.25) < 1e-6);
  // North pole blends toward the azimuthal mean of the first ring (cos(0.2)).
  const pole = sampleSurfaceAtAngles(surface, theta, phi, 0, 0.7);
  assert.ok(Math.abs(pole - Math.cos(0.2)) < 1e-6);
});

test("sampleFieldAtPoint evaluates both 3-D volume fields and 2-D surface fields accurately", () => {
  const r = [0.35, 0.7, 1.0];
  const theta = [0.25, Math.PI / 2, Math.PI - 0.25];
  const phi = [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2];
  const nr = r.length, nt = theta.length, np = phi.length;
  const vol = new Float32Array(nr * nt * np);
  for (let ir = 0; ir < nr; ir++) {
    for (let it = 0; it < nt; it++) {
      for (let ip = 0; ip < np; ip++) {
        vol[(ir * nt + it) * np + ip] = 10 * r[ir] + theta[it];
      }
    }
  }
  const res = sampleFieldAtPoint({ x: 0.7, y: 0, z: 0 }, {
    coords: { r, theta, phi },
    meta: { r_inner: 0.35, r_outer: 1.0 },
    field: vol,
    rawName: "T",
  });
  assert.ok(Math.abs(res.rNorm - 0.7) < 1e-6);
  assert.ok(Math.abs(res.value - (7.0 + Math.PI / 2)) < 1e-5);

  const surface = new Float32Array(nt * np).fill(3.25);
  const surfRes = sampleFieldAtPoint({ x: 1.0, y: 0, z: 0 }, {
    coords: { r, theta, phi },
    meta: { r_inner: 0.35, r_outer: 1.0 },
    surfaceData: surface,
    rawName: "Br_CMB_lmax13",
    fixedRadius: 1.0,
  });
  assert.ok(Math.abs(surfRes.value - 3.25) < 1e-6);

  // Uniform-grid dataset without coordinates.json (coords.{r,theta,phi} === null)
  const uniformRes = sampleFieldAtPoint({ x: 1.0, y: 0, z: 0 }, {
    coords: { r: null, theta: null, phi: null },
    meta: { nr: 3, ntheta: 3, nphi: 4, r_inner: 0.35, r_outer: 1.0 },
    surfaceData: surface,
    rawName: "cmb_Br",
    fixedRadius: 1.0,
  });
  assert.ok(Math.abs(uniformRes.value - 3.25) < 1e-6);

  // Fixed radial shell (e.g. CMB/ICB volume display) samples that exact shell regardless of 3-D domain
  const shellRes = sampleFieldAtPoint({ x: 1.0, y: 0, z: 0 }, {
    coords: { r, theta, phi },
    meta: { nr, ntheta: nt, nphi: np, r_inner: 0.35, r_outer: 1.0 },
    field: vol,
    rawName: "Br",
    fixedRadius: 1.0,
    fixedRadialIndex: nr - 1,
  });
  assert.ok(Math.abs(shellRes.value - (10.0 + Math.PI / 2)) < 1e-5);

  // Inner-rim polygonal chord sagitta (r slightly below domain.rMin) clamps cleanly when clampToDomain=true
  const chordRes = sampleFieldAtPoint({ x: 0.3492, y: 0, z: 0 }, {
    coords: { r, theta, phi },
    meta: { nr, ntheta: nt, nphi: np, r_inner: 0.35, r_outer: 1.0 },
    field: vol,
    domain: { start: 0, end: nr - 1, rMin: 0.35, rMax: 1.0, empty: false },
    rawName: "T",
    clampToDomain: true,
  });
  assert.ok(Math.abs(chordRes.rNorm - 0.35) < 1e-6);
  assert.ok(Math.abs(chordRes.value - (3.5 + Math.PI / 2)) < 1e-5);
});

test("formatProbeValue, formatProbeReadout, and clampTooltipPosition format units and keep tooltip on screen", () => {
  assert.equal(formatProbeValue(0.00025, "mT"), "2.5000e-4 mT");
  assert.equal(formatProbeValue(-12.3456, "K"), "-12.346 K");
  assert.equal(formatProbeValue(NaN, "mT"), "NaN / masked");

  const readout = formatProbeReadout({
    slotLabel: "CMB",
    fieldLabel: "Br_CMB_lmax13",
    rNorm: 1.0,
    thetaDeg: 60.0,
    latDeg: 30.0,
    phiDeg: 135.0,
    value: 1.425,
    unit: "mT",
  });
  assert.equal(readout.header, "CMB · Br_CMB_lmax13");
  assert.equal(readout.valueLine, "Value: 1.425 mT");
  assert.match(readout.coordsLine, /r\/ro = 1\.000 · θ = 60\.0° \(30\.0°N\) · φ = 135\.0°/);
  assert.match(readout.statusText, /^Probe \[CMB · Br_CMB_lmax13\]: 1\.425 mT/);

  const clamped = clampTooltipPosition(1250, 700, 260, 70, 1280, 720);
  assert.ok(clamped.left + 260 <= 1280 - 10);
  assert.ok(clamped.top + 70 <= 720 - 10);
});

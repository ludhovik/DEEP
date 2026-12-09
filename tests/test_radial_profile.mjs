import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { Window } from "happy-dom";

import {
  computeRadialProfile,
  computeVectorRadialProfile,
  formatProfileDescriptor,
  radialProfilesToCsv,
} from "../src/radial-profile.js";
import {
  checkRadialComparability,
  createRadialOverlay,
  createRadialState,
  formatRadialBadge,
  formatRadialSummary,
  paintRadialCanvas,
  radialValueAxisLabel,
} from "../src/radial-overlay.js";
import { createSpectrumOverlay, paintSpectrumCanvas } from "../src/spectrum-overlay.js";
import { computeVectorVolumeSpectrum, computeVolumeSpectrum, gaussLegendreNodesWeights } from "../src/spherical-spectrum.js";
import { floaterGesture, overlayLayout } from "../src/overlay-floater.js";

function makeRecordingCanvas() {
  const ops = [];
  const texts = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "miter",
    lineCap: "butt",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    setTransform() {},
    save() {},
    restore() {},
    beginPath() { ops.push("beginPath"); },
    closePath() {},
    clip() {},
    rect() {},
    moveTo(x, y) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `moveTo finite (${x}, ${y})`);
      ops.push(["moveTo", x, y]);
    },
    lineTo(x, y) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `lineTo finite (${x}, ${y})`);
      ops.push(["lineTo", x, y]);
    },
    arc(x, y, r) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(r), `arc finite (${x}, ${y}, ${r})`);
      ops.push(["arc", x, y, r]);
    },
    stroke() { ops.push("stroke"); },
    fill() { ops.push("fill"); },
    fillRect(x, y, w, h) {
      assert.ok([x, y, w, h].every(Number.isFinite), "fillRect finite");
    },
    strokeRect(x, y, w, h) {
      assert.ok([x, y, w, h].every(Number.isFinite), "strokeRect finite");
    },
    setLineDash() {},
    translate() {},
    rotate() {},
    measureText(s) { return { width: String(s).length * 6 }; },
    fillText(text, x, y) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `fillText finite (${x}, ${y})`);
      texts.push({ text: String(text), x, y });
    },
  };
  return {
    width: 0,
    height: 0,
    ops,
    texts,
    getContext(kind) { return kind === "2d" ? ctx : null; },
  };
}

function buildGrid(kind, nr, ntheta, nphi, rInner = 0.35, rOuter = 1.0) {
  const r = Float64Array.from({ length: nr }, (_, ir) => rInner + ((rOuter - rInner) * ir) / Math.max(1, nr - 1));
  let theta;
  if (kind === "gauss-legendre") {
    const { nodes } = gaussLegendreNodesWeights(ntheta);
    theta = Float64Array.from(nodes, mu => Math.acos(mu));
  } else if (kind === "clenshaw-curtis") {
    theta = Float64Array.from({ length: ntheta }, (_, it) => (Math.PI * it) / (ntheta - 1));
  } else {
    theta = Float64Array.from({ length: ntheta }, (_, it) => ((it + 0.5) * Math.PI) / ntheta);
  }
  const phi = Float64Array.from({ length: nphi }, (_, ip) => (2 * Math.PI * ip) / nphi);
  return {
    metadata: { nr, ntheta, nphi, r_inner: rInner, r_outer: rOuter, r_icb: rInner },
    coords: { r, theta, phi },
  };
}

test("analytical scalar radial profiles match exact values across GL, Clenshaw-Curtis, and Fejer-1 grids including poles", () => {
  const a = r => 2 * r * r + 1;
  const b = r => 3 * r;
  const c = r => 4 * r * r * r;

  for (const gridKind of ["gauss-legendre", "clenshaw-curtis", "fejer-1"]) {
    const { metadata, coords } = buildGrid(gridKind, 9, 25, 32, 0.35, 1.0);
    const { nr, ntheta, nphi } = metadata;
    const field = new Float64Array(nr * ntheta * nphi);
    for (let ir = 0; ir < nr; ir++) {
      const rv = coords.r[ir];
      for (let it = 0; it < ntheta; it++) {
        const ct = Math.cos(coords.theta[it]);
        const st = Math.sin(coords.theta[it]);
        for (let ip = 0; ip < nphi; ip++) {
          field[(ir * ntheta + it) * nphi + ip] = a(rv) + b(rv) * ct + c(rv) * st * Math.cos(coords.phi[ip]);
        }
      }
    }

    // North pole (theta=0) and South pole (theta=180): exact even on pole-excluding GL & Fejer-1!
    const north = computeRadialProfile({ field, metadata, coords, mode: "point", thetaDeg: 0, phiDeg: 37, rawFieldName: "T" });
    const south = computeRadialProfile({ field, metadata, coords, mode: "point", thetaDeg: 180, phiDeg: 210, rawFieldName: "T" });
    for (let ir = 0; ir < nr; ir++) {
      const rv = coords.r[ir];
      assert.ok(Math.abs(north.values[ir] - (a(rv) + b(rv))) < 1e-12, `${gridKind} north pole shell ${ir}`);
      assert.ok(Math.abs(south.values[ir] - (a(rv) - b(rv))) < 1e-12, `${gridKind} south pole shell ${ir}`);
    }

    // Equator point at exact phi node (phi = 90 deg -> cos(phi) = 0, cos(theta) = 0 -> a(r))
    const eq90 = computeRadialProfile({ field, metadata, coords, mode: "point", thetaDeg: 90, phiDeg: 90, rawFieldName: "T" });
    for (let ir = 0; ir < nr; ir++) {
      assert.ok(Math.abs(eq90.values[ir] - a(coords.r[ir])) < 1e-12, `${gridKind} equator phi=90 shell ${ir}`);
    }

    // Periodic phi wrapping at seam: 359.5 == -0.5 == 719.5
    const seamA = computeRadialProfile({ field, metadata, coords, mode: "point", thetaDeg: 60, phiDeg: 359.5, rawFieldName: "T" });
    const seamB = computeRadialProfile({ field, metadata, coords, mode: "point", thetaDeg: 60, phiDeg: -0.5, rawFieldName: "T" });
    const seamC = computeRadialProfile({ field, metadata, coords, mode: "point", thetaDeg: 60, phiDeg: 719.5, rawFieldName: "T" });
    for (let ir = 0; ir < nr; ir++) {
      assert.ok(Math.abs(seamA.values[ir] - seamB.values[ir]) < 1e-13);
      assert.ok(Math.abs(seamA.values[ir] - seamC.values[ir]) < 1e-13);
    }

    // phi-mean cancels cos(phi) term identically
    const itMid = 7;
    const thetaMidDeg = (coords.theta[itMid] * 180) / Math.PI;
    const phiMean = computeRadialProfile({ field, metadata, coords, mode: "phi-mean", thetaDeg: thetaMidDeg, rawFieldName: "T" });
    for (let ir = 0; ir < nr; ir++) {
      const expected = a(coords.r[ir]) + b(coords.r[ir]) * Math.cos(coords.theta[itMid]);
      assert.ok(Math.abs(phiMean.values[ir] - expected) < 1e-12, `${gridKind} phi-mean shell ${ir}`);
    }

    // spherical-mean and spherical-rms
    const sphMean = computeRadialProfile({ field, metadata, coords, mode: "spherical-mean", rawFieldName: "T" });
    const sphRms = computeRadialProfile({ field, metadata, coords, mode: "spherical-rms", rawFieldName: "T" });
    const tolQuad = gridKind === "gauss-legendre" ? 1e-12 : 1e-10;
    for (let ir = 0; ir < nr; ir++) {
      const rv = coords.r[ir];
      const expectedMean = a(rv);
      const expectedRms = Math.sqrt(a(rv) ** 2 + (b(rv) ** 2) / 3 + (c(rv) ** 2) / 3);
      assert.ok(Math.abs(sphMean.values[ir] - expectedMean) < tolQuad, `${gridKind} sph-mean shell ${ir}`);
      assert.ok(Math.abs(sphRms.values[ir] - expectedRms) < tolQuad, `${gridKind} sph-rms shell ${ir}`);
    }
  }
});

test("virtual phi-average mean and fluctuation fields evaluate accurately", () => {
  const { metadata, coords } = buildGrid("gauss-legendre", 6, 16, 24, 0.35, 1.0);
  const { nr, ntheta, nphi } = metadata;
  const source = new Float64Array(nr * ntheta * nphi);
  const mean = new Float64Array(nr * ntheta);
  for (let ir = 0; ir < nr; ir++) {
    const rv = coords.r[ir];
    for (let it = 0; it < ntheta; it++) {
      const mVal = rv * Math.cos(coords.theta[it]);
      mean[ir * ntheta + it] = mVal;
      for (let ip = 0; ip < nphi; ip++) {
        source[(ir * ntheta + it) * nphi + ip] = mVal + 2 * rv * Math.sin(coords.theta[it]) * Math.cos(coords.phi[ip]);
      }
    }
  }
  const meanObj = { mode: "mean", mean, nphi };
  const flucObj = { mode: "fluctuation", source, mean, nphi };

  const pMean = computeRadialProfile({ field: meanObj, metadata, coords, mode: "point", thetaDeg: 0, phiDeg: 0, rawFieldName: "T" });
  const pFlucPhiMean = computeRadialProfile({ field: flucObj, metadata, coords, mode: "phi-mean", thetaDeg: 60, rawFieldName: "T" });
  const pFlucRms = computeRadialProfile({ field: flucObj, metadata, coords, mode: "spherical-rms", rawFieldName: "T" });

  for (let ir = 0; ir < nr; ir++) {
    const rv = coords.r[ir];
    assert.ok(Math.abs(pMean.values[ir] - rv) < 1e-12);
    assert.ok(Math.abs(pFlucPhiMean.values[ir]) < 1e-13, "phi-mean of fluctuation must vanish");
    // <(2 r sin(theta) cos(phi))^2> = 4 r^2 * (2/3) * (1/2) = (4/3) r^2 -> RMS = (2/sqrt(3)) r
    assert.ok(Math.abs(pFlucRms.values[ir] - (2 / Math.sqrt(3)) * rv) < 1e-12);
  }
});

test("vector radial profiles (KE/ME) handle poles via Cartesian reconstruction and match vector volume spectrum", () => {
  for (const gridKind of ["gauss-legendre", "clenshaw-curtis"]) {
    const { metadata, coords } = buildGrid(gridKind, 7, 21, 32, 0.35, 1.0);
    const { nr, ntheta, nphi } = metadata;
    const total = nr * ntheta * nphi;

    // Case A: solid rotation u_phi = r sin(theta)
    const urA = new Float64Array(total);
    const utA = new Float64Array(total);
    const upA = new Float64Array(total);
    for (let ir = 0; ir < nr; ir++) {
      const rv = coords.r[ir];
      for (let it = 0; it < ntheta; it++) {
        const val = rv * Math.sin(coords.theta[it]);
        for (let ip = 0; ip < nphi; ip++) upA[(ir * ntheta + it) * nphi + ip] = val;
      }
    }
    const kePole = computeVectorRadialProfile({ vr: urA, vt: utA, vp: upA, metadata, coords, mode: "point", thetaDeg: 0, phiDeg: 0, energyKind: "KE" });
    const keEq = computeVectorRadialProfile({ vr: urA, vt: utA, vp: upA, metadata, coords, mode: "point", thetaDeg: 90, phiDeg: 45, energyKind: "KE" });
    const keSph = computeVectorRadialProfile({ vr: urA, vt: utA, vp: upA, metadata, coords, mode: "spherical-mean", energyKind: "KE" });
    const keRms = computeVectorRadialProfile({ vr: urA, vt: utA, vp: upA, metadata, coords, mode: "spherical-rms", energyKind: "KE" });
    for (let ir = 0; ir < nr; ir++) {
      const rv = coords.r[ir];
      assert.ok(Math.abs(kePole.values[ir]) < 1e-14, `${gridKind} solid-rotation pole energy = 0`);
      assert.ok(Math.abs(keEq.values[ir] - 0.5 * rv * rv) < 1e-12, `${gridKind} equator energy = 0.5 r^2`);
      assert.ok(Math.abs(keSph.values[ir] - (rv * rv) / 3) < 1e-12, `${gridKind} spherical-mean KE = r^2 / 3`);
      assert.ok(Math.abs(keRms.values[ir] - Math.sqrt(2 / 3) * rv) < 1e-12, `${gridKind} spherical-rms |u| = sqrt(2/3) r`);
    }

    // Case B: uniform Cartesian magnetic field B = (1 + 2r) e_x -> |B|^2 / 2 = 0.5 (1 + 2r)^2 everywhere including poles!
    const brB = new Float64Array(total);
    const btB = new Float64Array(total);
    const bpB = new Float64Array(total);
    for (let ir = 0; ir < nr; ir++) {
      const g = 1 + 2 * coords.r[ir];
      for (let it = 0; it < ntheta; it++) {
        const st = Math.sin(coords.theta[it]);
        const ct = Math.cos(coords.theta[it]);
        for (let ip = 0; ip < nphi; ip++) {
          const cp = Math.cos(coords.phi[ip]);
          const sp = Math.sin(coords.phi[ip]);
          const idx = (ir * ntheta + it) * nphi + ip;
          brB[idx] = g * st * cp;
          btB[idx] = g * ct * cp;
          bpB[idx] = -g * sp;
        }
      }
    }
    const meNorth = computeVectorRadialProfile({ vr: brB, vt: btB, vp: bpB, metadata, coords, mode: "point", thetaDeg: 0, phiDeg: 25, energyKind: "ME" });
    const meSouth = computeVectorRadialProfile({ vr: brB, vt: btB, vp: bpB, metadata, coords, mode: "point", thetaDeg: 180, phiDeg: 140, energyKind: "ME" });
    const meSph = computeVectorRadialProfile({ vr: brB, vt: btB, vp: bpB, metadata, coords, mode: "spherical-mean", energyKind: "ME" });
    const meRms = computeVectorRadialProfile({ vr: brB, vt: btB, vp: bpB, metadata, coords, mode: "spherical-rms", energyKind: "ME" });
    for (let ir = 0; ir < nr; ir++) {
      const g = 1 + 2 * coords.r[ir];
      assert.ok(Math.abs(meNorth.values[ir] - 0.5 * g * g) < 1e-12, `${gridKind} uniform e_x north pole exact`);
      assert.ok(Math.abs(meSouth.values[ir] - 0.5 * g * g) < 1e-12, `${gridKind} uniform e_x south pole exact`);
      assert.ok(Math.abs(meSph.values[ir] - 0.5 * g * g) < 1e-12, `${gridKind} uniform e_x sph-mean exact`);
      assert.ok(Math.abs(meRms.values[ir] - g) < 1e-12, `${gridKind} uniform e_x sph-rms exact`);
    }

    // Cross-check exact equality against computeVectorVolumeSpectrum().radialMeanSq on GL grid
    if (gridKind === "gauss-legendre") {
      const spec = computeVectorVolumeSpectrum({
        vr: brB, vt: btB, vp: bpB, metadata, coords, lmax: 4, includeRadialMaps: true, energyKind: "ME",
      });
      assert.equal(spec.radialMeanSq.length, meSph.values.length);
      for (let ir = 0; ir < nr; ir++) {
        assert.ok(Math.abs(meSph.values[ir] - spec.radialMeanSq[ir]) < 1e-13);
      }
    }
  }
});

test("single-shell snapping, empty radial range rejection, non-finite rejection, and CSV union merge", () => {
  const r = new Float32Array([0.35, 0.7, 0.9999995232, 1.0]);
  const theta = Float64Array.from({ length: 8 }, (_, it) => ((it + 0.5) * Math.PI) / 8);
  const phi = Float64Array.from({ length: 12 }, (_, ip) => (2 * Math.PI * ip) / 12);
  const metadata = { nr: 4, ntheta: 8, nphi: 12, r_inner: 0.35, r_outer: 1.0 };
  const field = new Float64Array(4 * 8 * 12);
  for (let i = 3 * 8 * 12; i < 4 * 8 * 12; i++) field[i] = 7.5;

  // Single-shell boundary snap selects ONLY r = 1.0 (not 0.9999995232)
  const boundaryOnly = computeRadialProfile({
    field, metadata, coords: { r, theta, phi }, mode: "spherical-mean", rMin: 1.0, rMax: 1.0,
  });
  assert.equal(boundaryOnly.shellCount, 1);
  assert.equal(boundaryOnly.radii[0], 1.0);
  assert.ok(Math.abs(boundaryOnly.values[0] - 7.5) < 1e-12);

  // Empty radial intersection throws
  assert.throws(
    () => computeRadialProfile({ field, metadata, coords: { r, theta, phi }, rMin: 0.1, rMax: 0.2 }),
    /No radial shells/,
  );

  // Non-finite values throw
  const badField = Float64Array.from(field);
  badField[0] = Number.NaN;
  assert.throws(
    () => computeRadialProfile({ field: badField, metadata, coords: { r, theta, phi }, mode: "spherical-mean" }),
    /non-finite/i,
  );

  // CSV aligned vs union-merged domains
  const pFull = computeRadialProfile({
    field: Float64Array.from({ length: 4 * 8 * 12 }, (_, i) => Math.floor(i / (8 * 12)) + 1),
    metadata,
    coords: { r: Float64Array.from([0.0, 0.35, 0.7, 1.0]), theta, phi },
    mode: "spherical-mean",
  });
  const pFluid = computeRadialProfile({
    field: Float64Array.from({ length: 4 * 8 * 12 }, () => 5),
    metadata,
    coords: { r: Float64Array.from([0.0, 0.35, 0.7, 1.0]), theta, phi },
    mode: "spherical-mean",
    indexStart: 1,
    indexEnd: 3,
  });

  // Same grid emits r_over_ro and r_native
  const csvAligned = radialProfilesToCsv([
    { result: pFull, label: "Br", displayUnit: "mT" },
    { result: pFull, label: "T", displayUnit: "K" },
  ]);
  const alignedLines = csvAligned.trim().split("\n");
  assert.ok(alignedLines[0].startsWith("r_over_ro,r_native,"));
  assert.equal(alignedLines.length, 5);

  // Same r_over_ro but different r_outer omits ambiguous r_native
  const pScaled = computeRadialProfile({
    field: Float64Array.from({ length: 4 * 8 * 12 }, () => 3),
    metadata: { ...metadata, r_outer: 2.0 },
    coords: { r: Float64Array.from([0.0, 0.7, 1.4, 2.0]), theta, phi },
    mode: "spherical-mean",
  });
  const csvDiffOuter = radialProfilesToCsv([
    { result: pFull, label: "A", displayUnit: "" },
    { result: pScaled, label: "B", displayUnit: "" },
  ]);
  assert.ok(!csvDiffOuter.trim().split("\n")[0].includes("r_native"));

  // Different radial support merges on union and leaves "" where absent (r = 0 for fluid-only field)
  const csvUnion = radialProfilesToCsv([
    { result: pFull, label: "Br", displayUnit: "mT" },
    { result: pFluid, label: "T", displayUnit: "K" },
  ]);
  const unionLines = csvUnion.trim().split("\n");
  assert.equal(unionLines.length, 5);
  assert.equal(unionLines[1].split(",")[2], "", "fluid-only profile must have empty CSV cell at r/r_o = 0");
  assert.notEqual(unionLines[2].split(",")[2], "", "fluid-only profile must have value at r/r_o = 0.35");
});

test("radial canvas renderer, hover domain scoping, and comparability warnings", () => {
  const { metadata, coords } = buildGrid("gauss-legendre", 8, 12, 16, 0.0, 1.0);
  const { nr, ntheta, nphi } = metadata;
  const brField = new Float64Array(nr * ntheta * nphi);
  const tField = new Float64Array(nr * ntheta * nphi);
  for (let ir = 0; ir < nr; ir++) {
    const rv = coords.r[ir];
    for (let k = 0; k < ntheta * nphi; k++) {
      brField[ir * ntheta * nphi + k] = rv - 0.5;
      tField[ir * ntheta * nphi + k] = 10 * (1 - rv);
    }
  }
  const pWhole = computeRadialProfile({
    field: brField, metadata: { ...metadata, r_icb: 0.35 }, coords, mode: "spherical-mean",
  });
  const pFluid = computeRadialProfile({
    field: tField, metadata: { ...metadata, r_icb: 0.35 }, coords, mode: "spherical-mean", indexStart: 3, indexEnd: 7,
  });

  const entries = [
    { slotIndex: 0, color: "#2563eb", label: "Br", displayUnit: "mT", result: pWhole },
    { slotIndex: 1, color: "#dc2626", label: "T", displayUnit: "K", result: pFluid },
  ];

  // Comparability warning triggers for unlike units when unnormalized, clears when normalized
  assert.equal(checkRadialComparability(entries, "none").comparable, false);
  assert.match(formatRadialSummary({ entries, normalize: "none", scale: "linear" }), /unlike units/);
  assert.match(formatRadialSummary({ entries, normalize: "none", scale: "linear" }), /different radial support/);
  assert.equal(checkRadialComparability(entries, "max-abs").comparable, true);
  assert.match(radialValueAxisLabel(entries, { normalize: "max-abs", scale: "linear" }), /Normalized f \/ max \|f\|/);
  assert.match(formatRadialBadge(entries, { normalize: "max-abs", scale: "log-abs" }), /2 profiles/);

  // Raw KE vs ME warning even with empty units
  const vecEntries = [
    { slotIndex: 0, label: "½|u|²", displayUnit: "", result: { ...pWhole, vector: true, energyKind: "KE", mode: "point" } },
    { slotIndex: 1, label: "½|B|²", displayUnit: "", result: { ...pWhole, vector: true, energyKind: "ME", mode: "point" } },
  ];
  assert.equal(checkRadialComparability(vecEntries, "none").reason, "ke-vs-me");
  assert.match(formatRadialSummary({ entries: vecEntries, normalize: "none" }), /not solver energy ratio/);

  // Render r-x and r-y orientations, linear and log-abs, and check hover ignores out-of-domain curve
  for (const orientation of ["r-x", "r-y"]) {
    for (const scale of ["linear", "log-abs"]) {
      const canvas = makeRecordingCanvas();
      // Hover near r/r_o = 0.05 (inside pWhole [0,1], outside pFluid [0.43,1])
      const hoverPx = orientation === "r-x" ? { x: 85, y: 150 } : { x: 200, y: 265 };
      const hover = paintRadialCanvas(canvas, {
        entries,
        orientation,
        scale,
        normalize: "none",
        width: 540,
        height: 320,
        dpr: 1,
        hoverPx,
      });
      assert.ok(hover && hover.readings.length === 1, `${orientation}/${scale} hover at r≈0.05 must only report whole-core curve`);
      assert.equal(hover.readings[0].slot, 1);
      assert.ok(canvas.texts.some(t => t.text === "ICB"), `${orientation}/${scale} draws ICB reference marker`);
    }
  }

  // All-zero field on log-abs renders a friendly message instead of NaN
  const zeroProfile = computeRadialProfile({
    field: new Float64Array(nr * ntheta * nphi), metadata, coords, mode: "spherical-mean",
  });
  const zeroCanvas = makeRecordingCanvas();
  paintRadialCanvas(zeroCanvas, {
    entries: [{ slotIndex: 0, label: "zero", displayUnit: "", result: zeroProfile }],
    scale: "log-abs",
    width: 500,
    height: 300,
  });
  assert.ok(zeroCanvas.texts.some(t => /zero/i.test(t.text)));

  // Default state sanity
  const st = createRadialState();
  assert.equal(st.syncField, true);
  assert.equal(st.showRays, true);
  assert.match(formatProfileDescriptor(pWhole, "Br"), /⟨Br⟩/);
});

test("bundled demo Br_volume.f32 outermost shell matches analytic 2 cos(theta) radial profile endpoints", () => {
  const dataDir = path.resolve("public/data");
  const meta = JSON.parse(fs.readFileSync(path.join(dataDir, "metadata.json"), "utf8"));
  const buf = fs.readFileSync(path.join(dataDir, "Br_volume.f32"));
  const br = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);

  const north = computeRadialProfile({ field: br, metadata: meta, mode: "point", thetaDeg: 0, phiDeg: 0, rawFieldName: "Br" });
  const eq = computeRadialProfile({ field: br, metadata: meta, mode: "point", thetaDeg: 90, phiDeg: 0, rawFieldName: "Br" });
  const south = computeRadialProfile({ field: br, metadata: meta, mode: "point", thetaDeg: 180, phiDeg: 0, rawFieldName: "Br" });
  const rms = computeRadialProfile({ field: br, metadata: meta, mode: "spherical-rms", rawFieldName: "Br" });

  const last = north.shellCount - 1;
  assert.ok(Math.abs(north.values[last] - 2.0) < 0.05, `north pole CMB Br ≈ 2, got ${north.values[last]}`);
  assert.ok(Math.abs(eq.values[last]) < 0.05, `equator CMB Br ≈ 0, got ${eq.values[last]}`);
  assert.ok(Math.abs(south.values[last] + 2.0) < 0.05, `south pole CMB Br ≈ -2, got ${south.values[last]}`);
  assert.ok(Math.abs(rms.values[last] - 2 / Math.sqrt(3)) < 1e-4, `CMB Br spherical RMS ≈ 2/sqrt(3), got ${rms.values[last]}`);
});

test("bc98511 audit finding 1: float32-rounded pi endpoint samples south pole at 180 deg for scalar and vector point/phi-mean modes", () => {
  const nr = 3;
  const ntheta = 33;
  const nphi = 32;
  const r = Float32Array.from([0.4, 0.7, 1.0]);
  const thetaF64 = Float64Array.from({ length: ntheta }, (_, i) => (Math.PI * i) / (ntheta - 1));
  const thetaF32 = Float32Array.from(thetaF64); // last entry rounds up to 3.1415927410125732 > Math.PI
  assert.ok(thetaF32[ntheta - 1] > Math.PI, "float32 pi exceeds Math.PI");
  const phiF64 = Float64Array.from({ length: nphi }, (_, j) => (2 * Math.PI * j) / nphi);
  const phiF32 = Float32Array.from(phiF64);
  const metadata = { nr, ntheta, nphi, r_inner: 0.4, r_outer: 1.0 };

  for (const [label, theta, phi] of [
    ["float64", thetaF64, phiF64],
    ["float32", thetaF32, phiF32],
  ]) {
    const tField = new Float32Array(nr * ntheta * nphi);
    const vr = new Float32Array(nr * ntheta * nphi);
    const zeros = new Float32Array(nr * ntheta * nphi);
    for (let ir = 0; ir < nr; ir++) {
      for (let it = 0; it < ntheta; it++) {
        const c = Math.cos(theta[it]);
        for (let ip = 0; ip < nphi; ip++) {
          const idx = (ir * ntheta + it) * nphi + ip;
          tField[idx] = c;
          vr[idx] = 2 + c;
        }
      }
    }
    for (const mode of ["point", "phi-mean"]) {
      // Exact south pole (180 deg) must yield T = -1 and raw KE = 0.5*(2-1)^2 = 0.5 (never +1 / 4.5!)
      const tSouth = computeRadialProfile({ field: tField, metadata, coords: { r, theta, phi }, mode, thetaDeg: 180, phiDeg: 37 });
      const keSouth = computeVectorRadialProfile({ vr, vt: zeros, vp: zeros, metadata, coords: { r, theta, phi }, mode, thetaDeg: 180, phiDeg: 37, energyKind: "KE" });
      assert.ok(Math.abs(tSouth.values[2] - (-1)) < 1e-6, `${label} ${mode} T(180°) = ${tSouth.values[2]}`);
      assert.ok(Math.abs(keSouth.values[2] - 0.5) < 1e-6, `${label} ${mode} KE(180°) = ${keSouth.values[2]}`);

      // Near south pole (179.999 deg)
      const tNearSouth = computeRadialProfile({ field: tField, metadata, coords: { r, theta, phi }, mode, thetaDeg: 179.999, phiDeg: 37 });
      const keNearSouth = computeVectorRadialProfile({ vr, vt: zeros, vp: zeros, metadata, coords: { r, theta, phi }, mode, thetaDeg: 179.999, phiDeg: 37, energyKind: "KE" });
      assert.ok(Math.abs(tNearSouth.values[2] - (-1)) < 1e-4, `${label} ${mode} T(179.999°) = ${tNearSouth.values[2]}`);
      assert.ok(Math.abs(keNearSouth.values[2] - 0.5) < 1e-4, `${label} ${mode} KE(179.999°) = ${keNearSouth.values[2]}`);

      // Exact north pole (0 deg) and near north pole (0.001 deg)
      const tNorth = computeRadialProfile({ field: tField, metadata, coords: { r, theta, phi }, mode, thetaDeg: 0, phiDeg: 37 });
      const keNorth = computeVectorRadialProfile({ vr, vt: zeros, vp: zeros, metadata, coords: { r, theta, phi }, mode, thetaDeg: 0, phiDeg: 37, energyKind: "KE" });
      assert.ok(Math.abs(tNorth.values[2] - 1) < 1e-6, `${label} ${mode} T(0°) = ${tNorth.values[2]}`);
      assert.ok(Math.abs(keNorth.values[2] - 4.5) < 1e-6, `${label} ${mode} KE(0°) = ${keNorth.values[2]}`);

      const tNearNorth = computeRadialProfile({ field: tField, metadata, coords: { r, theta, phi }, mode, thetaDeg: 0.001, phiDeg: 37 });
      assert.ok(Math.abs(tNearNorth.values[2] - 1) < 1e-4, `${label} ${mode} T(0.001°) = ${tNearNorth.values[2]}`);
    }
  }
});

test("bc98511 audit finding 3: nonuniform shell KE/ME matches spectrum harmonic-fit by default, with explicit sampled option and CSV/summary tags", async () => {
  const { computeVectorVolumeSpectrum } = await import("../src/spherical-spectrum.js");
  const nr = 2;
  const ntheta = 144;
  const nphi = 520;
  const r = Float64Array.from([0.5, 1.0]);
  const { nodes } = gaussLegendreNodesWeights(ntheta);
  const theta = Float64Array.from(nodes, x => Math.acos(x));
  const phi = Float64Array.from({ length: nphi }, (_, j) => (2 * Math.PI * j) / nphi + (j % 2 === 0 ? 0.0015 : -0.0015));
  const metadata = { nr, ntheta, nphi, r_inner: 0.5, r_outer: 1.0 };

  const vr = new Float32Array(nr * ntheta * nphi);
  const zeros = new Float32Array(nr * ntheta * nphi);
  const sinPow = new Float64Array(ntheta);
  for (let it = 0; it < ntheta; it++) sinPow[it] = Math.sin(theta[it]) ** 130;
  const cosPhi = new Float64Array(nphi);
  for (let ip = 0; ip < nphi; ip++) cosPhi[ip] = Math.cos(130 * phi[ip] + Math.PI / 4);
  for (let ir = 0; ir < nr; ir++) {
    const base = ir * ntheta * nphi;
    for (let it = 0; it < ntheta; it++) {
      const sp = sinPow[it];
      const row = base + it * nphi;
      for (let ip = 0; ip < nphi; ip++) vr[row + ip] = sp * cosPhi[ip];
    }
  }

  // Exact analytical spherical mean of 0.5 * [sin^130(theta) cos(130 phi + pi/4)]^2
  let wallis = 1;
  for (let k = 1; k <= 130; k++) wallis *= (2 * k) / (2 * k + 1);
  const analyticRawE = 0.25 * wallis; // ≈ 0.01937598117

  const spec = computeVectorVolumeSpectrum({
    vr, vt: zeros, vp: zeros, metadata, coords: { r, theta, phi }, energyKind: "ME", lmax: 1,
  });
  const profAuto = computeVectorRadialProfile({
    vr, vt: zeros, vp: zeros, metadata, coords: { r, theta, phi }, mode: "spherical-mean", energyKind: "ME",
  });
  const profSampled = computeVectorRadialProfile({
    vr, vt: zeros, vp: zeros, metadata, coords: { r, theta, phi }, mode: "spherical-mean", energyKind: "ME", estimator: "sampled",
  });

  assert.equal(profAuto.phiUniform, false);
  assert.equal(profAuto.estimator, "harmonic-fit");
  assert.ok(Math.abs(profAuto.values[0] - analyticRawE) / analyticRawE < 1e-5, `auto harmonic-fit=${profAuto.values[0]} vs ${analyticRawE}`);
  assert.ok(Math.abs(profAuto.values[0] - spec.spatialMeanSq) / analyticRawE < 1e-6, "auto radial profile matches spectrum spatialMeanSq");
  assert.equal(profSampled.estimator, "sampled-estimate");
  assert.ok(Math.abs(profSampled.values[0] - profAuto.sampledValues[0]) < 1e-12);
  assert.ok(Math.abs(profSampled.values[0] - 0.012009457) < 1e-5, `sampled=${profSampled.values[0]}`);

  const csvAuto = radialProfilesToCsv([{ result: profAuto, label: "½|B|²", displayUnit: "" }]);
  const csvSampled = radialProfilesToCsv([{ result: profSampled, label: "½|B|²", displayUnit: "" }]);
  assert.match(csvAuto.split("\n")[0], /\(harmonic-fit\)/);
  assert.match(csvSampled.split("\n")[0], /\(sampled-estimate\)/);
  assert.match(formatRadialSummary({ entries: [{ result: profAuto, label: "½|B|²", displayUnit: "" }] }), /harmonic-fit/);
  assert.match(formatRadialSummary({ entries: [{ result: profSampled, label: "½|B|²", displayUnit: "" }] }), /sampled-estimate/);
});

test("bc98511 audit finding 4 & manual axes: summary labels distinguish ray/latitude/volume means and volume RMS, and manual X/Y bounds work cleanly", () => {
  const { metadata, coords } = buildGrid("gauss-legendre", 6, 12, 16, 0.35, 1.0);
  const { nr, ntheta, nphi } = metadata;
  const tField = new Float64Array(nr * ntheta * nphi);
  for (let ir = 0; ir < nr; ir++) {
    const rv = coords.r[ir];
    for (let it = 0; it < ntheta; it++) {
      const c = Math.cos(coords.theta[it]);
      for (let ip = 0; ip < nphi; ip++) {
        // Pure cos(theta) * r -> zero spherical mean, nonzero north-pole ray mean, nonzero volume RMS
        tField[(ir * ntheta + it) * nphi + ip] = rv * c;
      }
    }
  }
  const pRay = computeRadialProfile({ field: tField, metadata, coords, mode: "point", thetaDeg: 0, phiDeg: 0 });
  const pPhi = computeRadialProfile({ field: tField, metadata, coords, mode: "phi-mean", thetaDeg: 0 });
  const pSph = computeRadialProfile({ field: tField, metadata, coords, mode: "spherical-mean" });
  const pRms = computeRadialProfile({ field: tField, metadata, coords, mode: "spherical-rms" });

  const sumRay = formatRadialSummary({ entries: [{ result: pRay, label: "T", displayUnit: "K" }] });
  const sumPhi = formatRadialSummary({ entries: [{ result: pPhi, label: "T", displayUnit: "K" }] });
  const sumSph = formatRadialSummary({ entries: [{ result: pSph, label: "T", displayUnit: "K" }] });
  const sumRms = formatRadialSummary({ entries: [{ result: pRms, label: "T", displayUnit: "K" }] });

  assert.match(sumRay, /r²-mean along ray /);
  assert.doesNotMatch(sumRay, /vol mean /);
  assert.match(sumPhi, /r²-mean at θ /);
  assert.doesNotMatch(sumPhi, /vol mean /);
  assert.match(sumSph, /vol mean /);
  assert.match(sumRms, /vol RMS /);
  assert.doesNotMatch(sumRms, /vol mean /);

  // Manual X and Y bounds on both r-x and r-y, linear and log-abs, plus onAutoBounds and invalid bound errors
  const entry = { slotIndex: 0, color: "#2563eb", label: "T", displayUnit: "K", result: pRms };
  for (const orientation of ["r-x", "r-y"]) {
    let reportedBounds = null;
    const cAuto = makeRecordingCanvas();
    paintRadialCanvas(cAuto, {
      entries: [entry], orientation, scale: "linear", width: 540, height: 320,
      onAutoBounds: b => { reportedBounds = b; },
    });
    assert.ok(reportedBounds && reportedBounds.xMax > reportedBounds.xMin && reportedBounds.yMax > reportedBounds.yMin);

    const cManual = makeRecordingCanvas();
    paintRadialCanvas(cManual, {
      entries: [entry], orientation, scale: "linear", width: 540, height: 320,
      autoX: false, xMin: orientation === "r-x" ? 0.5 : 0.1, xMax: orientation === "r-x" ? 0.9 : 0.6,
      autoY: false, yMin: orientation === "r-x" ? 0.1 : 0.5, yMax: orientation === "r-x" ? 0.6 : 0.9,
    });
    assert.ok(!cManual.texts.some(t => /Manual .* axis bounds/i.test(t.text)), `${orientation} valid manual bounds must render plot`);

    // Invalid min >= max renders friendly error
    const cBad = makeRecordingCanvas();
    paintRadialCanvas(cBad, {
      entries: [entry], orientation, scale: "linear", width: 540, height: 320,
      autoX: false, xMin: 1.0, xMax: 0.5,
    });
    assert.ok(cBad.texts.some(t => /Manual X axis bounds/i.test(t.text)));

    // Invalid log-abs min <= 0 renders friendly error
    const cBadLog = makeRecordingCanvas();
    paintRadialCanvas(cBadLog, {
      entries: [entry], orientation, scale: "log-abs", width: 540, height: 320,
      autoX: orientation === "r-x",
      xMin: orientation === "r-y" ? 0 : 0.4,
      xMax: 1.0,
      autoY: orientation === "r-y",
      yMin: orientation === "r-x" ? 0 : 0.4,
      yMax: 1.0,
    });
    assert.match(cBadLog.texts.map(t => t.text).join(" "), /0 < min < max/i);
  }
});

test("spectrum and radial overlays capture and restore position, size, and collapse state", async () => {
  const win = new Window({ width: 1200, height: 800 });
  try {
    const doc = win.document;
    for (const kind of ["spectrum", "radial"]) {
      const updates = [];
      const overlay = kind === "spectrum"
        ? createSpectrumOverlay({ document: doc, onLayoutChange: next => updates.push(next) })
        : createRadialOverlay({ document: doc, onLayoutChange: next => updates.push(next) });
      const panel = doc.querySelector(kind === "spectrum" ? ".spectrum-panel" : ".radial-panel");
      const header = panel.querySelector(kind === "spectrum" ? ".spectrum-panel-header" : ".radial-panel-header");
      const resizeHandle = panel.querySelector(kind === "spectrum" ? ".spectrum-panel-resize" : ".radial-panel-resize");
      const collapseBtn = [...panel.querySelectorAll("button")].find(btn => btn.title === "Collapse / expand");
      const canvas = panel.querySelector("canvas");
      assert.ok(panel && header && resizeHandle && collapseBtn && canvas);

      // Default layout state
      assert.deepEqual(overlay.getLayout(), {
        panelLayoutVersion: 2,
        panelCustomPos: false,
        panelX: 0,
        panelY: 0,
        panelWidth: 0,
        panelPlotHeight: 0,
        panelCollapsed: false,
      });

      // Applying a custom layout while hidden defers left/top until setVisible(true)
      overlay.setLayout({
        panelLayoutVersion: 2,
        panelCustomPos: true,
        panelX: 0.4,
        panelY: 0.25,
        panelWidth: 620,
        panelPlotHeight: 380,
        panelCollapsed: false,
      });
      assert.equal(panel.style.width, "620px");
      assert.equal(canvas.style.height, "380px");
      overlay.setVisible(true);
      assert.equal(panel.style.right, "");
      assert.equal(panel.style.bottom, "");
      assert.ok(parseInt(panel.style.left, 10) > 100, `${kind} left should reflect panelX=0.4`);
      assert.ok(parseInt(panel.style.top, 10) > 50, `${kind} top should reflect panelY=0.25`);

      // Collapse button updates layout state and notifies onLayoutChange
      collapseBtn.click();
      assert.equal(overlay.getLayout().panelCollapsed, true);
      assert.equal(updates.at(-1)?.panelCollapsed, true);
      collapseBtn.click();
      assert.equal(overlay.getLayout().panelCollapsed, false);

      // Header drag records normalized custom coordinates
      Object.defineProperty(panel, "offsetWidth", { configurable: true, value: 620 });
      Object.defineProperty(panel, "offsetHeight", { configurable: true, value: 472 });
      panel.getBoundingClientRect = () => ({ left: 200, top: 100, width: 620, height: 472 });
      header.dispatchEvent(new win.PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 250, clientY: 120, bubbles: true }));
      header.dispatchEvent(new win.PointerEvent("pointermove", { button: 0, pointerId: 1, clientX: 400, clientY: 220, bubbles: true }));
      header.dispatchEvent(new win.PointerEvent("pointerup", { button: 0, pointerId: 1, clientX: 400, clientY: 220, bubbles: true }));
      const afterDrag = overlay.getLayout();
      assert.equal(afterDrag.panelCustomPos, true);
      assert.ok(afterDrag.panelX > 0.5 && afterDrag.panelX <= 1, `${kind} panelX=${afterDrag.panelX}`);
      assert.ok(Math.abs(afterDrag.panelY - (200 - 4) / (800 - 44)) < 1e-4, `${kind} panelY=${afterDrag.panelY}`);

      // Resize handle records new width and plotHeight
      panel.getBoundingClientRect = () => ({ left: 350, top: 200, width: 620, height: 472 });
      resizeHandle.dispatchEvent(new win.PointerEvent("pointerdown", { button: 0, pointerId: 2, clientX: 970, clientY: 672, bubbles: true }));
      resizeHandle.dispatchEvent(new win.PointerEvent("pointermove", { button: 0, pointerId: 2, clientX: 1030, clientY: 712, bubbles: true }));
      resizeHandle.dispatchEvent(new win.PointerEvent("pointerup", { button: 0, pointerId: 2, clientX: 1030, clientY: 712, bubbles: true }));
      const afterResize = overlay.getLayout();
      assert.equal(afterResize.panelWidth, 680);
      assert.equal(afterResize.panelPlotHeight, 420);

      // Resetting to default corner restores corner anchoring and default width
      overlay.setLayout({
        panelCustomPos: false,
        panelX: 0,
        panelY: 0,
        panelWidth: 0,
        panelPlotHeight: 0,
        panelCollapsed: false,
      });
      assert.equal(panel.style.width, "540px");
      assert.equal(panel.style.bottom, "24px");
      assert.equal(panel.style.top, "");
      if (kind === "spectrum") {
        assert.equal(panel.style.left, "24px");
        assert.equal(panel.style.right, "");
      } else {
        assert.equal(panel.style.right, "24px");
        assert.equal(panel.style.left, "");
      }
      overlay.dispose();
    }
  } finally {
    await win.close();
  }
});

test("b05120e audit finding 1: manual bounds preserve weak-amplitude (1e-14) and narrow-offset ([1, 1.0002]) radial profiles in both orientations", () => {
  const { metadata, coords } = buildGrid("uniform-closed", 3, 5, 8, 0.35, 1.0);
  const { nr, ntheta, nphi } = metadata;

  // 1) Weak-amplitude float32 profile: 0 -> 5e-15 -> 1e-14
  const weakField = new Float32Array(nr * ntheta * nphi);
  const weakVals = [0, 5e-15, 1e-14];
  for (let ir = 0; ir < nr; ir++) {
    weakField.fill(weakVals[ir], ir * ntheta * nphi, (ir + 1) * ntheta * nphi);
  }
  const weakProf = computeRadialProfile({ field: weakField, metadata, coords, mode: "point", thetaDeg: 90, phiDeg: 0 });
  const weakEntry = { slotIndex: 0, color: "#2563eb", label: "weak", displayUnit: "", result: weakProf };

  // In r-x: height=320, 1 legend row => pad.top=30, pad.bottom=40 => plotH = 250 px
  const cWeakRx = makeRecordingCanvas();
  let weakAutoBounds = null;
  paintRadialCanvas(cWeakRx, {
    entries: [weakEntry], orientation: "r-x", scale: "linear", width: 540, height: 320,
    autoX: true, autoY: false, yMin: 0, yMax: 1e-14,
    onAutoBounds: b => { weakAutoBounds = b; },
  });
  assert.ok(weakAutoBounds.yMin === 0 && weakAutoBounds.yMax > 1e-14 && weakAutoBounds.yMax < 1.2e-14,
    `weak auto bounds should not treat [0, 1e-14] as constant (got ${JSON.stringify(weakAutoBounds)})`);
  // Collect curve vertex positions (moveTo followed by 2 lineTos for 3 radial shells)
  const curveSegmentsRx = [];
  for (let i = 0; i < cWeakRx.ops.length - 2; i++) {
    if (Array.isArray(cWeakRx.ops[i]) && cWeakRx.ops[i][0] === "moveTo"
      && Array.isArray(cWeakRx.ops[i + 1]) && cWeakRx.ops[i + 1][0] === "lineTo"
      && Array.isArray(cWeakRx.ops[i + 2]) && cWeakRx.ops[i + 2][0] === "lineTo") {
      curveSegmentsRx.push([cWeakRx.ops[i], cWeakRx.ops[i + 1], cWeakRx.ops[i + 2]]);
    }
  }
  assert.equal(curveSegmentsRx.length, 1);
  const dyRx = Math.abs(curveSegmentsRx[0][2][2] - curveSegmentsRx[0][0][2]);
  assert.ok(Math.abs(dyRx - 250) < 1e-3, `r-x weak endpoints should span full 250 px plotH, got ${dyRx} px`);

  // In r-y: width=540, pad.left=64, pad.right=18 => plotW = 458 px
  const cWeakRy = makeRecordingCanvas();
  paintRadialCanvas(cWeakRy, {
    entries: [weakEntry], orientation: "r-y", scale: "linear", width: 540, height: 320,
    autoX: false, xMin: 0, xMax: 1e-14, autoY: true,
  });
  const curveSegmentsRy = [];
  for (let i = 0; i < cWeakRy.ops.length - 2; i++) {
    if (Array.isArray(cWeakRy.ops[i]) && cWeakRy.ops[i][0] === "moveTo"
      && Array.isArray(cWeakRy.ops[i + 1]) && cWeakRy.ops[i + 1][0] === "lineTo"
      && Array.isArray(cWeakRy.ops[i + 2]) && cWeakRy.ops[i + 2][0] === "lineTo") {
      curveSegmentsRy.push([cWeakRy.ops[i], cWeakRy.ops[i + 1], cWeakRy.ops[i + 2]]);
    }
  }
  assert.equal(curveSegmentsRy.length, 1);
  const dxRy = Math.abs(curveSegmentsRy[0][2][1] - curveSegmentsRy[0][0][1]);
  assert.ok(Math.abs(dxRy - 458) < 1e-3, `r-y weak endpoints should span full 458 px plotW, got ${dxRy} px`);

  // 2) Narrow-offset float32 profile: [1, 1.0001, 1.0002]
  const narrowField = new Float32Array(nr * ntheta * nphi);
  const narrowVals = [1, 1.0001, 1.0002];
  for (let ir = 0; ir < nr; ir++) {
    narrowField.fill(narrowVals[ir], ir * ntheta * nphi, (ir + 1) * ntheta * nphi);
  }
  const narrowProf = computeRadialProfile({ field: narrowField, metadata, coords, mode: "point", thetaDeg: 90, phiDeg: 0 });
  const narrowEntry = { slotIndex: 0, color: "#2563eb", label: "narrow", displayUnit: "", result: narrowProf };

  for (const orientation of ["r-x", "r-y"]) {
    let autoBounds = null;
    const cAuto = makeRecordingCanvas();
    paintRadialCanvas(cAuto, {
      entries: [narrowEntry], orientation, scale: "linear", width: 540, height: 320,
      onAutoBounds: b => { autoBounds = b; },
    });
    assert.ok(autoBounds.xMax > autoBounds.xMin && autoBounds.yMax > autoBounds.yMin);

    const cManual = makeRecordingCanvas();
    paintRadialCanvas(cManual, {
      entries: [narrowEntry], orientation, scale: "linear", width: 540, height: 320,
      autoX: false, xMin: autoBounds.xMin, xMax: autoBounds.xMax,
      autoY: false, yMin: autoBounds.yMin, yMax: autoBounds.yMax,
    });
    assert.ok(!cManual.texts.some(t => /Manual .* axis bounds/i.test(t.text)), `${orientation} narrow manual bounds must render plot`);
    const vTickLabels = cManual.texts.map(t => t.text).filter(s => /^1(?:\.000[0-9]+)?$/.test(s));
    assert.ok(new Set(vTickLabels).size >= 3, `${orientation} narrow ticks should be distinct, got ${JSON.stringify(vTickLabels)}`);
  }
});

test("b05120e + 5295d20 audit finding 4: collapsed (y=298) and parked expanded (y=650) analyzer panels preserve exact top on save and restore", async () => {
  const win = new Window({ width: 1200, height: 800 });
  try {
    const doc = win.document;
    const attachDynamicHeight = (panel, body) => {
      Object.defineProperty(panel, "offsetWidth", { configurable: true, get: () => 540 });
      Object.defineProperty(panel, "offsetHeight", { configurable: true, get: () => (body.hidden ? 36 : 400) });
    };

    for (const kind of ["spectrum", "radial"]) {
      const make = () => {
        const overlay = kind === "spectrum"
          ? createSpectrumOverlay({ document: doc })
          : createRadialOverlay({ document: doc });
        const panels = doc.querySelectorAll(kind === "spectrum" ? ".spectrum-panel" : ".radial-panel");
        const panel = panels[panels.length - 1];
        const header = panel.querySelector(kind === "spectrum" ? ".spectrum-panel-header" : ".radial-panel-header");
        const body = panel.querySelector(kind === "spectrum" ? ".spectrum-panel-body" : ".radial-panel-body");
        const collapseBtn = [...panel.querySelectorAll("button")].find(btn => btn.title === "Collapse / expand");
        attachDynamicHeight(panel, body);
        return { overlay, panel, header, collapseBtn };
      };

      // 1) Open 400 px panel placed at custom y = 298 px on 1200x800
      const first = make();
      first.overlay.setVisible(true);
      first.panel.getBoundingClientRect = () => ({ left: 330, top: 100, width: 540, height: 400 });
      first.header.dispatchEvent(new win.PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 350, clientY: 110, bubbles: true }));
      first.header.dispatchEvent(new win.PointerEvent("pointermove", { button: 0, pointerId: 1, clientX: 350, clientY: 308, bubbles: true }));
      first.header.dispatchEvent(new win.PointerEvent("pointerup", { button: 0, pointerId: 1, clientX: 350, clientY: 308, bubbles: true }));
      assert.equal(parseInt(first.panel.style.top, 10), 298);

      // Collapse while header stays visually at 298 px, then save & restore on same viewport
      first.collapseBtn.click();
      const savedCollapsed = first.overlay.getLayout();
      assert.equal(savedCollapsed.panelCollapsed, true);

      const second = make();
      second.overlay.setLayout(savedCollapsed);
      second.overlay.setVisible(true);
      assert.equal(parseInt(second.panel.style.top, 10), 298, `${kind} collapsed restore must keep header at y=298 px`);

      // Expand the restored panel, save & restore open on same viewport -> header stays at 298 px
      second.collapseBtn.click();
      const savedExpanded = second.overlay.getLayout();
      assert.equal(savedExpanded.panelCollapsed, false);

      const third = make();
      third.overlay.setLayout(savedExpanded);
      third.overlay.setVisible(true);
      assert.equal(parseInt(third.panel.style.top, 10), 298, `${kind} re-expanded restore must keep header at y=298 px`);

      // 2) 5295d20 finding 4: expanded 400 px panel parked at top = 650 px restores to 650 px (not 396 px)
      third.panel.getBoundingClientRect = () => ({ left: 330, top: 298, width: 540, height: 400 });
      third.header.dispatchEvent(new win.PointerEvent("pointerdown", { button: 0, pointerId: 2, clientX: 350, clientY: 308, bubbles: true }));
      third.header.dispatchEvent(new win.PointerEvent("pointermove", { button: 0, pointerId: 2, clientX: 350, clientY: 660, bubbles: true }));
      third.header.dispatchEvent(new win.PointerEvent("pointerup", { button: 0, pointerId: 2, clientX: 350, clientY: 660, bubbles: true }));
      assert.equal(parseInt(third.panel.style.top, 10), 650);
      const savedParked = third.overlay.getLayout();

      const fourth = make();
      fourth.overlay.setLayout(savedParked);
      fourth.overlay.setVisible(true);
      assert.equal(parseInt(fourth.panel.style.top, 10), 650, `${kind} expanded panel parked at y=650 px must restore to 650 px`);

      first.overlay.dispose();
      second.overlay.dispose();
      third.overlay.dispose();
      fourth.overlay.dispose();
    }
  } finally {
    await win.close();
  }
});

test("5295d20 audit finding 3: log-magnitude non-decade ticks on narrow manual bounds [1, 1.0002] stay distinct", () => {
  const { metadata, coords } = buildGrid("uniform-closed", 3, 5, 8, 0.35, 1.0);
  const { nr, ntheta, nphi } = metadata;
  const field = new Float32Array(nr * ntheta * nphi);
  const vals = [1.0, 1.0001, 1.0002];
  for (let ir = 0; ir < nr; ir++) field.fill(vals[ir], ir * ntheta * nphi, (ir + 1) * ntheta * nphi);
  const prof = computeRadialProfile({ field, metadata, coords, mode: "point", thetaDeg: 90, phiDeg: 0 });
  const entry = { slotIndex: 0, color: "#2563eb", label: "narrowLog", displayUnit: "", result: prof };

  for (const orientation of ["r-x", "r-y"]) {
    const c = makeRecordingCanvas();
    paintRadialCanvas(c, {
      entries: [entry], orientation, scale: "log-abs", width: 540, height: 320,
      autoX: orientation === "r-x",
      xMin: orientation === "r-y" ? 1 : 0.35,
      xMax: orientation === "r-y" ? 1.0002 : 1,
      autoY: orientation === "r-y",
      yMin: orientation === "r-x" ? 1 : 0.35,
      yMax: orientation === "r-x" ? 1.0002 : 1,
    });
    const valueLabels = c.texts
      .filter(t => (orientation === "r-x" ? t.x < 64 && t.y >= 20 && t.y <= 285 : t.y > 280 && t.y < 305))
      .map(t => t.text);
    assert.ok(valueLabels.length >= 3, `${orientation} expected >=3 log value ticks, got ${JSON.stringify(valueLabels)}`);
    assert.equal(new Set(valueLabels).size, valueLabels.length,
      `${orientation} non-decade log ticks must all be distinct, got ${JSON.stringify(valueLabels)}`);
    assert.ok(!valueLabels.some(l => l === "10⁰"), `sub-decade log ticks should use consistent decimal precision, got ${JSON.stringify(valueLabels)}`);
  }

  // Control: multi-decade [1e-3, 1e1] keeps power-of-10 tick formatting
  const cWide = makeRecordingCanvas();
  paintRadialCanvas(cWide, {
    entries: [entry], orientation: "r-x", scale: "log-abs", width: 540, height: 320,
    autoX: true, autoY: false, yMin: 1e-3, yMax: 1e1,
  });
  const wideYLabels = cWide.texts.filter(t => t.x < 64 && t.y >= 20 && t.y <= 285).map(t => t.text);
  assert.ok(wideYLabels.includes("10⁰") && wideYLabels.includes("10−³"),
    `multi-decade log axis should keep power ticks, got ${JSON.stringify(wideYLabels)}`);
});

test("Spectrum, Radial, and Mollweide overlays can shrink down to 10% of viewport width and render cleanly", async () => {
  const { metadata, coords } = buildGrid("uniform-closed", 4, 8, 16, 0.35, 1.0);
  const { nr, ntheta, nphi } = metadata;
  const field = new Float32Array(nr * ntheta * nphi);
  for (let ir = 0; ir < nr; ir++) {
    for (let it = 0; it < ntheta; it++) {
      const v = (0.4 + 0.2 * ir) * Math.cos(coords.theta[it]);
      for (let ip = 0; ip < nphi; ip++) field[(ir * ntheta + it) * nphi + ip] = v;
    }
  }
  const prof = computeRadialProfile({ field, metadata, coords, mode: "point", thetaDeg: 45, phiDeg: 0 });
  const radEntry = { slotIndex: 0, color: "#2563eb", label: "Br", displayUnit: "", result: prof };
  const volSpec = computeVolumeSpectrum({ field, metadata, coords });

  // Compact canvas paint tests at 10% of 1200px (~112px canvas width)
  const cRad = makeRecordingCanvas();
  paintRadialCanvas(cRad, { entries: [radEntry], orientation: "r-x", scale: "linear", width: 112, height: 96 });
  assert.ok(cRad.ops.length > 10, "compact radial canvas should render curves and frame");

  const cSpec1d = makeRecordingCanvas();
  paintSpectrumCanvas(cSpec1d, {
    primary: volSpec, label1: "Br", scopeLabel1: "vol", plotMode: "degree",
    normalization: "power", scale: "log-log", width: 112, height: 96,
  });
  assert.ok(cSpec1d.ops.length > 10, "compact 1-D spectrum canvas should render cleanly");

  const cSpecDepth = makeRecordingCanvas();
  paintSpectrumCanvas(cSpecDepth, {
    primary: volSpec, label1: "Br", scopeLabel1: "vol", plotMode: "depth-degree",
    normalization: "power", scale: "log-y", width: 112, height: 96,
  });
  assert.ok(cSpecDepth.ops.length > 10, "compact depth heatmap spectrum canvas should render cleanly");

  // Interactive DOM resize down to 10% of 1200x800 viewport = 120px width, 80px height
  const win = new Window({ width: 1200, height: 800 });
  try {
    const doc = win.document;
    for (const kind of ["spectrum", "radial"]) {
      const overlay = kind === "spectrum"
        ? createSpectrumOverlay({ document: doc })
        : createRadialOverlay({ document: doc });
      const panel = doc.querySelector(kind === "spectrum" ? ".spectrum-panel" : ".radial-panel");
      const resizeHandle = panel.querySelector(kind === "spectrum" ? ".spectrum-panel-resize" : ".radial-panel-resize");
      overlay.setVisible(true);
      panel.getBoundingClientRect = () => ({ left: 100, top: 100, width: 540, height: 400 });
      resizeHandle.dispatchEvent(new win.PointerEvent("pointerdown", { button: 0, pointerId: 5, clientX: 640, clientY: 500, bubbles: true }));
      resizeHandle.dispatchEvent(new win.PointerEvent("pointermove", { button: 0, pointerId: 5, clientX: 100, clientY: 100, bubbles: true }));
      resizeHandle.dispatchEvent(new win.PointerEvent("pointerup", { button: 0, pointerId: 5, clientX: 100, clientY: 100, bubbles: true }));
      assert.equal(panel.style.width, "120px", `${kind} should shrink down to 10% of 1200px viewport`);
      assert.equal(overlay.getLayout().panelWidth, 120);
      assert.equal(overlay.getLayout().panelPlotHeight, 80);
      assert.equal(panel.classList.contains("is-compact"), true);
      assert.equal(panel.classList.contains("is-tiny"), true);
      overlay.dispose();
    }
  } finally {
    await win.close();
  }

  // Mollweide floater resize down to 10% of viewport width (minimum: 0.1)
  const shrunk = floaterGesture({
    left: 100, top: 80, width: 432, height: 216,
    viewportWidth: 1200, viewportHeight: 800, size: 0.36, minimum: 0.1, maximum: 0.9,
  }, -900, -900, true);
  assert.equal(shrunk.size, 0.1);
  const mollLayout = overlayLayout(1200, 800, 1200 * shrunk.size, 1200 * shrunk.size * 0.5, "custom", shrunk.x, shrunk.y);
  assert.equal(mollLayout.width, 120);
});

test("f022ef0 audit finding 1: pre-f022ef0 saved panel layouts restore at exact pixel top without shifting", async () => {
  const win = new Window({ width: 1200, height: 800 });
  try {
    const doc = win.document;
    const attachDynamicHeight = (panel, body) => {
      Object.defineProperty(panel, "offsetWidth", { configurable: true, get: () => parseFloat(panel.style.width) || 540 });
      Object.defineProperty(panel, "offsetHeight", { configurable: true, get: () => (body.hidden ? 36 : 400) });
      panel.getBoundingClientRect = () => ({
        left: parseFloat(panel.style.left) || 330,
        top: parseFloat(panel.style.top) || 100,
        width: panel.offsetWidth,
        height: panel.offsetHeight,
      });
    };

    // Exact pre-f022ef0 saved coordinates on 1200x800 for a 400 px expanded panel at top = 300 px
    const legacyExpandedY = Math.round(((300 - 4) / (800 - 400 - 8)) * 1e6) / 1e6;
    const legacyExpandedLayout = {
      panelCustomPos: true,
      panelX: 0.5,
      panelY: legacyExpandedY,
      panelWidth: 540,
      panelPlotHeight: 320,
      panelCollapsed: false,
    };
    // Exact pre-f022ef0 saved coordinates on 1200x800 for a 36 px collapsed panel at top = 298 px
    const legacyCollapsedY = Math.round(((298 - 4) / (800 - 40 - 8)) * 1e6) / 1e6;
    const legacyCollapsedLayout = {
      panelCustomPos: true,
      panelX: 0.5,
      panelY: legacyCollapsedY,
      panelWidth: 540,
      panelPlotHeight: 320,
      panelCollapsed: true,
    };

    for (const kind of ["spectrum", "radial"]) {
      const make = () => {
        const overlay = kind === "spectrum"
          ? createSpectrumOverlay({ document: doc })
          : createRadialOverlay({ document: doc });
        const panel = doc.querySelector(kind === "spectrum" ? ".spectrum-panel:last-of-type" : ".radial-panel:last-of-type");
        const body = panel.querySelector(kind === "spectrum" ? ".spectrum-panel-body" : ".radial-panel-body");
        const collapseBtn = [...panel.querySelectorAll("button")].find(btn => btn.title === "Collapse / expand");
        attachDynamicHeight(panel, body);
        return { overlay, panel, collapseBtn };
      };

      // 1) Pre-f022ef0 expanded layout restores at 300 px (not 575 px)
      const first = make();
      first.overlay.setLayout(legacyExpandedLayout);
      first.overlay.setVisible(true);
      assert.equal(parseInt(first.panel.style.top, 10), 300, `${kind} pre-f022ef0 expanded layout must restore at y=300 px`);
      assert.equal(first.overlay.getLayout().panelLayoutVersion, 1);

      // Re-saving untouched restored legacy layout preserves v1 and still restores at 300 px
      const resavedLegacy = first.overlay.getLayout();
      const second = make();
      second.overlay.setLayout(resavedLegacy);
      second.overlay.setVisible(true);
      assert.equal(parseInt(second.panel.style.top, 10), 300, `${kind} re-saved legacy layout must stay at y=300 px`);

      // Collapsing upgrades to v2 while keeping header anchored at 300 px across save/restore
      second.collapseBtn.click();
      const upgraded = second.overlay.getLayout();
      assert.equal(upgraded.panelLayoutVersion, 2);
      const third = make();
      third.overlay.setLayout(upgraded);
      third.overlay.setVisible(true);
      assert.equal(parseInt(third.panel.style.top, 10), 300, `${kind} v2 upgraded collapsed layout must keep header at y=300 px`);

      // 2) Pre-f022ef0 collapsed layout restores at 298 px
      const fourth = make();
      fourth.overlay.setLayout(legacyCollapsedLayout);
      fourth.overlay.setVisible(true);
      assert.equal(parseInt(fourth.panel.style.top, 10), 298, `${kind} pre-f022ef0 collapsed layout must restore at y=298 px`);

      // 3) New v2 layout parked at 650 px continues to restore at 650 px
      const v2Parked = {
        panelLayoutVersion: 2,
        panelCustomPos: true,
        panelX: 0.5,
        panelY: Math.round(((650 - 4) / (800 - 44)) * 1e6) / 1e6,
        panelWidth: 540,
        panelPlotHeight: 320,
        panelCollapsed: false,
      };
      const fifth = make();
      fifth.overlay.setLayout(v2Parked);
      fifth.overlay.setVisible(true);
      assert.equal(parseInt(fifth.panel.style.top, 10), 650, `${kind} v2 parked layout must restore at y=650 px`);

      first.overlay.dispose();
      second.overlay.dispose();
      third.overlay.dispose();
      fourth.overlay.dispose();
      fifth.overlay.dispose();
    }
  } finally {
    await win.close();
  }
});

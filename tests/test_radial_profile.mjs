import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeRadialProfile,
  computeVectorRadialProfile,
  formatProfileDescriptor,
  radialProfilesToCsv,
} from "../src/radial-profile.js";
import {
  checkRadialComparability,
  createRadialState,
  formatRadialBadge,
  formatRadialSummary,
  paintRadialCanvas,
  radialValueAxisLabel,
} from "../src/radial-overlay.js";
import { computeVectorVolumeSpectrum, gaussLegendreNodesWeights } from "../src/spherical-spectrum.js";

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

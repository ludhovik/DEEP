import assert from "node:assert/strict";
import test from "node:test";
import { computeLongitudeAverage, longitudeWeights, LongitudeAverageCache,
  longitudeDisplayField, volumeDisplayValue } from "../src/longitude-average.js";
import { sampleRadialSurface } from "../src/mollweide.js";
import { buildSphericalIsosurface } from "../src/isosurface-geometry.js";

test("uniform longitude reduction isolates m=0 for every radius and latitude", () => {
  const metadata = { nr: 3, ntheta: 4, nphi: 16 };
  const phi = Array.from({ length: 16 }, (_, i) => .17 + 2 * Math.PI * i / 16);
  const field = Float32Array.from({ length: 192 }, (_, i) =>
    2 + Math.floor(i / 16) / 4 + 3 * Math.cos(2 * phi[i % 16]) - Math.sin(phi[i % 16]));
  const original = field.slice();
  const mean = computeLongitudeAverage({ field, metadata, phi });
  assert.equal(mean.length, 12);
  field.viewerDomain = { r_min: .5, magnetic: true };
  const average = longitudeDisplayField(field, mean, "mean", 16);
  const fluctuation = longitudeDisplayField(field, mean, "fluctuation", 16);
  assert.equal(longitudeDisplayField(field, null, "slice", 16), field);
  assert.equal(average.viewerDomain, field.viewerDomain);
  for (let row = 0; row < 12; row++) {
    assert.ok(Math.abs(mean[row] - (2 + row / 4)) < 2e-7);
    let residual = 0;
    for (let ip = 0; ip < 16; ip++) {
      const index = row * 16 + ip;
      assert.equal(volumeDisplayValue(average, index), mean[row]);
      assert.equal(volumeDisplayValue(average, index) + volumeDisplayValue(fluctuation, index), field[index]);
      residual += volumeDisplayValue(fluctuation, index);
    }
    assert.ok(Math.abs(residual) < 1e-12);
  }
  assert.deepEqual(field.slice(), original);
});

test("nonuniform periodic quadrature includes the closing longitude interval", () => {
  const phi = [0, Math.PI / 4, Math.PI, 3 * Math.PI / 2];
  assert.deepEqual(Array.from(longitudeWeights(phi, 4)), [3 / 16, 1 / 4, 5 / 16, 1 / 4]);
  const mean = computeLongitudeAverage({ field: new Float32Array([0, 4, 8, 12]),
    metadata: { nr: 1, ntheta: 1, nphi: 4 }, phi });
  assert.equal(mean[0], 6.5);
  assert.deepEqual(longitudeWeights(phi.map(x => x - 4), 4), longitudeWeights(phi, 4));
});

test("compensated float64 reduction preserves a small mean across cancelling f32 values", () => {
  const mean = computeLongitudeAverage({ field: new Float32Array([2 ** 80, 1, -(2 ** 80), 1]),
    metadata: { nr: 1, ntheta: 1, nphi: 4 } });
  assert.equal(mean[0], .5);
});

test("invalid dimensions, coordinates and nonfinite samples fail explicitly", () => {
  const payload = { field: new Float32Array([1, 2, 3, 4]), metadata: { nr: 1, ntheta: 1, nphi: 4 } };
  for (const phi of [[0, 1, 2], [0, 1, 1, 2], [0, 1, 2, 2 * Math.PI], [0, 1, NaN, 3]]) {
    assert.throws(() => computeLongitudeAverage({ ...payload, phi }));
  }
  assert.throws(() => computeLongitudeAverage({ ...payload, field: new Float32Array(3) }), /dimensions/);
  assert.throws(() => computeLongitudeAverage({ ...payload, field: new Float32Array([1, 2, NaN, 4]) }), /non-finite/);
});

test("mean cache shares pending work, distinguishes frames and retries cancelled computations", async () => {
  const cache = new LongitudeAverageCache(), field = new Float32Array(8);
  const metadata = { nr: 1, ntheta: 2, nphi: 4 }, phi = [0, 1, 2, 3];
  let calls = 0;
  const compute = async () => { calls++; return new Float64Array([calls, calls]); };
  const a = cache.get(field, metadata, phi, compute), b = cache.get(field, metadata, phi, compute);
  assert.equal(a, b);
  assert.equal(await a, await b);
  assert.equal(calls, 1);
  await cache.get(field.slice(), metadata, phi, compute);
  assert.equal(calls, 2, "a new frame has a separate reduction");
  await cache.get(field, metadata, phi.slice(), compute);
  assert.equal(calls, 3, "a changed coordinate object invalidates the reduction");
  cache.clear();
  await assert.rejects(cache.get(field, metadata, phi, () => { throw new DOMException("Cancelled", "AbortError"); }), { name: "AbortError" });
  await cache.get(field, metadata, phi, compute);
  assert.equal(calls, 4);
});

test("Mollweide radial sampling and spherical isosurfaces consume virtual longitudeDisplayField views directly", () => {
  const metadata = { nr: 4, ntheta: 4, nphi: 8 };
  const coords = {
    r: [0.35, 0.55, 0.78, 1.0],
    theta: [0.3, 1.1, 2.0, 2.8],
    phi: Array.from({ length: 8 }, (_, i) => (2 * Math.PI * i) / 8),
  };
  const raw = new Float32Array(metadata.nr * metadata.ntheta * metadata.nphi);
  for (let ir = 0; ir < metadata.nr; ir++) {
    for (let it = 0; it < metadata.ntheta; it++) {
      for (let ip = 0; ip < metadata.nphi; ip++) {
        raw[(ir * metadata.ntheta + it) * metadata.nphi + ip] = (ir - 1.5) + 2 * Math.cos(coords.phi[ip]);
      }
    }
  }
  const mean = computeLongitudeAverage({ field: raw, metadata, phi: coords.phi });
  const avgField = longitudeDisplayField(raw, mean, "mean", metadata.nphi);
  const fluctField = longitudeDisplayField(raw, mean, "fluctuation", metadata.nphi);

  // Mollweide sampling at r = 0.78 (ir = 2) -> mean is 0.5, fluctuation is 2*cos(phi)
  const avgMap = sampleRadialSurface(avgField, coords, 0.78, 0.35, 1.0);
  const fluctMap = sampleRadialSurface(fluctField, coords, 0.78, 0.35, 1.0);
  assert.equal(avgMap.surface.length, metadata.ntheta * metadata.nphi);
  for (let i = 0; i < avgMap.surface.length; i++) {
    assert.ok(Math.abs(avgMap.surface[i] - 0.5) < 1e-6);
    assert.ok(Math.abs(fluctMap.surface[i] - 2 * Math.cos(coords.phi[i % metadata.nphi])) < 1e-5);
  }

  // Isosurface marching on virtual mean and fluctuation volumes matches materialised Float32Arrays
  const meanWorkerPayload = structuredClone({ mean: avgField.mean, mode: avgField.mode, nphi: avgField.nphi });
  const fluctWorkerPayload = structuredClone({ source: fluctField.source, mean: fluctField.mean, mode: fluctField.mode, nphi: fluctField.nphi });
  const isoMean = buildSphericalIsosurface({ field: meanWorkerPayload, metadata, coords, isoValue: 0.0, requestedResolution: 8 });
  const isoFluct = buildSphericalIsosurface({ field: fluctWorkerPayload, metadata, coords, isoValue: 1.0, requestedResolution: 8 });
  const materialisedFluct = Float32Array.from({ length: raw.length }, (_, i) => volumeDisplayValue(fluctField, i));
  const isoFluctRef = buildSphericalIsosurface({ field: materialisedFluct, metadata, coords, isoValue: 1.0, requestedResolution: 8 });
  assert.ok((isoMean.index?.count || 0) > 0, "mean virtual field produces an isosurface");
  assert.ok((isoFluct.index?.count || 0) > 0, "fluctuation virtual field produces an isosurface");
  assert.equal(isoFluct.index.count, isoFluctRef.index.count, "virtual fluctuation isosurface matches materialised array");
});

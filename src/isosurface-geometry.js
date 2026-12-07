import * as THREE from "three";
import { volumeDisplayValue } from "./longitude-average.js";
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function normalizePhi(phi) {
  const twoPi = 2.0 * Math.PI;
  return ((phi % twoPi) + twoPi) % twoPi;
}

function planeValueAtPoint(point, phi0) {
  const x = point[0];
  const y = point[1];
  return -Math.sin(phi0) * x + Math.cos(phi0) * y;
}

function shouldKeepPointForIsoClip(point, clipOptions = null) {
  if (!clipOptions?.enabled) return true;

  if (clipOptions.mode === "between-meridians-behind" && clipOptions.hasTwoPlanes) {
    const a = normalizePhi(clipOptions.phiA);
    const b = normalizePhi(clipOptions.phiB);
    const spanAB = (b - a + 2.0 * Math.PI) % (2.0 * Math.PI);
    const useAB = spanAB <= Math.PI;
    const valA = planeValueAtPoint(point, a);
    const valB = planeValueAtPoint(point, b);
    const offA = Number(clipOptions.offsetA || 0.0);
    const offB = Number(clipOptions.offsetB || 0.0);
    const inFrontOpening = useAB
      ? (valA >= offA && valB <= offB)
      : (valB >= offB && valA <= offA);
    return clipOptions.side === "negative" ? inFrontOpening : !inFrontOpening;
  }

  const val = planeValueAtPoint(point, clipOptions.phi0);
  const off = Number(clipOptions.offset || 0.0);
  return clipOptions.side === "negative" ? val < off : val > off;
}

function sphericalPositionArray(r, theta, phi) {
  const st = Math.sin(theta);
  return [
    r * st * Math.cos(phi),
    r * st * Math.sin(phi),
    r * Math.cos(theta),
  ];
}

function makeSampleIndices(n, maxCount, includeLast = true) {
  const count = Math.max(2, Math.min(n, Math.round(maxCount)));
  const out = [];
  if (includeLast) {
    for (let k = 0; k < count; k++) {
      out.push(Math.round((k * (n - 1)) / Math.max(1, count - 1)));
    }
  } else {
    for (let k = 0; k < count; k++) {
      out.push(Math.floor((k * n) / count) % n);
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function interpolateIsoPoint(a, b, isoValue) {
  let lo = a, hi = b;
  if (
    a.v > b.v
    || (a.v === b.v && (
      a.p[0] > b.p[0]
      || (a.p[0] === b.p[0] && (a.p[1] > b.p[1] || (a.p[1] === b.p[1] && a.p[2] > b.p[2])))
    ))
  ) {
    lo = b;
    hi = a;
  }
  const denom = hi.v - lo.v;
  const q = Math.abs(denom) > 1.0e-30 ? clamp((isoValue - lo.v) / denom, 0.0, 1.0) : 0.5;
  return [
    lo.p[0] + q * (hi.p[0] - lo.p[0]),
    lo.p[1] + q * (hi.p[1] - lo.p[1]),
    lo.p[2] + q * (hi.p[2] - lo.p[2]),
  ];
}

function pushTri(meshBuilder, p0, p1, p2, outwardRef, clipOptions = null) {
  const centroid = [
    (p0[0] + p1[0] + p2[0]) / 3.0,
    (p0[1] + p1[1] + p2[1]) / 3.0,
    (p0[2] + p1[2] + p2[2]) / 3.0,
  ];
  if (!shouldKeepPointForIsoClip(centroid, clipOptions)) return;
  const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  if (nx * nx + ny * ny + nz * nz <= meshBuilder.minAreaSq) return;
  const i0 = meshBuilder.addVertex(p0);
  const i1 = meshBuilder.addVertex(p1);
  const i2 = meshBuilder.addVertex(p2);
  if (i0 === i1 || i1 === i2 || i2 === i0) return;
  const flip = (nx * outwardRef[0] + ny * outwardRef[1] + nz * outwardRef[2]) < 0.0;
  if (flip) {
    meshBuilder.indices.push(i0, i2, i1);
  } else {
    meshBuilder.indices.push(i0, i1, i2);
  }
}

function polygoniseTetra(meshBuilder, tet, isoValue, clipOptions = null) {
  for (let i = 0; i < 4; i++) {
    if (!Number.isFinite(tet[i].v)) return;
  }
  const insideIdx = [];
  const outsideIdx = [];
  for (let i = 0; i < 4; i++) {
    if (tet[i].v >= isoValue) insideIdx.push(i);
    else outsideIdx.push(i);
  }

  if (insideIdx.length === 0 || insideIdx.length === 4) return;

  const inn = tet[insideIdx[0]].p;
  const out = tet[outsideIdx[0]].p;
  const outwardRef = [out[0] - inn[0], out[1] - inn[1], out[2] - inn[2]];

  if (insideIdx.length === 1 || insideIdx.length === 3) {
    const singleInside = insideIdx.length === 1;
    const a = singleInside ? insideIdx[0] : outsideIdx[0];
    const others = singleInside ? outsideIdx : insideIdx;

    const p0 = interpolateIsoPoint(tet[a], tet[others[0]], isoValue);
    const p1 = interpolateIsoPoint(tet[a], tet[others[1]], isoValue);
    const p2 = interpolateIsoPoint(tet[a], tet[others[2]], isoValue);

    pushTri(meshBuilder, p0, p1, p2, outwardRef, clipOptions);
    return;
  }

  // Two inside, two outside: quadrilateral split into two triangles.
  const a = insideIdx[0];
  const b = insideIdx[1];
  const c = outsideIdx[0];
  const d = outsideIdx[1];

  const pAC = interpolateIsoPoint(tet[a], tet[c], isoValue);
  const pAD = interpolateIsoPoint(tet[a], tet[d], isoValue);
  const pBC = interpolateIsoPoint(tet[b], tet[c], isoValue);
  const pBD = interpolateIsoPoint(tet[b], tet[d], isoValue);

  pushTri(meshBuilder, pAC, pBC, pAD, outwardRef, clipOptions);
  pushTri(meshBuilder, pAD, pBC, pBD, outwardRef, clipOptions);
}

export function buildSphericalIsosurface({ field, metadata, coords, isoValue, requestedResolution, clipOptions = null, domain = null }, report = () => {}) {
  const idx = (ir, it, ip) => (ir * metadata.ntheta + it) * metadata.nphi + ip;
  const radiusAtIndex = i => coords.r[i];
  const thetaAtIndex = i => coords.theta[i];
  const phiAtIndex = i => coords.phi[i];
  const nr = metadata.nr;
  const nt = metadata.ntheta;
  const np = metadata.nphi;

  const res = Math.max(8, Math.min(96, Math.round(Number(requestedResolution))));
  const start = domain?.start ?? 0;
  const end = domain?.end ?? (nr - 1);
  if (domain?.empty || end <= start) return new THREE.BufferGeometry();
  const rIdx = makeSampleIndices(end - start + 1, res, true).map(i => i + start);
  const tIdx = makeSampleIndices(nt, res, true);
  const pIdx = makeSampleIndices(np, 2 * res, false);

  const needNorthCap = nt >= 1 && thetaAtIndex(0) > 1.0e-6;
  const needSouthCap = nt >= 1 && thetaAtIndex(nt - 1) < Math.PI - 1.0e-6;
  const northPoleVals = needNorthCap ? new Float64Array(nr).fill(NaN) : null;
  const southPoleVals = needSouthCap ? new Float64Array(nr).fill(NaN) : null;
  if (needNorthCap || needSouthCap) {
    for (const ir of rIdx) {
      if (needNorthCap) {
        let sum = 0.0, count = 0;
        for (let ip = 0; ip < np; ip++) {
          const v = volumeDisplayValue(field, idx(ir, 0, ip));
          if (Number.isFinite(v)) { sum += v; count++; }
        }
        if (count > 0) northPoleVals[ir] = sum / count;
      }
      if (needSouthCap) {
        let sum = 0.0, count = 0;
        for (let ip = 0; ip < np; ip++) {
          const v = volumeDisplayValue(field, idx(ir, nt - 1, ip));
          if (Number.isFinite(v)) { sum += v; count++; }
        }
        if (count > 0) southPoleVals[ir] = sum / count;
      }
    }
    if (needNorthCap) tIdx.unshift(-1);
    if (needSouthCap) tIdx.push(nt);
  }

  const maxR = Math.max(1.0e-6, Math.abs(radiusAtIndex(start)), Math.abs(radiusAtIndex(end)));
  const invTol = 1.0e5 / maxR;
  const positions = [];
  const indices = [];
  const vertexMap = new Map();
  const meshBuilder = {
    indices,
    minAreaSq: 1.0e-24 * maxR * maxR * maxR * maxR,
    addVertex(p) {
      const key = `${Math.round(p[0] * invTol)},${Math.round(p[1] * invTol)},${Math.round(p[2] * invTol)}`;
      const existing = vertexMap.get(key);
      if (existing !== undefined) return existing;
      const id = positions.length / 3;
      vertexMap.set(key, id);
      positions.push(p[0], p[1], p[2]);
      return id;
    },
  };

  const tetrahedra = [
    [0, 5, 1, 6],
    [0, 1, 2, 6],
    [0, 2, 3, 6],
    [0, 3, 7, 6],
    [0, 7, 4, 6],
    [0, 4, 5, 6],
  ];

  function vertex(ir, it, ip) {
    const r = radiusAtIndex(ir);
    if (it < 0) return { p: [0.0, 0.0, r], v: northPoleVals[ir] };
    if (it >= nt) return { p: [0.0, 0.0, -r], v: southPoleVals[ir] };
    const theta = thetaAtIndex(it);
    const phi = phiAtIndex(ip);
    const v = volumeDisplayValue(field, idx(ir, it, ip));
    return { p: sphericalPositionArray(r, theta, phi), v };
  }

  for (let ar = 0; ar < rIdx.length - 1; ar++) {
    report({ label: "Building isosurface", fraction: ar / (rIdx.length - 1) });
    const ir0 = rIdx[ar];
    const ir1 = rIdx[ar + 1];

    for (let at = 0; at < tIdx.length - 1; at++) {
      const it0 = tIdx[at];
      const it1 = tIdx[at + 1];

      for (let ap = 0; ap < pIdx.length; ap++) {
        const ip0 = pIdx[ap];
        const ip1 = pIdx[(ap + 1) % pIdx.length];

        const cube = [
          vertex(ir0, it0, ip0),
          vertex(ir1, it0, ip0),
          vertex(ir1, it1, ip0),
          vertex(ir0, it1, ip0),
          vertex(ir0, it0, ip1),
          vertex(ir1, it0, ip1),
          vertex(ir1, it1, ip1),
          vertex(ir0, it1, ip1),
        ];

        for (const tet of tetrahedra) {
          polygoniseTetra(
            meshBuilder,
            [cube[tet[0]], cube[tet[1]], cube[tet[2]], cube[tet[3]]],
            Number(isoValue),
            clipOptions
          );
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  if (indices.length > 0) {
    const vertexCount = positions.length / 3;
    geometry.setIndex(
      vertexCount > 65535
        ? new THREE.Uint32BufferAttribute(indices, 1)
        : new THREE.Uint16BufferAttribute(indices, 1)
    );
  }
  geometry.computeVertexNormals();

  geometry.computeBoundingSphere();
  report({ label: "Isosurface ready", fraction: 1 });
  return geometry;
}

import * as THREE from "three";
import { overlayLayout } from "./overlay-floater.js";
import { volumeDisplayValue } from "./longitude-average.js";

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const TAU = 2 * Math.PI;

// Normalized ellipse: x in [-2,2], y in [-1,1]. North is up;
// longitude increases to the right of the selected central meridian.
export function inverseMollweide(x, y, centre = 0) {
  if (x * x / 4 + y * y > 1 + 1e-12) return null;
  const alpha = Math.asin(clamp(y, -1, 1));
  const latitude = Math.asin(clamp((2 * alpha + Math.sin(2 * alpha)) / Math.PI, -1, 1));
  const longitude = Math.abs(y) >= 1 ? 0 : Math.PI * x / (2 * Math.cos(alpha));
  return { theta: Math.PI / 2 - latitude, phi: ((longitude + centre) % TAU + TAU) % TAU };
}

export function bracket(axis, value) {
  if (axis.length === 1 || value <= axis[0]) return [0, 0, 0];
  const last = axis.length - 1;
  if (value >= axis[last]) return [last, last, 0];
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] <= value) lo = mid; else hi = mid;
  }
  return [lo, hi, (value - axis[lo]) / (axis[hi] - axis[lo])];
}

function ringMean(values, rowIndex, nphi) {
  const base = rowIndex * nphi;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < nphi; i++) {
    const v = values[base + i];
    if (Number.isFinite(v)) { sum += v; count++; }
  }
  return count > 0 ? sum / count : NaN;
}

export function sampleAngularSurface(values, theta, phi, t, p, poleMeans = null) {
  p = ((p - phi[0]) % TAU + TAU) % TAU + phi[0];
  let [p0, p1, wp] = bracket(phi, p);
  if (p >= phi[phi.length - 1]) {
    p0 = phi.length - 1; p1 = 0;
    wp = (p - phi[p0]) / (phi[0] + TAU - phi[p0]);
  }
  const row = i => values[i * phi.length + p0] * (1 - wp) + values[i * phi.length + p1] * wp;
  const last = theta.length - 1;
  if (t < theta[0] && theta[0] > 1e-6) {
    const pole = poleMeans ? poleMeans.north : ringMean(values, 0, phi.length);
    const w = clamp(t / theta[0], 0, 1);
    return pole * (1 - w) + row(0) * w;
  }
  if (t > theta[last] && theta[last] < Math.PI - 1e-6) {
    const pole = poleMeans ? poleMeans.south : ringMean(values, last, phi.length);
    const w = clamp((Math.PI - t) / (Math.PI - theta[last]), 0, 1);
    return pole * (1 - w) + row(last) * w;
  }
  const [t0, t1, wt] = bracket(theta, t);
  return row(t0) * (1 - wt) + row(t1) * wt;
}

export function sampleRadialSurface(values, coordinates, radius, minimum, maximum) {
  const { r, theta, phi } = coordinates;
  const valid = Array.from(r).map((value, i) => ({ value, i }))
    .filter(({ value }) => value >= minimum - 1e-10 * Math.max(1, maximum)
      && value <= maximum + 1e-10 * Math.max(1, maximum));
  if (!valid.length) throw new Error("This field has no samples in its radial domain.");
  const actualRadius = clamp(radius, valid[0].value, valid.at(-1).value);
  const [a, b, weight] = bracket(valid.map(v => v.value), actualRadius);
  const stride = theta.length * phi.length;
  const surface = new Float32Array(stride);
  for (let i = 0; i < stride; i++) {
    surface[i] = volumeDisplayValue(values, valid[a].i * stride + i) * (1 - weight)
      + volumeDisplayValue(values, valid[b].i * stride + i) * weight;
  }
  return { surface, radius: actualRadius, clamped: Math.abs(actualRadius - radius) > 1e-10 * Math.max(1, maximum) };
}

export function surfaceRange(values, mode, minimum, maximum) {
  if (mode === "manual") {
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum >= maximum)
      throw new Error("Mollweide colour minimum must be smaller than maximum.");
    return [minimum, maximum];
  }
  let lo = Infinity, hi = -Infinity;
  for (const value of values) if (Number.isFinite(value)) { lo = Math.min(lo, value); hi = Math.max(hi, value); }
  if (!Number.isFinite(lo)) throw new Error("No finite values in this surface.");
  if (mode === "symmetric") { const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1; return [-m, m]; }
  if (lo === hi) { const pad = Math.abs(lo) * 0.01 || 1; return [lo - pad, hi + pad]; }
  return [lo, hi];
}

export function paintMollweide(canvas, { values, theta, phi, centre, title, range, colour, graticule }) {
  const ctx = canvas.getContext("2d");
  const width = 640, height = 320, left = 24, top = 60;
  canvas.width = 688; canvas.height = 456;
  ctx.fillStyle = "rgba(255,255,255,0.96)"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = "#666"; ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);
  ctx.fillStyle = "#111"; ctx.font = "20px sans-serif";
  ctx.fillText(title, 18, 29, canvas.width - 36);
  ctx.font = "14px sans-serif";
  ctx.fillText(`Mollweide · centre ${Number((centre * 180 / Math.PI).toFixed(1))}° · longitude increases →`, 18, 49);
  const poleMeans = {
    north: ringMean(values, 0, phi.length),
    south: ringMean(values, theta.length - 1, phi.length),
  };
  const image = ctx.createImageData(width, height);
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const point = inverseMollweide(4 * (col + .5) / width - 2, 1 - 2 * (row + .5) / height, centre);
    if (!point) continue;
    const value = sampleAngularSurface(values, theta, phi, point.theta, point.phi, poleMeans);
    if (!Number.isFinite(value)) continue;
    const rgb = colour(value); const offset = 4 * (row * width + col);
    image.data.set([rgb[0], rgb[1], rgb[2], 255], offset);
  }
  ctx.putImageData(image, left, top);
  if (graticule) {
    ctx.save();
    const centreDeg = centre * 180 / Math.PI;
    // Draw meridians at fixed physical longitudes (0°, 30°, ..., 330°).
    for (let lonDeg = 0; lonDeg < 360; lonDeg += 30) {
      const dLon = ((lonDeg - centreDeg + 540) % 360) - 180;
      if (Math.abs(dLon) >= 180 - 1e-6) continue;
      ctx.strokeStyle = lonDeg === 0 ? "rgba(0,0,0,0.46)" : "rgba(0,0,0,0.26)";
      ctx.lineWidth = lonDeg === 0 ? 1.25 : 1;
      ctx.beginPath();
      for (let i = 0; i <= 100; i++) {
        const alpha = -Math.PI / 2 + Math.PI * i / 100;
        const x = left + width / 2 + width / 2 * dLon / 180 * Math.cos(alpha);
        const y = top + height / 2 - height / 2 * Math.sin(alpha);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(0,0,0,0.28)";
    ctx.lineWidth = 1;
    const latPositions = [];
    for (let lat = -60; lat <= 60; lat += 30) {
      let low = -Math.PI / 2, high = Math.PI / 2;
      for (let i = 0; i < 40; i++) {
        const mid = (low + high) / 2;
        if (2 * mid + Math.sin(2 * mid) < Math.PI * Math.sin(lat * Math.PI / 180)) low = mid; else high = mid;
      }
      const alpha = (low + high) / 2, half = width / 2 * Math.cos(alpha);
      const y = top + height / 2 - height / 2 * Math.sin(alpha);
      ctx.beginPath(); ctx.moveTo(left + width / 2 - half, y); ctx.lineTo(left + width / 2 + half, y); ctx.stroke();
      latPositions.push({ lat, half, y });
    }
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const eqY = top + height / 2 - 3;
    for (let lonDeg = 0; lonDeg < 360; lonDeg += 60) {
      const dLon = ((lonDeg - centreDeg + 540) % 360) - 180;
      if (Math.abs(dLon) > 155) continue;
      const x = left + width / 2 + width / 2 * dLon / 180;
      const text = `${lonDeg}°`;
      if (typeof ctx.strokeText === "function") {
        ctx.strokeStyle = "rgba(255,255,255,0.85)";
        ctx.lineWidth = 3;
        ctx.strokeText(text, x, eqY);
      }
      ctx.fillStyle = "#111";
      ctx.fillText(text, x, eqY);
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#333";
    for (const { lat, half, y } of latPositions) {
      if (lat === 0) continue;
      const text = lat > 0 ? `${lat}°N` : `${-lat}°S`;
      ctx.fillText(text, left + width / 2 - half - 5, y);
    }
    ctx.restore();
  }
  ctx.strokeStyle = "#444"; ctx.beginPath();
  ctx.ellipse(left + width / 2, top + height / 2, width / 2, height / 2, 0, 0, TAU); ctx.stroke();
  for (let x = 0; x < width; x++) {
    const rgb = colour(range[0] + (range[1] - range[0]) * x / (width - 1));
    ctx.fillStyle = `rgb(${rgb.join(",")})`; ctx.fillRect(left + x, 404, 1, 14);
  }
  ctx.fillStyle = "#111"; ctx.font = "16px sans-serif";
  const label = v => Number(v.toPrecision(5)).toString();
  ctx.textAlign = "left"; ctx.fillText(label(range[0]), left, 440);
  ctx.textAlign = "center"; ctx.fillText(label((range[0] + range[1]) / 2), canvas.width / 2, 440);
  ctx.textAlign = "right"; ctx.fillText(label(range[1]), left + width, 440); ctx.textAlign = "left";
}

export function createMollweideOverlay() {
  let canvas = null;
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  const material = new THREE.SpriteMaterial({ depthTest: false, depthWrite: false, toneMapped: false });
  const sprite = new THREE.Sprite(material); scene.add(sprite);
  return {
    prepare(options) {
      const prepared = document.createElement("canvas");
      paintMollweide(prepared, options);
      return prepared;
    },
    show(prepared) {
      if (canvas === prepared && material.map) return;
      canvas = prepared;
      material.map?.dispose();
      material.map = new THREE.CanvasTexture(canvas);
      material.map.colorSpace = THREE.SRGBColorSpace;
      material.map.minFilter = THREE.LinearFilter; material.map.generateMipmaps = false;
      material.needsUpdate = true;
    },
    clear() { material.map?.dispose(); material.map = null; canvas = null; material.needsUpdate = true; },
    render(renderer, position, fraction, x = .5, y = .5) {
      if (!material.map) return;
      const width = renderer.domElement.width, height = renderer.domElement.height;
      const w = width * fraction;
      const layout = overlayLayout(width, height, w, w * canvas.height / canvas.width, position, x, y);
      sprite.scale.set(layout.width, layout.height, 1);
      sprite.position.set(layout.x, layout.y, 0);
      camera.right = width; camera.top = height; camera.updateProjectionMatrix();
      const previous = renderer.autoClear;
      try { renderer.autoClear = false; renderer.render(scene, camera); }
      finally { renderer.autoClear = previous; }
      return layout;
    },
    resetContext() {
      const current = canvas;
      material.map?.dispose();
      material.map = null;
      canvas = null;
      if (current) {
        canvas = current;
        material.map = new THREE.CanvasTexture(canvas);
        material.map.colorSpace = THREE.SRGBColorSpace;
        material.map.minFilter = THREE.LinearFilter;
        material.map.generateMipmaps = false;
        material.needsUpdate = true;
      }
    },
    dispose() { material.map?.dispose(); material.dispose(); },
  };
}

import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import {
  colourStops,
  CUSTOM_COLOURMAP,
  colourMapNames,
  cssHexToRgb,
  getColourStops,
  interpolateStops,
  colourMapColor,
  colourbarCssGradient,
} from "../src/colourmaps.js";

test("colourmaps expose built-in palettes and custom two-colour stop resolution", () => {
  assert.ok(colourMapNames.includes("blue-white-red"));
  assert.ok(colourMapNames.includes("viridis"));
  assert.ok(colourMapNames.includes(CUSTOM_COLOURMAP));
  assert.deepEqual(cssHexToRgb("#112233", [0, 0, 0]), [17, 34, 51]);
  assert.deepEqual(cssHexToRgb("invalid", [1, 2, 3]), [1, 2, 3]);

  const custom = getColourStops(CUSTOM_COLOURMAP, { customColourLow: "#102030", customColourHigh: "#a0b0c0" });
  assert.deepEqual(custom, [[0.0, [16, 32, 48]], [1.0, [160, 176, 192]]]);
  assert.deepEqual(getColourStops("nonexistent-palette"), colourStops["blue-white-red"]);
});

test("interpolateStops, colourMapColor, and colourbarCssGradient handle endpoints, sRGB, and NaN", () => {
  const stops = [[0, [0, 0, 200]], [1, [200, 100, 0]]];
  assert.deepEqual(interpolateStops(-0.5, stops), [0, 0, 200]);
  assert.deepEqual(interpolateStops(0.5, stops), [100, 50, 100]);
  assert.deepEqual(interpolateStops(1.5, stops), [200, 100, 0]);

  const c = colourMapColor(0.5, 0, 1, "custom", { THREE, stops });
  const expected = new THREE.Color("rgb(100, 50, 100)");
  assert.ok(Math.abs(c.r - expected.r) < 1e-6 && Math.abs(c.g - expected.g) < 1e-6 && Math.abs(c.b - expected.b) < 1e-6);

  const nanColor = colourMapColor(NaN, -1, 1, "blue-white-red", { THREE });
  assert.equal(nanColor.getHex(), 0x808080);

  const css = colourbarCssGradient("custom", stops);
  assert.equal(css, "linear-gradient(to right, rgb(0, 0, 200) 0%, rgb(200, 100, 0) 100%)");
});

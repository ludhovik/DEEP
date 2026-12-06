import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import {
  resolveExportBackground,
  isLightHexColor,
  exportIncludesOverlays,
  drawExportAxesOverlay,
  compositeExportFrame,
  isShareableDatasetRoot,
  buildShareableViewerUrl,
  buildShareableComparisonUrl,
} from "../src/export-pipeline.js";

test("export background, luminance contrast, and overlay gating behave predictably", () => {
  assert.equal(resolveExportBackground("#ffffff"), "#ffffff");
  assert.equal(resolveExportBackground("not-hex"), "#050505");
  assert.equal(isLightHexColor("#ffffff"), true);
  assert.equal(isLightHexColor("#050505"), false);
  assert.equal(exportIncludesOverlays({ showAxes: true, legendVisible: false, legendCollapsed: true }), true);
  assert.equal(exportIncludesOverlays({ showAxes: false, legendVisible: true, legendCollapsed: false }), true);
  assert.equal(exportIncludesOverlays({ showAxes: false, legendVisible: true, legendCollapsed: true }), false);
});

test("drawExportAxesOverlay scales high-res axes cleanly and compositeExportFrame renders all layers", () => {
  const resizeLog = [];
  let w = 120, h = 120, pr = 1;
  const axesCamera = new THREE.PerspectiveCamera(50, 1, 0.01, 10);
  axesCamera.position.set(0, -2.4, 1.0);
  axesCamera.up.set(0, 0, 1);
  axesCamera.lookAt(0, 0, 0);
  const axesRenderer = {
    domElement: { get width() { return w * pr; }, get height() { return h * pr; } },
    getSize(v) { return v.set(w, h); },
    getPixelRatio() { return pr; },
    setPixelRatio(next) { pr = next; },
    setSize(nw, nh) { w = nw; h = nh; resizeLog.push([nw, nh]); },
  };
  const labels = [];
  const fills = [];
  const fakeCtx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
    fill() {}, stroke() {}, fillRect() {}, drawImage() {},
    set fillStyle(v) { fills.push(v); },
    set strokeStyle(_) {}, set lineWidth(_) {}, set font(_) {}, set textAlign(_) {}, set textBaseline(_) {},
    fillText(text) { labels.push(text); },
  };
  drawExportAxesOverlay(fakeCtx, 2400, 1600, {
    params: { showAxes: true, backgroundColor: "#ffffff" },
    axesRenderer,
    axesCamera,
    updateAxesOverlay() {},
    THREE,
    innerWidth: 1200,
    backgroundHex: "#ffffff",
  }, { highResAxes: true });
  assert.deepEqual(resizeLog, [[240, 240], [120, 120]]);
  assert.deepEqual(labels, ["X", "Y", "Z"]);
  assert.ok(fills.includes("rgba(255,255,255,0.78)"));

  const order = [];
  compositeExportFrame(
    { fillRect: () => order.push("bg"), drawImage: () => order.push("scene"), set fillStyle(_) {} },
    800,
    600,
    {
      rendererDomElement: {},
      exportBackground: "#050505",
      drawColourbars: () => order.push("colourbars"),
      drawAxes: () => order.push("axes"),
    }
  );
  assert.deepEqual(order, ["bg", "scene", "colourbars", "axes"]);
});

test("shareable viewer and comparison URL builders normalise DOIs and reject local folders", () => {
  assert.equal(isShareableDatasetRoot("figshare:34718742"), true);
  assert.equal(isShareableDatasetRoot("zenodo:12345"), true);
  assert.equal(isShareableDatasetRoot("https://example.org/data"), true);
  assert.equal(isShareableDatasetRoot("/data"), true);
  assert.equal(isShareableDatasetRoot("fsdir:primary"), false);
  assert.equal(isShareableDatasetRoot("localfs:/tmp/data"), false);

  const single = buildShareableViewerUrl("https://ludhovik.github.io/DEEP/?dataset=old", {
    dataset: "https://doi.org/10.6084/m9.figshare.34718742",
    secondary: "https://doi.org/10.6084/m9.figshare.34718586",
  });
  assert.equal(single, "https://ludhovik.github.io/DEEP/?dataset=figshare%3A34718742&secondary=figshare%3A34718586");
  assert.equal(buildShareableViewerUrl("https://ludhovik.github.io/DEEP/", { dataset: "fsdir:primary" }), null);

  const cmp = buildShareableComparisonUrl("https://ludhovik.github.io/DEEP/compare.html", {
    a: "https://doi.org/10.6084/m9.figshare.34718586",
    b: "figshare:34718742",
    layout: "rows",
    linkCameras: false,
    linkFrames: true,
    linkColours: true,
  });
  assert.equal(
    cmp,
    "https://ludhovik.github.io/DEEP/compare.html?a=figshare%3A34718586&b=figshare%3A34718742&layout=rows&link=0&frames=1&colours=1"
  );
});

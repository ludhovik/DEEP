import "./style.css";
import "./view-workspace.css";
import { createViewWorkspace, mergeNamedView, portableView, validateView, validCameraPose, captureGuiFolders, restoreGuiFolders } from "./view-workspace.js";
import { createComparisonBridge } from "./comparison-bridge.js";
import { parseViewerCommand, createCommandHistory } from "./viewer-commands.js";
import { createCommandBox, attachMovableBar } from "./command-box.js";
import { datasetPlacement, placementSummary } from "./dataset-placement.js";
import "./mobile-layout.css";
import "./comparison-viewer.css";
import { createMobileLayout } from "./mobile-layout.js";

import * as THREE from "three";
import { createSimulationTimeOverlay, simulationTimeLabel, TIME_BOX_POSITIONS } from "./simulation-time.js";
import { createMollweideOverlay, sampleRadialSurface, surfaceRange as mollweideRange } from "./mollweide.js";
import { createSpectrumOverlay, createSpectrumState, isLowesApplicable } from "./spectrum-overlay.js";
import { computeRadialProfile, computeVectorRadialProfile } from "./radial-profile.js";
import { createRadialOverlay, createRadialState, PROFILE_COLORS, PROFILE_SLOT_NAMES } from "./radial-overlay.js";
import { createOverlayFloater, OVERLAY_POSITION_OPTIONS } from "./overlay-floater.js";
import { LongitudeAverageCache, longitudeDisplayField,
  volumeDisplayValue, longitudeFieldLabel } from "./longitude-average.js";
import { createPolarSliceSampler, regularPoleField, stencilValue, appendSliceStencil, cachedSliceValue } from "./slice-sampling.js";
import { setSliceColours } from "./slice-colours.js";
import { fieldRadialDomain } from "./volume-domain.js";
import { isosurfaceLegendEntries, updateIsosurfaceLegend } from "./isosurface-legend.js";
import { bindRecenterGesture } from "./recenter-gesture.js";
import { TouchTrackballControls } from "./touch-trackball-controls.js";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import GUI from "lil-gui";
import { enhanceNumericControls } from "./numeric-controls.js";
import { addLayerOverview, enhanceChoice, moveControl, organiseLayer, restoreLayerValues } from "./layer-controls.js";
import { makeMagneticTubeGeometry, peakLineStrength, estimateTubeBytes } from "./field-line-tubes.js";
import { GeometryClient } from "./geometry-client.js";
import { unpackGeometry } from "./geometry-jobs.js";
import { createWorkProgress, readResponseWithProgress } from "./work-progress.js";
import { createViewerStatus } from "./viewer-status.js";
import { SURFACE_TEXTURES, SURFACE_TEXTURE_OPTIONS } from "./surface-textures.js";
import {
  normaliseExternalDatasetReference,
  normaliseDatasetRoot as normaliseDatasetRootPath,
  parseLocalFilesystemPath,
  encodeLocalFilesystemPath,
  parseFolderSourcePath,
  fileFromDirectoryHandle,
  createRemoteRepositoryClient,
} from "./dataset-sources.js";
import {
  CUSTOM_COLOURMAP,
  colourMapNames,
  getColourStops as getBuiltinOrCustomStops,
  interpolateStops,
  colourMapColor,
  colourbarCssGradient,
} from "./colourmaps.js";
import {
  resolveExportBackground as resolveExportBgColor,
  exportIncludesOverlays as shouldCompositeExportOverlays,
  drawColourbarGradient as drawExportGradient,
  drawExportColourbars as renderExportColourbars,
  drawExportAxesOverlay as renderExportAxesOverlay,
  compositeExportFrame as renderCompositeExportFrame,
  buildShareableViewerUrl,
  isShareableDatasetRoot,
} from "./export-pipeline.js";
import {
  sampleFieldAtPoint,
  formatProbeReadout,
  clampTooltipPosition,
} from "./data-probe.js";

document.documentElement.classList.toggle("comparison-view", new URLSearchParams(window.location.search).get("comparison") === "1");
const mobileLayout = createMobileLayout();

const APP_BASE_URL = new URL(import.meta.env.BASE_URL || "./", window.location.href);
function appPublicUrl(relativePath) {
  const clean = String(relativePath || "").replace(/^\/+/, "");
  return new URL(clean, APP_BASE_URL).toString();
}
const DEFAULT_DATASET_ROOT = appPublicUrl("data").replace(/\/+$/, "");
const DEFAULT_SECONDARY_DATASET_ROOT = appPublicUrl("data2").replace(/\/+$/, "");

const statusEl = document.getElementById("status");
const axesOverlayEl = document.getElementById("axes-overlay");
const dataProbeEl = document.getElementById("data-probe-readout");
const datasetLauncherEl = document.getElementById("dataset-launcher");
const datasetLauncherStatusEl = document.getElementById("dataset-launcher-status");
const datasetUrlInputEl = document.getElementById("dataset-url-input");
const openLocalDatasetButtonEl = document.getElementById("open-local-dataset");
const openDemoDatasetButtonEl = document.getElementById("open-demo-dataset");
const openUrlDatasetButtonEl = document.getElementById("open-url-dataset");
const infoPanelEl = document.getElementById("info-panel");
const infoHeaderEl = document.getElementById("info-header");
const infoContentEl = document.getElementById("info-content");
const infoCollapseButtonEl = document.getElementById("info-collapse-button");
const infoResizeHandleEl = document.getElementById("info-resize-handle");
const infoWarningButtonEl = document.getElementById("info-warning-button");
const legendPanelEl = document.getElementById("legend-panel");
const legendHeaderEl = document.getElementById("legend-header");
const legendContentEl = document.getElementById("legend-content");
const legendCollapseButtonEl = document.getElementById("legend-collapse-button");
const legendResizeHandleEl = document.getElementById("legend-resize-handle");
const exportPanelEl = document.getElementById("export-panel");
const exportHeaderEl = document.getElementById("export-header");
const exportContentEl = document.getElementById("export-content");
const exportCollapseButtonEl = document.getElementById("export-collapse-button");
const exportResizeHandleEl = document.getElementById("export-resize-handle");

const workProgress = createWorkProgress({
  panel: document.getElementById("work-progress"),
  label: document.getElementById("work-progress-label"),
  bar: document.getElementById("work-progress-bar"),
  cancel: document.getElementById("cancel-work"),
});
const geometryClient = new GeometryClient();
const longitudeAverageCache = new LongitudeAverageCache();
const meridianFieldControllers = [];
const phiAwareFieldControllers = [];
const datasetRadiusControllers = [];
const datasetRadiusSummary = { primary: "", secondary: "", interface: "" };

async function runGeometryJob(type, payload, label) {
  const progress = workProgress.begin(label, () => geometryClient.cancelAll());
  try {
    return await geometryClient.run(type, payload, {
      signal: datasetRequestSignal || undefined,
      onProgress: update => progress.update(update),
    });
  } finally { progress.finish(); }
}

async function buildIsosurfaceInBackground(context, field, isoValue) {
  const ref = fieldSourceGrid(field);
  const clipOptions = withCapturedRenderContext(context, () => withFieldGrid(field, () => getActiveIsoClipOptions()));
  const domain = withCapturedRenderContext(context, () => fieldDisplayDomain(field));
  const isoLabel = getDisplayFieldLabel(context.params.isoField, context.params);
  const workerField = field?.mode
    ? (field.mode === "mean"
      ? { mean: field.mean, mode: field.mode, nphi: field.nphi }
      : { source: field.source, mean: field.mean, mode: field.mode, nphi: field.nphi })
    : field;
  const data = await runGeometryJob("isosurface", { field: workerField, domain, metadata: ref.meta,
    coords: ref.coords, isoValue, requestedResolution: context.params.isoResolution, clipOptions },
    `Building ${isoLabel} isosurface`);
  return unpackGeometry(data);
}

async function prepareTubeLinesInBackground(selected, context) {
  const limitBytes = tubeGeometryLimitMiB() * 1024 ** 2;
  const settings = Object.fromEntries(["lineTubeSimplify", "lineTubeAutoDetail", "lineTubeShapeError",
    "lineTubeEnergyErrorPercent", "lineTubeAutoMaxShapeError", "lineTubeAutoMaxEnergyErrorPercent",
    "lineTubeSides"].map(key => [key, context.params[key]]));
  return await runGeometryJob("prepare-tubes", { selected, settings,
    radius: Number(context.metadata.r_outer), limitBytes }, "Preparing magnetic tubes");
}

async function buildTubeGeometriesInBackground(lines, selected, context, tubeReference, sharedRange = null) {
  const radius = Number(context.metadata.r_outer), settings = context.params;
  const controller = new AbortController(), parentSignal = datasetRequestSignal;
  const progress = workProgress.begin("Preparing tube colours", () => controller.abort());
  const [vmin, vmax] = Array.isArray(sharedRange) && sharedRange.length === 2
    ? sharedRange : withCapturedRenderContext(context, () => getFieldLineRange(lines));
  const payload = [];
  let lastYield = performance.now();
  try {
    for (const [lineIndex, line] of selected.entries()) {
      if (!Array.isArray(line.strength) || !Array.isArray(line.points)) { payload.push(null); continue; }
      const colors = new Float32Array(line.points.length * 3);
      for (let start = 0; start < line.points.length; start += 10000) {
        controller.signal.throwIfAborted(); parentSignal?.throwIfAborted();
        withCapturedRenderContext(context, () => {
          for (let i = start; i < Math.min(start + 10000, line.points.length); i++) {
            const c = getFieldLineVertexColor(Number(line.strength[i]), line.polarity ?? 1, vmin, vmax, line.radial_field?.[i]);
            colors.set([c.r, c.g, c.b], i * 3);
          }
        });
        if (performance.now() - lastYield > 12) {
          progress.update({ label: "Preparing tube colours", fraction: lineIndex / selected.length });
          await new Promise(resolve => window.setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
      payload.push({ points: line.points, strength: line.strength, colors });
    }
    controller.signal.throwIfAborted(); parentSignal?.throwIfAborted();
  } finally { progress.finish(); }
  const data = await runGeometryJob("tubes", { lines: payload, options: {
    reference: tubeReference, diameter: settings.lineTubeDiameter * radius,
    minimum: settings.lineTubeMinDiameter * radius, maximum: settings.lineTubeMaxDiameter * radius,
    sides: settings.lineTubeSides, lengthScale: radius,
  } }, "Building magnetic tubes");
  return data.map(unpackGeometry);
}

const PANEL_POSITION_OPTIONS = {
  "Left centre": "left-center",
  "Right centre": "right-center",
  "Top left": "top-left",
  "Top right": "top-right",
  "Bottom left": "bottom-left",
  "Bottom right": "bottom-right",
  "Dragged position": "custom",
};
const PANEL_POSITIONS = new Set(Object.values(PANEL_POSITION_OPTIONS));

const displaySlots = ["cmb", "icb", "radial", "earth", "equator", "equator2", "meridian", "meridianLeft", "meridian2", "meridian2Left", "fieldlines"];
const displayNames = {
  cmb: "CMB",
  icb: "ICB",
  radial: "Radial sphere",
  earth: "Outer surface",
  equator: "Equator 1",
  equator2: "Equator 2",
  meridian: "Meridian 1 right (+s)",
  meridianLeft: "Meridian 1 left (-s)",
  meridian2: "Meridian 2 right (+s)",
  meridian2Left: "Meridian 2 left (-s)",
  fieldlines: "Field lines",
};

function displayBoundaryName(slot) {
  const meta = ["cmb", "icb"].includes(slot) ? resolveFieldSource(params[`${slot}Field`]).meta : metadata;
  if (slot === "cmb") return meta?.boundary_labels?.outer || "CMB";
  if (slot === "icb") return meta?.boundary_labels?.inner || "ICB";
  return displayNames[slot];
}

const colourbars = Object.fromEntries(
  displaySlots.map((slot) => {
    const id = slot.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    return [
    slot,
    {
      row: document.getElementById(`cb-row-${id}`),
      title: document.getElementById(`cb-${id}-title`),
      min: document.getElementById(`cb-${id}-min`),
      mid: document.getElementById(`cb-${id}-mid`),
      max: document.getElementById(`cb-${id}-max`),
      gradient: document.getElementById(`cb-${id}-gradient`),
    },
  ];})
);

const isoLegendEl = document.getElementById("iso-legend");

const lineLegendEl = document.getElementById("line-legend");

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050505);
// Scientific geometry stays in native coordinates. Normalize its common
// parent for display, leaving camera controls and lighting in r / r_o units.
const datasetGroup = new THREE.Group();
scene.add(datasetGroup);

const camera = new THREE.PerspectiveCamera(
  45,
  window.innerWidth / window.innerHeight,
  0.001,
  100.0
);
camera.position.set(0.0, -3.0, 1.35);

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: "high-performance",
  preserveDrawingBuffer: true,
});
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
document.body.appendChild(renderer.domElement);
const simulationTimeOverlay = createSimulationTimeOverlay();
const mollweideOverlay = createMollweideOverlay();
let mollweideRequest = null;
const mollweideImageCache = new Map();
const mollweideBuildPromises = new Map();
let activeMollweideEntry = null;
const spectrumState = createSpectrumState();
const spectrumCache = new Map();
let spectrumRequestVersion = 0;
let spectrumShowController = null;
const spectrumOverlay = createSpectrumOverlay({
  onClose: () => {
    spectrumState.show = false;
    spectrumShowController?.updateDisplay();
  },
  onLayoutChange: layout => {
    Object.assign(spectrumState, layout);
  },
});
function clearSpectrumCache() {
  spectrumCache.clear();
  spectrumOverlay.clear();
}
const radialState = createRadialState();
const radialCache = new Map();
let radialRequestVersion = 0;
let radialShowController = null;
let radialRaysGroup = null;
let radialSlotAngleControllers = null;
let syncRadialGuiControllers = null;
let syncRadialAxisSteps = null;
let radialDragState = null;
let radialDragRafId = 0;
const radialRaycaster = new THREE.Raycaster();
const radialPointerNdc = new THREE.Vector2();
const radialOverlay = createRadialOverlay({
  onClose: () => {
    radialState.show = false;
    radialShowController?.updateDisplay();
    if (typeof endRadialTipDrag === "function") endRadialTipDrag(false);
    if (typeof disposeRadialGuideRays === "function") disposeRadialGuideRays();
  },
  onLayoutChange: layout => {
    Object.assign(radialState, layout);
  },
});
function clearRadialCache() {
  radialCache.clear();
  radialOverlay.clear();
  if (typeof endRadialTipDrag === "function") endRadialTipDrag(false);
  if (typeof disposeRadialGuideRays === "function") disposeRadialGuideRays();
}
const timeFloater = createOverlayFloater({ label: "Simulation time", getSize: () => params.simulationTimeSize,
  minimum: 6, maximum: 96, zIndex: 11, onChange: ({ position, x, y, size }) => {
    Object.assign(params, { simulationTimePosition: position, simulationTimeX: x, simulationTimeY: y, simulationTimeSize: size });
    requestRender();
  } });
const mapFloater = createOverlayFloater({ label: "Mollweide map", getSize: () => params.mollweideWidth,
  minimum: .1, maximum: .9, onChange: ({ position, x, y, size }) => {
    Object.assign(params, { mollweidePosition: position, mollweideX: x, mollweideY: y, mollweideWidth: size });
    requestRender();
  } });

const axesScene = new THREE.Scene();
const axesCamera = new THREE.PerspectiveCamera(50, 1, 0.01, 10.0);
const axesRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
axesRenderer.setClearColor(0x000000, 0.0);
axesRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
axesRenderer.setSize(120, 120);
if (axesOverlayEl) axesOverlayEl.appendChild(axesRenderer.domElement);

const exportViewportState = {
  hidden: false,
  reason: "",
  savedCanvasVisibility: "",
  savedAxesVisibility: "",
};

function setViewportHiddenForExport(hidden, reason = "") {
  if (hidden) {
    if (exportViewportState.hidden) return;
    exportViewportState.hidden = true;
    exportViewportState.reason = reason;
    exportViewportState.savedCanvasVisibility = renderer.domElement.style.visibility || "";
    exportViewportState.savedAxesVisibility = axesOverlayEl?.style.visibility || "";
    renderer.domElement.style.visibility = "hidden";
    if (axesOverlayEl) axesOverlayEl.style.visibility = "hidden";
    if (reason) setStatus(reason);
    return;
  }

  if (!exportViewportState.hidden) return;
  renderer.domElement.style.visibility = exportViewportState.savedCanvasVisibility;
  if (axesOverlayEl) axesOverlayEl.style.visibility = exportViewportState.savedAxesVisibility;
  exportViewportState.hidden = false;
  exportViewportState.reason = "";
  if (typeof requestRender === "function") requestRender();
}
const axesCornerHelper = new THREE.AxesHelper(0.9);
axesScene.add(axesCornerHelper);

const controls = new TouchTrackballControls(camera, renderer.domElement);
controls.rotateSpeed = 4.2;
controls.zoomSpeed = 1.25;
controls.panSpeed = 0.9;
controls.dynamicDampingFactor = 0.12;
controls.staticMoving = false;
controls.noRoll = false;
controls.target.set(0.0, 0.0, 0.0);
let controlsInteracting = false;
let lastCameraGuiSyncAt = 0;
let renderLoopRafId = null;
let renderLoopRunning = false;
let renderDirty = true;
let wasCameraMoving = false;
const prevAnimCamPos = new THREE.Vector3();
const prevAnimCamUp = new THREE.Vector3();
const prevAnimTarget = new THREE.Vector3();

function scheduleRenderFrame() {
  if (renderLoopRafId === null && !renderLoopRunning && !videoState.offline) {
    renderLoopRafId = requestAnimationFrame(animate);
  }
}

function requestRender() {
  renderDirty = true;
  scheduleRenderFrame();
}

function isEditingPointOfViewGui() {
  const active = document.activeElement;
  return Boolean(active && typeof active.closest === "function" && active.closest(".point-of-view-gui"));
}

function syncCameraParamsToGuiIfIdle(force = false) {
  if (videoState.active || isEditingPointOfViewGui()) return;
  if (!force && povGuiRoot?._closed) return;
  const now = performance.now();
  if (!force && now - lastCameraGuiSyncAt < 80) return;
  lastCameraGuiSyncAt = now;
  syncCameraParamsFromCamera(true);
}

controls.addEventListener("start", () => {
  controlsInteracting = true;
  requestRender();
});
controls.addEventListener("change", () => {
  requestRender();
  syncCameraParamsToGuiIfIdle(false);
});
controls.addEventListener("end", () => {
  controlsInteracting = false;
  requestRender();
  syncCameraParamsToGuiIfIdle(true);
});
renderer.domElement.addEventListener("pointerdown", () => {
  controlsInteracting = true;
  requestRender();
}, { passive: true });
renderer.domElement.addEventListener("pointermove", (event) => {
  if (controlsInteracting || event.buttons) requestRender();
}, { passive: true });
renderer.domElement.addEventListener("wheel", () => {
  requestRender();
}, { passive: true });
renderer.domElement.addEventListener("touchstart", () => {
  controlsInteracting = true;
  requestRender();
}, { passive: true });
renderer.domElement.addEventListener("touchmove", () => {
  requestRender();
}, { passive: true });
window.addEventListener("pointerup", () => {
  if (controlsInteracting) {
    controlsInteracting = false;
    requestRender();
    syncCameraParamsToGuiIfIdle(true);
  }
}, { passive: true });
window.addEventListener("pointercancel", () => {
  if (controlsInteracting) {
    controlsInteracting = false;
    requestRender();
  }
}, { passive: true });
bindRecenterGesture(renderer.domElement, () => {
  controls.recenter();
  syncCameraParamsFromCamera(true);
  requestRender();
});

function resetCameraView() {
  camera.position.set(0.0, -3.0, 1.35);
  if (typeof mobileLayout !== "undefined" && mobileLayout.isMobile) {
    camera.position.multiplyScalar(1 / Math.min(1, camera.aspect));
  }
  camera.up.set(0.0, 0.0, 1.0);
  controls.target.set(0.0, 0.0, 0.0);
  updateCameraClipping();
  controls.update();
  if (typeof requestRender === "function") requestRender();
}

const ambientLight = new THREE.AmbientLight(0xffffff, 0.55);
scene.add(ambientLight);

const directionalLight = new THREE.DirectionalLight(0xffffff, 2.0);
scene.add(directionalLight);

function updateLighting() {
  ambientLight.intensity = Number(params.ambientIntensity);
  directionalLight.intensity = Number(params.directionalIntensity);
  const az = THREE.MathUtils.degToRad(Number(params.lightAzimuthDeg));
  const el = THREE.MathUtils.degToRad(Number(params.lightElevationDeg));
  const rho = 5.0;
  directionalLight.position.set(
    rho * Math.cos(el) * Math.cos(az),
    rho * Math.cos(el) * Math.sin(az),
    rho * Math.sin(el)
  );
  if (typeof requestRender === "function") requestRender();
}

function updateAxesOverlay() {
  if (!axesOverlayEl) return;
  axesOverlayEl.style.display = params.showAxes ? "block" : "none";
  if (!params.showAxes) return;

  const offset = camera.position.clone().sub(controls.target);
  if (offset.lengthSq() < 1.0e-12) return;
  axesCamera.position.copy(offset.normalize().multiplyScalar(2.4));
  axesCamera.up.copy(camera.up).normalize();
  axesCamera.lookAt(0.0, 0.0, 0.0);
  axesRenderer.render(axesScene, axesCamera);
}

const axes = new THREE.AxesHelper(1.25);
axes.visible = false;
scene.add(axes);

const TUBE_MEMORY_LIMITS = Object.freeze({ defaultMiB: 192, minMiB: 32, maxMiB: 2048 });

const params = {
  cmbField: "Br",
  icbField: "Br",
  radialField: "Br",
  equatorField: "T",
  equator2Field: "T",
  phiAvgCount: 0,
  phiAvg1Field: "T", phiAvg1Mode: "mean",
  phiAvg2Field: "Br", phiAvg2Mode: "mean",
  phiAvg3Field: "T", phiAvg3Mode: "mean",
  phiAvg4Field: "Br", phiAvg4Mode: "mean",
  meridianField: "T",
  meridianLeftField: "T",
  meridianIndependentSides: false,
  meridian2Field: "T",
  meridian2LeftField: "T",
  meridian2IndependentSides: false,

  showIsosurfaces: false,
  isoField: "ur",
  showIsoPositive: true,
  showIsoNegative: true,
  isoPositiveValue: 0.10,
  isoNegativeValue: -0.10,
  isoResolution: 36,
  isoOpacity: 0.45,
  isoTransparencyMode: "stable",
  isoClipWithMeridian: false,
  isoClipOffsetMeridian1: 0.0,
  isoClipOffsetMeridian2: 0.0,
  isoPositiveColor: "#d73027",
  isoNegativeColor: "#4575b4",

  showCMB: true,
  showICB: true,
  magneticVolumeDomain: "all",
  showRadialSurface: false,
  radialSurfaceRadiusRo: 0.70,
  showEquator: true,
  showEquator2: false,
  showMeridian: false,
  showMeridian2: false,
  showFieldLines: true,
  fieldLineDisplay: "shell",
  showAxes: false,
  showDataProbe: false,

  meridianPhiDeg: 0,
  meridian2PhiDeg: 90,
  equator2Z: 0.25,
  cmbFollowMeridians: false,
  cmbMeridianMode: "rear-half",
  cmbMeridianSide: "positive",
  cmbClipWithMeridian: true,
  cmbClipMode: "rear-half",
  cmbRearSide: "positive",
  cmbSurfaceCut: "follow",
  cmbSectorN1: true,
  cmbSectorN2: true,
  cmbSectorN3: true,
  cmbSectorN4: true,
  cmbSectorS1: true,
  cmbSectorS2: true,
  cmbSectorS3: true,
  cmbSectorS4: true,
  cmbCutLongitude: 0,
  cmbCutWidth: 90,
  cmbCutHemisphere: "north",
  cmbUnderside: "original",
  cmbUndersideColor: "#888888",
  cmbUndersideLighting: true,
  earthSurfaceCut: "follow",
  earthSectorN1: true,
  earthSectorN2: true,
  earthSectorN3: true,
  earthSectorN4: true,
  earthSectorS1: true,
  earthSectorS2: true,
  earthSectorS3: true,
  earthSectorS4: true,
  earthCutLongitude: 0,
  earthCutWidth: 90,
  earthCutHemisphere: "north",
  earthUnderside: "original",
  earthUndersideColor: "#888888",
  earthUndersideLighting: true,
  quarterN1: true,
  quarterN2: true,
  quarterN3: true,
  quarterN4: true,
  quarterS1: true,
  quarterS2: true,
  quarterS3: true,
  quarterS4: true,

  ambientIntensity: 0.55,
  directionalIntensity: 2.0,
  lightAzimuthDeg: 304,
  lightElevationDeg: 48,

  backgroundColor: "#050505",
  customColourLow: "#283cb4",
  customColourHigh: "#b42828",
  titleVisible: true,
  titleCollapsed: false,
  titlePosition: "top-left",
  titleX: 0.02,
  titleY: 0.02,
  titleWidth: 390,
  titleHeight: 0,
  legendVisible: true,
  legendCollapsed: false,
  legendPosition: "left-center",
  legendX: 0.02,
  legendY: 0.50,
  legendWidth: 330,
  legendHeight: 0,
  exportPanelVisible: true,
  exportPanelCollapsed: false,
  exportPanelPosition: "bottom-right",
  exportPanelX: 0.98,
  exportPanelY: 0.98,
  exportPanelWidth: 250,
  exportPanelHeight: 0,

  cmbOpacity: 0.82,
  icbOpacity: 0.72,
  radialOpacity: 0.90,
  equatorOpacity: 1.0,
  equator2Opacity: 1.0,
  meridianOpacity: 1.0,
  meridianLeftOpacity: 1.0,
  meridian2Opacity: 1.0,
  meridian2LeftOpacity: 1.0,

  cmbScale: "minmax",
  cmbMin: -1.0,
  cmbMax: 1.0,
  icbScale: "minmax",
  icbMin: -1.0,
  icbMax: 1.0,
  radialScale: "minmax",
  radialMin: -1.0,
  radialMax: 1.0,
  earthScale: "minmax",
  earthMin: -1.0,
  earthMax: 1.0,
  equatorScale: "minmax",
  equatorMin: -1.0,
  equatorMax: 1.0,
  equator2Scale: "minmax",
  equator2Min: -1.0,
  equator2Max: 1.0,
  meridianScale: "minmax",
  meridianMin: -1.0,
  meridianMax: 1.0,
  meridianLeftScale: "minmax",
  meridianLeftMin: -1.0,
  meridianLeftMax: 1.0,
  meridian2Scale: "minmax",
  meridian2Min: -1.0,
  meridian2Max: 1.0,
  meridian2LeftScale: "minmax",
  meridian2LeftMin: -1.0,
  meridian2LeftMax: 1.0,

  cmbColormap: "blue-white-red",
  icbColormap: "blue-white-red",
  radialColormap: "blue-white-red",
  earthColormap: "blue-white-red",
  equatorColormap: "blue-white-red",
  equator2Colormap: "blue-white-red",
  meridianColormap: "blue-white-red",
  meridianLeftColormap: "blue-white-red",
  meridian2Colormap: "blue-white-red",
  meridian2LeftColormap: "blue-white-red",

  lineStride: 3,
  lineSeparateStrides: false,
  lineShellStride: 3,
  lineExteriorStride: 3,
  lineColourMode: "strength",
  linePositiveColor: "#ffd700",
  lineNegativeColor: "#246bff",
  lineColormap: "viridis",
  lineScale: "minmax",
  lineValueTransform: "linear",
  lineMin: 0.0,
  lineMax: 1.0,
  lineWidthPx: 2.0,
  lineRenderMode: "lines",
  lineTubeDiameter: 0.02,
  lineTubeReference: 0.0,
  lineTubeMinDiameter: 0.0,
  lineTubeMaxDiameter: 0.08,
  lineTubeSides: 8,
  lineTubeSimplify: true,
  lineTubeAutoDetail: false,
  lineTubeAutoMaxShapeError: 0.005,
  lineTubeAutoMaxEnergyErrorPercent: 5.0,
  lineTubeShapeError: 0.0005,
  lineTubeEnergyErrorPercent: 1.0,
  lineTubeCustomMemoryLimit: false,
  lineTubeMemoryLimitMiB: TUBE_MEMORY_LIMITS.defaultMiB,
  lineOpacity: 0.95,

  showEarthSurface: false,
  earthDisplayMode: "texture",
  earthTextureBody: "earth",
  earthField: "Br_Earth_lmax13",
  earthLongitudeDeg: 0.0,
  earthRadiusScale: 1.83,
  earthOpacity: 0.95,
  showSliceGapFiller: true,
  sliceGapFillerOpacity: 0.35,
  sliceGapFillerColor: "#cecece",
  sliceGapFillerLighting: true,

  cameraDistance: 3.29,
  cameraAzimuthDeg: -90,
  cameraElevationDeg: 24,
  cameraTargetX: 0.0,
  cameraTargetY: 0.0,
  cameraTargetZ: 0.0,
  cameraFovDeg: 45,
  applyCameraView: () => applyCameraViewFromParams(),
  captureCameraView: () => syncCameraParamsFromCamera(true),

  exportWidthPx: 2400,
  videoWidthPx: 1920,
  videoDurationSec: 8,
  videoFps: 30,
  videoRotationMode: "phi360",
  videoCustomMotion: "-180p,45t;180p",
  videoActivatePlayback: false,
  videoBackgroundExport: false,
  exportPngWhite: () => exportCurrentViewPNG(),
  exportPdfWhite: () => exportCurrentViewPDF(),
  recordFullRotation: () => startFullRotationRecording(),

  datasetPath: DEFAULT_DATASET_ROOT,
  selectPrimaryDatasetFolder: () => selectDatasetFolder("primary"),
  chooseDatasetSource: () => showDatasetLauncher(),
  reloadDataset: () => loadDatasetFromParams(),

  secondaryDatasetPath: DEFAULT_SECONDARY_DATASET_ROOT,
  secondaryDatasetLabel: "D2",
  primaryNativeRadius: 0,
  secondaryNativeRadius: 0,
  primaryPhysicalRadius: 1,
  secondaryPhysicalRadius: 1,
  placementUnit: "common units",
  selectSecondaryDatasetFolder: () => selectDatasetFolder("secondary"),
  loadSecondaryDataset: () => loadSecondaryDatasetFromParams(),
  clearSecondaryDataset: () => clearSecondaryDataset(),
  copyShareLink: () => copyShareableViewerLink(),

  sequenceFrame: 0,
  showSimulationTime: true,
  simulationTimePosition: "top-center",
  simulationTimeX: .5,
  simulationTimeY: .5,
  simulationTimePrecision: 7,
  simulationTimeSize: 18,
  showMollweide: false,
  mollweideField: "Br",
  mollweideRadius: 1,
  mollweideLongitude: 0,
  mollweidePosition: "bottom-right",
  mollweideX: .5,
  mollweideY: .5,
  mollweideWidth: 0.36,
  mollweideScale: "minmax",
  mollweideMin: -1,
  mollweideMax: 1,
  mollweideColormap: "blue-white-red",
  mollweideGraticule: true,
  sequencePlaybackFirst: 0,
  sequencePlaybackLast: -1,
  sequenceFps: 4,
  sequencePlaying: false,
  sequenceMaxCachedFrames: 10,
  sequenceCacheLimitMB: 1500,
  sequenceDeferIsosurfaces: true,
  sequenceDeferFieldLines: true,
  sequencePngFirst: 0,
  sequencePngLast: 0,
  sequencePngStep: 1,
  sequencePngWidthPx: 1920,
  sequencePngRefreshHeavy: true,
  sequencePngBackgroundExport: false,
  playSequence: () => playSequence(),
  pauseSequence: () => pauseSequence(),
  reloadSequence: () => reloadSequenceIndex(),
  preloadSequenceFrames: () => preloadSequenceFrames(),
  preloadEntireSequence: () => preloadEntireSequence(),
  clearSequenceCache: () => clearLoadedDataCaches(true),
  renderSequencePng: () => renderSequencePngFrames(),
  cancelSequencePng: () => { sequencePngCancelRequested = true; },

  copyViewStateCode: () => copyViewStateCode(),
  showViewStateCode: () => showViewStateCode(),
  loadViewStateCode: () => loadViewStateCode(),
  saveViewStateCode: () => saveViewStateCode(),
  downloadViewStateCode: () => downloadViewStateCode(),

  resetCamera: () => { resetCameraView(); syncCameraParamsFromCamera(true); },
};

let metadata = null;
let initialDatasetView = null;
let coords = { r: null, theta: null, phi: null };

let cmbMesh = null;
let icbMesh = null;
let radialSurfaceMesh = null;
let equatorMesh = null;
let equator2Mesh = null;
let meridianMesh = null;
let meridian2Mesh = null;
let isoPositiveMesh = null;
let isoNegativeMesh = null;
let equatorFillerMesh = null;
let equator2FillerMesh = null;
let meridianFillerMesh = null;
let meridian2FillerMesh = null;
let fieldLineGroups = { shell: null, exterior: null };
let earthMesh = null;
const surfaceTextures = new Map();
const surfaceTexturePromises = new Map();
const SURFACE_TEXTURE_CACHE_SIZE = 3;
const fieldLineDataCache = new Map();
const fieldLineDataCacheMeta = new Map();
const isosurfaceObjectCache = new Map();
const isosurfaceBuildPromises = new Map();
const fieldLineObjectCache = new Map();
const fieldLineBuildPromises = new Map();
const heavyCachePins = new Map();
let heavyCacheGeneration = 0;
let renderEpoch = 0;
const renderRequestVersions = new Map();
let fieldLineDataCacheBytes = 0;
let heavyObjectCacheBytes = 0;
let cacheAccessCounter = 0;

const dataCache = new Map();
const dataCacheMeta = new Map();
const jsonCache = new Map();
let dataCacheBytes = 0;
let guiRoot = null;
let povGuiRoot = null;
const povPanelState = { customPos: false, x: 0, y: 0 };
let povMovableCleanup = null;
let datasetRootPath = DEFAULT_DATASET_ROOT;
let dataBasePath = DEFAULT_DATASET_ROOT;
let secondaryDataset = null;
const datasetFolderSources = new Map();
let datasetFolderSourceCounter = 0;
let datasetFolderSelectionInProgress = false;
let activeDatasetFolderSource = null;
let datasetViewSaveInProgress = false;
let sequenceIndex = null;
let sequenceTimer = null;
let sequenceFrameLoading = false;
let sequencePngExportActive = false;
let sequencePngCancelRequested = false;
let deferredSequenceObjectsHidden = false;
let datasetLoadInProgress = false;
let lastDatasetLoadError = "";
let datasetRequestSignal = null;
let viewWorkspace = null;
let comparisonBridge = null;
const sequenceControllers = [];
const panelLayoutControllers = [];

const videoState = {
  active: false,
  recorder: null,
  chunks: [],
  startTime: 0,
  durationMs: 0,
  startAngle: 0,
  radiusXY: 0,
  zOffset: 0,
  radius: 0,
  polarAngle: 0,
  mode: "phi360",
  customSegments: [],
  customTotalDegrees: 0,
  customDescription: "",
  target: new THREE.Vector3(),
  startPosition: new THREE.Vector3(),
  startUp: new THREE.Vector3(0, 0, 1),
  previousRendererSize: new THREE.Vector2(),
  previousPixelRatio: 1,
  previousAspect: 1,
  resizedRenderer: false,
  activatePlayback: false,
  playbackStartedByVideo: false,
  playbackWasPlaying: false,
  sequenceDriverActive: false,
  sequenceFrameLoading: false,
  sequenceStartFrame: 0,
  sequenceCurrentFrame: 0,
  sequenceTargetFrame: 0,
  sequenceFrameCount: 0,
  originalSequenceFrame: 0,
  offline: false,
  compositeCanvas: null,
  compositeCtx: null,
  compositeBackground: "#050505",
};

const cameraParamControllers = [];

const viewerStatus = createViewerStatus({
  status: statusEl, panel: infoPanelEl, warningButton: infoWarningButtonEl,
  notice: document.getElementById("info-notice"), noticeText: document.getElementById("info-notice-text"),
  dismissButton: document.getElementById("info-dismiss-warning"),
  onReveal: () => {
    params.titleCollapsed = false;
    applyTitleLayout();
    refreshPanelLayoutControllers();
  },
});

function setStatus(text, options) {
  viewerStatus.set(text, options);
}

async function runViewerTask(label, task) {
  const noticeVersion = viewerStatus.version;
  const scope = ["Magnetic field-line update", "Magnetic field-line visibility"].includes(label) ? "field-lines" : label;
  try {
    const result = await task();
    viewerStatus.clear(scope, noticeVersion);
    return result;
  } catch (err) {
    if (err?.name === "AbortError") return null;
    console.error(`${label} failed`, err);
    setStatus(`${label} failed: ${err?.message || err}`, { level: "error", scope });
    return null;
  } finally {
    if (typeof requestRender === "function") requestRender();
  }
}

function viewerTaskCallback(label, task) {
  return (...args) => {
    void runViewerTask(label, () => task(...args));
  };
}

const pendingViewerTaskTimers = new Set();

function debouncedViewerTask(label, task, delayMs = 100) {
  let timer = null;
  return (...args) => {
    if (timer) {
      window.clearTimeout(timer);
      pendingViewerTaskTimers.delete(timer);
    }
    timer = window.setTimeout(() => {
      pendingViewerTaskTimers.delete(timer);
      timer = null;
      void runViewerTask(label, () => task(...args));
    }, delayMs);
    pendingViewerTaskTimers.add(timer);
  };
}

function cancelPendingViewerTasks() {
  invalidateRenderRequests();
  geometryClient.cancelAll();
  for (const timer of pendingViewerTaskTimers) window.clearTimeout(timer);
  pendingViewerTaskTimers.clear();
  if (customColourRefreshTimer) {
    window.clearTimeout(customColourRefreshTimer);
    customColourRefreshTimer = null;
  }
}

function invalidateRenderRequests() {
  renderEpoch++;
  renderRequestVersions.clear();
}

function captureRenderContext(basePath = dataBasePath, meta = metadata, coordinates = coords) {
  return { basePath, metadata: meta, coords: coordinates, secondaryDataset,
    params: { ...params }, epoch: renderEpoch };
}

function renderContextIsCurrent(context) {
  return context.epoch === renderEpoch && context.basePath === dataBasePath
    && context.metadata === metadata && context.coords === coords
    && context.secondaryDataset === secondaryDataset;
}

function withCapturedRenderContext(context, callback) {
  // Only the synchronous part of callback runs in this context. Never hold
  // viewer globals across an await (in particular during frame preloading).
  const saved = captureRenderContext();
  try {
    dataBasePath = context.basePath;
    metadata = context.metadata;
    coords = context.coords;
    secondaryDataset = context.secondaryDataset;
    Object.assign(params, context.params);
    return callback();
  } finally {
    dataBasePath = saved.basePath;
    metadata = saved.metadata;
    coords = saved.coords;
    secondaryDataset = saved.secondaryDataset;
    Object.assign(params, saved.params);
  }
}

function renderSignature(slot) {
  if (slot === "isosurface") return getIsosurfaceObjectCacheKey();
  if (slot === "field-lines") return getFieldLineObjectCacheKey();
  const prefix = slot === "earth" ? "earth" : slot;
  const visibility = { cmb: "showCMB", icb: "showICB", radial: "showRadialSurface",
    equator: "showEquator", equator2: "showEquator2", meridian: "showMeridian",
    meridian2: "showMeridian2", earth: "showEarthSurface", mollweide: "showMollweide" }[slot];
  const slotUsesPhi = slot.startsWith("meridian")
    || /^PHI:[1-4]$/.test(String(params[`${prefix}Field`] || ""));
  return JSON.stringify(Object.entries(params).filter(([key, value]) => {
    if (typeof value === "function" || key.endsWith("Opacity")) return false;
    if (slot === "mollweide" && ["mollweidePosition", "mollweideWidth", "mollweideX", "mollweideY"].includes(key)) return false;
    const own = key.startsWith(prefix) && !key.startsWith(`${prefix}2`);
    return own || key === visibility || /^(primary|secondary)(Native|Physical)Radius$/.test(key) || key === "magneticVolumeDomain"
      || (slot === "cmb" && params.cmbFollowMeridians && ["showMeridian", "showMeridian2", "meridianPhiDeg", "meridian2PhiDeg"].includes(key))
      || (slotUsesPhi && key.startsWith("phiAvg"));
  }));
}

function beginRenderRequest(slot) {
  const version = (renderRequestVersions.get(slot) || 0) + 1;
  renderRequestVersions.set(slot, version);
  return { slot, version, context: captureRenderContext(), signature: renderSignature(slot) };
}

function renderRequestIsCurrent(request) {
  return renderContextIsCurrent(request.context)
    && renderRequestVersions.get(request.slot) === request.version
    && renderSignature(request.slot) === request.signature;
}

async function loadForRender(request, loader) {
  try {
    return await loader();
  } catch (error) {
    if (!renderRequestIsCurrent(request)) return null;
    throw error;
  }
}

function pinHeavyCacheEntry(type, key) {
  const id = `${type}:${key}`;
  heavyCachePins.set(id, (heavyCachePins.get(id) || 0) + 1);
  return () => {
    const remaining = (heavyCachePins.get(id) || 1) - 1;
    if (remaining > 0) heavyCachePins.set(id, remaining);
    else heavyCachePins.delete(id);
    enforceCacheMemoryLimit();
  };
}

function updateBackgroundColor() {
  const fallback = "#050505";
  const requested = /^#[0-9a-f]{6}$/i.test(String(params.backgroundColor || ""))
    ? params.backgroundColor
    : fallback;
  params.backgroundColor = requested;
  scene.background.set(requested);
  document.documentElement.style.backgroundColor = requested;
  document.body.style.backgroundColor = requested;
  if (typeof requestRender === "function") requestRender();
}

function refreshPanelLayoutControllers() {
  for (const controller of panelLayoutControllers) controller.updateDisplay();
}

function applyFloatingPanelLayout({
  panel,
  content,
  collapseButton,
  visibleKey,
  collapsedKey,
  positionKey,
  xKey,
  yKey,
  widthKey,
  heightKey,
  defaultPosition,
  collapsedLabel,
  minWidth,
  minHeight,
}) {
  if (!panel) return;
  const visible = Boolean(params[visibleKey]);
  const collapsed = Boolean(params[collapsedKey]);
  panel.style.display = visible ? "" : "none";
  panel.classList.toggle("collapsed", collapsed);
  if (collapseButton) {
    collapseButton.textContent = collapsed ? "+" : "\u2212";
    collapseButton.setAttribute("aria-expanded", String(!collapsed));
    collapseButton.setAttribute("aria-label", `${collapsed ? "Expand" : "Collapse"} ${collapsedLabel}`);
  }
  if (!visible) return;

  const margin = 14;
  const availableWidth = Math.max(120, window.innerWidth - 2 * margin);
  const availableHeight = Math.max(48, window.innerHeight - 2 * margin);
  const effectiveMinWidth = Math.min(minWidth, availableWidth);
  const requestedWidth = Number(params[widthKey]);
  const width = clamp(Number.isFinite(requestedWidth) ? requestedWidth : minWidth, effectiveMinWidth, availableWidth);
  panel.style.width = `${Math.round(width)}px`;

  const requestedHeight = Number(params[heightKey]);
  const manualHeight = !collapsed && Number.isFinite(requestedHeight) && requestedHeight > 0;
  panel.style.height = manualHeight
    ? `${Math.round(clamp(requestedHeight, Math.min(minHeight, availableHeight), availableHeight))}px`
    : "auto";
  if (content) content.style.maxHeight = manualHeight ? "none" : "";

  panel.style.transform = "none";
  const rect = panel.getBoundingClientRect();
  const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
  const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
  let x = margin;
  let y = Math.max(margin, 0.5 * (window.innerHeight - rect.height));

  switch (params[positionKey]) {
    case "right-center":
      x = maxX;
      break;
    case "top-left":
      y = margin;
      break;
    case "top-right":
      x = maxX;
      y = margin;
      break;
    case "bottom-left":
      y = maxY;
      break;
    case "bottom-right":
      x = maxX;
      y = maxY;
      break;
    case "custom":
      x = margin + clamp(Number(params[xKey]), 0, 1) * Math.max(0, maxX - margin);
      y = margin + clamp(Number(params[yKey]), 0, 1) * Math.max(0, maxY - margin);
      break;
    default:
      params[positionKey] = defaultPosition;
      if (defaultPosition === "top-left") y = margin;
  }

  panel.style.right = "auto";
  panel.style.bottom = "auto";
  panel.style.left = `${Math.round(clamp(x, margin, maxX))}px`;
  panel.style.top = `${Math.round(clamp(y, margin, maxY))}px`;
}

function applyTitleLayout() {
  applyFloatingPanelLayout({
    panel: infoPanelEl,
    content: infoContentEl,
    collapseButton: infoCollapseButtonEl,
    visibleKey: "titleVisible",
    collapsedKey: "titleCollapsed",
    positionKey: "titlePosition",
    xKey: "titleX",
    yKey: "titleY",
    widthKey: "titleWidth",
    heightKey: "titleHeight",
    defaultPosition: "top-left",
    collapsedLabel: "title box",
    minWidth: 220,
    minHeight: 88,
  });
}

function applyLegendLayout() {
  applyFloatingPanelLayout({
    panel: legendPanelEl,
    content: legendContentEl,
    collapseButton: legendCollapseButtonEl,
    visibleKey: "legendVisible",
    collapsedKey: "legendCollapsed",
    positionKey: "legendPosition",
    xKey: "legendX",
    yKey: "legendY",
    widthKey: "legendWidth",
    heightKey: "legendHeight",
    defaultPosition: "left-center",
    collapsedLabel: "legends",
    minWidth: 220,
    minHeight: 96,
  });
}

function applyExportPanelLayout() {
  applyFloatingPanelLayout({
    panel: exportPanelEl,
    content: exportContentEl,
    collapseButton: exportCollapseButtonEl,
    visibleKey: "exportPanelVisible",
    collapsedKey: "exportPanelCollapsed",
    positionKey: "exportPanelPosition",
    xKey: "exportPanelX",
    yKey: "exportPanelY",
    widthKey: "exportPanelWidth",
    heightKey: "exportPanelHeight",
    defaultPosition: "bottom-right",
    collapsedLabel: "quick export",
    minWidth: 190,
    minHeight: 150,
  });
}

function bindFloatingPanelControls({
  panel,
  header,
  content,
  collapseButton,
  resizeHandle,
  collapsedKey,
  positionKey,
  xKey,
  yKey,
  widthKey,
  heightKey,
  minWidth,
  minHeight,
  applyLayout,
}) {
  collapseButton?.addEventListener("click", (event) => {
    event.stopPropagation();
    params[collapsedKey] = !params[collapsedKey];
    applyLayout();
    refreshPanelLayoutControllers();
  });

  header?.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest?.("button") || !panel) return;
    event.preventDefault();
    const startRect = panel.getBoundingClientRect();
    const offsetX = event.clientX - startRect.left;
    const offsetY = event.clientY - startRect.top;
    header.setPointerCapture?.(event.pointerId);

    const move = (moveEvent) => {
      const rect = panel.getBoundingClientRect();
      const margin = 6;
      const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
      const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
      const x = clamp(moveEvent.clientX - offsetX, margin, maxX);
      const y = clamp(moveEvent.clientY - offsetY, margin, maxY);
      params[positionKey] = "custom";
      params[xKey] = maxX > margin ? (x - margin) / (maxX - margin) : 0;
      params[yKey] = maxY > margin ? (y - margin) / (maxY - margin) : 0;
      panel.style.left = `${Math.round(x)}px`;
      panel.style.top = `${Math.round(y)}px`;
      panel.style.transform = "none";
    };
    const finish = () => {
      header.removeEventListener("pointermove", move);
      header.removeEventListener("pointerup", finish);
      header.removeEventListener("pointercancel", finish);
      refreshPanelLayoutControllers();
    };
    header.addEventListener("pointermove", move);
    header.addEventListener("pointerup", finish);
    header.addEventListener("pointercancel", finish);
  });

  resizeHandle?.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !panel || params[collapsedKey]) return;
    event.preventDefault();
    event.stopPropagation();
    const startRect = panel.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    resizeHandle.setPointerCapture?.(event.pointerId);

    const move = (moveEvent) => {
      const margin = 6;
      const maxWidth = Math.max(120, window.innerWidth - startRect.left - margin);
      const maxHeight = Math.max(48, window.innerHeight - startRect.top - margin);
      const effectiveMinWidth = Math.min(minWidth, maxWidth);
      const effectiveMinHeight = Math.min(minHeight, maxHeight);
      const width = clamp(startRect.width + moveEvent.clientX - startX, effectiveMinWidth, maxWidth);
      const height = clamp(startRect.height + moveEvent.clientY - startY, effectiveMinHeight, maxHeight);
      params[widthKey] = Math.round(width);
      params[heightKey] = Math.round(height);
      panel.style.width = `${params[widthKey]}px`;
      panel.style.height = `${params[heightKey]}px`;
      if (content) content.style.maxHeight = "none";
    };
    const finish = () => {
      resizeHandle.removeEventListener("pointermove", move);
      resizeHandle.removeEventListener("pointerup", finish);
      resizeHandle.removeEventListener("pointercancel", finish);
      const rect = panel.getBoundingClientRect();
      const margin = 6;
      const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
      const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
      params[positionKey] = "custom";
      params[xKey] = maxX > margin ? (rect.left - margin) / (maxX - margin) : 0;
      params[yKey] = maxY > margin ? (rect.top - margin) / (maxY - margin) : 0;
      applyLayout();
      refreshPanelLayoutControllers();
    };
    resizeHandle.addEventListener("pointermove", move);
    resizeHandle.addEventListener("pointerup", finish);
    resizeHandle.addEventListener("pointercancel", finish);
  });
}

function bindPanelLayoutControls() {
  bindFloatingPanelControls({
    panel: infoPanelEl,
    header: infoHeaderEl,
    content: infoContentEl,
    collapseButton: infoCollapseButtonEl,
    resizeHandle: infoResizeHandleEl,
    collapsedKey: "titleCollapsed",
    positionKey: "titlePosition",
    xKey: "titleX",
    yKey: "titleY",
    widthKey: "titleWidth",
    heightKey: "titleHeight",
    minWidth: 220,
    minHeight: 88,
    applyLayout: applyTitleLayout,
  });
  bindFloatingPanelControls({
    panel: legendPanelEl,
    header: legendHeaderEl,
    content: legendContentEl,
    collapseButton: legendCollapseButtonEl,
    resizeHandle: legendResizeHandleEl,
    collapsedKey: "legendCollapsed",
    positionKey: "legendPosition",
    xKey: "legendX",
    yKey: "legendY",
    widthKey: "legendWidth",
    heightKey: "legendHeight",
    minWidth: 220,
    minHeight: 96,
    applyLayout: applyLegendLayout,
  });
  bindFloatingPanelControls({
    panel: exportPanelEl,
    header: exportHeaderEl,
    content: exportContentEl,
    collapseButton: exportCollapseButtonEl,
    resizeHandle: exportResizeHandleEl,
    collapsedKey: "exportPanelCollapsed",
    positionKey: "exportPanelPosition",
    xKey: "exportPanelX",
    yKey: "exportPanelY",
    widthKey: "exportPanelWidth",
    heightKey: "exportPanelHeight",
    minWidth: 190,
    minHeight: 150,
    applyLayout: applyExportPanelLayout,
  });
}

function refreshCameraParamControllers() {
  for (const controller of cameraParamControllers) controller.updateDisplay();
}

function datasetLengthScale() {
  const radius = Number(metadata?.r_outer);
  return Number.isFinite(radius) && radius > 0 ? radius : 1;
}

function updateDisplayScale() {
  const scale = 1 / datasetLengthScale();
  if (datasetGroup.scale.x !== scale) datasetGroup.scale.setScalar(scale);
}

function updateCameraClipping() {
  const near = 0.001;
  const far = Math.max(100, camera.position.length() + 2);
  if (camera.near === near && camera.far === far) return;
  camera.near = near;
  camera.far = far;
  camera.updateProjectionMatrix();
}

function renderScene() {
  updateDisplayScale();
  updateCameraClipping();
  renderer.render(scene, camera);
  let mapLayout = null, timeLayout = null;
  if (params.showMollweide && mollweideRequest && renderRequestIsCurrent(mollweideRequest)) {
    mapLayout = mollweideOverlay.render(renderer, params.mollweidePosition, params.mollweideWidth,
      params.mollweideX, params.mollweideY);
  }
  if (params.showSimulationTime) {
    const frame = sequenceIndex?.frames?.[Math.round(params.sequenceFrame)];
    timeLayout = simulationTimeOverlay.render(renderer, simulationTimeLabel(metadata, frame, params.simulationTimePrecision),
      params.simulationTimePosition, params.simulationTimeSize, params.simulationTimeX, params.simulationTimeY);
  }
  syncOverlayFloaters(mapLayout, timeLayout);
}

function syncOverlayFloaters(mapLayout, timeLayout) {
  const locked = videoState.active || sequencePngExportActive || exportViewportState.hidden;
  mapFloater.sync(mapLayout, renderer.domElement, locked);
  timeFloater.sync(timeLayout, renderer.domElement, locked);
}

function syncCameraParamsFromCamera(updateControllers = false) {
  const offset = camera.position.clone().sub(controls.target);
  const distance = Math.max(offset.length(), 1.0e-6);
  params.cameraDistance = distance;
  params.cameraAzimuthDeg = THREE.MathUtils.radToDeg(Math.atan2(offset.y, offset.x));
  params.cameraElevationDeg = THREE.MathUtils.radToDeg(Math.asin(clamp(offset.z / distance, -1.0, 1.0)));
  params.cameraTargetX = controls.target.x;
  params.cameraTargetY = controls.target.y;
  params.cameraTargetZ = controls.target.z;
  params.cameraFovDeg = camera.fov;
  if (updateControllers) refreshCameraParamControllers();
}

function applyCameraViewFromParams() {
  const distance = Math.max(0.05, Number(params.cameraDistance));
  const az = THREE.MathUtils.degToRad(Number(params.cameraAzimuthDeg));
  const el = THREE.MathUtils.degToRad(clamp(Number(params.cameraElevationDeg), -89.0, 89.0));
  const target = new THREE.Vector3(
    Number(params.cameraTargetX),
    Number(params.cameraTargetY),
    Number(params.cameraTargetZ)
  );

  controls.target.copy(target);
  camera.position.set(
    target.x + distance * Math.cos(el) * Math.cos(az),
    target.y + distance * Math.cos(el) * Math.sin(az),
    target.z + distance * Math.sin(el)
  );
  camera.up.set(0.0, 0.0, 1.0);
  camera.fov = clamp(Number(params.cameraFovDeg), 5.0, 120.0);
  updateCameraClipping();
  camera.updateProjectionMatrix();
  controls.update();
  if (typeof requestRender === "function") requestRender();
}

function applyCameraFovFromParams() {
  camera.fov = clamp(Number(params.cameraFovDeg), 5.0, 120.0);
  updateCameraClipping();
  camera.updateProjectionMatrix();
  if (typeof requestRender === "function") requestRender();
}

function formatNumber(x) {
  if (!Number.isFinite(x)) return "NaN";
  const ax = Math.abs(x);
  if (ax >= 1000 || (ax > 0 && ax < 1.0e-3)) return x.toExponential(2);
  return x.toFixed(3);
}

function resolveFieldUnit(fieldName, sourceFieldName = null) {
  try {
    const candidate = sourceFieldName || fieldName;
    if (!candidate) return "";
    const ref = typeof resolveFieldSource === "function" ? resolveFieldSource(candidate) : null;
    const meta = ref?.meta || (typeof metadata !== "undefined" ? metadata : null);
    if (!meta) return "";
    let rawName = ref?.rawName || String(candidate);
    const phiMeanLabel = rawName.match(/^(?:φ[1-4]:\s*)?⟨(.+)⟩φ$/);
    const phiFluctLabel = rawName.match(/^(?:φ[1-4]:\s*)?(.+?)\s*−\s*⟨.+⟩φ$/);
    if (phiMeanLabel) rawName = phiMeanLabel[1];
    else if (phiFluctLabel) rawName = phiFluctLabel[1];
    const lookup = (name) => meta?.field_units?.[name] ?? meta?.units?.[name] ?? meta?.surface_fields?.[name]?.unit;
    let found = lookup(rawName);
    if ((found == null || !String(found).trim()) && rawName.endsWith("_phiavg")) {
      found = lookup(rawName.slice(0, -"_phiavg".length));
    }
    return typeof found === "string" && found.trim() ? found.trim() : "";
  } catch {
    return "";
  }
}

function setColourbarForSlot(slot, fieldName, vmin, vmax, sourceFieldName = null) {
  const bar = colourbars[slot];
  if (!bar) return;

  const mid = 0.5 * (vmin + vmax);
  const cmap = params[`${slot}Colormap`] || "blue-white-red";
  bar.committedStops = getColourStops(cmap).map(([t, rgb]) => [t, [...rgb]]);
  const unitText = resolveFieldUnit(fieldName, sourceFieldName);
  const unit = unitText ? ` [${unitText}]` : "";
  bar.title.textContent = `${displayBoundaryName(slot)}: ${fieldName}${unit}`;
  bar.min.textContent = formatNumber(vmin);
  if (bar.mid) bar.mid.textContent = formatNumber(mid);
  bar.max.textContent = formatNumber(vmax);
  if (bar.gradient) bar.gradient.style.background = colourbarCssGradient(cmap, bar.committedStops);
  bar.row.style.display = "block";
}

function hideColourbarForSlot(slot) {
  const bar = colourbars[slot];
  if (bar) bar.row.style.display = "none";
}

function refreshColourbarGradients() {
  for (const slot of displaySlots) {
    const bar = colourbars[slot];
    if (!bar?.gradient) continue;
    const scheme = slot === "fieldlines"
      ? params.lineColormap
      : params[`${slot}Colormap`];
    if (bar.committedStops) bar.gradient.style.background = colourbarCssGradient(scheme, bar.committedStops);
  }
}

let customColourRefreshTimer = null;
function scheduleCustomColourRefresh() {
  guiRoot?.controllersRecursive().filter(c => c.property.endsWith("Colormap")).forEach(c => c.updateDisplay());
  // Keep the displayed legend until the matching geometry has been recoloured.
  if (customColourRefreshTimer) window.clearTimeout(customColourRefreshTimer);
  customColourRefreshTimer = window.setTimeout(() => {
    customColourRefreshTimer = null;
    void runViewerTask("Custom colour update", async () => {
      if (!metadata) return;
      await rebuildAllMeshes({ visibleOnly: true, reuseGeometry: true, includeHeavy: false });
      if (params.showFieldLines && params.lineColormap === CUSTOM_COLOURMAP) {
        await loadFieldLines();
      }
      updateVisibility();
    });
  }, 120);
}


function refreshIsosurfaceLegend() {
  updateIsosurfaceLegend(isoLegendEl, isosurfaceLegendEntries([isoPositiveMesh, isoNegativeMesh]));
  if (isoLegendEl) applyLegendLayout();
}

function setLineLegendMode(mode) {
  if (!lineLegendEl) return;
  const local = mode === "radial-polarity";
  lineLegendEl.style.display = (local || mode === "polarity") && params.showFieldLines ? "block" : "none";
  document.getElementById("line-positive-label").textContent = local ? "Br > 0: outward here" : "Br > 0: outward at start";
  document.getElementById("line-negative-label").textContent = local ? "Br < 0: inward here" : "Br < 0: inward at start";
  document.getElementById("line-polarity-note").textContent = local
    ? "Colour follows local Br along the line. Grey: zero or unavailable Br (older bundles need reconversion). Compare with CMB Br; truncated maps or exterior fields can differ near zero crossings."
    : "Whole-line colour identifies the starting CMB footpoint, including at the opposite-polarity return. Choose Local Br (along line) to colour each endpoint by its own sign.";
  lineLegendEl.querySelector(".yellow").style.background = params.linePositiveColor;
  lineLegendEl.querySelector(".blue").style.background = params.lineNegativeColor;
}

function getLineColourbarState() {
  const bar = colourbars.fieldlines;
  if (!bar) return null;
  return bar;
}

function transformFieldLineStrength(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return NaN;
  if (params.lineValueTransform === "log10") {
    return v > 0 ? Math.log10(v) : NaN;
  }
  return v;
}

function inverseTransformFieldLineStrength(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return NaN;
  if (params.lineValueTransform === "log10") {
    return 10 ** v;
  }
  return v;
}

function fieldLineQuantityLabel() {
  let unit = "";
  for (const name of ["Babs", "Br", "Bt", "Bp"]) {
    unit = resolveFieldUnit(name);
    if (unit) break;
  }
  if (params.lineValueTransform === "log10") {
    return unit ? `Field lines: log10(|B| [${unit}])` : "Field lines: log10(|B|)";
  }
  return unit ? `Field lines: |B| [${unit}]` : "Field lines: |B|";
}

function setFieldLineColourbar(vmin, vmax) {
  const bar = getLineColourbarState();
  if (!bar) return;
  const mid = 0.5 * (vmin + vmax);
  bar.title.textContent = fieldLineQuantityLabel();
  bar.min.textContent = formatNumber(vmin);
  if (bar.mid) bar.mid.textContent = formatNumber(mid);
  bar.max.textContent = formatNumber(vmax);
  bar.committedStops = getColourStops(params.lineColormap || "viridis").map(([t, rgb]) => [t, [...rgb]]);
  if (bar.gradient) bar.gradient.style.background = colourbarCssGradient(params.lineColormap || "viridis", bar.committedStops);
  bar.row.style.display = params.showFieldLines && params.lineColourMode === "strength" ? "block" : "none";
}

function hideFieldLineColourbar() {
  const bar = getLineColourbarState();
  if (bar?.row) bar.row.style.display = "none";
}

function strengthRangeFromLines(lines) {
  let vmin = Infinity;
  let vmax = -Infinity;
  for (const line of lines) {
    if (!Array.isArray(line.strength)) continue;
    for (const val of line.strength) {
      const tval = transformFieldLineStrength(val);
      if (!Number.isFinite(tval)) continue;
      if (tval < vmin) vmin = tval;
      if (tval > vmax) vmax = tval;
    }
  }
  if (!Number.isFinite(vmin) || !Number.isFinite(vmax) || vmax <= vmin) {
    vmin = params.lineValueTransform === "log10" ? -6.0 : 0.0;
    vmax = 1.0;
  }
  return [vmin, vmax];
}

function getFieldLineRange(lines) {
  const [autoMin, autoMax] = strengthRangeFromLines(lines);
  if (params.lineScale === "manual") {
    const a = Number(params.lineMin);
    const b = Number(params.lineMax);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) return [a, b];
  }
  return [autoMin, autoMax];
}

function getFieldLineVertexColor(strength, polarity, vmin, vmax, radialField = NaN) {
  if (params.lineColourMode === "radial-polarity") {
    // Never substitute starting-footpoint polarity for an unavailable local Br.
    return new THREE.Color(typeof radialField !== "number" || !Number.isFinite(radialField) || radialField === 0
      ? 0xaab0bb : radialField > 0 ? params.linePositiveColor : params.lineNegativeColor);
  }
  if (params.lineColourMode === "polarity") {
    const c = new THREE.Color(polarity >= 0 ? params.linePositiveColor : params.lineNegativeColor);
    return c;
  }
  const value = transformFieldLineStrength(strength);
  const safeValue = Number.isFinite(value) ? value : 0.5 * (vmin + vmax);
  return colourMap(safeValue, vmin, vmax, params.lineColormap || "viridis");
}

function updateLineMaterialResolution(material) {
  if (material && material.resolution) {
    material.resolution.set(renderer.domElement.width, renderer.domElement.height);
  }
}

function makeLineMaterial() {
  const material = new LineMaterial({
    color: 0xffffff,
    linewidth: Math.max(1.0, Number(params.lineWidthPx)),
    transparent: Number(params.lineOpacity) < 0.999,
    opacity: Number(params.lineOpacity),
    vertexColors: true,
    dashed: false,
    depthTest: true,
    depthWrite: Number(params.lineOpacity) >= 0.999,
  });
  updateLineMaterialResolution(material);
  return material;
}

function updateFieldLineVisuals() {
  const groups = Object.values(fieldLineGroups).filter(Boolean);
  for (const group of groups) {
    group.traverse((obj) => {
      const mat = obj.material;
      if (mat && typeof mat === "object") {
        if ("linewidth" in mat) mat.linewidth = Math.max(1.0, Number(params.lineWidthPx));
        if (obj.userData?.isMagneticTube) {
          applyOpacityAndDepth(mat, params.lineOpacity, "stable");
        } else {
          mat.opacity = Number(params.lineOpacity);
          mat.transparent = Number(params.lineOpacity) < 0.999;
          mat.depthWrite = Number(params.lineOpacity) >= 0.999;
        }
        updateLineMaterialResolution(mat);
        mat.needsUpdate = true;
      }
    });
  }
}

async function ensureEarthTexture(body) {
  if (!Object.prototype.hasOwnProperty.call(SURFACE_TEXTURES, body)) {
    throw new Error("Unknown planet or moon texture.");
  }
  if (surfaceTextures.has(body)) {
    const texture = surfaceTextures.get(body);
    surfaceTextures.delete(body);
    surfaceTextures.set(body, texture);
    return texture;
  }
  if (surfaceTexturePromises.has(body)) return surfaceTexturePromises.get(body);
  const surface = SURFACE_TEXTURES[body];
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin("anonymous");
  const pending = new Promise((resolve, reject) => {
    loader.load(appPublicUrl(surface.file), resolve, undefined, () => {
      reject(new Error(`Could not load the ${surface.label} image. Select the body again to retry.`));
    });
  }).then(texture => {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    surfaceTextures.set(body, texture);
    // Bound decoded-image memory when cycling through all seven bodies. Meshes
    // own texture clones; evicting a source never disposes the displayed clone.
    while (surfaceTextures.size > SURFACE_TEXTURE_CACHE_SIZE) {
      const oldest = surfaceTextures.keys().next().value;
      surfaceTextures.get(oldest).dispose();
      surfaceTextures.delete(oldest);
    }
    return texture;
  }).finally(() => {
    surfaceTexturePromises.delete(body);
  });
  surfaceTexturePromises.set(body, pending);
  return pending;
}

function updateSurfaceAttribution(body) {
  const surface = SURFACE_TEXTURES[body];
  let attrib = document.getElementById("earth-attribution");
  if (!attrib) {
    attrib = document.createElement("div");
    attrib.id = "earth-attribution";
    document.body.appendChild(attrib);
  }
  const credit = document.createElement("div");
  credit.textContent = surface.credit;
  const source = document.createElement("a");
  source.textContent = "Image source";
  source.href = surface.sourceUrl;
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  const fullCredits = document.createElement("a");
  fullCredits.textContent = "Full credits and licences";
  fullCredits.href = appPublicUrl("assets/surfaces/CREDITS.txt");
  fullCredits.target = "_blank";
  fullCredits.rel = "noopener noreferrer";
  attrib.replaceChildren(credit, source, document.createTextNode(" · "), fullCredits);
  attrib.style.display = "block";
}

function getSurfaceClipOptions(slot) {
  if (slot === "cmb" && params.cmbFollowMeridians) {
    const first = params.showMeridian, second = params.showMeridian2;
    if (!first && !second) return { enabled: false };
    const radians = Math.PI / 180;
    if (first && second && params.cmbMeridianMode === "between-meridians-behind") {
      return { enabled: true, mode: "between-meridians-behind", hasTwoPlanes: true,
        phiA: params.meridianPhiDeg * radians, phiB: params.meridian2PhiDeg * radians,
        side: params.cmbMeridianSide };
    }
    return { enabled: true, mode: "rear-half",
      phi0: (first ? params.meridianPhiDeg : params.meridian2PhiDeg) * radians,
      side: params.cmbMeridianSide };
  }
  // Independent surface sectors remain the default for both surfaces.
  return {
    enabled: true, mode: "surface-sectors",
    longitude: Number(params[`${slot}CutLongitude`] || 0) * Math.PI / 180,
    northMask: [1, 2, 3, 4].map(i => params[`${slot}SectorN${i}`] !== false),
    southMask: [1, 2, 3, 4].map(i => params[`${slot}SectorS${i}`] !== false),
  };
}

// One material keeps opacity, disposal and colour-buffer updates unchanged.
// Only inward-facing fragments receive the custom colour/lighting treatment.
function configureSurfaceUnderside(material, slot) {
  const mode = params[`${slot}Underside`] || "original";
  if (mode === "original") return material;
  material.side = mode === "hidden" ? THREE.FrontSide : THREE.DoubleSide;
  if (mode !== "custom") return material;
  const colour = new THREE.Color(params[`${slot}UndersideColor`]);
  const lighting = params[`${slot}UndersideLighting`] !== false;
  material.onBeforeCompile = shader => {
    shader.uniforms.undersideColour = { value: colour };
    shader.uniforms.undersideLighting = { value: lighting };
    shader.fragmentShader = "uniform vec3 undersideColour;\nuniform bool undersideLighting;\n" + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>",
      "#include <color_fragment>\nif (!gl_FrontFacing) diffuseColor.rgb = undersideColour;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
      "if (!gl_FrontFacing && !undersideLighting) outgoingLight = undersideColour;\n#include <opaque_fragment>");
  };
  material.customProgramCacheKey = () => "surface-custom-underside-v1";
  return material;
}

function getActiveCmbClipOptions() {
  const mer1Shown = params.showMeridian;
  const mer2Shown = params.showMeridian2;
  const anyMeridianShown = mer1Shown || mer2Shown;
  const activeMeridianPhiDeg = mer1Shown
    ? params.meridianPhiDeg
    : mer2Shown
      ? params.meridian2PhiDeg
      : params.meridianPhiDeg;

  let cmbClip = { enabled: false };
  if (params.cmbClipWithMeridian && anyMeridianShown && params.cmbClipMode !== "none") {
    if (params.cmbClipMode === "selected-eight-quarters") {
      const phiA = THREE.MathUtils.degToRad(activeMeridianPhiDeg);
      const phiB = mer1Shown && mer2Shown
        ? THREE.MathUtils.degToRad(params.meridian2PhiDeg)
        : phiA + 0.5 * Math.PI;
      cmbClip = {
        enabled: true,
        mode: "selected-eight-quarters",
        hasTwoPlanes: true,
        phiA,
        phiB,
        generatedPerpendicularPlane: !(mer1Shown && mer2Shown),
        northMask: [params.quarterN1, params.quarterN2, params.quarterN3, params.quarterN4],
        southMask: [params.quarterS1, params.quarterS2, params.quarterS3, params.quarterS4],
      };
    } else if (params.cmbClipMode === "between-meridians-behind" && mer1Shown && mer2Shown) {
      cmbClip = {
        enabled: true,
        mode: "between-meridians-behind",
        hasTwoPlanes: true,
        phiA: THREE.MathUtils.degToRad(params.meridianPhiDeg),
        phiB: THREE.MathUtils.degToRad(params.meridian2PhiDeg),
        side: params.cmbRearSide,
      };
    } else {
      cmbClip = {
        enabled: true,
        mode: "rear-half",
        phi0: THREE.MathUtils.degToRad(activeMeridianPhiDeg),
        side: params.cmbRearSide,
      };
    }
  }
  return cmbClip;
}

function getActiveIsoClipOptions() {
  if (!params.isoClipWithMeridian) return { enabled: false };

  const mer1Shown = params.showMeridian;
  const mer2Shown = params.showMeridian2;
  const anyMeridianShown = mer1Shown || mer2Shown;
  const activeMeridianPhiDeg = mer1Shown
    ? params.meridianPhiDeg
    : mer2Shown
      ? params.meridian2PhiDeg
      : params.meridianPhiDeg;
  const activeOffset = mer1Shown
    ? Number(params.isoClipOffsetMeridian1 || 0.0)
    : mer2Shown
      ? Number(params.isoClipOffsetMeridian2 || 0.0)
      : Number(params.isoClipOffsetMeridian1 || 0.0);

  let isoClip = { enabled: false };
  if (anyMeridianShown) {
    if (params.cmbClipMode === "between-meridians-behind" && mer1Shown && mer2Shown) {
      isoClip = {
        enabled: true,
        mode: "between-meridians-behind",
        hasTwoPlanes: true,
        phiA: THREE.MathUtils.degToRad(params.meridianPhiDeg),
        phiB: THREE.MathUtils.degToRad(params.meridian2PhiDeg),
        side: params.cmbRearSide,
        offsetA: Number(params.isoClipOffsetMeridian1 || 0.0),
        offsetB: Number(params.isoClipOffsetMeridian2 || 0.0),
      };
    } else {
      isoClip = {
        enabled: true,
        mode: "rear-half",
        phi0: THREE.MathUtils.degToRad(activeMeridianPhiDeg),
        side: params.cmbRearSide,
        offset: activeOffset,
      };
    }
  }
  return isoClip;
}

function shouldKeepPhiForClip(phiValue, clipOptions = null) {
  return shouldKeepSurfaceCellForClip(0.25 * Math.PI, phiValue, clipOptions);
}

function getFourSectorBoundaries(phiA, phiB) {
  return [
    normalizePhi(phiA),
    normalizePhi(phiB),
    normalizePhi(phiA + Math.PI),
    normalizePhi(phiB + Math.PI),
  ].sort((a, b) => a - b);
}

function getSectorIndexForPhi(phiValue, phiA, phiB) {
  const phi = normalizePhi(phiValue);
  const bounds = getFourSectorBoundaries(phiA, phiB);
  for (let i = 0; i < bounds.length - 1; i++) {
    if (phi >= bounds[i] && phi < bounds[i + 1]) return i;
  }
  return bounds.length - 1;
}

function shouldKeepSurfaceCellForClip(thetaValue, phiValue, clipOptions = null) {
  if (!clipOptions?.enabled) return true;
  if (clipOptions.mode === "surface-sectors") {
    const sector = Math.min(3, Math.floor(normalizePhi(phiValue - clipOptions.longitude) / (Math.PI / 2)));
    const mask = thetaValue < Math.PI / 2 ? clipOptions.northMask : clipOptions.southMask;
    return mask[sector] !== false;
  }
  if (clipOptions.mode === "independent-sector") {
    const north = thetaValue < Math.PI / 2;
    const inHemisphere = clipOptions.hemisphere === "both"
      || (clipOptions.hemisphere === "north" ? north : !north);
    const offset = normalizePhi(phiValue - clipOptions.longitude);
    // Start is inclusive, end exclusive; a zero-width cut removes nothing.
    return !(inHemisphere && offset < clipOptions.width);
  }

  const phiMid = normalizePhi(phiValue);
  if (clipOptions.mode === "selected-eight-quarters" && clipOptions.hasTwoPlanes) {
    const sectorIndex = getSectorIndexForPhi(phiMid, clipOptions.phiA, clipOptions.phiB);
    const isNorth = thetaValue <= 0.5 * Math.PI;
    const mask = isNorth ? clipOptions.northMask : clipOptions.southMask;
    return Array.isArray(mask) ? Boolean(mask[sectorIndex]) : true;
  }

  if (clipOptions.mode === "between-meridians-behind" && clipOptions.hasTwoPlanes) {
    const a = normalizePhi(clipOptions.phiA);
    const b = normalizePhi(clipOptions.phiB);
    const spanAB = (b - a + 2.0 * Math.PI) % (2.0 * Math.PI);
    const useAB = spanAB <= Math.PI;
    const inFrontOpening = useAB
      ? isAngleInCCWSector(phiMid, a, b)
      : isAngleInCCWSector(phiMid, b, a);
    return clipOptions.side === "negative" ? inFrontOpening : !inFrontOpening;
  }

  const sideValue = Math.sin(phiMid - clipOptions.phi0);
  return clipOptions.side === "negative" ? sideValue < 0.0 : sideValue > 0.0;
}

function triangleCentroidPhi(p0, p1, p2) {
  const x = (p0[0] + p1[0] + p2[0]) / 3.0;
  const y = (p0[1] + p1[1] + p2[1]) / 3.0;
  return normalizePhi(Math.atan2(y, x));
}

function makeEarthSurfaceMesh(radius, opacity, texture, longitudeDeg, clipOptions = null) {
  const nTheta = 128;
  const nPhi = 256;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  // Geometry is fixed in the simulation frame: north pole is always +z.
  // The longitude control must only shift the texture in u, never rotate/tilt the mesh.

  for (let it = 0; it <= nTheta; it++) {
    const theta = Math.PI * it / nTheta;
    const sinTheta = it === 0 || it === nTheta ? 0.0 : Math.sin(theta);
    const cosTheta = Math.cos(theta);
    // Centre each pole's UV on its triangle, avoiding a skewed polar fan.
    const poleUOffset = it === 0 ? -0.5 / nPhi : it === nTheta ? 0.5 / nPhi : 0.0;
    for (let ip = 0; ip <= nPhi; ip++) {
      // Duplicate the seam position exactly, but keep distinct u=0 and u=1.
      const phi = ip === nPhi ? 0.0 : 2.0 * Math.PI * ip / nPhi;
      positions.push(
        radius * sinTheta * Math.cos(phi),
        radius * sinTheta * Math.sin(phi),
        radius * cosTheta
      );
      normals.push(
        sinTheta * Math.cos(phi),
        sinTheta * Math.sin(phi),
        cosTheta
      );
      // Never wrap vertex UVs: interpolation from almost 1 back to 0
      // stretches the entire map into the last longitude strip.
      const u = ip / nPhi + poleUOffset;
      const v = 1.0 - theta / Math.PI;
      uvs.push(u, v);
    }
  }

  for (let it = 0; it < nTheta; it++) {
    const theta0 = Math.PI * it / nTheta;
    const theta1 = Math.PI * (it + 1) / nTheta;
    for (let ip = 0; ip < nPhi; ip++) {
      const thetaMid = 0.5 * (theta0 + theta1);
      const phiMid = 2.0 * Math.PI * (ip + 0.5) / nPhi;
      if (!shouldKeepSurfaceCellForClip(thetaMid, phiMid, clipOptions)) continue;
      const row = nPhi + 1;
      const a = it * row + ip;
      const b = it * row + (ip + 1);
      const c = (it + 1) * row + ip;
      const d = (it + 1) * row + (ip + 1);
      // Each pole is capped by one non-degenerate triangle per longitude cell.
      if (it > 0) indices.push(a, c, b);
      if (it < nTheta - 1) indices.push(b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);

  const textureMap = texture.clone();
  textureMap.wrapS = THREE.RepeatWrapping;
  textureMap.wrapT = THREE.ClampToEdgeWrapping;
  textureMap.colorSpace = THREE.SRGBColorSpace;
  // The image centre lies along +x at zero offset; north is at v=1.
  // Increasing simulation longitude samples the map eastward toward +y.
  textureMap.offset.x = 0.5 - Number(longitudeDeg) / 360.0;
  textureMap.offset.y = 0.0;
  textureMap.repeat.set(1.0, 1.0);
  textureMap.needsUpdate = true;

  const material = new THREE.MeshPhongMaterial({ map: textureMap, side: THREE.FrontSide, shininess: 6 });
  configureSurfaceUnderside(material, "earth");
  applyOpacityAndDepth(material, Number(opacity));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "earth-surface-sphere";
  mesh.rotation.set(0.0, 0.0, 0.0);
  mesh.up.set(0.0, 0.0, 1.0);
  return mesh;
}

function makeEarthFieldSurfaceMesh(...args) {
  return placeFieldMesh(withFieldGrid(args[0], () => makeEarthFieldSurfaceMeshOnGrid(...args)), args[0]);
}

function makeEarthFieldSurfaceMeshOnGrid(fieldObject, radius, opacity, vmin, vmax, colormap, clipOptions = null) {
  const nt = metadata.ntheta;
  const np = metadata.nphi;
  const thetaFirst = thetaAtIndex(0);
  const thetaLast = thetaAtIndex(nt - 1);
  const hasNorthCap = thetaFirst > 1.0e-6;
  const hasSouthCap = thetaLast < Math.PI - 1.0e-6;
  const positions = [];
  const colors = [];
  const values = [];
  const indices = [];

  for (let it = 0; it < nt; it++) {
    const theta = thetaAtIndex(it);
    for (let ip = 0; ip < np; ip++) {
      const phi = phiAtIndex(ip);
      positions.push(
        radius * Math.sin(theta) * Math.cos(phi),
        radius * Math.sin(theta) * Math.sin(phi),
        radius * Math.cos(theta)
      );
      const value = fieldObject.data[it * np + ip];
      values.push(value);
      const color = colourMap(value, vmin, vmax, colormap);
      colors.push(color.r, color.g, color.b);
    }
  }

  let northPoleIndex = -1;
  if (hasNorthCap) {
    northPoleIndex = positions.length / 3;
    positions.push(0.0, 0.0, radius);
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = fieldObject.data[ip];
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    const poleVal = count > 0 ? sum / count : NaN;
    values.push(poleVal);
    const color = colourMap(poleVal, vmin, vmax, colormap);
    colors.push(color.r, color.g, color.b);
  }
  let southPoleIndex = -1;
  if (hasSouthCap) {
    southPoleIndex = positions.length / 3;
    positions.push(0.0, 0.0, -radius);
    let sum = 0, count = 0;
    const southRow = (nt - 1) * np;
    for (let ip = 0; ip < np; ip++) {
      const v = fieldObject.data[southRow + ip];
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    const poleVal = count > 0 ? sum / count : NaN;
    values.push(poleVal);
    const color = colourMap(poleVal, vmin, vmax, colormap);
    colors.push(color.r, color.g, color.b);
  }

  for (let it = 0; it < nt - 1; it++) {
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;
      const thetaMid = 0.5 * (thetaAtIndex(it) + thetaAtIndex(it + 1));
      const phi0 = phiAtIndex(ip);
      const phi1 = ip + 1 < np ? phiAtIndex(ip + 1) : phiAtIndex(0) + 2.0 * Math.PI;
      const phiMid = 0.5 * (phi0 + phi1);
      if (!shouldKeepSurfaceCellForClip(thetaMid, phiMid, clipOptions)) continue;
      const a = it * np + ip;
      const b = it * np + ip1;
      const c = (it + 1) * np + ip;
      const d = (it + 1) * np + ip1;
      indices.push(a, c, b, b, c, d);
    }
  }
  if (hasNorthCap) {
    const thetaMid = 0.5 * thetaFirst;
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;
      const phi0 = phiAtIndex(ip);
      const phi1 = ip + 1 < np ? phiAtIndex(ip + 1) : phiAtIndex(0) + 2.0 * Math.PI;
      const phiMid = 0.5 * (phi0 + phi1);
      if (!shouldKeepSurfaceCellForClip(thetaMid, phiMid, clipOptions)) continue;
      indices.push(northPoleIndex, ip, ip1);
    }
  }
  if (hasSouthCap) {
    const thetaMid = 0.5 * (thetaLast + Math.PI);
    const southRow = (nt - 1) * np;
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;
      const phi0 = phiAtIndex(ip);
      const phi1 = ip + 1 < np ? phiAtIndex(ip + 1) : phiAtIndex(0) + 2.0 * Math.PI;
      const phiMid = 0.5 * (phi0 + phi1);
      if (!shouldKeepSurfaceCellForClip(thetaMid, phiMid, clipOptions)) continue;
      indices.push(southPoleIndex, southRow + ip1, southRow + ip);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
  colorAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("color", colorAttribute);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshPhongMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    shininess: 8,
  });
  configureSurfaceUnderside(material, "earth");
  applyOpacityAndDepth(material, opacity);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "earth-magnetic-surface";
  mesh.userData.viewerTopology = {
    kind: "earth-field",
    radius,
    hasNorthCap,
    hasSouthCap,
    northPoleIndex,
    southPoleIndex,
    vertexCount: positions.length / 3,
  };
  if (typeof setSliceColours === "function" && typeof getColourStops === "function") {
    setSliceColours(mesh, values, vmin, vmax, getColourStops(colormap));
  }
  return mesh;
}

function updateEarthFieldMeshColours(...args) {
  if (!meshMatchesFieldGrid(args[0], args[1])) return false;
  return withFieldGrid(args[1], () => updateEarthFieldMeshColoursOnGrid(...args));
}

function updateEarthFieldMeshColoursOnGrid(mesh, fieldObject, radius, vmin, vmax, colormap) {
  const topology = mesh?.userData?.viewerTopology;
  if (!topology || topology.kind !== "earth-field") return false;
  if (Math.abs(Number(topology.radius) - Number(radius)) > 1.0e-12) return false;
  const nt = metadata.ntheta;
  const np = metadata.nphi;
  const hasNorthCap = Boolean(topology.hasNorthCap);
  const hasSouthCap = Boolean(topology.hasSouthCap);
  let northVal = NaN;
  if (hasNorthCap) {
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = fieldObject.data[ip];
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    northVal = count > 0 ? sum / count : NaN;
  }
  let southVal = NaN;
  if (hasSouthCap) {
    let sum = 0, count = 0;
    const southRow = (nt - 1) * np;
    for (let ip = 0; ip < np; ip++) {
      const v = fieldObject.data[southRow + ip];
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    southVal = count > 0 ? sum / count : NaN;
  }
  return updateMeshColourBuffer(
    mesh,
    (i) => {
      if (hasNorthCap && i === topology.northPoleIndex) return northVal;
      if (hasSouthCap && i === topology.southPoleIndex) return southVal;
      return fieldObject.data[Math.floor(i / np) * np + (i % np)];
    },
    vmin,
    vmax,
    colormap
  );
}

function earthSurfaceFieldRange(fieldObject) {
  let vmin = Infinity;
  let vmax = -Infinity;
  for (const value of fieldObject.data) {
    if (!Number.isFinite(value)) continue;
    if (value < vmin) vmin = value;
    if (value > vmax) vmax = value;
  }
  if (!Number.isFinite(vmin) || !Number.isFinite(vmax)) return applyScale("earth", -1.0, 1.0);
  if (vmin === vmax) {
    const pad = Math.max(Math.abs(vmin) * 0.01, 1.0e-12);
    vmin -= pad;
    vmax += pad;
  }
  return applyScale("earth", vmin, vmax);
}

async function updateEarthSurface(options = {}) {
  let request = beginRenderRequest("earth");
  const reuseGeometry = Boolean(options.reuseGeometry);
  const attribution = document.getElementById("earth-attribution");

  if (!params.showEarthSurface) {
    if (earthMesh) earthMesh.visible = false;
    if (attribution) attribution.style.display = "none";
    hideColourbarForSlot("earth");
    if (!options.skipAncillary) await rebuildGapFillers();
    return;
  }

  try {
    const clipOptions = getSurfaceClipOptions("earth");

    if (params.earthDisplayMode === "magnetic") {
      const earthFields = getEarthFieldNames();
      if (!earthFields.includes(params.earthField)) {
        if (earthFields.length === 0) {
          throw new Error("No Earth-surface magnetic field is listed in metadata.surface_fields.");
        }
        params.earthField = earthFields[0];
        request = beginRenderRequest("earth");
      }

      const fieldObject = await loadForRender(request, () => loadEarthDisplayField(params.earthField));
      if (!renderRequestIsCurrent(request)) return;
      const radiusScale = Number(fieldObject.info.radius_scale || params.earthRadiusScale || 1.83);
      const metadataRadius = Number(fieldObject.info.radius);
      const radius = Number.isFinite(metadataRadius) && metadataRadius > 0
        ? metadataRadius
        : Number(fieldSourceGrid(fieldObject).meta.r_outer) * radiusScale;
      const [vmin, vmax] = earthSurfaceFieldRange(fieldObject);

      if (
        reuseGeometry
        && earthMesh
        && updateEarthFieldMeshColours(
          earthMesh,
          fieldObject,
          radius,
          vmin,
          vmax,
          params.earthColormap
        )
      ) {
        earthMesh.visible = true;
        applyOpacityAndDepth(earthMesh.material, params.earthOpacity);
      } else {
        const replacement = makeEarthFieldSurfaceMesh(
          fieldObject,
          radius,
          params.earthOpacity,
          vmin,
          vmax,
          params.earthColormap,
          clipOptions
        );
        disposeObject(earthMesh);
        earthMesh = replacement;
        earthMesh.visible = true;
        datasetGroup.add(earthMesh);
      }

      if (typeof tagMeshProbeInfo === "function") {
        tagMeshProbeInfo(earthMesh, {
          slot: "earth",
          fieldLabel: params.earthField,
          sourceFieldName: params.earthField,
          fieldObject,
          fixedRadius: radius,
        });
      }
      setColourbarForSlot("earth", params.earthField, vmin, vmax);
      if (attribution) attribution.style.display = "none";
    } else {
      const body = params.earthTextureBody;
      const longitudeDeg = Number(params.earthLongitudeDeg);
      const radius = Number(metadata?.radii?.outer || metadata?.r_outer || 1.0)
        * Number(params.earthRadiusScale);

      const canReuseTexture = reuseGeometry
        && earthMesh?.userData?.viewerTopology?.kind === "earth-texture"
        && earthMesh.userData.viewerTopology.body === body
        && earthMesh.userData.viewerTopology.longitudeDeg === longitudeDeg
        && Math.abs(Number(earthMesh.userData.viewerTopology.radius) - radius) < 1.0e-12;

      if (canReuseTexture) {
        earthMesh.visible = true;
        applyOpacityAndDepth(earthMesh.material, params.earthOpacity);
      } else {
        const texture = await loadForRender(request, () => ensureEarthTexture(body));
        if (!renderRequestIsCurrent(request)) return;
        const replacement = makeEarthSurfaceMesh(
          radius,
          params.earthOpacity,
          texture,
          longitudeDeg,
          clipOptions
        );
        disposeObject(earthMesh);
        earthMesh = replacement;
        earthMesh.userData.viewerTopology = { kind: "earth-texture", radius, body, longitudeDeg };
        earthMesh.visible = true;
        datasetGroup.add(earthMesh);
      }

      if (earthMesh?.userData) delete earthMesh.userData.probeInfo;
      hideColourbarForSlot("earth");
      updateSurfaceAttribution(body);
    }

    if (!options.skipAncillary) await rebuildGapFillers();
  } catch (err) {
    if (!renderRequestIsCurrent(request)) return;
    console.warn("Could not update outer surface", err);
    setStatus(`Outer surface could not be loaded: ${err.message}`, { level: "error" });
  }
}


function normaliseDatasetRoot(path) {
  return normaliseDatasetRootPath(path, {
    defaultRoot: DEFAULT_DATASET_ROOT,
    appBaseUrl: APP_BASE_URL,
  });
}

const DATASET_FETCH_TIMEOUT_MS = 180000;
const RESPONSE_CLEANUP = Symbol("deepResponseCleanup");
const RESPONSE_ABORT_CONTROLLER = Symbol("deepResponseAbortController");
const RESPONSE_PROGRESS = Symbol("deepResponseProgress");

function releaseDatasetResponse(response) {
  response?.[RESPONSE_CLEANUP]?.();
}

async function readDatasetResponse(response, method) {
  const controller = response?.[RESPONSE_ABORT_CONTROLLER] || new AbortController();
  const external = datasetRequestSignal;
  const abort = () => controller.abort(external.reason);
  if (external?.aborted) abort();
  else external?.addEventListener("abort", abort, { once: true });
  const label = response?.deepDatasetLabel || response?.[RESPONSE_PROGRESS]?.label || "Reading local dataset file";
  const progress = response?.[RESPONSE_PROGRESS]?.progress
    || workProgress.begin(label, () => controller.abort());
  try {
    return await readResponseWithProgress(response, method, {
      signal: controller.signal,
      onProgress: ({ received, total }) => progress.update({
        label: `${label}: ${formatBytes(received)}${total ? ` / ${formatBytes(total)}` : ""}`,
        fraction: total ? received / total : undefined,
      }),
    });
  } catch (err) {
    if (controller.signal.reason?.name === "TimeoutError") throw controller.signal.reason;
    throw err;
  } finally {
    external?.removeEventListener("abort", abort);
    progress.finish();
    releaseDatasetResponse(response);
  }
}

async function fetchWithTimeout(resource, options = {}, timeoutMs = DATASET_FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const externalSignal = options.signal || null;
  const abortFromExternal = () => controller.abort(externalSignal.reason);
  if (externalSignal?.aborted) abortFromExternal();
  else externalSignal?.addEventListener("abort", abortFromExternal, { once: true });

  const timer = window.setTimeout(() => {
    controller.abort(new DOMException(`Request timed out after ${Math.round(timeoutMs / 1000)} seconds.`, "TimeoutError"));
  }, timeoutMs);

  const label = `Loading ${String(resource).split("/").at(-1).split("?")[0]}`;
  const progress = workProgress.begin(label, () => controller.abort());
  const cleanup = () => {
    progress.finish();
    window.clearTimeout(timer);
    externalSignal?.removeEventListener("abort", abortFromExternal);
  };

  try {
    const response = await fetch(resource, { ...options, signal: controller.signal });
    Object.defineProperty(response, RESPONSE_CLEANUP, { value: cleanup });
    Object.defineProperty(response, RESPONSE_ABORT_CONTROLLER, { value: controller });
    Object.defineProperty(response, RESPONSE_PROGRESS, { value: { label, progress } });
    return response;
  } catch (err) {
    cleanup();
    if (controller.signal.reason?.name === "TimeoutError") throw controller.signal.reason;
    if (err?.name === "TypeError") {
      throw new Error(`Network request failed for ${resource}: ${err.message}. The browser did not expose an HTTP response; check network access and CORS in its console.`);
    }
    throw err;
  }
}

const remoteRepositoryClient = createRemoteRepositoryClient({
  fetchWithTimeout,
  readDatasetResponse,
  releaseDatasetResponse,
  jsonCache,
  setTimeoutFn: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeoutFn: (id) => window.clearTimeout(id),
});
const remoteRepositoryIndexCache = remoteRepositoryClient.indexCache;
const refreshRepositoryLookup = (rootPath) => remoteRepositoryClient.refreshLookup(rootPath);
const fetchRemoteRepositoryResource = (path, options) => remoteRepositoryClient.fetchResource(path, options);

async function fetchDatasetResource(path, options = {}) {
  const named = response => Object.assign(response, {
    deepDatasetLabel: `Loading ${String(path).split("/").at(-1).split("?")[0]}`,
  });
  const signal = options.signal || datasetRequestSignal || undefined;
  const repositoryResponse = await fetchRemoteRepositoryResource(path, { ...options, signal });
  if (repositoryResponse) return named(repositoryResponse);

  const localPath = parseLocalFilesystemPath(path);
  if (localPath) {
    const encodedPath = encodeLocalFilesystemPath(localPath);
    const endpoint = `/__localfs__/${encodedPath}`;
    return named(await fetchWithTimeout(endpoint, { cache: "no-store", signal }, options.timeoutMs));
  }

  const folderPath = parseFolderSourcePath(path);
  if (!folderPath) return named(await fetchWithTimeout(path, { signal, cache: options.cache }, options.timeoutMs));

  const source = datasetFolderSources.get(folderPath.role);
  if (!source) {
    return new Response("Selected folder is no longer available.", {
      status: 404,
      statusText: "Folder unavailable",
    });
  }

  try {
    let file = null;
    if (source.type === "handle") {
      file = await fileFromDirectoryHandle(source.handle, folderPath.relativePath);
    } else {
      file = source.files.get(folderPath.relativePath) || null;
    }

    if (!file) {
      return new Response("File not found", { status: 404, statusText: "Not Found" });
    }
    return named(new Response(file, {
      status: 200,
      headers: { "Content-Type": file.type || "application/octet-stream", "Content-Length": String(file.size) },
    }));
  } catch (err) {
    if (err?.name !== "NotFoundError") console.warn("Could not read selected folder file", err);
    return new Response("File not found", { status: 404, statusText: "Not Found" });
  }
}

function selectDirectoryUsingFileInput() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.setAttribute("webkitdirectory", "");
    input.style.display = "none";
    document.body.appendChild(input);

    input.addEventListener("change", () => {
      const files = new Map();
      for (const file of input.files || []) {
        let relative = String(file.webkitRelativePath || file.name).replace(/\\/g, "/");
        const firstSlash = relative.indexOf("/");
        if (firstSlash >= 0) relative = relative.slice(firstSlash + 1);
        files.set(relative, file);
      }
      input.remove();
      resolve(files.size > 0 ? { type: "files", files } : null);
    }, { once: true });
    input.addEventListener("cancel", () => {
      input.remove();
      resolve(null);
    }, { once: true });

    input.click();
  });
}

async function chooseDatasetDirectory(role) {
  try {
    if (typeof window.showDirectoryPicker === "function") {
      const handle = await window.showDirectoryPicker({ mode: "read" });
      return { type: "handle", handle };
    }
    return await selectDirectoryUsingFileInput();
  } catch (err) {
    if (err?.name !== "AbortError") throw err;
    return null;
  }
}

async function selectDatasetFolder(role) {
  if (datasetFolderSelectionInProgress || datasetLoadInProgress) {
    setStatus("A folder is being selected or a dataset is loading. Please wait for it to finish.");
    return false;
  }
  datasetFolderSelectionInProgress = true;
  try {
    const source = await chooseDatasetDirectory(role);
    if (!source) {
      setStatus("Folder selection cancelled.");
      return false;
    }
    if (datasetLoadInProgress) {
      setStatus("A dataset is already loading. Please select the folder again after it finishes.");
      return false;
    }

    // A folder selection is a new resource, even when its filenames match the
    // preceding folder. Keep the old source intact until loading succeeds so
    // rollback and outstanding reads still resolve to the original files.
    const sourceKey = `${role}-${++datasetFolderSourceCounter}`;
    datasetFolderSources.set(sourceKey, source);
    const syntheticPath = `fsdir:${sourceKey}`;

    if (role === "secondary") {
      const previousPath = params.secondaryDatasetPath;
      params.secondaryDatasetPath = syntheticPath;
      const ok = await loadSecondaryDatasetFromParams();
      if (!ok) {
        params.secondaryDatasetPath = secondaryDataset?.rootPath || previousPath;
        buildGui();
      }
      return ok;
    } else {
      params.datasetPath = syntheticPath;
      const ok = await loadDatasetFromParams();
      if (ok) hideDatasetLauncher();
      return ok;
    }
  } catch (err) {
    console.error(err);
    setStatus(`Could not select dataset folder: ${err.message}`, { level: "error" });
    return false;
  } finally {
    // Retain only the displayed primary/secondary folders (including a restored
    // primary after failure), rather than accumulating browser File objects.
    const activeSources = new Set([datasetRootPath, secondaryDataset?.rootPath]
      .map((path) => parseFolderSourcePath(path)?.role).filter(Boolean));
    for (const key of datasetFolderSources.keys()) {
      if (!activeSources.has(key)) datasetFolderSources.delete(key);
    }
    datasetFolderSelectionInProgress = false;
  }
}

function setDatasetLauncherStatus(message, isError = false) {
  if (!datasetLauncherStatusEl) return;
  datasetLauncherStatusEl.textContent = message || "";
  datasetLauncherStatusEl.classList.toggle("error", Boolean(isError));
}

function showDatasetLauncher(message = "Choose a converted dataset to begin.") {
  datasetLauncherEl?.classList.remove("hidden");
  setDatasetLauncherStatus(message, false);
}

function hideDatasetLauncher() {
  datasetLauncherEl?.classList.add("hidden");
}

async function loadBundledDemoDataset() {
  setDatasetLauncherStatus("Loading bundled demonstration dataset…");
  params.datasetPath = DEFAULT_DATASET_ROOT;
  const ok = await loadDatasetFromParams();
  if (!ok) setDatasetLauncherStatus("Bundled demonstration dataset could not be loaded.", true);
}

async function loadRemoteDatasetFromLauncher() {
  const requested = String(datasetUrlInputEl?.value || "").trim();
  if (!requested) { setDatasetLauncherStatus("Enter a converted dataset URL.", true); return; }
  params.datasetPath = normaliseExternalDatasetReference(requested);
  setDatasetLauncherStatus(`Loading ${requested}…`);
  const ok = await loadDatasetFromParams();
  if (!ok) {
    const cloudFolder = /(?:drive\.google\.com\/drive\/folders|dropbox\.com\/scl\/fo|1drv\.ms\/f\/|onedrive\.live\.com)/i.test(requested);
    setDatasetLauncherStatus(
      cloudFolder
        ? "This shared cloud folder cannot expose its file list directly to the browser. Use Figshare, Zenodo, a CORS-enabled web folder, or select a local folder."
        : (lastDatasetLoadError || "Could not load this URL; see the warning in the viewer title."),
      true
    );
  }
}

function bindDatasetLauncher() {
  openLocalDatasetButtonEl?.addEventListener("click", async () => {
    setDatasetLauncherStatus("Select the converted dataset folder. The files remain on your computer.");
    await selectDatasetFolder("primary");
  });
  openDemoDatasetButtonEl?.addEventListener("click", () => loadBundledDemoDataset());
  openUrlDatasetButtonEl?.addEventListener("click", () => loadRemoteDatasetFromLauncher());
  datasetUrlInputEl?.addEventListener("keydown", (event) => { if (event.key === "Enter") loadRemoteDatasetFromLauncher(); });
}

function getDatasetPathFromQuery() {
  try {
    return new URLSearchParams(window.location.search).get("dataset");
  } catch {
    return null;
  }
}

function getSecondaryDatasetPathFromQuery() {
  try {
    const query = new URLSearchParams(window.location.search);
    return query.get("secondary") || query.get("d2");
  } catch {
    return null;
  }
}

async function copyShareableViewerLink() {
  const url = buildShareableViewerUrl(window.location.href, {
    dataset: datasetRootPath,
    secondary: secondaryDataset?.basePath || null,
  });
  if (!url) {
    setStatus(
      "Cannot build a shareable link for a local folder/filesystem dataset. Load a public Figshare, Zenodo, or HTTPS dataset first.",
      { level: "warning" }
    );
    return null;
  }
  const skippedLocalSecondary = Boolean(secondaryDataset?.basePath && !isShareableDatasetRoot(secondaryDataset.basePath));
  const suffix = skippedLocalSecondary ? " (local secondary folder omitted)" : "";
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      setStatus(`Copied shareable link${suffix}: ${url}`);
    } else {
      setStatus(`Shareable link${suffix}: ${url}`);
    }
  } catch {
    setStatus(`Shareable link${suffix}: ${url}`);
  }
  return url;
}

const probeRaycaster = new THREE.Raycaster();
const probePointerNdc = new THREE.Vector2();
let lastProbeMoveAt = 0;
let lastProbeReadout = null;

function tagMeshProbeInfo(mesh, options = {}) {
  const {
    slot,
    fieldLabel,
    sourceFieldName = null,
    fieldObject = null,
    field = null,
    fixedRadius = null,
    fixedRadialIndex = null,
    clampToDomain = false,
  } = options;
  if (!mesh) return;
  const sourceRef = fieldObject
    ? fieldSourceGrid(fieldObject)
    : (field ? fieldSourceGrid(field) : resolveFieldSource(sourceFieldName || fieldLabel));
  const isSurface = fieldObject?.kind === "cmb_surface"
    || fieldObject?.kind === "earth_surface"
    || fieldObject?.kind === "surface";
  const volumeField = isSurface ? null : (fieldObject?.data || field || null);
  const surfaceData = isSurface ? fieldObject.data : null;
  const domain = volumeField && sourceRef?.coords?.r?.length
    ? fieldDisplayDomain(volumeField)
    : null;
  if (!mesh.userData) mesh.userData = {};
  mesh.userData.probeInfo = {
    slot,
    slotLabel: displayBoundaryName(slot),
    fieldLabel: String(fieldLabel || ""),
    sourceFieldName: sourceFieldName || fieldLabel,
    rawName: sourceRef?.rawName || String(sourceFieldName || fieldLabel || ""),
    meta: sourceRef?.meta || metadata,
    coords: sourceRef?.coords || coords,
    field: volumeField,
    surfaceData,
    domain,
    fixedRadius,
    fixedRadialIndex,
    clampToDomain,
  };
}

function hideDataProbe() {
  lastProbeReadout = null;
  if (dataProbeEl) dataProbeEl.hidden = true;
}

function getProbeableObjects() {
  const roots = [
    cmbMesh,
    icbMesh,
    radialSurfaceMesh,
    earthMesh,
    equatorMesh,
    equator2Mesh,
    meridianMesh,
    meridian2Mesh,
  ];
  const targets = [];
  for (const obj of roots) {
    if (!obj || !obj.visible) continue;
    if (obj.userData?.probeInfo) {
      targets.push(obj);
    } else if (Array.isArray(obj.children) && obj.children.length > 0) {
      for (const child of obj.children) {
        if (child?.visible && child.userData?.probeInfo) targets.push(child);
      }
    }
  }
  return targets;
}

function probeAtClientPoint(clientX, clientY) {
  if (!metadata || !renderer?.domElement) return null;
  const targets = getProbeableObjects();
  if (targets.length === 0) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  probePointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  probePointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  probeRaycaster.setFromCamera(probePointerNdc, camera);
  const hits = probeRaycaster.intersectObjects(targets, false);
  for (const hit of hits) {
    const info = hit.object?.userData?.probeInfo;
    if (!info) continue;
    const localPoint = hit.object.worldToLocal(hit.point.clone());
    const sampled = sampleFieldAtPoint(localPoint, info);
    if (!sampled) continue;
    const unit = resolveFieldUnit(info.fieldLabel, info.sourceFieldName);
    return formatProbeReadout({
      slotLabel: info.slotLabel,
      fieldLabel: info.fieldLabel,
      rNorm: sampled.rNorm,
      thetaDeg: sampled.thetaDeg,
      latDeg: sampled.latDeg,
      phiDeg: sampled.phiDeg,
      value: sampled.value,
      unit,
    });
  }
  return null;
}

function renderDataProbeTooltip(readout, clientX, clientY) {
  if (!dataProbeEl || !readout) {
    hideDataProbe();
    return;
  }
  lastProbeReadout = readout;
  const headerEl = dataProbeEl.querySelector(".probe-header");
  const valueEl = dataProbeEl.querySelector(".probe-value");
  const coordsEl = dataProbeEl.querySelector(".probe-coords");
  if (headerEl) headerEl.textContent = readout.header;
  if (valueEl) valueEl.textContent = readout.valueLine;
  if (coordsEl) coordsEl.textContent = readout.coordsLine;
  dataProbeEl.hidden = false;
  const boxW = dataProbeEl.offsetWidth || 260;
  const boxH = dataProbeEl.offsetHeight || 68;
  const pos = clampTooltipPosition(clientX, clientY, boxW, boxH, window.innerWidth, window.innerHeight);
  dataProbeEl.style.left = `${pos.left}px`;
  dataProbeEl.style.top = `${pos.top}px`;
}

function bindDataProbe() {
  if (!renderer?.domElement) return;
  renderer.domElement.addEventListener("pointermove", (event) => {
    if (radialDragState || videoState.active || controlsInteracting || event.buttons || !(params.showDataProbe || event.shiftKey)) {
      if (lastProbeReadout) hideDataProbe();
      return;
    }
    if (event.shiftKey && typeof pickRadialTipHandle === "function" && pickRadialTipHandle(event.clientX, event.clientY)) {
      if (lastProbeReadout) hideDataProbe();
      return;
    }
    const now = performance.now();
    if (now - lastProbeMoveAt < 28) return;
    lastProbeMoveAt = now;
    const readout = probeAtClientPoint(event.clientX, event.clientY);
    renderDataProbeTooltip(readout, event.clientX, event.clientY);
  }, { passive: true });
  renderer.domElement.addEventListener("pointerdown", (event) => {
    if (radialDragState || videoState.active || event.button !== 0 || !(params.showDataProbe || event.shiftKey)) {
      hideDataProbe();
      return;
    }
    if (event.shiftKey && typeof pickRadialTipHandle === "function" && pickRadialTipHandle(event.clientX, event.clientY)) {
      hideDataProbe();
      return;
    }
    const readout = probeAtClientPoint(event.clientX, event.clientY);
    if (readout) {
      renderDataProbeTooltip(readout, event.clientX, event.clientY);
      setStatus(readout.statusText);
    }
  });
  renderer.domElement.addEventListener("pointerleave", hideDataProbe, { passive: true });
  window.addEventListener("keyup", (event) => {
    if (event.key === "Shift" && !params.showDataProbe) hideDataProbe();
    if (event.key === "Escape") hideDataProbe();
  });
}

function askForDatasetRoot(message = null) {
  const queryPath = getDatasetPathFromQuery();
  if (queryPath) return normaliseDatasetRoot(queryPath);

  const saved = localStorage.getItem("dynamoThreeViewer.datasetPath") || params.datasetPath || DEFAULT_DATASET_ROOT;
  const promptMessage = message || [
    "Enter a dataset path or public URL path.",
    "",
    "Examples under public/:",
    "  /data",
    "  /data_run2",
    "  /datasets/run_A",
    "",
    "Absolute path with npm run dev:",
    "  C:\\simulation-data\\viewer_data",
    "  /path/to/viewer_data",
    "",
    "You can also use Dataset > Select primary folder after startup."
  ].join("\n");

  const chosen = window.prompt(promptMessage, saved);
  return normaliseDatasetRoot(chosen || saved || DEFAULT_DATASET_ROOT);
}

function rememberDatasetRoot(path) {
  const p = normaliseDatasetRoot(path);
  try {
    if (!p.startsWith("fsdir:")) {
      localStorage.setItem("dynamoThreeViewer.datasetPath", p);
    }
  } catch {
    // localStorage can be disabled; this is not fatal.
  }
  return p;
}

function dataUrlForBase(basePath, path) {
  const cleanBase = normaliseDatasetRoot(basePath);
  const cleanPath = String(path || "").replace(/\\/g, "/").replace(/^\/+/, "");
  return cleanPath ? `${cleanBase}/${cleanPath}` : cleanBase;
}

function dataUrl(path) {
  return dataUrlForBase(dataBasePath, path);
}

function sequenceFrameBasePath(frame) {
  return sequenceFrameBasePathForRoot(datasetRootPath, frame);
}

function sequenceFrameBasePathForRoot(rootPath, frame) {
  return dataUrlForBase(
    rootPath,
    normaliseSequenceFramePathForRoot(frame?.path || "", rootPath)
  );
}

function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(1)} kB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}


function normaliseSequencePlaybackRange(changed = null) {
  const n = Array.isArray(sequenceIndex?.frames) ? sequenceIndex.frames.length : 0;
  if (n <= 0) return { first: 0, last: 0, count: 0 };

  let first = clamp(Math.round(Number(params.sequencePlaybackFirst) || 0), 0, n - 1);
  const rawLast = Number(params.sequencePlaybackLast);
  let last = Number.isFinite(rawLast) && rawLast >= 0
    ? clamp(Math.round(rawLast), 0, n - 1)
    : n - 1;

  if (first > last) {
    if (changed === "first") last = first;
    else if (changed === "last") first = last;
    else [first, last] = [last, first];
  }

  params.sequencePlaybackFirst = first;
  params.sequencePlaybackLast = last;
  return { first, last, count: last - first + 1 };
}

function sequenceFrameInPlaybackRange(frameIndex) {
  const range = normaliseSequencePlaybackRange();
  const frame = Math.round(Number(frameIndex));
  return range.count > 0 && frame >= range.first && frame <= range.last;
}

function sequenceFrameAtRangeOffset(offset, startFrame = null) {
  const range = normaliseSequencePlaybackRange();
  if (range.count <= 0) return 0;
  const requestedStart = startFrame === null ? Math.round(Number(params.sequenceFrame)) : Math.round(Number(startFrame));
  const start = sequenceFrameInPlaybackRange(requestedStart) ? requestedStart : range.first;
  const relativeStart = start - range.first;
  const wrapped = ((relativeStart + Math.round(Number(offset) || 0)) % range.count + range.count) % range.count;
  return range.first + wrapped;
}

function sequencePreloadFrameCount(requested = params.sequenceMaxCachedFrames) {
  const range = normaliseSequencePlaybackRange();
  if (range.count <= 0) return 0;
  const value = Math.round(Number(requested));
  return Math.max(1, Math.min(range.count, Number.isFinite(value) ? value : range.count));
}

function cacheLimitBytes() {
  return Math.max(32, Number(params.sequenceCacheLimitMB) || 1500) * 1024 * 1024;
}

function totalCacheBytes() {
  return dataCacheBytes + fieldLineDataCacheBytes + heavyObjectCacheBytes;
}

function geometryMemoryBytes(geometry) {
  if (!geometry) return 0;
  const buffers = new Set();

  function addAttribute(attribute) {
    const array = attribute?.array || attribute?.data?.array || null;
    const buffer = array?.buffer || null;
    if (buffer) buffers.add(buffer);
  }

  for (const attribute of Object.values(geometry.attributes || {})) addAttribute(attribute);
  addAttribute(geometry.index);
  for (const attributes of Object.values(geometry.morphAttributes || {})) {
    for (const attribute of attributes || []) addAttribute(attribute);
  }

  let bytes = 0;
  for (const buffer of buffers) bytes += Number(buffer.byteLength) || 0;
  return bytes;
}

function object3DMemoryBytes(object) {
  if (!object) return 0;
  let bytes = 0;
  object.traverse?.((child) => {
    bytes += geometryMemoryBytes(child.geometry);
  });
  if (!object.traverse) bytes += geometryMemoryBytes(object.geometry);
  return bytes;
}

function disposeMeshResources(mesh) {
  if (!mesh) return;
  if (mesh.geometry) mesh.geometry.dispose?.();
  if (mesh.material) {
    if (Array.isArray(mesh.material)) {
      for (const material of mesh.material) material.dispose?.();
    } else {
      mesh.material.dispose?.();
    }
  }
  datasetGroup.remove(mesh);
}

function disposeFieldLineGroupResources(group) {
  if (!group) return;
  const materials = new Set();
  group.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose?.();
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        for (const material of obj.material) materials.add(material);
      } else {
        materials.add(obj.material);
      }
    }
  });
  for (const material of materials) material.dispose?.();
  datasetGroup.remove(group);
}

function isActiveIsosurfaceEntry(entry) {
  return Boolean(
    entry
    && (
      (entry.positive && entry.positive === isoPositiveMesh?.geometry)
      || (entry.negative && entry.negative === isoNegativeMesh?.geometry)
    )
  );
}

function isActiveFieldLineEntry(entry) {
  if (!entry?.groups) return false;
  return Object.values(entry.groups).some(
    (group) => group && Object.values(fieldLineGroups).includes(group)
  );
}

function removeIsosurfaceCacheEntry(key, entry) {
  if (!entry) return;
  entry.positive?.dispose();
  entry.negative?.dispose();
  heavyObjectCacheBytes = Math.max(0, heavyObjectCacheBytes - (entry.bytes || 0));
  isosurfaceObjectCache.delete(key);
}

function removeFieldLineObjectCacheEntry(key, entry) {
  if (!entry) return;
  for (const group of Object.values(entry.groups || {})) {
    disposeFieldLineGroupResources(group);
  }
  heavyObjectCacheBytes = Math.max(0, heavyObjectCacheBytes - (entry.bytes || 0));
  fieldLineObjectCache.delete(key);
}

function enforceCacheMemoryLimit(protectedEntry = null) {
  const limitBytes = cacheLimitBytes();

  while (totalCacheBytes() > limitBytes) {
    const candidates = [];
    for (const [key, entry] of mollweideImageCache) {
      if (entry !== activeMollweideEntry && !(protectedEntry?.type === "mollweide" && protectedEntry.key === key))
        candidates.push({ type: "mollweide", key, entry, last: entry.last || 0, bytes: entry.bytes });
    }

    for (const [key, info] of dataCacheMeta.entries()) {
      if (!(protectedEntry?.type === "scalar" && protectedEntry.key === key)) {
        candidates.push({ type: "scalar", key, last: info.last || 0, bytes: info.bytes || 0 });
      }
    }

    for (const [key, info] of fieldLineDataCacheMeta.entries()) {
      if (!(protectedEntry?.type === "line-data" && protectedEntry.key === key)) {
        candidates.push({ type: "line-data", key, last: info.last || 0, bytes: info.bytes || 0 });
      }
    }

    for (const [key, entry] of isosurfaceObjectCache.entries()) {
      if (
        !isActiveIsosurfaceEntry(entry)
        && !heavyCachePins.has(`isosurface:${key}`)
        && !(protectedEntry?.type === "isosurface" && protectedEntry.key === key)
      ) {
        candidates.push({ type: "isosurface", key, entry, last: entry.last || 0, bytes: entry.bytes || 0 });
      }
    }

    for (const [key, entry] of fieldLineObjectCache.entries()) {
      if (
        !isActiveFieldLineEntry(entry)
        && !heavyCachePins.has(`field-lines:${key}`)
        && !(protectedEntry?.type === "field-lines" && protectedEntry.key === key)
      ) {
        candidates.push({ type: "field-lines", key, entry, last: entry.last || 0, bytes: entry.bytes || 0 });
      }
    }

    if (candidates.length === 0) break;
    candidates.sort((a, b) => a.last - b.last);
    const victim = candidates[0];

    if (victim.type === "mollweide") {
      mollweideImageCache.delete(victim.key);
      heavyObjectCacheBytes = Math.max(0, heavyObjectCacheBytes - victim.bytes);
    } else if (victim.type === "scalar") {
      dataCache.delete(victim.key);
      dataCacheMeta.delete(victim.key);
      dataCacheBytes = Math.max(0, dataCacheBytes - victim.bytes);
    } else if (victim.type === "line-data") {
      fieldLineDataCache.delete(victim.key);
      fieldLineDataCacheMeta.delete(victim.key);
      fieldLineDataCacheBytes = Math.max(0, fieldLineDataCacheBytes - victim.bytes);
    } else if (victim.type === "isosurface") {
      removeIsosurfaceCacheEntry(victim.key, victim.entry);
    } else if (victim.type === "field-lines") {
      removeFieldLineObjectCacheEntry(victim.key, victim.entry);
    }
  }
}

function detachActiveIsosurfaces() {
  for (const mesh of [isoPositiveMesh, isoNegativeMesh]) {
    if (!mesh) continue;
    datasetGroup.remove(mesh);
    mesh.material.dispose();
  }
  isoPositiveMesh = null;
  isoNegativeMesh = null;
  refreshIsosurfaceLegend();
}

function detachActiveFieldLineGroups() {
  for (const key of Object.keys(fieldLineGroups)) {
    if (fieldLineGroups[key]) datasetGroup.remove(fieldLineGroups[key]);
    fieldLineGroups[key] = null;
  }
}

function disposeHeavyPlaybackCaches() {
  heavyCacheGeneration++;
  mollweideBuildPromises.clear(); mollweideImageCache.clear();
  activeMollweideEntry = null; mollweideRequest = null; mollweideOverlay.clear();
  if (typeof clearSpectrumCache === "function") clearSpectrumCache();
  if (typeof clearRadialCache === "function") clearRadialCache();
  isosurfaceBuildPromises.clear();
  fieldLineBuildPromises.clear();
  detachActiveIsosurfaces();
  detachActiveFieldLineGroups();

  for (const entry of isosurfaceObjectCache.values()) {
    entry.positive?.dispose();
    entry.negative?.dispose();
  }
  isosurfaceObjectCache.clear();

  for (const entry of fieldLineObjectCache.values()) {
    for (const group of Object.values(entry.groups || {})) {
      disposeFieldLineGroupResources(group);
    }
  }
  fieldLineObjectCache.clear();
  heavyObjectCacheBytes = 0;
}

function roundedCacheNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Number(number.toPrecision(12)) : null;
}

function getIsosurfaceObjectCacheKey(basePath = dataBasePath) {
  const phiCalc = phiCalculation(params.isoField);
  const source = resolveFieldSource(params.isoField);
  const clip = withFieldGrid({ viewerSource: source }, () => getActiveIsoClipOptions());
  const axisFingerprint = (arr) => {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += (i + 1) * Number(arr[i]);
    return [arr.length, arr[0], arr[arr.length - 1], Number(sum.toPrecision(12))];
  };
  const coordsKey = source.coords
    ? [axisFingerprint(source.coords.r), axisFingerprint(source.coords.theta), axisFingerprint(source.coords.phi)]
    : null;
  return JSON.stringify({
    basePath: String(basePath),
    field: params.isoField,
    phiCalc: phiCalc.mode === "slice" ? null : phiCalc,
    resolution: Math.round(Number(params.isoResolution)),
    showPositive: Boolean(params.showIsoPositive),
    positiveValue: roundedCacheNumber(params.isoPositiveValue),
    showNegative: Boolean(params.showIsoNegative),
    negativeValue: roundedCacheNumber(params.isoNegativeValue),
    fieldSource: [source.basePath, source.meta?.fields?.[source.rawName]],
    clip,
    grid: [
      Number(source.meta?.nr),
      Number(source.meta?.ntheta),
      Number(source.meta?.nphi),
    ],
    coordinates: coordsKey,
    magneticVolumeDomain: params.magneticVolumeDomain,
    fieldDomain: source.meta?.field_domains?.[source.rawName],
  });
}

function getFieldLineObjectCacheKey(basePath = dataBasePath) {
  return JSON.stringify({
    basePath: String(basePath),
    display: params.fieldLineDisplay,
    stride: Math.max(1, Math.round(Number(params.lineStride))),
    separateStrides: Boolean(params.lineSeparateStrides),
    regionStrides: params.lineSeparateStrides ? [params.lineShellStride, params.lineExteriorStride] : null,
    renderMode: params.lineRenderMode,
    tube: [params.lineTubeDiameter, params.lineTubeReference, params.lineTubeMinDiameter,
           params.lineTubeMaxDiameter, params.lineTubeSides, params.lineTubeSimplify,
           params.lineTubeShapeError, params.lineTubeEnergyErrorPercent],
    autoTubeDetail: [params.lineTubeAutoDetail, params.lineTubeAutoMaxShapeError, params.lineTubeAutoMaxEnergyErrorPercent,
      params.lineTubeAutoDetail && params.lineTubeSimplify ? tubeGeometryLimitMiB() : null],
    radius: metadata?.r_outer,
    colourMode: params.lineColourMode,
    polarityColours: [params.linePositiveColor, params.lineNegativeColor],
    colormap: params.lineColormap,
    customColours: params.lineColormap === CUSTOM_COLOURMAP
      ? [params.customColourLow, params.customColourHigh]
      : null,
    scale: params.lineScale,
    transform: params.lineValueTransform,
    minimum: roundedCacheNumber(params.lineMin),
    maximum: roundedCacheNumber(params.lineMax),
    files: metadata?.field_lines || {},
  });
}

async function buildIsosurfaceObjectCacheEntry(context = captureRenderContext()) {
  const field = await loadDisplayField(context.params.isoField, context, { requireCurrentContext: false });
  let positive = null, negative = null;
  try {
    if (context.params.showIsoPositive) positive = await buildIsosurfaceInBackground(context, field, Number(context.params.isoPositiveValue));
    if (context.params.showIsoNegative) negative = await buildIsosurfaceInBackground(context, field, Number(context.params.isoNegativeValue));
    return { positive, negative,
      triangleCount: (((positive?.index ? positive.index.count : positive?.attributes.position?.count) || 0)
        + ((negative?.index ? negative.index.count : negative?.attributes.position?.count) || 0)) / 3,
      clipped: Boolean(context.params.isoClipWithMeridian),
      bytes: geometryMemoryBytes(positive) + geometryMemoryBytes(negative), last: ++cacheAccessCounter };
  } catch (error) {
    positive?.dispose(); negative?.dispose();
    throw error;
  }
}

async function ensureIsosurfaceObjectCacheEntry(context = captureRenderContext()) {
  const key = withCapturedRenderContext(context, () => getIsosurfaceObjectCacheKey());
  let entry = isosurfaceObjectCache.get(key);
  if (!entry) {
    let pending = isosurfaceBuildPromises.get(key);
    if (!pending) {
      const generation = heavyCacheGeneration;
      pending = (async () => {
        const built = await buildIsosurfaceObjectCacheEntry(context);
        if (generation !== heavyCacheGeneration) {
          built.positive?.dispose();
          built.negative?.dispose();
          throw new DOMException("Isosurface build superseded", "AbortError");
        }
        built.key = key;
        isosurfaceObjectCache.set(key, built);
        heavyObjectCacheBytes += built.bytes || 0;
        enforceCacheMemoryLimit({ type: "isosurface", key });
        return built;
      })().finally(() => {
        if (isosurfaceBuildPromises.get(key) === pending) isosurfaceBuildPromises.delete(key);
      });
      isosurfaceBuildPromises.set(key, pending);
    }
    entry = await pending;
  } else {
    entry.last = ++cacheAccessCounter;
  }
  return entry;
}

function tubeGeometryLimitMiB(settings = params) {
  if (settings.lineTubeCustomMemoryLimit !== true) return TUBE_MEMORY_LIMITS.defaultMiB;
  const value = Number(settings.lineTubeMemoryLimitMiB);
  return Number.isFinite(value) && value > 0
    ? Math.round(clamp(value, TUBE_MEMORY_LIMITS.minMiB, TUBE_MEMORY_LIMITS.maxMiB))
    : TUBE_MEMORY_LIMITS.defaultMiB;
}

function checkTubeGeometryBudget(bytes, renderParams = params) {
  // Memory is a live session preference, even when an earlier request captured
  // different rendering settings. Check before allocating, also on cache reuse.
  const limitMiB = tubeGeometryLimitMiB();
  if (!Number.isFinite(bytes) || bytes > limitMiB * 1024 ** 2) {
    throw new Error(`B² tubes exceed the geometry budget: estimated ${(bytes / 1024 ** 2).toFixed(1)} MiB, limit ${limitMiB} MiB. `
      + `${renderParams.lineTubeSimplify ? "Increase the simplification error limits, " : "Enable Simplify tubes, "}`
      + "increase Line stride, reduce Tube sides, or raise Tube memory → Custom limit → Limit (MiB).");
  }
}

function checkFieldLineEntryBudget(entry, renderParams = params) {
  if (renderParams.lineRenderMode !== "b2-tubes") return;
  checkTubeGeometryBudget(Object.values(entry.groups).reduce((sum, group) =>
    sum + (group.userData.tubeEstimatedBytes || 0), 0), renderParams);
}

async function buildFieldLineObjectCacheEntry(context = captureRenderContext()) {
  const availableModes = getAvailableFieldLineModes(context.metadata);
  if (availableModes.length === 0) {
    return { groups: {}, strengthRange: null, bytes: 0, last: ++cacheAccessCounter };
  }

  if (!availableModes.includes(context.params.fieldLineDisplay)) {
    context.params.fieldLineDisplay = availableModes[0];
  }

  const modesToLoad = context.params.fieldLineDisplay === "both"
    ? ["shell", "exterior"]
    : [context.params.fieldLineDisplay];

  const groups = {};
  let allLoadedLines = [];
  let sharedRange = null;

  try {
    const linesByMode = {};
    for (const mode of modesToLoad) {
      if (!availableModes.includes(mode)) continue;
      linesByMode[mode] = await loadLinesForMode(mode, context);
    }
    if (context.params.lineRenderMode === "b2-tubes" && context.metadata.fields?.Babs
        && (linesByMode.shell || []).some(line => !Array.isArray(line.strength))) {
      const strength = await withCapturedRenderContext(context, () => loadField("Babs"));
      linesByMode.shell = withCapturedRenderContext(context, () => linesByMode.shell.map(line => {
        if (Array.isArray(line.strength)) return line;
        return { ...line, strength_source: "viewer_grid_Babs",
          strength: (line.points || []).map(p => Array.isArray(p) && p.length >= 3
            ? sampleVolumeNearest(strength, p[0], p[1], p[2]) : NaN) };
      }));
    }
    let selected = selectFieldLinesByStride(linesByMode, context.params.lineSeparateStrides
      ? { shell: context.params.lineShellStride, exterior: context.params.lineExteriorStride }
      : context.params.lineStride);
    let tubeDetail = null;
    const originalPointCounts = Object.fromEntries(Object.entries(selected).map(([mode, lines]) =>
      [mode, lines.reduce((sum, line) => sum + (line.points?.length || 0), 0)]));
    const allModeLines = Object.values(linesByMode).flat();
    sharedRange = allModeLines.length > 0
      ? withCapturedRenderContext(context, () => getFieldLineRange(allModeLines)) : null;
    const tubeReference = Number(context.params.lineTubeReference) > 0
      ? Number(context.params.lineTubeReference) : peakLineStrength(allModeLines) || 1;
    if (context.params.lineRenderMode === "b2-tubes") {
      tubeDetail = await prepareTubeLinesInBackground(selected, context);
      selected = tubeDetail.selected;
      checkTubeGeometryBudget(tubeDetail.bytes, context.params);
    }
    for (const [mode, lines] of Object.entries(linesByMode)) {
      const geometries = context.params.lineRenderMode === "b2-tubes"
        ? await buildTubeGeometriesInBackground(lines, selected[mode], context, tubeReference, sharedRange) : null;
      let group;
      try {
        checkTubeGeometryBudget(context.params.lineRenderMode === "b2-tubes" ? tubeDetail.bytes : 0, context.params);
        group = withCapturedRenderContext(context, () => makeFieldLineGroup(lines, mode, selected[mode], tubeReference, geometries, sharedRange));
      } catch (error) {
        geometries?.forEach(geometry => geometry?.dispose());
        throw error;
      }
      if (tubeDetail) group.userData.tubeDetail = { shapeError: tubeDetail.shapeError,
        energyErrorPercent: tubeDetail.energyErrorPercent, automatic: tubeDetail.automatic };
      group.userData.tubeOriginalPoints = originalPointCounts[mode];
      group.userData.tubePoints = selected[mode].reduce((sum, line) => sum + (line.points?.length || 0), 0);
      group.userData.tubeEstimatedBytes = estimateTubeBytes(selected[mode], context.params.lineTubeSides);
      group.userData.tubeSimplified = Boolean(context.params.lineTubeSimplify);
      group.visible = false;
      groups[mode] = group;
      allLoadedLines = allLoadedLines.concat(group.userData.lines || []);
    }
  } catch (error) {
    for (const group of Object.values(groups)) disposeFieldLineGroupResources(group);
    throw error;
  }

  return {
    groups,
    strengthRange: allLoadedLines.length > 0 ? sharedRange : null,
    bytes: Object.values(groups).reduce((sum, group) => sum + object3DMemoryBytes(group), 0),
    last: ++cacheAccessCounter,
  };
}

async function ensureFieldLineObjectCacheEntry(context = captureRenderContext()) {
  const key = withCapturedRenderContext(context, () => getFieldLineObjectCacheKey());
  let entry = fieldLineObjectCache.get(key);
  if (!entry) {
    let pending = fieldLineBuildPromises.get(key);
    if (!pending) {
      const generation = heavyCacheGeneration;
      pending = (async () => {
        const built = await buildFieldLineObjectCacheEntry(context);
        if (generation !== heavyCacheGeneration) {
          for (const group of Object.values(built.groups)) disposeFieldLineGroupResources(group);
          throw new DOMException("Field-line build superseded", "AbortError");
        }
        built.key = key;
        fieldLineObjectCache.set(key, built);
        heavyObjectCacheBytes += built.bytes || 0;
        enforceCacheMemoryLimit({ type: "field-lines", key });
        return built;
      })().finally(() => {
        if (fieldLineBuildPromises.get(key) === pending) fieldLineBuildPromises.delete(key);
      });
      fieldLineBuildPromises.set(key, pending);
    }
    entry = await pending;
  } else {
    entry.last = ++cacheAccessCounter;
  }
  checkFieldLineEntryBudget(entry, context.params);
  return entry;
}

async function preloadHeavyObjectsForFrame(basePath, frameMetadata) {
  const preloadMollweide = Boolean(params.showMollweide);
  const preloadIsosurfaces = Boolean(
    params.showIsosurfaces && !params.sequenceDeferIsosurfaces
  );
  const preloadFieldLines = Boolean(
    params.showFieldLines && !params.sequenceDeferFieldLines
  );

  if (!preloadIsosurfaces && !preloadFieldLines && !preloadMollweide) {
    return { isosurfaces: false, fieldLines: false, mollweide: false };
  }

  const frameCoords = await loadCoordinatesForBase(basePath, frameMetadata);
  const context = captureRenderContext(basePath, frameMetadata, frameCoords);
  if (preloadIsosurfaces) await ensureIsosurfaceObjectCacheEntry(context);
  if (preloadFieldLines) await ensureFieldLineObjectCacheEntry(context);
  if (preloadMollweide) await ensureMollweideCacheEntry(context);
  return {
    isosurfaces: preloadIsosurfaces,
    fieldLines: preloadFieldLines,
    mollweide: preloadMollweide,
  };
}

function enforceDataCacheLimit() {
  enforceCacheMemoryLimit();
}

function clearLoadedDataCaches(showMessage = false) {
  longitudeAverageCache.clear();
  disposeHeavyPlaybackCaches();
  dataCache.clear();
  dataCacheMeta.clear();
  jsonCache.clear();
  fieldLineDataCache.clear();
  fieldLineDataCacheMeta.clear();
  dataCacheBytes = 0;
  fieldLineDataCacheBytes = 0;
  heavyObjectCacheBytes = 0;
  if (showMessage) setStatus("Dataset/sequence cache cleared.");
}


async function fetchJsonStrict(url, label) {
  if (jsonCache.has(url)) return jsonCache.get(url);

  const response = await fetchDatasetResource(url);
  if (!response.ok) {
    releaseDatasetResponse(response);
    throw Object.assign(new Error(`${label} could not be read at ${url} (HTTP ${response.status}).${response.deepDatasetError ? ` ${response.deepDatasetError}` : ""}`), { status: response.status });
  }
  const raw = await readDatasetResponse(response, "text");
  const trimmed = raw.trim();
  if (trimmed.startsWith("<!doctype") || trimmed.startsWith("<html") || trimmed.startsWith("<")) {
    throw new Error(
      `${label} at ${url} returned HTML instead of JSON. ` +
      `For an absolute local path, run npm run dev or npm run preview, or use Select primary folder. Check that metadata.json exists directly inside the selected path.`
    );
  }
  try {
    const parsed = JSON.parse(raw);
    jsonCache.set(url, parsed);
    return parsed;
  } catch (err) {
    throw new Error(`${label} at ${url} is not valid JSON: ${err.message}`);
  }
}

function normaliseSequenceFramePathForRoot(path, rootPath = datasetRootPath) {
  let p = String(path || "").trim().replace(/\\/g, "/");
  p = p.replace(/^\/+/, "");
  p = p.replace(/^public\//, "");

  // Accept sequence.json entries written either as relative paths
  // (frames/state03100) or mistakenly as dataset-prefixed paths
  // (data_run2/frames/state03100, public/data_run2/frames/state03100).
  const rootNoSlash = normaliseDatasetRoot(rootPath).replace(/^\/+/, "");
  if (rootNoSlash && p.startsWith(`${rootNoSlash}/`)) {
    p = p.slice(rootNoSlash.length + 1);
  }

  // Backward compatibility for the original default public/data root.
  p = p.replace(/^data\//, "");
  return p;
}

function normaliseSequenceFramePath(path) {
  return normaliseSequenceFramePathForRoot(path, datasetRootPath);
}

async function fetchSequenceIndexForRoot(rootPath, optional = true) {
  try {
    const index = await fetchJsonStrict(
      dataUrlForBase(rootPath, "sequence.json"),
      "sequence.json"
    );
    if (Array.isArray(index.frames)) {
      index.frames = index.frames.map((frame) => ({
        ...frame,
        path: normaliseSequenceFramePathForRoot(frame.path, rootPath),
        metadata: normaliseSequenceFramePathForRoot(
          frame.metadata || `${frame.path}/metadata.json`,
          rootPath
        ),
      }));
    }
    return index;
  } catch (err) {
    // Only a missing sequence means this is a single snapshot. Failed
    // downloads and malformed sequence JSON must retain their real error.
    if (!optional || err?.status !== 404) throw err;
    return null;
  }
}

async function loadSequenceIndex(silent = false) {
  try {
    sequenceIndex = await fetchSequenceIndexForRoot(datasetRootPath, false);

    const n = Array.isArray(sequenceIndex.frames) ? sequenceIndex.frames.length : 0;
    if (n > 0) {
      params.sequenceFrame = clamp(Math.round(params.sequenceFrame), 0, n - 1);
      normaliseSequencePlaybackRange();
      params.sequencePngFirst = clamp(Math.round(params.sequencePngFirst), 0, n - 1);
      const requestedLast = Number(params.sequencePngLast);
      params.sequencePngLast = Number.isFinite(requestedLast) && requestedLast > 0
        ? clamp(Math.round(requestedLast), 0, n - 1)
        : n - 1;
      refreshSequenceControllers();
      if (!silent) setStatus(`Loaded sequence with ${n} frames from ${datasetRootPath}.`);
    }
    return sequenceIndex;
  } catch (err) {
    console.warn("Could not load sequence.json", err);
    sequenceIndex = null;
    if (!silent) setStatus(`Could not load sequence: ${err.message}`, { level: "error" });
    return null;
  }
}


async function reloadSequenceIndex() {
  jsonCache.delete(dataUrlForBase(datasetRootPath, "sequence.json"));
  await loadSequenceIndex(false);
  buildGui();
}

function refreshSequenceControllers() {
  for (const controller of sequenceControllers) controller.updateDisplay();
}


function getPreloadFieldRequests(meta) {
  const requests = new Map();
  const nr = Number(meta.nr);
  const nt = Number(meta.ntheta);
  const np = Number(meta.nphi);
  const volumeLength = nr * nt * np;
  const surfaceLength = nt * np;

  function addVolume(fieldName) {
    fieldName = phiCalculation(fieldName).name;
    if (!fieldName || !meta.fields?.[fieldName]) return;
    requests.set(meta.fields[fieldName], volumeLength);
  }

  function addCmb(fieldName) {
    if (!fieldName) return;
    if (!/^PHI:([1-4])$/.test(String(fieldName))) {
      const surfaceInfo = meta.surface_fields?.[fieldName];
      if (surfaceInfo?.surface === "cmb" && surfaceInfo.file) {
        requests.set(surfaceInfo.file, surfaceLength);
        return;
      }
    }
    addVolume(fieldName);
  }

  function addEarth(fieldName) {
    if (!fieldName) return;
    const surfaceInfo = meta.surface_fields?.[fieldName];
    if (surfaceInfo?.surface === "earth" && surfaceInfo.file) {
      requests.set(surfaceInfo.file, surfaceLength);
    }
  }

  if (params.showCMB) addCmb(params.cmbField);
  if (params.showMollweide) {
    const isPhi = /^PHI:([1-4])$/.test(String(params.mollweideField || ""));
    const mapField = phiCalculation(params.mollweideField).name;
    if (!isSecondaryFieldName(mapField)) {
      const surface = isPhi ? null : meta.surface_fields?.[mapField];
      if (surface?.file) requests.set(surface.file, surfaceLength);
      else addVolume(mapField);
    }
  }
  if (params.showEarthSurface && params.earthDisplayMode === "magnetic") addEarth(params.earthField);
  if (params.showICB) addVolume(params.icbField);
  if (params.showRadialSurface) addVolume(params.radialField);
  if (params.showEquator) addVolume(params.equatorField);
  if (params.showEquator2) addVolume(params.equator2Field);
  if (params.showMeridian) addVolume(params.meridianField);
  if (params.showMeridian && meridianSidesAreIndependent("meridian")) addVolume(params.meridianLeftField);
  if (params.showMeridian2) addVolume(params.meridian2Field);
  if (params.showMeridian2 && meridianSidesAreIndependent("meridian2")) addVolume(params.meridian2LeftField);
  if (params.showIsosurfaces) addVolume(params.isoField);

  return [...requests.entries()].map(([filename, expectedLength]) => ({ filename, expectedLength }));
}

async function preloadSequenceFrames(options = {}) {
  if (!sequenceIndex || !Array.isArray(sequenceIndex.frames) || sequenceIndex.frames.length === 0) {
    await loadSequenceIndex(false);
  }
  if (!sequenceIndex || !Array.isArray(sequenceIndex.frames) || sequenceIndex.frames.length === 0) return;
  const preloadEpoch = renderEpoch;
  const preloadIndex = sequenceIndex;
  const preloadRoot = datasetRootPath;

  const range = normaliseSequencePlaybackRange();
  if (range.count <= 0) return;
  const start = sequenceFrameInPlaybackRange(params.sequenceFrame)
    ? Math.round(params.sequenceFrame)
    : range.first;
  const requestedFrameCount = options.frameCount !== undefined
    ? options.frameCount
    : params.sequenceMaxCachedFrames;
  const maxFrames = sequencePreloadFrameCount(requestedFrameCount);

  const heavyDescription = [
    params.showIsosurfaces && !params.sequenceDeferIsosurfaces ? "isosurfaces" : null,
    params.showFieldLines && !params.sequenceDeferFieldLines ? "field lines" : null,
  ].filter(Boolean).join(" + ");

  setStatus(
    `Preloading ${maxFrames} selected sequence frames`
    + `${heavyDescription ? ` with ${heavyDescription}` : ""}...`
  );

  let loadedFiles = 0;
  let preparedIsosurfaces = 0;
  let preparedFieldLines = 0;
  let preparedMaps = 0;

  for (let k = 0; k < maxFrames; k++) {
    if (preloadEpoch !== renderEpoch) return;
    const i = sequenceFrameAtRangeOffset(k, start);
    const frame = preloadIndex.frames[i];
    const basePath = sequenceFrameBasePathForRoot(preloadRoot, frame);
    const meta = await loadMetadataForBase(basePath);
    await loadCoordinatesForBase(basePath, meta);
    if (preloadEpoch !== renderEpoch) return;

    const requests = getPreloadFieldRequests(meta);
    for (const req of requests) {
      await loadFloat32ForBase(basePath, req.filename, req.expectedLength);
      if (preloadEpoch !== renderEpoch) return;
      loadedFiles++;
    }

    const prepared = await preloadHeavyObjectsForFrame(basePath, meta);
    if (preloadEpoch !== renderEpoch) return;
    if (prepared.isosurfaces) preparedIsosurfaces++;
    if (prepared.fieldLines) preparedFieldLines++;
    if (prepared.mollweide) preparedMaps++;

    refreshSequenceControllers();
    setStatus(
      `Preloaded ${k + 1}/${maxFrames} selected frames, ${loadedFiles} arrays`
      + `${preparedIsosurfaces ? `, ${preparedIsosurfaces} isosurfaces` : ""}`
      + `${preparedFieldLines ? `, ${preparedFieldLines} field-line sets` : ""}`
      + `${preparedMaps ? `, ${preparedMaps} Mollweide maps` : ""}`
      + `; cache=${formatBytes(totalCacheBytes())}.`
    );

    if (!document.hidden && !videoState.offline) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    } else {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
  }

  setStatus(
    `Preload complete: ${maxFrames} selected frames`
    + `${preparedIsosurfaces ? `, ${preparedIsosurfaces} isosurfaces` : ""}`
    + `${preparedFieldLines ? `, ${preparedFieldLines} field-line sets` : ""}`
    + `${preparedMaps ? `, ${preparedMaps} Mollweide maps` : ""}`
    + `; combined cache=${formatBytes(totalCacheBytes())}.`
  );
}

async function preloadEntireSequence() {
  if (!sequenceIndex) await loadSequenceIndex(false);
  const range = normaliseSequencePlaybackRange();
  if (range.count <= 0) return;
  params.sequenceMaxCachedFrames = range.count;
  refreshSequenceControllers();
  await preloadSequenceFrames({ frameCount: range.count });
}

function setDeferredSequenceObjectVisibility(hidden) {
  const hideIsosurfaces = Boolean(hidden && params.sequenceDeferIsosurfaces);
  const hideFieldLines = Boolean(hidden && params.sequenceDeferFieldLines);
  deferredSequenceObjectsHidden = hideIsosurfaces || hideFieldLines;

  if (isoPositiveMesh) {
    isoPositiveMesh.visible = !hideIsosurfaces && params.showIsosurfaces && params.showIsoPositive;
  }
  if (isoNegativeMesh) {
    isoNegativeMesh.visible = !hideIsosurfaces && params.showIsosurfaces && params.showIsoNegative;
  }

  const requested = params.fieldLineDisplay;
  for (const [mode, group] of Object.entries(fieldLineGroups)) {
    if (!group) continue;
    group.visible = !hideFieldLines
      && params.showFieldLines
      && (requested === "both" || requested === mode);
  }

  refreshIsosurfaceLegend();
  if (hideFieldLines) hideFieldLineColourbar();
  if (typeof requestRender === "function") requestRender();
}

async function refreshDeferredSequenceObjects() {
  if (params.showIsosurfaces && params.sequenceDeferIsosurfaces) await rebuildIsosurfaces();
  if (params.showFieldLines && params.sequenceDeferFieldLines) await loadFieldLines();
  setDeferredSequenceObjectVisibility(false);
  updateVisibility();
}

function assertVisibleFrameFields(frameNumber, overrides = null) {
  const selected = [
    [params.showCMB, "cmbField", "CMB"],
    [params.showICB && metadata.has_inner_core !== false, "icbField", "ICB"],
    [params.showRadialSurface, "radialField", "Radial surface"],
    [params.showEquator, "equatorField", "Equatorial slice 1"],
    [params.showEquator2, "equator2Field", "Equatorial slice 2"],
    [params.showMeridian, "meridianField", "Meridional slice 1"],
    [params.showMeridian && params.meridianIndependentSides, "meridianLeftField", "Meridional slice 1 left"],
    [params.showMeridian2, "meridian2Field", "Meridional slice 2"],
    [params.showMeridian2 && params.meridian2IndependentSides, "meridian2LeftField", "Meridional slice 2 left"],
    [params.showIsosurfaces, "isoField", "Isosurfaces"],
    [params.showMollweide, "mollweideField", "Mollweide map"],
    [params.showEarthSurface && params.earthDisplayMode === "magnetic", "earthField", "Planet magnetic surface"],
  ];
  const missing = selected.filter(([visible, key]) => visible && !validFieldForState(key, params[key]))
    .map(([, key, label]) => {
      const value = params[key], calculator = /^PHI:([1-4])$/.exec(value);
      const source = calculator ? ` (${params[`phiAvg${calculator[1]}Field`]})` : "";
      return `${label}: ${value}${source}`;
    });
  const spec = overrides?.spectrum && typeof overrides.spectrum === "object"
    ? overrides.spectrum
    : (typeof spectrumState !== "undefined" ? spectrumState : null);
  if (spec && spec.show && typeof getSpectrumFieldOptions === "function") {
    const specAvailable = Object.values(getSpectrumFieldOptions());
    for (const [label, rawValue] of [
      ["Spectrum", spec.field],
      ["Spectrum compare", spec.compareField],
    ]) {
      const value = rawValue ? canonicalScalarFieldName(rawValue) : "";
      if (!value || specAvailable.includes(value)) continue;
      const calculator = /^PHI:([1-4])$/.exec(value);
      const source = calculator ? ` (${params[`phiAvg${calculator[1]}Field`]})` : "";
      missing.push(`${label}: ${value}${source}`);
    }
  }
  const rad = overrides?.radial && typeof overrides.radial === "object"
    ? overrides.radial
    : (typeof radialState !== "undefined" ? radialState : null);
  if (rad && rad.show && typeof getRadialFieldOptions === "function") {
    const radAvailable = Object.values(getRadialFieldOptions());
    for (const num of [1, 2, 3]) {
      if (!rad[`p${num}Enabled`]) continue;
      const rawValue = rad.syncField ? rad.p1Field : rad[`p${num}Field`];
      const value = rawValue ? canonicalScalarFieldName(rawValue) : "";
      if (!value || radAvailable.includes(value)) continue;
      const calculator = /^PHI:([1-4])$/.exec(value);
      const source = calculator ? ` (${params[`phiAvg${calculator[1]}Field`]})` : "";
      missing.push(`Radial profile ${num}: ${value}${source}`);
    }
  }
  if (missing.length) throw new Error(`Frame ${frameNumber} is missing selected fields: ${missing.join("; ")}. `
    + "The previous frame and field selections were kept. Choose an available field or hide the affected layer.");
}

async function loadFrameByIndex(index, options = {}) {
  if (sequenceFrameLoading) return false;
  sequenceFrameLoading = true;
  let operationEpoch = renderEpoch;
  const previous = {
    dataBasePath,
    metadata,
    coords,
    sequenceFrame: params.sequenceFrame,
  };
  let committed = false;

  try {
    if (!sequenceIndex || !Array.isArray(sequenceIndex.frames) || sequenceIndex.frames.length === 0) {
      await loadSequenceIndex(false);
    }
    if (!sequenceIndex || !Array.isArray(sequenceIndex.frames) || sequenceIndex.frames.length === 0) return false;

    const displayedFrame = sequenceIndex.frames.findIndex(frame => sequenceFrameBasePath(frame) === dataBasePath);
    if (displayedFrame >= 0) previous.sequenceFrame = displayedFrame;
    const n = sequenceIndex.frames.length;
    const i = clamp(Math.round(index), 0, n - 1);
    const frame = sequenceIndex.frames[i];
    const candidateBasePath = sequenceFrameBasePath(frame);
    const candidateMetadata = await loadMetadataForBase(candidateBasePath);
    validateDatasetMetadata(candidateMetadata, `metadata.json for frame ${i}`);
    const candidateCoords = await loadCoordinatesForBase(candidateBasePath, candidateMetadata);
    validateDatasetCoordinates(candidateCoords, candidateMetadata, `coordinates for frame ${i}`);
    if (operationEpoch !== renderEpoch) return false;
    // Validate only displayed layers, before changing the active dataset. A
    // stale hidden selection must never reset unrelated fields to defaults.
    withCapturedRenderContext(captureRenderContext(candidateBasePath, candidateMetadata, candidateCoords),
      () => assertVisibleFrameFields(i + 1));
    const gridUnchanged = previous.metadata
      && samePlaybackGrid(previous.metadata, candidateMetadata, previous.coords, candidateCoords);

    invalidateRenderRequests();
    operationEpoch = renderEpoch;
    dataBasePath = candidateBasePath;
    metadata = candidateMetadata;
    coords = candidateCoords;
    params.sequenceFrame = i;
    refreshSequenceControllers();
    committed = true;

    const playbackUpdate = options.playback === true || (params.sequencePlaying && !options.forceHeavy);
    const includeHeavy = options.includeHeavy !== undefined
      ? Boolean(options.includeHeavy)
      : (options.forceHeavy === true || !playbackUpdate);

    // During playback, each expensive object is controlled independently:
    // defer=true  -> keep it hidden and rebuild after pausing;
    // defer=false -> rebuild it for every sequence frame.
    const refreshIsosurfaces = includeHeavy
      || (playbackUpdate && !params.sequenceDeferIsosurfaces);
    const refreshFieldLines = includeHeavy
      || (playbackUpdate && !params.sequenceDeferFieldLines);

    if (playbackUpdate) {
      setDeferredSequenceObjectVisibility(true);
    }

    await rebuildAllMeshes({
      visibleOnly: true,
      reuseGeometry: gridUnchanged,
      includeHeavy: refreshIsosurfaces,
      skipEarthUpdate: Boolean(options.skipEarthUpdate) && params.earthDisplayMode !== "magnetic",
    });
    if (operationEpoch !== renderEpoch) return false;

    if (params.showFieldLines && refreshFieldLines) {
      await loadFieldLines();
    }
    if (operationEpoch !== renderEpoch) return false;

    updateVisibility();
    if (playbackUpdate) setDeferredSequenceObjectVisibility(true);
    setStatus(`Frame ${i + 1}/${n}: ${frame.label || frame.state_number || i}; cache=${formatBytes(totalCacheBytes())}`);
    return true;
  } catch (err) {
    if (operationEpoch !== renderEpoch || err?.name === "AbortError") return false;
    console.error("Could not load sequence frame", err);
    params.sequenceFrame = previous.sequenceFrame;
    if (committed) {
      dataBasePath = previous.dataBasePath;
      metadata = previous.metadata;
      coords = previous.coords;
      // Frame loading never changes field selections. Do not overwrite a
      // newer user selection made while the failed frame was loading.
      try {
        await rebuildAllMeshes({ visibleOnly: true, reuseGeometry: false, includeHeavy: true });
        await loadFieldLines();
        updateVisibility();
      } catch (restoreError) {
        console.error("Could not restore the preceding sequence frame", restoreError);
      }
    }
    refreshSequenceControllers();
    setStatus(`Could not load sequence frame: ${err?.message || err}`, { level: "error" });
    return false;
  } finally {
    sequenceFrameLoading = false;
    if (typeof requestRender === "function") requestRender();
  }
}

function scheduleNextSequenceFrame() {
  if (!params.sequencePlaying || sequencePngExportActive) return;
  const delayMs = 1000 / Math.max(0.1, Number(params.sequenceFps));
  sequenceTimer = window.setTimeout(async () => {
    sequenceTimer = null;
    if (!params.sequencePlaying) return;
    const range = normaliseSequencePlaybackRange();
    if (range.count <= 0) return;
    const current = Math.round(params.sequenceFrame);
    const next = sequenceFrameInPlaybackRange(current)
      ? sequenceFrameAtRangeOffset(1, current)
      : range.first;
    const loaded = await loadFrameByIndex(next, { playback: true, skipEarthUpdate: true });
    if (!loaded) {
      pauseSequence(false);
      // Keep loadFrameByIndex's specific missing-field/read error visible.
      return;
    }
    scheduleNextSequenceFrame();
  }, delayMs);
}

async function playSequence(options = {}) {
  if (!sequenceIndex) await loadSequenceIndex(false);
  if (!sequenceIndex || !Array.isArray(sequenceIndex.frames) || sequenceIndex.frames.length === 0) return;

  pauseSequence(false);
  const range = normaliseSequencePlaybackRange();
  if (range.count <= 0) return;

  if (!sequenceFrameInPlaybackRange(params.sequenceFrame)) {
    if (!await loadFrameByIndex(range.first, { playback: true, skipEarthUpdate: true })) return;
  }

  if (!options.skipPreload) {
    await preloadSequenceFrames({ automatic: true });
  }

  params.sequencePlaying = true;
  setDeferredSequenceObjectVisibility(true);
  scheduleNextSequenceFrame();
  setStatus(
    `Playing frames ${range.first}-${range.last} at ${params.sequenceFps} fps; `
    + `requested ${sequencePreloadFrameCount()} preloaded frames; cache=${formatBytes(totalCacheBytes())}.`
  );
}

function pauseSequence(refreshHeavy = true) {
  if (sequenceTimer) {
    window.clearTimeout(sequenceTimer);
    sequenceTimer = null;
  }
  const wasPlaying = params.sequencePlaying;
  params.sequencePlaying = false;
  if (refreshHeavy && (wasPlaying || deferredSequenceObjectsHidden) && !sequencePngExportActive) {
    refreshDeferredSequenceObjects().catch((err) => {
      console.error(err);
      setStatus(`Could not refresh deferred objects: ${err.message}`, { level: "error" });
    });
  }
}

function stripLegacyCpsMetadata(meta) {
  if (!meta || typeof meta !== "object") return meta;
  if (meta.parameters && typeof meta.parameters === "object") {
    delete meta.parameters.Cps;
    delete meta.parameters.cps;
  }
  if (typeof meta.title === "string") {
    meta.title = meta.title
      .replace(/(?:^|,\s*)Cps\s*=\s*[^,|]+(?:,\s*)?/gi, (match) => match.startsWith(",") ? ", " : "")
      .replace(/^,\s*|,\s*$/g, "")
      .replace(/,\s*,/g, ", ");
  }
  return meta;
}

function normaliseScalarFieldMetadata(meta) {
  if (!meta?.fields) return meta;
  if (Number(meta.scalar_naming_version) >= 2) return meta;
  const result = { ...meta };
  for (const key of ["fields", "ranges", "field_domains"]) {
    if (!meta[key]) continue;
    result[key] = { ...meta[key] };
    for (const [alias, canonical] of [["C_nom0", "Cnom0"], ["Comp_nom0", "Compnom0"]]) {
      if (!Object.prototype.hasOwnProperty.call(result[key], alias)) continue;
      if (!Object.prototype.hasOwnProperty.call(result[key], canonical)) {
        result[key][canonical] = result[key][alias];
      }
      delete result[key][alias];
    }
  }
  return result;
}

function canonicalScalarFieldName(name) {
  // Includes labelled secondary fields, e.g. D2:Comp_nom0.
  const value = String(name);
  const targetMetadata = isSecondaryFieldName(value) ? secondaryDataset?.metadata : metadata;
  if (Number(targetMetadata?.scalar_naming_version) >= 2) return value;
  return value.replace(/(^|:)(C|Comp)_nom0$/, "$1$2nom0");
}

function migrateLegacyScalarFieldName(name) {
  const value = String(name);
  const separator = value.indexOf(":");
  const prefix = separator >= 0 ? value.slice(0, separator + 1) : "";
  const raw = separator >= 0 ? value.slice(separator + 1) : value;
  const targetMetadata = separator >= 0 ? secondaryDataset?.metadata : metadata;
  if (Number(targetMetadata?.scalar_naming_version) < 2) return value;
  const direct = {
    C: "T", Comp: "C", Cnom0: "T_nom0", C_nom0: "T_nom0",
    Compnom0: "C_nom0", Comp_nom0: "C_nom0",
    C_phiavg: "T_phiavg", Comp_phiavg: "C_phiavg",
    N2: "N2_nom0", N2_full: "N2",
  };
  if (Object.prototype.hasOwnProperty.call(direct, raw)) return prefix + direct[raw];
  const gradient = raw.match(/^grad_(r|theta|phi|s|z)(C|Comp)(_full)?$/);
  if (!gradient) return value;
  const scalar = gradient[2] === "C" ? "T" : "C";
  return `${prefix}grad_${gradient[1]}${scalar}${gradient[3] ? "" : "_nom0"}`;
}

async function loadMetadataForBase(basePath) {
  const meta = await fetchJsonStrict(dataUrlForBase(basePath, "metadata.json"), "metadata.json");
  return normaliseScalarFieldMetadata(stripLegacyCpsMetadata(meta));
}

async function loadMetadata() {
  return await loadMetadataForBase(dataBasePath);
}

async function loadCoordinatesForBase(basePath, meta) {
  if (meta?.coordinates === undefined || meta?.coordinates === null) {
    const uniform = uniformDatasetCoordinates(meta);
    validateDatasetCoordinates(uniform, meta, "uniform coordinates");
    return uniform;
  }
  if (typeof meta.coordinates !== "string" || !meta.coordinates.trim()) {
    throw new Error("metadata.coordinates must name a coordinates JSON file.");
  }

  const url = dataUrlForBase(basePath, meta.coordinates);
  if (jsonCache.has(url)) {
    const cached = jsonCache.get(url);
    validateDatasetCoordinates(cached, meta, url);
    return cached;
  }

  const response = await fetchDatasetResource(url);
  if (!response.ok) {
    releaseDatasetResponse(response);
    throw new Error(`Required coordinates could not be loaded: ${url} (HTTP ${response.status}).`);
  }

  const raw = await readDatasetResponse(response, "json");
  const parsed = {
    r: Array.isArray(raw.r) ? raw.r : null,
    theta: Array.isArray(raw.theta) ? raw.theta : null,
    phi: Array.isArray(raw.phi) ? raw.phi : null,
  };
  validateDatasetCoordinates(parsed, meta, url);
  jsonCache.set(url, parsed);
  return parsed;
}

async function loadCoordinates() {
  coords = await loadCoordinatesForBase(dataBasePath, metadata);
}

function normaliseDatasetLabel(label) {
  const raw = String(label || "D2").trim();
  const clean = raw.replace(/[:\s]+/g, "_").replace(/[^A-Za-z0-9_.-]/g, "_");
  return clean || "D2";
}

function secondaryPrefix() {
  return `${normaliseDatasetLabel(params.secondaryDatasetLabel)}:`;
}

function isSecondaryFieldName(fieldName) {
  return secondaryDataset && String(fieldName || "").startsWith(secondaryPrefix());
}

function rawSecondaryFieldName(fieldName) {
  return String(fieldName || "").slice(secondaryPrefix().length);
}

function prefixedSecondaryFieldName(rawName) {
  return `${secondaryPrefix()}${rawName}`;
}

function primaryGridSignature(meta) {
  return {
    nr: Number(meta?.nr),
    ntheta: Number(meta?.ntheta),
    nphi: Number(meta?.nphi),
  };
}

function sameGridSignature(a, b) {
  const aa = primaryGridSignature(a);
  const bb = primaryGridSignature(b);
  return aa.nr === bb.nr && aa.ntheta === bb.ntheta && aa.nphi === bb.nphi;
}

function sameCoordinateArrays(a, b) {
  for (const axis of ["r", "theta", "phi"]) {
    if (!Array.isArray(a?.[axis]) || !Array.isArray(b?.[axis]) || a[axis].length !== b[axis].length) return false;
    for (let i = 0; i < a[axis].length; i++) {
      const av = a[axis][i], bv = b[axis][i];
      if (!Number.isFinite(av) || !Number.isFinite(bv)
        || Math.abs(av - bv) > 1e-10 + 1e-8 * Math.max(Math.abs(av), Math.abs(bv))) return false;
    }
  }
  return true;
}

function samePlaybackGrid(a, b, aCoords, bCoords) {
  if (!sameGridSignature(a, b)) return false;
  if (!sameCoordinateArrays(aCoords, bCoords)) return false;
  const keys = ["r_inner", "r_outer", "r_icb", "icb_radius", "icb_index"];
  for (const key of keys) {
    const av = Number(a?.[key]);
    const bv = Number(b?.[key]);
    if (Number.isFinite(av) || Number.isFinite(bv)) {
      if (!Number.isFinite(av) || !Number.isFinite(bv) || Math.abs(av - bv) > 1.0e-12) return false;
    }
  }
  return true;
}

async function resolveDatasetBasePath(rootPath) {
  const root = normaliseDatasetRoot(rootPath);

  try {
    await fetchJsonStrict(dataUrlForBase(root, "metadata.json"), "metadata.json");
    return root;
  } catch (metadataError) {
    const seq = await fetchJsonStrict(dataUrlForBase(root, "sequence.json"), "sequence.json");
    if (!Array.isArray(seq.frames) || seq.frames.length === 0) {
      throw new Error(`${root}/sequence.json exists but contains no frames.`);
    }
    const frame = seq.frames[0];
    return dataUrlForBase(root, normaliseSequenceFramePathForRoot(frame.path, root));
  }
}

async function loadSecondaryDatasetFromParams() {
  if (datasetLoadInProgress) {
    setStatus("A dataset is already loading. Use Cancel to stop the current load.");
    return false;
  }
  const previous = captureDatasetState();
  let request = null;
  let committed = false;
  setDatasetLoadingState(true);
  try {
    cancelPendingViewerTasks();
    pauseSequence(false);
    request = beginRenderRequest("secondary");
    const root = normaliseDatasetRoot(params.secondaryDatasetPath);
    refreshRepositoryLookup(root);
    setStatus(`Checking secondary dataset ${root}...`);
    const basePath = await resolveDatasetBasePath(root);
    const meta2 = await loadMetadataForBase(basePath);
    const fields = validateDatasetMetadata(meta2, "secondary metadata.json");
    const coords2 = await loadCoordinatesForBase(basePath, meta2);
    if (!renderRequestIsCurrent(request)) return false;

    datasetPlacement(metadata, meta2, params);

    await loadFloat32ForBase(basePath, fields[0][1], (meta2.surface_only ? 1 : meta2.nr) * meta2.ntheta * meta2.nphi);
    if (!renderRequestIsCurrent(request)) return false;
    secondaryDataset = {
      rootPath: root,
      basePath,
      metadata: meta2,
      coords: coords2,
      label: normaliseDatasetLabel(params.secondaryDatasetLabel),
    };
    params.secondaryDatasetPath = root;
    params.secondaryDatasetLabel = secondaryDataset.label;
    committed = true;

    // Preserve compatible comparison selections, but replace fields that the
    // new secondary dataset does not contain before rebuilding visible meshes.
    const selectedFields = Object.fromEntries(DATASET_FIELD_PARAM_KEYS.map((key) => [key, params[key]]));
    applyDefaultFields();
    for (const [key, value] of Object.entries(selectedFields)) {
      if (validFieldForState(key, value)) params[key] = value;
    }
    refreshPhiAverageSelections();
    buildGui();
    request = beginRenderRequest("secondary");
    await rebuildAllMeshes();
    if (!renderRequestIsCurrent(request)) return false;
    await loadFieldLines();
    if (!renderRequestIsCurrent(request)) return false;
    updateVisibility();
    setStatus(`Loaded secondary dataset ${secondaryDataset.label} from ${basePath}.`);
    return true;
  } catch (err) {
    console.error(err);
    if (request && !renderRequestIsCurrent(request)) return false;
    if (committed) {
      restoreDatasetState(previous);
      invalidateRenderRequests();
      disposeHeavyPlaybackCaches();
      try {
        buildGui();
        await rebuildAllMeshes();
        await loadFieldLines();
        updateVisibility();
      } catch (restoreError) {
        console.error("Could not restore the previous comparison view", restoreError);
      }
    }
    buildGui();
    setStatus(`Could not load secondary dataset: ${err.message}`, { level: "error" });
    return false;
  } finally {
    setDatasetLoadingState(false);
  }
}

async function clearSecondaryDataset() {
  invalidateRenderRequests();
  secondaryDataset = null;
  applyDefaultFields();
  buildGui();
  await rebuildAllMeshes();
  updateVisibility();
  setStatus("Secondary dataset cleared.");
}

async function loadFloat32ForBase(basePath, filename, expectedLength) {
  const cleanBase = String(basePath || DEFAULT_DATASET_ROOT).replace(/\/+$/, "");
  const cacheKey = `${cleanBase}/${filename}`;
  if (dataCache.has(cacheKey)) {
    const info = dataCacheMeta.get(cacheKey);
    if (info) info.last = ++cacheAccessCounter;
    return dataCache.get(cacheKey);
  }

  const url = dataUrlForBase(cleanBase, filename);
  const response = await fetchDatasetResource(url);
  if (!response.ok) {
    releaseDatasetResponse(response);
    throw new Error(`Could not load ${url} (HTTP ${response.status}).${response.deepDatasetError ? ` ${response.deepDatasetError}` : ""}`);
  }

  const buffer = await readDatasetResponse(response, "arrayBuffer");
  if (buffer.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
    throw new Error(
      `${filename} has ${buffer.byteLength} bytes, which is not a valid float32 array length.`
    );
  }
  const arr = new Float32Array(buffer);

  if (arr.length !== expectedLength) {
    throw new Error(
      `Unexpected array length for ${filename}: got ${arr.length}, expected ${expectedLength}. `
      + "The file may be incomplete or its metadata dimensions may be wrong."
    );
  }

  dataCache.set(cacheKey, arr);
  dataCacheMeta.set(cacheKey, { bytes: arr.byteLength, last: ++cacheAccessCounter });
  dataCacheBytes += arr.byteLength;
  enforceCacheMemoryLimit({ type: "scalar", key: cacheKey });
  return arr;
}

async function loadFloat32(filename, expectedLength) {
  return await loadFloat32ForBase(dataBasePath, filename, expectedLength);
}

function resolveFieldSource(fieldName, settings = params) {
  const phiMatch = /^PHI:([1-4])$/.exec(String(fieldName || ""));
  if (phiMatch) {
    const target = settings?.[`phiAvg${Number(phiMatch[1])}Field`];
    if (target) return resolveFieldSource(target, settings);
  }
  if (isSecondaryFieldName(fieldName)) {
    const rawName = rawSecondaryFieldName(fieldName);
    return {
      source: "secondary",
      primaryMeta: metadata,
      displayName: String(fieldName),
      rawName,
      meta: secondaryDataset.metadata,
      coords: secondaryDataset.coords,
      basePath: secondaryDataset.basePath,
    };
  }

  return {
    source: "primary",
    primaryMeta: metadata,
    displayName: String(fieldName),
    rawName: String(fieldName),
    meta: metadata,
    coords,
    basePath: dataBasePath,
  };
}

async function loadField(fieldName) {
  const ref = resolveFieldSource(fieldName);
  const filename = ref.meta.fields?.[ref.rawName];
  if (!filename) throw new Error(`Field not found: ${fieldName}`);

  const expectedLength = ref.meta.nr * ref.meta.ntheta * ref.meta.nphi;
  const cached = await loadFloat32ForBase(ref.basePath, filename, expectedLength);
  const field = fieldViewForSource(cached, ref);
  Object.defineProperty(field, "viewerDomain", { configurable: true, value: {
    ...ref.meta.field_domains?.[ref.rawName],
    magnetic: /^(Br|Bt|Bp|Babs)(_|$)/.test(ref.rawName),
  } });
  return field;
}

const fieldSourceViews = new WeakMap();

function sourceWithPrimary(ref) {
  return { ...ref, primaryMeta: ref.primaryMeta || metadata };
}

function fieldViewForSource(cached, ref) {
  // Distinct views share bytes but not provenance when a file is used twice.
  let sources = fieldSourceViews.get(cached);
  if (!sources) { sources = new WeakMap(); fieldSourceViews.set(cached, sources); }
  let frames = sources.get(ref.meta);
  if (!frames) { frames = new WeakMap(); sources.set(ref.meta, frames); }
  const primaryMeta = ref.primaryMeta || metadata;
  let entries = frames.get(primaryMeta);
  if (!entries) { entries = new Map(); frames.set(primaryMeta, entries); }
  const key = `${ref.source}:${ref.rawName}`;
  let entry = entries.get(key);
  if (!entry || entry.ref.coords !== ref.coords) {
    entry = { ref: sourceWithPrimary(ref), field: new Float32Array(cached.buffer, cached.byteOffset, cached.length) };
    entry.field.viewerSource = entry.ref;
    entries.set(key, entry);
  }
  return entry.field;
}

function fieldSourceGrid(field) {
  return field?.viewerSource || field?.data?.viewerSource
    || { source: "primary", meta: metadata, coords, primaryMeta: metadata };
}

function withFieldGrid(field, callback) {
  const ref = fieldSourceGrid(field);
  const savedMetadata = metadata, savedCoords = coords;
  try {
    metadata = ref.meta; coords = ref.coords;
    return callback();
  } finally { metadata = savedMetadata; coords = savedCoords; }
}

function fieldPlacementScale(field) {
  const ref = fieldSourceGrid(field);
  return ref.source === "secondary"
    ? datasetPlacement(ref.primaryMeta, ref.meta, params).secondaryScale : 1;
}

function placeFieldMesh(mesh, field) {
  const ref = fieldSourceGrid(field);
  mesh.scale.setScalar(fieldPlacementScale(field));
  mesh.userData.sourceGrid = { meta: ref.meta, coords: ref.coords, scale: mesh.scale.x };
  return mesh;
}

function meshMatchesFieldGrid(mesh, field) {
  const previous = mesh?.userData?.sourceGrid;
  const ref = fieldSourceGrid(field);
  return previous && sameGridSignature(previous.meta, ref.meta)
    && sameCoordinateArrays(previous.coords, ref.coords)
    && previous.scale === fieldPlacementScale(field);
}

let datasetRadiusHelpOpen = false;

function addDatasetRadiusHelp(folder) {
  const help = document.createElement("details");
  help.className = "dataset-radius-help";
  help.open = datasetRadiusHelpOpen;
  help.innerHTML = `
    <summary title="How to align an Earth core and mantle dataset"><span class="radius-help-icon" aria-hidden="true">?</span> Earth core + mantle example</summary>
    <div class="radius-help-content">
      <p><strong>Dataset 1 = core; dataset 2 = mantle.</strong> Set the common unit to <code>km</code>.</p>
      <p>If both models have a native outer <em>wall</em> radius of <code>1</code>, use:</p>
      <table><thead><tr><th scope="col">Control</th><th scope="col">Value</th></tr></thead><tbody>
        <tr><th scope="row">Primary native reference</th><td>1</td></tr>
        <tr><th scope="row">Primary physical reference</th><td>3480</td></tr>
        <tr><th scope="row">Secondary native reference</th><td>1</td></tr>
        <tr><th scope="row">Secondary physical reference</th><td>6371</td></tr>
      </tbody></table>
      <p>The core outer wall is the <strong>CMB</strong> (3480 km); the mantle outer wall is the <strong>planetary surface</strong> (6371 km).</p>
      <p>For other normalizations, replace each <code>1</code> with that model’s native outer wall radius. <code>0</code> uses <code>metadata.r_outer</code>; use it only when the outermost sample represents the wall.</p>
      <p><strong>Alternatively, anchor the mantle at its CMB:</strong> set Secondary native reference to its native inner wall radius, and Secondary physical reference to <code>3480</code>.</p>
      <p>For the Mallard/StagYY example with native walls near 1.2 and 2.2, that pair is <code>1.20000004768 → 3480</code>. It implies a model surface of about <code>6380 km</code>, rather than 6371 km. These native values are specific to that model.</p>
      <p>Check <strong>sampled radii</strong> and <strong>Boundary check</strong>. Cell-centred StagYY samples stop short of the walls, so a small sampled gap can remain. Find its native wall radii in <code>metadata.json → source_grid.boundary_radii</code>.</p>
      <p>Scaling preserves the model’s shell thickness relative to its radius: both Earth boundaries can match only if the mantle wall ratio is approximately <code>3480/6371 = 0.54623</code>. The planet image does not set dataset dimensions.</p>
    </div>`;
  help.addEventListener("toggle", () => { datasetRadiusHelpOpen = help.open; });
  folder.$children.appendChild(help);
}

function addDatasetRadiusControls(datasetFolder) {
  const placementFolder = datasetFolder.addFolder("Dataset radii");
  addDatasetRadiusHelp(placementFolder);
  const refreshPlacement = debouncedViewerTask("Dataset radii", refreshDatasetPlacement);
  placementFolder.add(params, "placementUnit").name("Common unit (label)").onFinishChange(refreshPlacement);
  for (const [role, label] of [["primary", "Primary"], ["secondary", "Secondary"]]) {
    placementFolder.add(params, `${role}NativeRadius`, 0).name(`${label} native reference`).onFinishChange(refreshPlacement)
      .domElement.title = "0 uses metadata.r_outer. For cell-centred data, enter the native physical outer wall radius if known.";
    placementFolder.add(params, `${role}PhysicalRadius`, 1e-30).name(`${label} physical reference`).onFinishChange(refreshPlacement)
      .domElement.title = "Physical radius corresponding to the native reference, in the common unit. Use equal values for the same outer boundary.";
  }
  for (const [key, label] of [["primary", "Primary sampled radii"],
    ["secondary", "Secondary sampled radii"], ["interface", "Boundary check"]]) {
    datasetRadiusControllers.push(placementFolder.add(datasetRadiusSummary, key).name(label).disable());
  }
  refreshDatasetRadiusSummary();
}

function refreshDatasetRadiusSummary() {
  try {
    Object.assign(datasetRadiusSummary, placementSummary(metadata, secondaryDataset?.metadata, params));
  } catch (error) {
    Object.assign(datasetRadiusSummary, { primary: "", secondary: "", interface: error.message });
  }
  for (const controller of datasetRadiusControllers) {
    controller.updateDisplay();
    controller.domElement.title = String(datasetRadiusSummary[controller.property] || "");
  }
}

async function refreshDatasetPlacement() {
  refreshDatasetRadiusSummary();
  datasetPlacement(metadata, secondaryDataset?.metadata, params);
  cancelPendingViewerTasks();
  pauseSequence(false);
  disposeHeavyPlaybackCaches();
  const request = beginRenderRequest("placement");
  await rebuildAllMeshes();
  if (!renderRequestIsCurrent(request)) return;
  await loadFieldLines();
}

function fieldDisplayDomain(field) {
  const ref = fieldSourceGrid(field);
  return fieldRadialDomain(ref.meta, ref.coords, field?.viewerDomain, params.magneticVolumeDomain);
}

async function loadDisplayField(fieldName, context = captureRenderContext(), options = {}) {
  const { name, mode } = phiCalculation(fieldName, context.params);
  const field = await withCapturedRenderContext(context, () => loadField(name));
  if (options.requireCurrentContext !== false && !renderContextIsCurrent(context)) {
    throw new DOMException("Field read superseded", "AbortError");
  }
  if (mode === "slice") return field;
  const ref = withCapturedRenderContext(context, () => fieldSourceGrid(field));
  const { nr, ntheta, nphi } = ref.meta;
  const phi = ref.coords.phi;
  const mean = await longitudeAverageCache.get(field, ref.meta, phi,
    () => runGeometryJob("longitude-average", { field, metadata: { nr, ntheta, nphi }, phi },
      `Computing φ average: ${name}`));
  return longitudeDisplayField(field, mean, mode, nphi);
}

async function loadMeridianDisplayField(slot, context) {
  return await loadDisplayField(context.params[`${slot}Field`], context);
}

async function loadCmbDisplayField(fieldName, context = captureRenderContext()) {
  if (/^PHI:([1-4])$/.test(String(fieldName || ""))) {
    const data = await loadDisplayField(fieldName, context);
    return { kind: "volume", name: fieldName, data, viewerSource: data.viewerSource };
  }
  const ref = resolveFieldSource(fieldName, context.params);
  const surfaceInfo = ref.meta.surface_fields?.[ref.rawName];

  if (surfaceInfo) {
    if (surfaceInfo.surface !== "cmb") {
      throw new Error(`Surface field ${fieldName} is not a CMB field.`);
    }

    const expectedLength = ref.meta.ntheta * ref.meta.nphi;
    const data = await loadFloat32ForBase(ref.basePath, surfaceInfo.file, expectedLength);
    return { kind: "cmb_surface", name: fieldName, data, nphi: ref.meta.nphi, viewerSource: sourceWithPrimary(ref) };
  }

  const data = await loadDisplayField(fieldName, context);
  return { kind: "volume", name: fieldName, data, viewerSource: data.viewerSource };
}

async function loadEarthDisplayField(fieldName) {
  const ref = resolveFieldSource(fieldName);
  const surfaceInfo = ref.meta.surface_fields?.[ref.rawName];
  if (!surfaceInfo || surfaceInfo.surface !== "earth") {
    throw new Error(`Surface field ${fieldName} is not an Earth-surface field.`);
  }

  const expectedLength = ref.meta.ntheta * ref.meta.nphi;
  const data = await loadFloat32ForBase(ref.basePath, surfaceInfo.file, expectedLength);
  return {
    kind: "earth_surface",
    viewerSource: sourceWithPrimary(ref),
    name: fieldName,
    data,
    nphi: ref.meta.nphi,
    info: surfaceInfo,
  };
}

function cmbValue(fieldObject, radiusIndex, it, ip) {
  if (fieldObject.kind === "cmb_surface") {
    const nphi = fieldObject.nphi || metadata.nphi;
    return fieldObject.data[it * nphi + ip];
  }
  return volumeDisplayValue(fieldObject.data, idx(radiusIndex, it, ip));
}

function idx(ir, it, ip) {
  return (ir * metadata.ntheta + it) * metadata.nphi + ip;
}

function clamp(x, a, b) {
  return Math.max(a, Math.min(b, x));
}

const OPAQUE_OPACITY = 0.999;

function isEffectivelyOpaque(opacity) {
  return Number(opacity) >= OPAQUE_OPACITY;
}

function applyOpacityAndDepth(material, opacity, transparencyMode = "smooth") {
  const alpha = clamp(Number(opacity), 0.0, 1.0);
  const opaque = isEffectivelyOpaque(alpha);
  const alphaHashed = !opaque && transparencyMode === "stable";

  material.opacity = alpha;
  material.alphaHash = alphaHashed;
  material.transparent = !opaque && !alphaHashed;
  material.depthTest = true;
  material.depthWrite = opaque || alphaHashed;
  material.blending = material.transparent ? THREE.NormalBlending : THREE.NoBlending;
  material.needsUpdate = true;
}

function radiusAtIndex(ir) {
  if (coords.r && coords.r.length === metadata.nr) return coords.r[ir];
  return metadata.r_inner + ((metadata.r_outer - metadata.r_inner) * ir) / (metadata.nr - 1);
}

function thetaAtIndex(it) {
  if (coords.theta && coords.theta.length === metadata.ntheta) return coords.theta[it];
  return (Math.PI * it) / (metadata.ntheta - 1);
}

function phiAtIndex(ip) {
  if (coords.phi && coords.phi.length === metadata.nphi) return coords.phi[ip];
  return (2.0 * Math.PI * ip) / metadata.nphi;
}


function radialSurfaceSampling(...args) {
  return withFieldGrid(args[0], () => radialSurfaceSamplingOnGrid(...args));
}

function radialSurfaceSamplingOnGrid(field = null) {
  const nr = Math.max(1, Number(metadata.nr) || 1);
  const rOuter = Number(metadata.r_outer);
  const requestedRatio = clamp(Number(params.radialSurfaceRadiusRo), 0.0, 1.0);
  const requestedRadius = requestedRatio * (Number.isFinite(rOuter) ? rOuter : radiusAtIndex(nr - 1));

  const radii = Array.from({ length: nr }, (_, ir) => Number(radiusAtIndex(ir)));
  const finiteRadii = radii.filter(Number.isFinite);
  if (finiteRadii.length === 0) {
    return { i0: 0, i1: 0, weight: 0.0, requestedRadius, radius: requestedRadius, clamped: false };
  }

  const domain = field ? fieldDisplayDomain(field) : null;
  const start = domain ? Math.max(0, Math.min(nr - 1, domain.start)) : 0;
  const end = domain ? Math.max(start, Math.min(nr - 1, domain.end)) : nr - 1;
  const rMin = domain ? domain.rMin : Math.min(...finiteRadii);
  const rMax = domain ? domain.rMax : Math.max(...finiteRadii);
  const radius = clamp(requestedRadius, rMin, rMax);
  const clampedRadius = Math.abs(radius - requestedRadius) > 1.0e-12 * Math.max(1.0, Math.abs(rMax));

  if (nr === 1 || start === end) {
    return { i0: start, i1: start, weight: 0.0, requestedRadius, radius: radii[start], clamped: clampedRadius };
  }

  for (let ir = start; ir < end; ir++) {
    const ra = radii[ir];
    const rb = radii[ir + 1];
    if (!Number.isFinite(ra) || !Number.isFinite(rb)) continue;
    if ((radius >= Math.min(ra, rb) && radius <= Math.max(ra, rb))) {
      const denominator = rb - ra;
      const weight = Math.abs(denominator) > 1.0e-30 ? clamp((radius - ra) / denominator, 0.0, 1.0) : 0.0;
      return { i0: ir, i1: ir + 1, weight, requestedRadius, radius, clamped: clampedRadius };
    }
  }

  let nearest = start;
  let nearestDistance = Infinity;
  for (let ir = start; ir <= end; ir++) {
    const distance = Math.abs(radii[ir] - radius);
    if (distance < nearestDistance) {
      nearest = ir;
      nearestDistance = distance;
    }
  }
  return { i0: nearest, i1: nearest, weight: 0.0, requestedRadius, radius: radii[nearest], clamped: clampedRadius };
}

function radialSurfaceValue(field, sampling, it, ip) {
  if (sampling.i1 === sampling.i0 || sampling.weight <= 0.0) return volumeDisplayValue(field, idx(sampling.i0, it, ip));
  if (sampling.weight >= 1.0) return volumeDisplayValue(field, idx(sampling.i1, it, ip));
  const value0 = volumeDisplayValue(field, idx(sampling.i0, it, ip));
  const value1 = volumeDisplayValue(field, idx(sampling.i1, it, ip));
  return value0 + sampling.weight * (value1 - value0);
}

function nearestThetaIndex(theta) {
  let best = 0;
  let bestDist = Infinity;

  for (let it = 0; it < metadata.ntheta; it++) {
    const d = Math.abs(thetaAtIndex(it) - theta);
    if (d < bestDist) {
      bestDist = d;
      best = it;
    }
  }

  return best;
}

function nearestRadiusIndex(radius) {
  let best = 0;
  let bestDist = Infinity;

  for (let ir = 0; ir < metadata.nr; ir++) {
    const d = Math.abs(radiusAtIndex(ir) - radius);
    if (d < bestDist) {
      bestDist = d;
      best = ir;
    }
  }

  return best;
}

function icbRadiusIndex() {
  const explicitIndex = Number(metadata?.icb_index);
  if (Number.isFinite(explicitIndex)) {
    return clamp(Math.round(explicitIndex), 0, metadata.nr - 1);
  }

  const explicitRadius = Number(metadata?.r_icb ?? metadata?.icb_radius ?? metadata?.r_fluid_inner);
  if (Number.isFinite(explicitRadius)) return nearestRadiusIndex(explicitRadius);

  // Legacy Leeds/shell datasets store the ICB at radial index zero.
  return 0;
}

function angularDistance(a, b) {
  const twoPi = 2.0 * Math.PI;
  return Math.abs(((a - b + Math.PI) % twoPi + twoPi) % twoPi - Math.PI);
}

function normalizePhi(phi) {
  const twoPi = 2.0 * Math.PI;
  return ((phi % twoPi) + twoPi) % twoPi;
}

function isAngleInCCWSector(phi, start, end) {
  const p = normalizePhi(phi);
  const s = normalizePhi(start);
  const e = normalizePhi(end);
  const span = (e - s + 2.0 * Math.PI) % (2.0 * Math.PI);
  const rel = (p - s + 2.0 * Math.PI) % (2.0 * Math.PI);
  return rel <= span;
}

function nearestPhiIndex(phi) {
  const twoPi = 2.0 * Math.PI;
  const target = normalizePhi(phi);

  let best = 0;
  let bestDist = Infinity;

  for (let ip = 0; ip < metadata.nphi; ip++) {
    const d = angularDistance(phiAtIndex(ip), target);
    if (d < bestDist) {
      bestDist = d;
      best = ip;
    }
  }

  return best;
}

function sphericalFromCartesian(x, y, z) {
  const r = Math.sqrt(x * x + y * y + z * z);
  const theta = r > 0 ? Math.acos(clamp(z / r, -1.0, 1.0)) : 0.0;
  const phi = normalizePhi(Math.atan2(y, x));
  return { r, theta, phi };
}

function sampleVolumeNearest(field, x, y, z) {
  const sph = sphericalFromCartesian(x, y, z);
  if (sph.r < metadata.r_inner || sph.r > metadata.r_outer) return NaN;
  const ir = nearestRadiusIndex(sph.r);
  const it = nearestThetaIndex(sph.theta);
  const ip = nearestPhiIndex(sph.phi);
  return volumeDisplayValue(field, idx(ir, it, ip));
}

function makeIsoMaterial(color, opacity) {
  const material = new THREE.MeshPhongMaterial({
    color: new THREE.Color(color),
    side: THREE.DoubleSide,
    shininess: 25,
    transparent: true,
  });
  applyOpacityAndDepth(material, opacity, params.isoTransparencyMode);
  return material;
}

function rawMinMaxFromSamples(field, sampleIndexGenerator) {
  let vmin = Infinity;
  let vmax = -Infinity;

  for (const [ir, it, ip] of sampleIndexGenerator()) {
    const v = volumeDisplayValue(field, idx(ir, it, ip));
    if (!Number.isFinite(v)) continue;
    if (v < vmin) vmin = v;
    if (v > vmax) vmax = v;
  }

  if (!Number.isFinite(vmin) || !Number.isFinite(vmax)) return [-1.0, 1.0];
  if (vmin === vmax) {
    const pad = Math.max(Math.abs(vmin) * 0.01, 1.0e-12);
    return [vmin - pad, vmax + pad];
  }
  return [vmin, vmax];
}

function applyScale(slot, rawMin, rawMax) {
  const scale = params[`${slot}Scale`];

  if (scale === "manual") {
    let vmin = Number(params[`${slot}Min`]);
    let vmax = Number(params[`${slot}Max`]);
    if (!Number.isFinite(vmin) || !Number.isFinite(vmax) || vmin === vmax) {
      [vmin, vmax] = [rawMin, rawMax];
    }
    if (vmin > vmax) [vmin, vmax] = [vmax, vmin];
    return [vmin, vmax];
  }

  if (scale === "symmetric") {
    const a = Math.max(Math.abs(rawMin), Math.abs(rawMax), 1.0e-12);
    return [-a, a];
  }

  return [rawMin, rawMax];
}

function surfaceRange(...args) {
  return withFieldGrid(args[0], () => surfaceRangeOnGrid(...args));
}

function surfaceRangeOnGrid(field, radiusIndex, slot) {
  const raw = rawMinMaxFromSamples(field, function* () {
    for (let it = 0; it < metadata.ntheta; it++) {
      for (let ip = 0; ip < metadata.nphi; ip++) yield [radiusIndex, it, ip];
    }
  });
  return applyScale(slot, raw[0], raw[1]);
}


function radialSurfaceRange(...args) {
  return withFieldGrid(args[0], () => radialSurfaceRangeOnGrid(...args));
}

function radialSurfaceRangeOnGrid(field, sampling, slot = "radial") {
  let vmin = Infinity;
  let vmax = -Infinity;
  for (let it = 0; it < metadata.ntheta; it++) {
    for (let ip = 0; ip < metadata.nphi; ip++) {
      const value = radialSurfaceValue(field, sampling, it, ip);
      if (!Number.isFinite(value)) continue;
      if (value < vmin) vmin = value;
      if (value > vmax) vmax = value;
    }
  }
  if (!Number.isFinite(vmin) || !Number.isFinite(vmax)) return applyScale(slot, -1.0, 1.0);
  if (vmin === vmax) {
    const pad = Math.max(Math.abs(vmin) * 0.01, 1.0e-12);
    vmin -= pad;
    vmax += pad;
  }
  return applyScale(slot, vmin, vmax);
}

function cmbDisplayRange(...args) {
  return withFieldGrid(args[0], () => cmbDisplayRangeOnGrid(...args));
}

function cmbDisplayRangeOnGrid(fieldObject, radiusIndex, slot) {
  let raw;

  if (fieldObject.kind === "cmb_surface") {
    let vmin = Infinity;
    let vmax = -Infinity;

    for (let it = 0; it < metadata.ntheta; it++) {
      for (let ip = 0; ip < metadata.nphi; ip++) {
        const v = cmbValue(fieldObject, radiusIndex, it, ip);
        if (!Number.isFinite(v)) continue;
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
      }
    }

    raw = Number.isFinite(vmin) && Number.isFinite(vmax) ? [vmin, vmax] : [-1.0, 1.0];
    if (raw[0] === raw[1]) {
      const pad = Math.max(Math.abs(raw[0]) * 0.01, 1.0e-12);
      raw = [raw[0] - pad, raw[1] + pad];
    }
  } else {
    raw = rawMinMaxFromSamples(fieldObject.data, function* () {
      for (let it = 0; it < metadata.ntheta; it++) {
        for (let ip = 0; ip < metadata.nphi; ip++) yield [radiusIndex, it, ip];
      }
    });
  }

  return applyScale(slot, raw[0], raw[1]);
}

function equatorRange(field, slot) {
  const domain = fieldDisplayDomain(field);
  const it = nearestThetaIndex(0.5 * Math.PI);
  const raw = rawMinMaxFromSamples(field, function* () {
    for (let ir = domain.start; ir <= domain.end; ir++) {
      for (let ip = 0; ip < metadata.nphi; ip++) yield [ir, it, ip];
    }
  });
  return applyScale(slot, raw[0], raw[1]);
}

function meridianRange(...args) {
  return withFieldGrid(args[0], () => meridianRangeOnGrid(...args));
}

function meridianRangeOnGrid(field, phiDeg, slot) {
  const right = meridianHalfRangeOnGrid(field, phiDeg, "right", slot, true);
  const left = meridianHalfRangeOnGrid(field, phiDeg, "left", slot, true);
  const raw = sliceRange([...right, ...left]);
  return applyScale(slot, raw[0], raw[1]);
}

function meridianHalfRange(...args) {
  return withFieldGrid(args[0], () => meridianHalfRangeOnGrid(...args));
}

function meridianHalfRangeOnGrid(field, phiDeg, side, slot, rawOnly = false) {
  const domain = fieldDisplayDomain(field);
  const sample = fieldSliceSampler(field);
  const phi = THREE.MathUtils.degToRad(phiDeg) + (side === "left" ? Math.PI : 0);
  const values = [];
  for (let ir = domain.start; ir <= domain.end; ir++) {
    for (const theta of [0, ...Array.from({ length: metadata.ntheta }, (_, it) => thetaAtIndex(it)), Math.PI]) {
      values.push(stencilValue(sample(radiusAtIndex(ir), theta, phi), sample.valueAt));
    }
  }
  if (rawOnly) return values;
  const raw = sliceRange(values);
  return applyScale(slot, raw[0], raw[1]);
}

function meridianSidesAreIndependent(slot) {
  return Boolean(params[`${slot}IndependentSides`]);
}

function syncLinkedMeridianSide(slot) {
  if (meridianSidesAreIndependent(slot)) return;
  const left = `${slot}Left`;
  for (const suffix of ["Field", "Scale", "Min", "Max", "Colormap", "Opacity"]) {
    params[`${left}${suffix}`] = params[`${slot}${suffix}`];
  }
}

function meridianFieldSummary(slot) {
  return meridianSidesAreIndependent(slot)
    ? `${meridianDisplayLabel(slot)}/${meridianDisplayLabel(`${slot}Left`)}`
    : meridianDisplayLabel(slot);
}

function meridianDisplayLabel(slot) {
  const field = params[`${slot}Field`];
  return getMeridianFieldLabel(field);
}

function getColourStops(scheme = "blue-white-red") {
  return getBuiltinOrCustomStops(scheme, params);
}

function colourMap(value, vmin, vmax, scheme = "blue-white-red") {
  return colourMapColor(value, vmin, vmax, scheme, { THREE, stops: getColourStops(scheme) });
}

function makeSurfaceMesh(...args) {
  return placeFieldMesh(withFieldGrid(args[0], () => makeSurfaceMeshOnGrid(...args)), args[0]);
}

function makeSurfaceMeshOnGrid(field, radiusIndex, opacity, vmin, vmax, colormap) {
  const nt = metadata.ntheta;
  const np = metadata.nphi;
  const r = radiusAtIndex(radiusIndex);
  const thetaFirst = thetaAtIndex(0);
  const thetaLast = thetaAtIndex(nt - 1);
  const hasNorthCap = thetaFirst > 1.0e-6;
  const hasSouthCap = thetaLast < Math.PI - 1.0e-6;

  const positions = [];
  const colors = [];
  const values = [];
  const indices = [];

  for (let it = 0; it < nt; it++) {
    const theta = thetaAtIndex(it);

    for (let ip = 0; ip < np; ip++) {
      const phi = phiAtIndex(ip);

      positions.push(
        r * Math.sin(theta) * Math.cos(phi),
        r * Math.sin(theta) * Math.sin(phi),
        r * Math.cos(theta)
      );

      const val = volumeDisplayValue(field, idx(radiusIndex, it, ip));
      values.push(val);
      const col = colourMap(val, vmin, vmax, colormap);
      colors.push(col.r, col.g, col.b);
    }
  }

  let northPoleIndex = -1;
  if (hasNorthCap) {
    northPoleIndex = positions.length / 3;
    positions.push(0.0, 0.0, r);
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = volumeDisplayValue(field, idx(radiusIndex, 0, ip));
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    const poleVal = count > 0 ? sum / count : NaN;
    values.push(poleVal);
    const col = colourMap(poleVal, vmin, vmax, colormap);
    colors.push(col.r, col.g, col.b);
  }
  let southPoleIndex = -1;
  if (hasSouthCap) {
    southPoleIndex = positions.length / 3;
    positions.push(0.0, 0.0, -r);
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = volumeDisplayValue(field, idx(radiusIndex, nt - 1, ip));
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    const poleVal = count > 0 ? sum / count : NaN;
    values.push(poleVal);
    const col = colourMap(poleVal, vmin, vmax, colormap);
    colors.push(col.r, col.g, col.b);
  }

  for (let it = 0; it < nt - 1; it++) {
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;
      const a = it * np + ip;
      const b = it * np + ip1;
      const c = (it + 1) * np + ip;
      const d = (it + 1) * np + ip1;
      indices.push(a, c, b, b, c, d);
    }
  }
  if (hasNorthCap) {
    for (let ip = 0; ip < np; ip++) {
      indices.push(northPoleIndex, ip, (ip + 1) % np);
    }
  }
  if (hasSouthCap) {
    const southRow = (nt - 1) * np;
    for (let ip = 0; ip < np; ip++) {
      indices.push(southPoleIndex, southRow + ((ip + 1) % np), southRow + ip);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
  colorAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("color", colorAttribute);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshPhongMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    shininess: 8,
  });
  applyOpacityAndDepth(material, opacity);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.viewerTopology = {
    kind: "surface",
    radiusIndex,
    hasNorthCap,
    hasSouthCap,
    northPoleIndex,
    southPoleIndex,
    vertexCount: positions.length / 3,
  };
  if (typeof setSliceColours === "function" && typeof getColourStops === "function") {
    setSliceColours(mesh, values, vmin, vmax, getColourStops(colormap));
  }
  return mesh;
}


function makeRadialSurfaceMesh(...args) {
  return placeFieldMesh(withFieldGrid(args[0], () => makeRadialSurfaceMeshOnGrid(...args)), args[0]);
}

function makeRadialSurfaceMeshOnGrid(field, sampling, opacity, vmin, vmax, colormap) {
  const nt = metadata.ntheta;
  const np = metadata.nphi;
  const radius = sampling.radius;
  const thetaFirst = thetaAtIndex(0);
  const thetaLast = thetaAtIndex(nt - 1);
  const hasNorthCap = thetaFirst > 1.0e-6;
  const hasSouthCap = thetaLast < Math.PI - 1.0e-6;
  const positions = [];
  const colors = [];
  const values = [];
  const indices = [];

  for (let it = 0; it < nt; it++) {
    const theta = thetaAtIndex(it);
    for (let ip = 0; ip < np; ip++) {
      const phi = phiAtIndex(ip);
      positions.push(
        radius * Math.sin(theta) * Math.cos(phi),
        radius * Math.sin(theta) * Math.sin(phi),
        radius * Math.cos(theta)
      );
      const val = radialSurfaceValue(field, sampling, it, ip);
      values.push(val);
      const color = colourMap(val, vmin, vmax, colormap);
      colors.push(color.r, color.g, color.b);
    }
  }

  let northPoleIndex = -1;
  if (hasNorthCap) {
    northPoleIndex = positions.length / 3;
    positions.push(0.0, 0.0, radius);
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = radialSurfaceValue(field, sampling, 0, ip);
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    const poleVal = count > 0 ? sum / count : NaN;
    values.push(poleVal);
    const color = colourMap(poleVal, vmin, vmax, colormap);
    colors.push(color.r, color.g, color.b);
  }
  let southPoleIndex = -1;
  if (hasSouthCap) {
    southPoleIndex = positions.length / 3;
    positions.push(0.0, 0.0, -radius);
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = radialSurfaceValue(field, sampling, nt - 1, ip);
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    const poleVal = count > 0 ? sum / count : NaN;
    values.push(poleVal);
    const color = colourMap(poleVal, vmin, vmax, colormap);
    colors.push(color.r, color.g, color.b);
  }

  for (let it = 0; it < nt - 1; it++) {
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;
      const a = it * np + ip;
      const b = it * np + ip1;
      const c = (it + 1) * np + ip;
      const d = (it + 1) * np + ip1;
      indices.push(a, c, b, b, c, d);
    }
  }
  if (hasNorthCap) {
    for (let ip = 0; ip < np; ip++) {
      indices.push(northPoleIndex, ip, (ip + 1) % np);
    }
  }
  if (hasSouthCap) {
    const southRow = (nt - 1) * np;
    for (let ip = 0; ip < np; ip++) {
      indices.push(southPoleIndex, southRow + ((ip + 1) % np), southRow + ip);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
  colorAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("color", colorAttribute);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshPhongMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    shininess: 8,
  });
  applyOpacityAndDepth(material, opacity);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "radial-spherical-surface";
  mesh.userData.viewerTopology = {
    kind: "radial-surface",
    i0: sampling.i0,
    i1: sampling.i1,
    weight: sampling.weight,
    radius: sampling.radius,
    hasNorthCap,
    hasSouthCap,
    northPoleIndex,
    southPoleIndex,
    vertexCount: positions.length / 3,
  };
  if (typeof setSliceColours === "function" && typeof getColourStops === "function") {
    setSliceColours(mesh, values, vmin, vmax, getColourStops(colormap));
  }
  return mesh;
}

function makeCmbSurfaceMesh(...args) {
  return placeFieldMesh(withFieldGrid(args[0], () => makeCmbSurfaceMeshOnGrid(...args)), args[0]);
}

function makeCmbSurfaceMeshOnGrid(fieldObject, radiusIndex, opacity, vmin, vmax, colormap, clipOptions = null) {
  const nt = metadata.ntheta;
  const np = metadata.nphi;
  const r = radiusAtIndex(radiusIndex);
  const thetaFirst = thetaAtIndex(0);
  const thetaLast = thetaAtIndex(nt - 1);
  const hasNorthCap = thetaFirst > 1.0e-6;
  const hasSouthCap = thetaLast < Math.PI - 1.0e-6;

  const positions = [];
  const colors = [];
  const values = [];
  const indices = [];

  for (let it = 0; it < nt; it++) {
    const theta = thetaAtIndex(it);

    for (let ip = 0; ip < np; ip++) {
      const phi = phiAtIndex(ip);

      positions.push(
        r * Math.sin(theta) * Math.cos(phi),
        r * Math.sin(theta) * Math.sin(phi),
        r * Math.cos(theta)
      );

      const val = cmbValue(fieldObject, radiusIndex, it, ip);
      values.push(val);
      const col = colourMap(val, vmin, vmax, colormap);
      colors.push(col.r, col.g, col.b);
    }
  }

  let northPoleIndex = -1;
  if (hasNorthCap) {
    northPoleIndex = positions.length / 3;
    positions.push(0.0, 0.0, r);
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = cmbValue(fieldObject, radiusIndex, 0, ip);
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    const poleVal = count > 0 ? sum / count : NaN;
    values.push(poleVal);
    const col = colourMap(poleVal, vmin, vmax, colormap);
    colors.push(col.r, col.g, col.b);
  }
  let southPoleIndex = -1;
  if (hasSouthCap) {
    southPoleIndex = positions.length / 3;
    positions.push(0.0, 0.0, -r);
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = cmbValue(fieldObject, radiusIndex, nt - 1, ip);
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    const poleVal = count > 0 ? sum / count : NaN;
    values.push(poleVal);
    const col = colourMap(poleVal, vmin, vmax, colormap);
    colors.push(col.r, col.g, col.b);
  }

  for (let it = 0; it < nt - 1; it++) {
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;

      const thetaMid = 0.5 * (thetaAtIndex(it) + thetaAtIndex(it + 1));
      const phi0 = phiAtIndex(ip);
      const phi1 = ip + 1 < np ? phiAtIndex(ip + 1) : phiAtIndex(0) + 2.0 * Math.PI;
      const phiMid = 0.5 * (phi0 + phi1);
      if (!shouldKeepSurfaceCellForClip(thetaMid, phiMid, clipOptions)) continue;

      const a = it * np + ip;
      const b = it * np + ip1;
      const c = (it + 1) * np + ip;
      const d = (it + 1) * np + ip1;
      indices.push(a, c, b, b, c, d);
    }
  }
  if (hasNorthCap) {
    const thetaMid = 0.5 * thetaFirst;
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;
      const phi0 = phiAtIndex(ip);
      const phi1 = ip + 1 < np ? phiAtIndex(ip + 1) : phiAtIndex(0) + 2.0 * Math.PI;
      const phiMid = 0.5 * (phi0 + phi1);
      if (!shouldKeepSurfaceCellForClip(thetaMid, phiMid, clipOptions)) continue;
      indices.push(northPoleIndex, ip, ip1);
    }
  }
  if (hasSouthCap) {
    const thetaMid = 0.5 * (thetaLast + Math.PI);
    const southRow = (nt - 1) * np;
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;
      const phi0 = phiAtIndex(ip);
      const phi1 = ip + 1 < np ? phiAtIndex(ip + 1) : phiAtIndex(0) + 2.0 * Math.PI;
      const phiMid = 0.5 * (phi0 + phi1);
      if (!shouldKeepSurfaceCellForClip(thetaMid, phiMid, clipOptions)) continue;
      indices.push(southPoleIndex, southRow + ip1, southRow + ip);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
  colorAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("color", colorAttribute);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshPhongMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    shininess: 8,
  });
  configureSurfaceUnderside(material, "cmb");
  applyOpacityAndDepth(material, opacity);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.viewerTopology = {
    kind: "cmb",
    radiusIndex,
    hasNorthCap,
    hasSouthCap,
    northPoleIndex,
    southPoleIndex,
    vertexCount: positions.length / 3,
  };
  if (typeof setSliceColours === "function" && typeof getColourStops === "function") {
    setSliceColours(mesh, values, vmin, vmax, getColourStops(colormap));
  }
  return mesh;
}

function fieldSliceSampler(field) {
  return createPolarSliceSampler(
    Array.from({ length: metadata.nr }, (_, i) => radiusAtIndex(i)),
    Array.from({ length: metadata.ntheta }, (_, i) => thetaAtIndex(i)),
    Array.from({ length: metadata.nphi }, (_, i) => phiAtIndex(i)),
    fieldDisplayDomain(field),
    i => volumeDisplayValue(field, i),
    regularPoleField(fieldSourceGrid(field).rawName)
  );
}

function sliceRange(values) {
  let low = Infinity, high = -Infinity;
  for (const value of values) if (Number.isFinite(value)) {
    low = Math.min(low, value); high = Math.max(high, value);
  }
  if (!Number.isFinite(low)) return [-1, 1];
  if (low === high) {
    const pad = Math.max(Math.abs(low) * 0.01, 1e-12);
    return [low - pad, high + pad];
  }
  return [low, high];
}

function sampleFieldNearest(field, radius, theta, phi) {
  const domain = fieldDisplayDomain(field);
  const rOuter = domain.rMax;
  const rInner = domain.rMin;
  if (radius < rInner || radius > rOuter) return NaN;

  const ir = nearestRadiusIndex(radius);
  const it = nearestThetaIndex(theta);
  const ip = nearestPhiIndex(phi);
  return volumeDisplayValue(field, idx(ir, it, ip));
}

function horizontalSliceRawRange(field, z) {
  const np = metadata.nphi;
  const domain = fieldDisplayDomain(field);
  const rInner = domain.rMin;
  const rOuter = domain.rMax;
  const zAbs = Math.abs(z);

  if (zAbs >= rOuter) return [-1.0, 1.0];

  const sMin = zAbs < rInner ? Math.sqrt(Math.max(0.0, rInner * rInner - z * z)) : 0.0;
  const sMax = Math.sqrt(Math.max(0.0, rOuter * rOuter - z * z));
  const sValues = [sMin];
  const sEps = 1.0e-10 * Math.max(1.0, rOuter);
  const rLow = Math.max(rInner, zAbs);
  for (let ir = domain.start; ir <= domain.end; ir++) {
    const rNode = radiusAtIndex(ir);
    if (rNode > rLow + sEps && rNode < rOuter - sEps) {
      const sNode = Math.sqrt(Math.max(0.0, rNode * rNode - z * z));
      if (sNode > sValues[sValues.length - 1] + sEps && sNode < sMax - sEps) {
        sValues.push(sNode);
      }
    }
  }
  if (sMax > sValues[sValues.length - 1] + sEps || sValues.length < 2) sValues.push(sMax);

  const sample = fieldSliceSampler(field);
  let vmin = Infinity;
  let vmax = -Infinity;

  for (let is = 0; is < sValues.length; is++) {
    const s = sValues[is];
    const radius = Math.sqrt(s * s + z * z);
    const theta = radius > 0 ? Math.acos(clamp(z / radius, -1.0, 1.0)) : 0.5 * Math.PI;

    for (let ip = 0; ip < np; ip++) {
      const phi = phiAtIndex(ip);
      const v = stencilValue(sample(radius, theta, phi), sample.valueAt);
      if (!Number.isFinite(v)) continue;
      if (v < vmin) vmin = v;
      if (v > vmax) vmax = v;
    }
  }

  if (!Number.isFinite(vmin) || !Number.isFinite(vmax)) return [-1.0, 1.0];
  if (vmin === vmax) {
    const pad = Math.max(Math.abs(vmin) * 0.01, 1.0e-12);
    return [vmin - pad, vmax + pad];
  }
  return [vmin, vmax];
}

function makeGapFillerMaterial(opacity) {
  const material = params.sliceGapFillerLighting
    ? new THREE.MeshPhongMaterial({
        color: params.sliceGapFillerColor,
        side: THREE.DoubleSide,
        shininess: 4,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      })
    : new THREE.MeshBasicMaterial({
        color: params.sliceGapFillerColor,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      });
  applyOpacityAndDepth(material, opacity);
  return material;
}

function earthRadius() {
  return Number(metadata?.r_outer || metadata?.radii?.outer || 1.0) * Number(params.earthRadiusScale);
}

function makeHorizontalGapFillerMesh(z, opacity) {
  const np = metadata.nphi;
  const rOuter = metadata.r_outer;
  const rEarth = earthRadius();
  const zAbs = Math.abs(z);
  if (zAbs >= rEarth || rEarth <= rOuter) {
    return new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  }

  const sInner = zAbs < rOuter ? Math.sqrt(Math.max(0.0, rOuter * rOuter - z * z)) : 0.0;
  const sOuter = Math.sqrt(Math.max(0.0, rEarth * rEarth - z * z));
  if (!(sOuter > sInner + 1.0e-10)) {
    return new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  }

  const positions = [];
  const indices = [];
  for (let ir = 0; ir < 2; ir++) {
    const s = ir === 0 ? sInner : sOuter;
    for (let ip = 0; ip < np; ip++) {
      const phi = phiAtIndex(ip);
      positions.push(s * Math.cos(phi), s * Math.sin(phi), z);
    }
  }
  for (let ip = 0; ip < np; ip++) {
    const ip1 = (ip + 1) % np;
    const a = ip;
    const b = ip1;
    const c = np + ip;
    const d = np + ip1;
    indices.push(a, c, b, b, c, d);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, makeGapFillerMaterial(opacity));
  mesh.name = "horizontal-gap-filler";
  return mesh;
}

function makeMeridionalGapFillerMesh(phiDeg, opacity) {
  const requestedPhi = THREE.MathUtils.degToRad(phiDeg);
  const cosPhi = Math.cos(requestedPhi);
  const sinPhi = Math.sin(requestedPhi);
  const rOuter = metadata.r_outer;
  const rEarth = earthRadius();
  if (rEarth <= rOuter) {
    return new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  }

  const nt = metadata.ntheta;
  const thetaExt = [0.0];
  for (let j = 0; j < nt; j++) thetaExt.push(thetaAtIndex(j));
  thetaExt.push(Math.PI);

  const columns = [];
  for (let j = 0; j < thetaExt.length; j++) columns.push({ theta: thetaExt[j], sign: 1.0 });
  for (let j = thetaExt.length - 1; j >= 0; j--) columns.push({ theta: thetaExt[j], sign: -1.0 });
  const ncol = columns.length;

  const positions = [];
  const indices = [];
  for (let ir = 0; ir < 2; ir++) {
    const r = ir === 0 ? rOuter : rEarth;
    for (const colInfo of columns) {
      const signedS = colInfo.sign * r * Math.sin(colInfo.theta);
      positions.push(
        signedS * cosPhi,
        signedS * sinPhi,
        r * Math.cos(colInfo.theta)
      );
    }
  }
  for (let jc = 0; jc < ncol; jc++) {
    const jn = (jc + 1) % ncol;
    const a = jc;
    const b = jn;
    const c = ncol + jc;
    const d = ncol + jn;
    indices.push(a, c, b, b, c, d);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, makeGapFillerMaterial(opacity));
  mesh.name = "meridional-gap-filler";
  return mesh;
}

async function rebuildGapFillers() {
  disposeObject(equatorFillerMesh); equatorFillerMesh = null;
  disposeObject(equator2FillerMesh); equator2FillerMesh = null;
  disposeObject(meridianFillerMesh); meridianFillerMesh = null;
  disposeObject(meridian2FillerMesh); meridian2FillerMesh = null;

  if (!params.showEarthSurface || !params.showSliceGapFiller || secondaryDataset) return;

  equatorFillerMesh = makeHorizontalGapFillerMesh(0.0, params.sliceGapFillerOpacity);
  equatorFillerMesh.visible = params.showEquator;
  datasetGroup.add(equatorFillerMesh);

  const z2 = clamp(Number(params.equator2Z), -1.0, 1.0) * metadata.r_outer;
  equator2FillerMesh = makeHorizontalGapFillerMesh(z2, params.sliceGapFillerOpacity);
  equator2FillerMesh.visible = params.showEquator2;
  datasetGroup.add(equator2FillerMesh);

  meridianFillerMesh = makeMeridionalGapFillerMesh(params.meridianPhiDeg, params.sliceGapFillerOpacity);
  meridianFillerMesh.visible = params.showMeridian;
  datasetGroup.add(meridianFillerMesh);

  meridian2FillerMesh = makeMeridionalGapFillerMesh(params.meridian2PhiDeg, params.sliceGapFillerOpacity);
  meridian2FillerMesh.visible = params.showMeridian2;
  datasetGroup.add(meridian2FillerMesh);
}

function horizontalSliceRange(...args) {
  return withFieldGrid(args[0], () => horizontalSliceRangeOnGrid(...args));
}

function horizontalSliceRangeOnGrid(field, z, slot) {
  const raw = horizontalSliceRawRange(field, z);
  return applyScale(slot, raw[0], raw[1]);
}

function makeHorizontalSliceMesh(...args) {
  return placeFieldMesh(withFieldGrid(args[0], () => makeHorizontalSliceMeshOnGrid(...args)), args[0]);
}

function makeHorizontalSliceMeshOnGrid(field, z, opacity, vmin, vmax, colormap) {
  const np = metadata.nphi;
  const domain = fieldDisplayDomain(field);
  const rInner = domain.rMin;
  const rOuter = domain.rMax;
  const zAbs = Math.abs(z);

  const positions = [];
  const colors = [];
  const indices = [];
  const sampleIndices = [], sampleWeights = [], values = [];
  const sample = fieldSliceSampler(field);

  if (zAbs >= rOuter) {
    return new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  }

  const sMin = zAbs < rInner ? Math.sqrt(Math.max(0.0, rInner * rInner - z * z)) : 0.0;
  const sMax = Math.sqrt(Math.max(0.0, rOuter * rOuter - z * z));
  const sValues = [sMin];
  const sEps = 1.0e-10 * Math.max(1.0, rOuter);
  const rLow = Math.max(rInner, zAbs);
  for (let ir = domain.start; ir <= domain.end; ir++) {
    const rNode = radiusAtIndex(ir);
    if (rNode > rLow + sEps && rNode < rOuter - sEps) {
      const sNode = Math.sqrt(Math.max(0.0, rNode * rNode - z * z));
      if (sNode > sValues[sValues.length - 1] + sEps && sNode < sMax - sEps) {
        sValues.push(sNode);
      }
    }
  }
  if (sMax > sValues[sValues.length - 1] + sEps || sValues.length < 2) sValues.push(sMax);

  for (let is = 0; is < sValues.length; is++) {
    const s = sValues[is];
    const radius = Math.sqrt(s * s + z * z);
    const theta = radius > 0 ? Math.acos(clamp(z / radius, -1.0, 1.0)) : 0.5 * Math.PI;

    for (let ip = 0; ip < np; ip++) {
      const phi = phiAtIndex(ip);
      positions.push(s * Math.cos(phi), s * Math.sin(phi), z);

      const stencil = sample(radius, theta, phi);
      appendSliceStencil(sampleIndices, sampleWeights, stencil);
      const val = stencilValue(stencil, sample.valueAt);
      values.push(val);
      const col = colourMap(val, vmin, vmax, colormap);
      colors.push(col.r, col.g, col.b);
    }
  }

  for (let is = 0; is < sValues.length - 1; is++) {
    for (let ip = 0; ip < np; ip++) {
      const ip1 = (ip + 1) % np;
      const a = is * np + ip;
      const b = is * np + ip1;
      const c = (is + 1) * np + ip;
      const d = (is + 1) * np + ip1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
  colorAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("color", colorAttribute);
  geometry.setIndex(indices);

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  applyOpacityAndDepth(material, opacity);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.viewerTopology = {
    domainKey: JSON.stringify(fieldDisplayDomain(field)),
    kind: "horizontal",
    polePolicy: sample.polePolicy,
    z,
    sampleIndices: Int32Array.from(sampleIndices),
    sampleWeights: Float32Array.from(sampleWeights),
    vertexCount: values.length,
  };
  setSliceColours(mesh, values, vmin, vmax, getColourStops(colormap));
  return mesh;
}

function makeMeridionalSliceMesh(...args) {
  return placeFieldMesh(withFieldGrid(args[0], () => makeMeridionalSliceMeshOnGrid(...args)), args[0]);
}

function makeMeridionalSliceMeshOnGrid(field, phiDeg, opacity, vmin, vmax, colormap, side = "both") {
  const domain = fieldDisplayDomain(field);
  const nr = Math.max(0, domain.end - domain.start + 1);
  const nt = metadata.ntheta;
  const requestedPhi = THREE.MathUtils.degToRad(phiDeg);
  const sample = fieldSliceSampler(field);

  const positions = [];
  const colors = [];
  const indices = [];
  const sampleIndices = [], sampleWeights = [], values = [];

  // Geometry reaches the axis even on Gauss grids. The sampler supplies a
  // common scalar/radial pole limit, without averaging tangential components.
  const thetaExt = [0, ...Array.from({ length: nt }, (_, j) => thetaAtIndex(j))
    .filter(theta => theta > 0 && theta < Math.PI), Math.PI];

  const columns = [];

  if (side === "both" || side === "right") {
    // Positive cylindrical-radius side: phi.
    for (let j = 0; j < thetaExt.length; j++) {
      columns.push({
        theta: thetaExt[j],
        phi: requestedPhi,
        sign: 1.0,
      });
    }
  }

  if (side === "both" || side === "left") {
    // Negative cylindrical-radius side: phi + pi. Reverse only when joining
    // both sides into the legacy continuous plane.
    const order = side === "both"
      ? Array.from({ length: thetaExt.length }, (_, j) => thetaExt.length - 1 - j)
      : Array.from({ length: thetaExt.length }, (_, j) => j);
    for (const j of order) {
      columns.push({
        theta: thetaExt[j],
        phi: requestedPhi + Math.PI,
        sign: -1.0,
      });
    }
  }

  const ncol = columns.length;
  const cosPhi = Math.cos(requestedPhi);
  const sinPhi = Math.sin(requestedPhi);

  for (let ir = domain.start; ir <= domain.end; ir++) {
    const r = radiusAtIndex(ir);

    for (const colInfo of columns) {
      const theta = colInfo.theta;
      const signedS = theta === 0 || theta === Math.PI ? 0 : colInfo.sign * r * Math.sin(theta);

      positions.push(
        signedS * cosPhi,
        signedS * sinPhi,
        r * Math.cos(theta)
      );

      const stencil = sample(r, theta, colInfo.phi);
      appendSliceStencil(sampleIndices, sampleWeights, stencil);
      const val = stencilValue(stencil, sample.valueAt);
      values.push(val);
      const col = colourMap(val, vmin, vmax, colormap);
      colors.push(col.r, col.g, col.b);
    }
  }

  // A two-sided legacy plane closes cyclically at its poles. A single half is
  // deliberately open at the rotation axis so its independently coloured
  // neighbour can meet it without triangles spanning north to south.
  for (let ir = 0; ir < nr - 1; ir++) {
    const segmentCount = side === "both" ? ncol : ncol - 1;
    for (let jc = 0; jc < segmentCount; jc++) {
      const jn = side === "both" ? (jc + 1) % ncol : jc + 1;
      const a = ir * ncol + jc;
      const b = ir * ncol + jn;
      const c = (ir + 1) * ncol + jc;
      const d = (ir + 1) * ncol + jn;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
  colorAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("color", colorAttribute);
  geometry.setIndex(indices);

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  applyOpacityAndDepth(material, opacity);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.viewerTopology = {
    domainKey: JSON.stringify(domain),
    kind: "meridian",
    polePolicy: sample.polePolicy,
    phiDeg,
    side,
    sampleIndices: Int32Array.from(sampleIndices),
    sampleWeights: Float32Array.from(sampleWeights),
    vertexCount: values.length,
  };
  setSliceColours(mesh, values, vmin, vmax, getColourStops(colormap));
  return mesh;
}

function makeSplitMeridionalSliceGroup(rightField, leftField, phiDeg, settings) {
  const group = new THREE.Group();
  group.userData.viewerTopology = { kind: "split-meridian", phiDeg };
  const right = makeMeridionalSliceMesh(
    rightField, phiDeg, settings.right.opacity, settings.right.vmin,
    settings.right.vmax, settings.right.colormap, "right"
  );
  right.userData.meridianSide = "right";
  const left = makeMeridionalSliceMesh(
    leftField, phiDeg, settings.left.opacity, settings.left.vmin,
    settings.left.vmax, settings.left.colormap, "left"
  );
  left.userData.meridianSide = "left";
  group.add(right, left);
  return group;
}


function updateMeshColourBuffer(mesh, valueAtVertex, vmin, vmax, colormap) {
  const colorAttribute = mesh?.geometry?.getAttribute("color");
  if (!colorAttribute) return false;
  const colors = colorAttribute.array;
  const vertexCount = colorAttribute.count;
  const values = new Float32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    const val = valueAtVertex(i);
    values[i] = val;
    const col = colourMap(val, vmin, vmax, colormap);
    const j = 3 * i;
    colors[j] = col.r;
    colors[j + 1] = col.g;
    colors[j + 2] = col.b;
  }
  colorAttribute.needsUpdate = true;
  if (typeof setSliceColours === "function" && typeof getColourStops === "function" && mesh?.material) {
    setSliceColours(mesh, values, vmin, vmax, getColourStops(colormap));
  }
  return true;
}

function updateSurfaceMeshColours(...args) {
  if (!meshMatchesFieldGrid(args[0], args[1])) return false;
  return withFieldGrid(args[1], () => updateSurfaceMeshColoursOnGrid(...args));
}

function updateSurfaceMeshColoursOnGrid(mesh, field, radiusIndex, vmin, vmax, colormap) {
  const topology = mesh?.userData?.viewerTopology;
  if (!topology || topology.kind !== "surface" || topology.radiusIndex !== radiusIndex) return false;
  const nt = metadata.ntheta;
  const np = metadata.nphi;
  const hasNorthCap = Boolean(topology.hasNorthCap);
  const hasSouthCap = Boolean(topology.hasSouthCap);
  let northVal = NaN;
  if (hasNorthCap) {
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = volumeDisplayValue(field, idx(radiusIndex, 0, ip));
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    northVal = count > 0 ? sum / count : NaN;
  }
  let southVal = NaN;
  if (hasSouthCap) {
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = volumeDisplayValue(field, idx(radiusIndex, nt - 1, ip));
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    southVal = count > 0 ? sum / count : NaN;
  }
  return updateMeshColourBuffer(mesh, (i) => {
    if (hasNorthCap && i === topology.northPoleIndex) return northVal;
    if (hasSouthCap && i === topology.southPoleIndex) return southVal;
    const it = Math.floor(i / np);
    const ip = i % np;
    return volumeDisplayValue(field, idx(radiusIndex, it, ip));
  }, vmin, vmax, colormap);
}


function updateRadialSurfaceMeshColours(...args) {
  if (!meshMatchesFieldGrid(args[0], args[1])) return false;
  return withFieldGrid(args[1], () => updateRadialSurfaceMeshColoursOnGrid(...args));
}

function updateRadialSurfaceMeshColoursOnGrid(mesh, field, sampling, vmin, vmax, colormap) {
  const topology = mesh?.userData?.viewerTopology;
  if (!topology || topology.kind !== "radial-surface") return false;
  const sameSampling = topology.i0 === sampling.i0
    && topology.i1 === sampling.i1
    && Math.abs(Number(topology.weight) - Number(sampling.weight)) < 1.0e-12
    && Math.abs(Number(topology.radius) - Number(sampling.radius)) < 1.0e-12;
  if (!sameSampling) return false;
  const nt = metadata.ntheta;
  const np = metadata.nphi;
  const hasNorthCap = Boolean(topology.hasNorthCap);
  const hasSouthCap = Boolean(topology.hasSouthCap);
  let northVal = NaN;
  if (hasNorthCap) {
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = radialSurfaceValue(field, sampling, 0, ip);
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    northVal = count > 0 ? sum / count : NaN;
  }
  let southVal = NaN;
  if (hasSouthCap) {
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = radialSurfaceValue(field, sampling, nt - 1, ip);
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    southVal = count > 0 ? sum / count : NaN;
  }
  return updateMeshColourBuffer(mesh, (i) => {
    if (hasNorthCap && i === topology.northPoleIndex) return northVal;
    if (hasSouthCap && i === topology.southPoleIndex) return southVal;
    const it = Math.floor(i / np);
    const ip = i % np;
    return radialSurfaceValue(field, sampling, it, ip);
  }, vmin, vmax, colormap);
}

function updateCmbMeshColours(...args) {
  if (!meshMatchesFieldGrid(args[0], args[1])) return false;
  return withFieldGrid(args[1], () => updateCmbMeshColoursOnGrid(...args));
}

function updateCmbMeshColoursOnGrid(mesh, fieldObject, radiusIndex, vmin, vmax, colormap) {
  const topology = mesh?.userData?.viewerTopology;
  if (!topology || topology.kind !== "cmb" || topology.radiusIndex !== radiusIndex) return false;
  const nt = metadata.ntheta;
  const np = metadata.nphi;
  const hasNorthCap = Boolean(topology.hasNorthCap);
  const hasSouthCap = Boolean(topology.hasSouthCap);
  let northVal = NaN;
  if (hasNorthCap) {
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = cmbValue(fieldObject, radiusIndex, 0, ip);
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    northVal = count > 0 ? sum / count : NaN;
  }
  let southVal = NaN;
  if (hasSouthCap) {
    let sum = 0, count = 0;
    for (let ip = 0; ip < np; ip++) {
      const v = cmbValue(fieldObject, radiusIndex, nt - 1, ip);
      if (Number.isFinite(v)) { sum += v; count++; }
    }
    southVal = count > 0 ? sum / count : NaN;
  }
  return updateMeshColourBuffer(mesh, (i) => {
    if (hasNorthCap && i === topology.northPoleIndex) return northVal;
    if (hasSouthCap && i === topology.southPoleIndex) return southVal;
    const it = Math.floor(i / np);
    const ip = i % np;
    return cmbValue(fieldObject, radiusIndex, it, ip);
  }, vmin, vmax, colormap);
}

function updateSampledMeshColours(...args) {
  if (!meshMatchesFieldGrid(args[0], args[1])) return false;
  return withFieldGrid(args[1], () => updateSampledMeshColoursOnGrid(...args));
}

function updateSampledMeshColoursOnGrid(mesh, field, expectedKind, vmin, vmax, colormap) {
  const topology = mesh?.userData?.viewerTopology;
  if (!topology || topology.kind !== expectedKind || !topology.sampleIndices) return false;
  if (topology.domainKey !== JSON.stringify(fieldDisplayDomain(field))) return false;
  const sample = fieldSliceSampler(field);
  if (topology.polePolicy !== sample.polePolicy) return false;
  const values = Float64Array.from({ length: topology.vertexCount }, (_, i) =>
    cachedSliceValue(topology.sampleIndices, topology.sampleWeights, i, sample.valueAt));
  return updateMeshColourBuffer(mesh, i => values[i], vmin, vmax, colormap);
}


function disposeObject(obj) {
  if (!obj) return;
  const objects = [];
  if (typeof obj.traverse === "function") obj.traverse((child) => objects.push(child));
  else objects.push(obj);
  const materials = new Set();
  for (const child of objects) {
    child.geometry?.dispose?.();
    // Surface images are cloned for each mesh's longitude transform. They are
    // owned by that mesh and must be released when switching bodies or modes.
    if (child.userData?.viewerTopology?.kind === "earth-texture") child.material?.map?.dispose?.();
    if (Array.isArray(child.material)) child.material.forEach((material) => materials.add(material));
    else if (child.material) materials.add(child.material);
  }
  materials.forEach((material) => material.dispose?.());

  datasetGroup.remove(obj);
}

function disposeFieldLineGroups() {
  const groupsToDispose = [];

  for (const key of Object.keys(fieldLineGroups)) {
    if (fieldLineGroups[key]) groupsToDispose.push(fieldLineGroups[key]);
    fieldLineGroups[key] = null;
  }

  // Defensive cleanup: remove any old line group that might have been left in
  // the scene by an earlier version or a reload. This fixes the case where
  // lines remain visible after the GUI toggle is switched off.
  datasetGroup.traverse((obj) => {
    if (obj.userData?.isMagneticFieldLineGroup && !groupsToDispose.includes(obj)) {
      groupsToDispose.push(obj);
    }
  });

  for (const group of groupsToDispose) {
    const materials = new Set();
    group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) {
          for (const mat of obj.material) materials.add(mat);
        } else {
          materials.add(obj.material);
        }
      }
    });
    for (const mat of materials) mat.dispose?.();
    datasetGroup.remove(group);
  }
}

function setStatusSummary(lastFieldName = null) {
  const dataset = datasetRootPath ? `dataset=${datasetRootPath} | ` : "";
  const title = metadata.title ? `${metadata.title} | ` : "";
  const sim = metadata.magnetic?.classification ? `${metadata.magnetic.classification} | ` : "";
  const shownMap = {shell: "shell/internal", exterior: "exterior potential/poloidal", both: "both"};
  const lineMode = metadata.field_lines?.mode ? `B lines=${metadata.field_lines.mode}, shown=${shownMap[params.fieldLineDisplay] || params.fieldLineDisplay} | ` : "";
  const earthText = params.showEarthSurface
    ? `, Surface=${params.earthDisplayMode === "magnetic" ? params.earthField : SURFACE_TEXTURES[params.earthTextureBody]?.label}`
    : "";
  const labelFor = (fieldName) => {
    const match = /^PHI:([1-4])$/.exec(String(fieldName || ""));
    if (match && Number(match[1]) > params.phiAvgCount) return fieldName;
    return getDisplayFieldLabel(fieldName);
  };
  const fieldText = `${displayBoundaryName("cmb")}=${labelFor(params.cmbField)}, ${displayBoundaryName("icb")}=${labelFor(params.icbField)}, R=${labelFor(params.radialField)}@${Number(params.radialSurfaceRadiusRo).toFixed(3)}ro${earthText}, Eq1=${labelFor(params.equatorField)}, Eq2=${labelFor(params.equator2Field)}, Mer1=${meridianFieldSummary("meridian")}, Mer2=${meridianFieldSummary("meridian2")}`;
  const changed = lastFieldName ? ` | updated=${lastFieldName}` : "";
  const groups = Object.values(fieldLineGroups).filter(Boolean);
  const tubeInfo = params.showFieldLines && params.lineRenderMode === "b2-tubes"
    ? ` | Tube diameter ∝ B²; reference |B|=${formatNumber(groups[0]?.userData.tubeReference || 1)}`
      + `; ${groups[0]?.userData.tubeSimplified ? "simplified" : "original"} points `
      + `${groups.reduce((sum, g) => sum + (g.userData.tubePoints || 0), 0).toLocaleString()}`
      + `/${groups.reduce((sum, g) => sum + (g.userData.tubeOriginalPoints || 0), 0).toLocaleString()}`
      + `; mesh estimate ${(groups.reduce((sum, g) => sum + (g.userData.tubeEstimatedBytes || 0), 0) / 1024 ** 2).toFixed(1)}/${tubeGeometryLimitMiB()} MiB`
      + (groups[0]?.userData.tubeDetail?.automatic
        ? `; auto errors: shape ${groups[0].userData.tubeDetail.shapeError} ro, B² ${groups[0].userData.tubeDetail.energyErrorPercent}%` : "")
      + (groups.some(g => g.userData.sampledTubeStrengths) ? " (legacy strengths sampled on viewer grid)" : "")
      + (groups.some(g => g.userData.missingTubeStrengths) ? "; lines without strengths keep constant width" : "") : "";
  setStatus(`${dataset}${title}${sim}${lineMode}${fieldText}${changed}${tubeInfo} | grid ${metadata.nr} x ${metadata.ntheta} x ${metadata.nphi}`);
}

async function rebuildCMB(options = {}) {
  const request = beginRenderRequest("cmb");
  const reuseGeometry = Boolean(options.reuseGeometry);
  const fieldObject = await loadForRender(request, () => loadCmbDisplayField(params.cmbField, request.context));
  if (!renderRequestIsCurrent(request)) return;
  const fieldLabel = getDisplayFieldLabel(params.cmbField);
  const radialIndex = fieldSourceGrid(fieldObject).meta.nr - 1;
  const [vmin, vmax] = cmbDisplayRange(fieldObject, radialIndex, "cmb");

  if (reuseGeometry && cmbMesh && updateCmbMeshColours(cmbMesh, fieldObject, radialIndex, vmin, vmax, params.cmbColormap)) {
    cmbMesh.visible = params.showCMB;
    applyOpacityAndDepth(cmbMesh.material, params.cmbOpacity);
    setColourbarForSlot("cmb", fieldLabel, vmin, vmax, params.cmbField);
  } else {
    const cmbClip = getSurfaceClipOptions("cmb");
    const replacement = makeCmbSurfaceMesh(fieldObject, radialIndex, params.cmbOpacity, vmin, vmax, params.cmbColormap, cmbClip);
    disposeObject(cmbMesh);
    cmbMesh = replacement;
    cmbMesh.visible = params.showCMB;
    datasetGroup.add(cmbMesh);
    setColourbarForSlot("cmb", fieldLabel, vmin, vmax, params.cmbField);
    if (!options.skipAncillary) await updateEarthSurface();
  }
  if (typeof tagMeshProbeInfo === "function") {
    tagMeshProbeInfo(cmbMesh, {
      slot: "cmb",
      fieldLabel,
      sourceFieldName: params.cmbField,
      fieldObject,
      fixedRadius: withFieldGrid(fieldObject, () => radiusAtIndex(radialIndex)),
      fixedRadialIndex: fieldObject?.kind === "volume" ? radialIndex : null,
    });
  }
  if (!renderRequestIsCurrent(request)) return;
  setStatusSummary(`${displayBoundaryName("cmb")}:${fieldLabel}`);
}

async function rebuildICB(options = {}) {
  if (metadata.surface_only && getVolumeFieldNames().length === 0) return;
  const request = beginRenderRequest("icb");
  if (!resolveFieldSource(params.icbField).meta.has_inner_core) {
    disposeObject(icbMesh);
    icbMesh = null;
    hideColourbarForSlot("icb");
    return;
  }
  const reuseGeometry = Boolean(options.reuseGeometry);
  const field = await loadForRender(request, () => loadDisplayField(params.icbField, request.context));
  if (!renderRequestIsCurrent(request)) return;
  const fieldLabel = getDisplayFieldLabel(params.icbField);
  const radialIndex = withFieldGrid(field, () => icbRadiusIndex());
  const [vmin, vmax] = surfaceRange(field, radialIndex, "icb");

  if (reuseGeometry && icbMesh && updateSurfaceMeshColours(icbMesh, field, radialIndex, vmin, vmax, params.icbColormap)) {
    icbMesh.visible = params.showICB;
    applyOpacityAndDepth(icbMesh.material, params.icbOpacity);
    setColourbarForSlot("icb", fieldLabel, vmin, vmax, params.icbField);
  } else {
    const replacement = makeSurfaceMesh(field, radialIndex, params.icbOpacity, vmin, vmax, params.icbColormap);
    disposeObject(icbMesh);
    icbMesh = replacement;
    icbMesh.visible = params.showICB;
    datasetGroup.add(icbMesh);
    setColourbarForSlot("icb", fieldLabel, vmin, vmax, params.icbField);
  }
  if (typeof tagMeshProbeInfo === "function") {
    tagMeshProbeInfo(icbMesh, {
      slot: "icb",
      fieldLabel,
      sourceFieldName: params.icbField,
      field,
      fixedRadius: withFieldGrid(field, () => radiusAtIndex(radialIndex)),
      fixedRadialIndex: radialIndex,
    });
  }
  setStatusSummary(`${displayBoundaryName("icb")}:${fieldLabel}`);
}


async function rebuildRadialSurface(options = {}) {
  if (metadata.surface_only && getVolumeFieldNames().length === 0) return;
  const request = beginRenderRequest("radial");
  const reuseGeometry = Boolean(options.reuseGeometry);
  const field = await loadForRender(request, () => loadDisplayField(params.radialField, request.context));
  if (!renderRequestIsCurrent(request)) return;
  const fieldLabel = getDisplayFieldLabel(params.radialField);
  const sampling = radialSurfaceSampling(field);
  const [vmin, vmax] = radialSurfaceRange(field, sampling, "radial");

  if (
    reuseGeometry
    && radialSurfaceMesh
    && updateRadialSurfaceMeshColours(
      radialSurfaceMesh,
      field,
      sampling,
      vmin,
      vmax,
      params.radialColormap
    )
  ) {
    radialSurfaceMesh.visible = params.showRadialSurface;
    applyOpacityAndDepth(radialSurfaceMesh.material, params.radialOpacity);
    setColourbarForSlot("radial", fieldLabel, vmin, vmax, params.radialField);
  } else {
    const replacement = makeRadialSurfaceMesh(
      field,
      sampling,
      params.radialOpacity,
      vmin,
      vmax,
      params.radialColormap
    );
    disposeObject(radialSurfaceMesh);
    radialSurfaceMesh = replacement;
    radialSurfaceMesh.visible = params.showRadialSurface;
    datasetGroup.add(radialSurfaceMesh);
    setColourbarForSlot("radial", fieldLabel, vmin, vmax, params.radialField);
  }
  if (typeof tagMeshProbeInfo === "function") {
    tagMeshProbeInfo(radialSurfaceMesh, {
      slot: "radial",
      fieldLabel,
      sourceFieldName: params.radialField,
      field,
      fixedRadius: sampling.radius,
      clampToDomain: true,
    });
  }

  const rOuter = Math.max(Math.abs(Number(fieldSourceGrid(field).meta.r_outer)) || 1.0, 1.0e-30);
  const actualRatio = sampling.radius / rOuter;
  const clampText = sampling.clamped ? " (clamped to data domain)" : "";
  setStatusSummary(
    `Radial sphere:${fieldLabel}, r/ro=${actualRatio.toFixed(4)}${clampText}`
  );
}

async function rebuildEquator(options = {}) {
  if (metadata.surface_only && getVolumeFieldNames().length === 0) return;
  const request = beginRenderRequest("equator");
  const reuseGeometry = Boolean(options.reuseGeometry);
  const field = await loadForRender(request, () => loadDisplayField(params.equatorField, request.context));
  if (!renderRequestIsCurrent(request)) return;
  const fieldLabel = getDisplayFieldLabel(params.equatorField);
  const [vmin, vmax] = horizontalSliceRange(field, 0.0, "equator");

  if (reuseGeometry && equatorMesh && updateSampledMeshColours(equatorMesh, field, "horizontal", vmin, vmax, params.equatorColormap)) {
    equatorMesh.visible = params.showEquator;
    applyOpacityAndDepth(equatorMesh.material, params.equatorOpacity);
    setColourbarForSlot("equator", fieldLabel, vmin, vmax, params.equatorField);
  } else {
    const replacement = makeHorizontalSliceMesh(field, 0.0, params.equatorOpacity, vmin, vmax, params.equatorColormap);
    disposeObject(equatorMesh);
    equatorMesh = replacement;
    equatorMesh.visible = params.showEquator;
    datasetGroup.add(equatorMesh);
    setColourbarForSlot("equator", fieldLabel, vmin, vmax, params.equatorField);
    if (!options.skipAncillary) await rebuildGapFillers();
  }
  if (typeof tagMeshProbeInfo === "function") {
    tagMeshProbeInfo(equatorMesh, {
      slot: "equator",
      fieldLabel,
      sourceFieldName: params.equatorField,
      field,
      clampToDomain: true,
    });
  }
  if (!renderRequestIsCurrent(request)) return;
  setStatusSummary(`Equator:${fieldLabel}`);
}

async function rebuildEquator2(options = {}) {
  if (metadata.surface_only && getVolumeFieldNames().length === 0) return;
  const request = beginRenderRequest("equator2");
  const reuseGeometry = Boolean(options.reuseGeometry);
  const field = await loadForRender(request, () => loadDisplayField(params.equator2Field, request.context));
  if (!renderRequestIsCurrent(request)) return;
  const fieldLabel = getDisplayFieldLabel(params.equator2Field);
  const z = params.equator2Z * fieldSourceGrid(field).meta.r_outer;
  const [vmin, vmax] = horizontalSliceRange(field, z, "equator2");

  const topologyMatches = equator2Mesh?.userData?.viewerTopology?.kind === "horizontal" &&
    Math.abs(Number(equator2Mesh.userData.viewerTopology.z) - z) < 1.0e-12;
  if (reuseGeometry && topologyMatches && updateSampledMeshColours(equator2Mesh, field, "horizontal", vmin, vmax, params.equator2Colormap)) {
    equator2Mesh.visible = params.showEquator2;
    applyOpacityAndDepth(equator2Mesh.material, params.equator2Opacity);
    setColourbarForSlot("equator2", fieldLabel, vmin, vmax, params.equator2Field);
  } else {
    const replacement = makeHorizontalSliceMesh(field, z, params.equator2Opacity, vmin, vmax, params.equator2Colormap);
    disposeObject(equator2Mesh);
    equator2Mesh = replacement;
    equator2Mesh.visible = params.showEquator2;
    datasetGroup.add(equator2Mesh);
    setColourbarForSlot("equator2", fieldLabel, vmin, vmax, params.equator2Field);
    if (!options.skipAncillary) await rebuildGapFillers();
  }
  if (typeof tagMeshProbeInfo === "function") {
    tagMeshProbeInfo(equator2Mesh, {
      slot: "equator2",
      fieldLabel,
      sourceFieldName: params.equator2Field,
      field,
      clampToDomain: true,
    });
  }
  if (!renderRequestIsCurrent(request)) return;
  setStatusSummary(`Equator2:${fieldLabel}`);
}

async function rebuildMeridian(options = {}) {
  if (metadata.surface_only && getVolumeFieldNames().length === 0) return;
  // Synchronize linked halves before capturing the request signature. Doing
  // this afterwards makes a field/colour change invalidate its own rebuild.
  syncLinkedMeridianSide("meridian");
  const request = beginRenderRequest("meridian");
  const reuseGeometry = Boolean(options.reuseGeometry);
  const independent = meridianSidesAreIndependent("meridian");
  const loaded = await loadForRender(request, async () => {
    const rightField = await loadMeridianDisplayField("meridian", request.context);
    const leftField = independent ? await loadMeridianDisplayField("meridianLeft", request.context) : rightField;
    return [rightField, leftField];
  });
  if (!loaded || !renderRequestIsCurrent(request)) return;
  const [rightField, leftField] = loaded;
  const [rightMin, rightMax] = independent
    ? meridianHalfRange(rightField, params.meridianPhiDeg, "right", "meridian")
    : meridianRange(rightField, params.meridianPhiDeg, "meridian");
  const [leftMin, leftMax] = independent
    ? meridianHalfRange(leftField, params.meridianPhiDeg, "left", "meridianLeft")
    : [rightMin, rightMax];
  const topologyMatches = reuseGeometry
    && typeof updateSampledMeshColours === "function"
    && meridianMesh?.userData?.viewerTopology?.kind === "split-meridian"
    && Math.abs(Number(meridianMesh.userData.viewerTopology.phiDeg) - params.meridianPhiDeg) < 1.0e-12;
  const rightChild = topologyMatches ? meridianMesh.children?.find((c) => c.userData?.meridianSide === "right") : null;
  const leftChild = topologyMatches ? meridianMesh.children?.find((c) => c.userData?.meridianSide === "left") : null;
  if (
    rightChild && leftChild
    && updateSampledMeshColours(rightChild, rightField, "meridian", rightMin, rightMax, params.meridianColormap)
    && updateSampledMeshColours(leftChild, leftField, "meridian", leftMin, leftMax, params.meridianLeftColormap)
  ) {
    meridianMesh.visible = params.showMeridian;
    applyOpacityAndDepth(rightChild.material, params.meridianOpacity);
    applyOpacityAndDepth(leftChild.material, params.meridianLeftOpacity);
    setColourbarForSlot("meridian", meridianDisplayLabel("meridian"), rightMin, rightMax, params.meridianField);
    setColourbarForSlot("meridianLeft", meridianDisplayLabel("meridianLeft"), leftMin, leftMax, params.meridianLeftField);
    if (!independent) hideColourbarForSlot("meridianLeft");
  } else {
    const replacement = makeSplitMeridionalSliceGroup(rightField, leftField, params.meridianPhiDeg, {
      right: { opacity: params.meridianOpacity, vmin: rightMin, vmax: rightMax, colormap: params.meridianColormap },
      left: { opacity: params.meridianLeftOpacity, vmin: leftMin, vmax: leftMax, colormap: params.meridianLeftColormap },
    });
    disposeObject(meridianMesh);
    meridianMesh = replacement;
    meridianMesh.visible = params.showMeridian;
    datasetGroup.add(meridianMesh);
    setColourbarForSlot("meridian", meridianDisplayLabel("meridian"), rightMin, rightMax, params.meridianField);
    setColourbarForSlot("meridianLeft", meridianDisplayLabel("meridianLeft"), leftMin, leftMax, params.meridianLeftField);
    if (!independent) hideColourbarForSlot("meridianLeft");
    if (!options.skipAncillary) await rebuildGapFillers();
  }
  if (typeof tagMeshProbeInfo === "function" && meridianMesh?.children) {
    const rMesh = meridianMesh.children.find((c) => c.userData?.meridianSide === "right");
    const lMesh = meridianMesh.children.find((c) => c.userData?.meridianSide === "left");
    tagMeshProbeInfo(rMesh, {
      slot: "meridian",
      fieldLabel: meridianDisplayLabel("meridian"),
      sourceFieldName: params.meridianField,
      field: rightField,
      clampToDomain: true,
    });
    tagMeshProbeInfo(lMesh, {
      slot: independent ? "meridianLeft" : "meridian",
      fieldLabel: meridianDisplayLabel(independent ? "meridianLeft" : "meridian"),
      sourceFieldName: independent ? params.meridianLeftField : params.meridianField,
      field: leftField,
      clampToDomain: true,
    });
  }
  if (!renderRequestIsCurrent(request)) return;
  setStatusSummary(`Meridian:${meridianFieldSummary("meridian")}`);
}

async function rebuildMeridian2(options = {}) {
  if (metadata.surface_only && getVolumeFieldNames().length === 0) return;
  syncLinkedMeridianSide("meridian2");
  const request = beginRenderRequest("meridian2");
  const reuseGeometry = Boolean(options.reuseGeometry);
  const independent = meridianSidesAreIndependent("meridian2");
  const loaded = await loadForRender(request, async () => {
    const rightField = await loadMeridianDisplayField("meridian2", request.context);
    const leftField = independent ? await loadMeridianDisplayField("meridian2Left", request.context) : rightField;
    return [rightField, leftField];
  });
  if (!loaded || !renderRequestIsCurrent(request)) return;
  const [rightField, leftField] = loaded;
  const [rightMin, rightMax] = independent
    ? meridianHalfRange(rightField, params.meridian2PhiDeg, "right", "meridian2")
    : meridianRange(rightField, params.meridian2PhiDeg, "meridian2");
  const [leftMin, leftMax] = independent
    ? meridianHalfRange(leftField, params.meridian2PhiDeg, "left", "meridian2Left")
    : [rightMin, rightMax];
  const topologyMatches = reuseGeometry
    && typeof updateSampledMeshColours === "function"
    && meridian2Mesh?.userData?.viewerTopology?.kind === "split-meridian"
    && Math.abs(Number(meridian2Mesh.userData.viewerTopology.phiDeg) - params.meridian2PhiDeg) < 1.0e-12;
  const rightChild = topologyMatches ? meridian2Mesh.children?.find((c) => c.userData?.meridianSide === "right") : null;
  const leftChild = topologyMatches ? meridian2Mesh.children?.find((c) => c.userData?.meridianSide === "left") : null;
  if (
    rightChild && leftChild
    && updateSampledMeshColours(rightChild, rightField, "meridian", rightMin, rightMax, params.meridian2Colormap)
    && updateSampledMeshColours(leftChild, leftField, "meridian", leftMin, leftMax, params.meridian2LeftColormap)
  ) {
    meridian2Mesh.visible = params.showMeridian2;
    applyOpacityAndDepth(rightChild.material, params.meridian2Opacity);
    applyOpacityAndDepth(leftChild.material, params.meridian2LeftOpacity);
    setColourbarForSlot("meridian2", meridianDisplayLabel("meridian2"), rightMin, rightMax, params.meridian2Field);
    setColourbarForSlot("meridian2Left", meridianDisplayLabel("meridian2Left"), leftMin, leftMax, params.meridian2LeftField);
    if (!independent) hideColourbarForSlot("meridian2Left");
  } else {
    const replacement = makeSplitMeridionalSliceGroup(rightField, leftField, params.meridian2PhiDeg, {
      right: { opacity: params.meridian2Opacity, vmin: rightMin, vmax: rightMax, colormap: params.meridian2Colormap },
      left: { opacity: params.meridian2LeftOpacity, vmin: leftMin, vmax: leftMax, colormap: params.meridian2LeftColormap },
    });
    disposeObject(meridian2Mesh);
    meridian2Mesh = replacement;
    meridian2Mesh.visible = params.showMeridian2;
    datasetGroup.add(meridian2Mesh);
    setColourbarForSlot("meridian2", meridianDisplayLabel("meridian2"), rightMin, rightMax, params.meridian2Field);
    setColourbarForSlot("meridian2Left", meridianDisplayLabel("meridian2Left"), leftMin, leftMax, params.meridian2LeftField);
    if (!independent) hideColourbarForSlot("meridian2Left");
    if (!options.skipAncillary) await rebuildGapFillers();
  }
  if (typeof tagMeshProbeInfo === "function" && meridian2Mesh?.children) {
    const rMesh = meridian2Mesh.children.find((c) => c.userData?.meridianSide === "right");
    const lMesh = meridian2Mesh.children.find((c) => c.userData?.meridianSide === "left");
    tagMeshProbeInfo(rMesh, {
      slot: "meridian2",
      fieldLabel: meridianDisplayLabel("meridian2"),
      sourceFieldName: params.meridian2Field,
      field: rightField,
      clampToDomain: true,
    });
    tagMeshProbeInfo(lMesh, {
      slot: independent ? "meridian2Left" : "meridian2",
      fieldLabel: meridianDisplayLabel(independent ? "meridian2Left" : "meridian2"),
      sourceFieldName: independent ? params.meridian2LeftField : params.meridian2Field,
      field: leftField,
      clampToDomain: true,
    });
  }
  if (!renderRequestIsCurrent(request)) return;
  setStatusSummary(`Meridian2:${meridianFieldSummary("meridian2")}`);
}

async function rebuildIsosurfaces() {
  if (metadata.surface_only && getVolumeFieldNames().length === 0) return;
  const request = beginRenderRequest("isosurface");

  if (!params.showIsosurfaces) {
    detachActiveIsosurfaces();
    return;
  }

  const availableFields = Object.values(getVolumeFieldOptions());
  if (!availableFields.includes(params.isoField)) return;

  const release = pinHeavyCacheEntry("isosurface", request.signature);
  try {
    const entry = await loadForRender(request, () => ensureIsosurfaceObjectCacheEntry(request.context));
    if (!renderRequestIsCurrent(request) || !params.showIsosurfaces) return;
    const positive = entry.positive ? new THREE.Mesh(entry.positive, makeIsoMaterial(params.isoPositiveColor, params.isoOpacity)) : null;
    const negative = entry.negative ? new THREE.Mesh(entry.negative, makeIsoMaterial(params.isoNegativeColor, params.isoOpacity)) : null;
    const source = { viewerSource: sourceWithPrimary(resolveFieldSource(params.isoField)) };
    if (positive) placeFieldMesh(positive, source);
    if (negative) placeFieldMesh(negative, source);
    detachActiveIsosurfaces();
    isoPositiveMesh = positive;
    isoNegativeMesh = negative;
    const isoLabel = getDisplayFieldLabel(params.isoField);
    if (positive) positive.userData.isoLegend = { field: isoLabel, value: Number(params.isoPositiveValue) };
    if (negative) negative.userData.isoLegend = { field: isoLabel, value: Number(params.isoNegativeValue) };

    if (isoPositiveMesh) {
      isoPositiveMesh.visible = params.showIsosurfaces && params.showIsoPositive;
      datasetGroup.add(isoPositiveMesh);
    }
    if (isoNegativeMesh) {
      isoNegativeMesh.visible = params.showIsosurfaces && params.showIsoNegative;
      datasetGroup.add(isoNegativeMesh);
    }
    refreshIsosurfaceLegend();

    setStatusSummary(
      `Isosurfaces:${isoLabel}, triangles=${Math.round(entry.triangleCount || 0)}`
      + `${entry.clipped ? ", clipped" : ""}`
    );
  } finally {
    release();
  }
}

function getMollweideFieldNames() {
  return [...new Set([...getVolumeFieldNames(), ...Object.keys(metadata?.surface_fields || {}),
    ...Object.keys(secondaryDataset?.metadata?.surface_fields || {}).map(prefixedSecondaryFieldName)])];
}

async function rebuildMollweide() {
  const request = beginRenderRequest("mollweide");
  mollweideRequest = null;
  if (!params.showMollweide || !metadata) {
    activeMollweideEntry = null; mollweideOverlay.clear();
    if (typeof requestRender === "function") requestRender();
    return;
  }
  const entry = await loadForRender(request, () => ensureMollweideCacheEntry(request.context));
  if (!renderRequestIsCurrent(request)) return;
  activeMollweideEntry = entry;
  mollweideOverlay.show(entry.canvas);
  mollweideRequest = request;
  enforceCacheMemoryLimit();
  if (typeof requestRender === "function") requestRender();
}

async function ensureMollweideCacheEntry(context) {
  const settings = context.params;
  const isPhi = /^PHI:([1-4])$/.test(String(settings.mollweideField || ""));
  const { ref, stops, signature, phiCalc } = withCapturedRenderContext(context, () => ({
    ref: resolveFieldSource(settings.mollweideField, settings), stops: getColourStops(settings.mollweideColormap),
    signature: renderSignature("mollweide"),
    phiCalc: phiCalculation(settings.mollweideField, settings),
  }));
  const axisFingerprint = (arr) => {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += (i + 1) * Number(arr[i]);
    return [arr.length, arr[0], arr[arr.length - 1], Number(sum.toPrecision(12))];
  };
  const coordsKey = ref.coords
    ? [axisFingerprint(ref.coords.r), axisFingerprint(ref.coords.theta), axisFingerprint(ref.coords.phi)]
    : null;
  const key = JSON.stringify([ref.basePath, ref.rawName, phiCalc, ref.meta.fields?.[ref.rawName],
    isPhi ? null : ref.meta.surface_fields?.[ref.rawName], ref.meta.field_domains?.[ref.rawName],
    ref.meta.r_inner, ref.meta.r_outer, coordsKey, signature, stops]);
  let entry = mollweideImageCache.get(key);
  if (entry) { entry.last = ++cacheAccessCounter; return entry; }
  let pending = mollweideBuildPromises.get(key);
  if (!pending) {
    const generation = heavyCacheGeneration;
    pending = (async () => {
      const canvas = await buildMollweideImage(context, ref, stops, generation);
      if (generation !== heavyCacheGeneration) throw new DOMException("Map preload cancelled", "AbortError");
      const built = { canvas, bytes: canvas.width * canvas.height * 4, last: ++cacheAccessCounter };
      mollweideImageCache.set(key, built); heavyObjectCacheBytes += built.bytes;
      enforceCacheMemoryLimit({ type: "mollweide", key });
      return built;
    })();
    mollweideBuildPromises.set(key, pending);
  }
  try { return await pending; }
  finally { if (mollweideBuildPromises.get(key) === pending) mollweideBuildPromises.delete(key); }
}

async function buildMollweideImage(context, ref, stops, generation) {
  const settings = context.params;
  const isPhi = /^PHI:([1-4])$/.test(String(settings.mollweideField || ""));
  const info = isPhi ? null : ref.meta.surface_fields?.[ref.rawName];
  let values, radiusLabel;
  if (info) {
    values = await loadFloat32ForBase(ref.basePath, info.file, ref.meta.ntheta * ref.meta.nphi);
    radiusLabel = `${info.surface || "stored"} surface`;
  } else {
    const volume = await loadDisplayField(settings.mollweideField, context, { requireCurrentContext: false });
    const domain = fieldRadialDomain(
      ref.meta,
      ref.coords,
      volume?.viewerDomain || {
        ...ref.meta.field_domains?.[ref.rawName],
        magnetic: /^(Br|Bt|Bp|Babs)(_|$)/.test(ref.rawName),
      },
      settings.magneticVolumeDomain
    );
    const sample = sampleRadialSurface(volume, ref.coords, settings.mollweideRadius * ref.meta.r_outer,
      domain.rMin, domain.rMax);
    values = sample.surface;
    radiusLabel = `r/ro = ${Number((sample.radius / ref.meta.r_outer).toPrecision(5))}${sample.clamped ? " (clamped to field domain)" : ""}`;
  }
  if (generation !== heavyCacheGeneration) throw new DOMException("Map preload cancelled", "AbortError");
  const range = mollweideRange(values, settings.mollweideScale, settings.mollweideMin, settings.mollweideMax);
  const fieldLabel = getDisplayFieldLabel(settings.mollweideField, settings);
  const unitText = typeof resolveFieldUnit === "function"
    ? withCapturedRenderContext(context, () => resolveFieldUnit(fieldLabel, settings.mollweideField))
    : "";
  const fieldTitle = unitText ? `${fieldLabel} [${unitText}]` : fieldLabel;
  return mollweideOverlay.prepare({ values, theta: ref.coords.theta, phi: ref.coords.phi,
    centre: settings.mollweideLongitude * Math.PI / 180,
    title: `${fieldTitle} · ${radiusLabel}`, range,
    graticule: settings.mollweideGraticule,
    colour: value => interpolateStops(clamp((value - range[0]) / (range[1] - range[0]), 0, 1), stops),
  });
}

// Experimental local spherical-spectrum analyzer (self-contained for easy removal).
function parseVectorEnergyField(fieldName) {
  const secondary = isSecondaryFieldName(fieldName);
  const raw = secondary ? rawSecondaryFieldName(fieldName) : String(fieldName || "");
  if (raw !== "VEC:KE" && raw !== "VEC:ME") return null;
  const kind = raw === "VEC:KE" ? "KE" : "ME";
  const prefix = secondary ? secondaryPrefix() : "";
  const rawComponents = kind === "KE" ? ["ur", "ut", "up"] : ["Br", "Bt", "Bp"];
  const components = rawComponents.map(name => `${prefix}${name}`);
  const formulaLabel = kind === "KE" ? "½|u|²" : "½|B|²";
  return {
    kind,
    secondary,
    magnetic: kind === "ME",
    rawComponents,
    components,
    label: secondary ? `${prefix}${formulaLabel}` : formulaLabel,
  };
}

function getSpectrumFieldOptions() {
  const entries = [];
  const hasAll = (metaObj, names) => Boolean(metaObj?.fields && names.every(n => Boolean(metaObj.fields[n])));
  if (hasAll(metadata, ["ur", "ut", "up"])) entries.push(["½|u|² (raw KE)", "VEC:KE"]);
  if (hasAll(metadata, ["Br", "Bt", "Bp"])) entries.push(["½|B|² (raw ME)", "VEC:ME"]);
  if (secondaryDataset?.metadata) {
    const prefix = secondaryPrefix();
    if (hasAll(secondaryDataset.metadata, ["ur", "ut", "up"])) {
      entries.push([`${prefix}½|u|² (raw KE)`, `${prefix}VEC:KE`]);
    }
    if (hasAll(secondaryDataset.metadata, ["Br", "Bt", "Bp"])) {
      entries.push([`${prefix}½|B|² (raw ME)`, `${prefix}VEC:ME`]);
    }
  }
  for (const [label, value] of Object.entries(getMollweideFieldOptions())) {
    entries.push([label, value]);
  }
  return Object.fromEntries(entries);
}

function snapshotSpectrumRequest() {
  const rawRadius = Number(spectrumState.radiusRo);
  const rawLo = Number(spectrumState.rMinRo);
  const rawHi = Number(spectrumState.rMaxRo);
  const lo = Number.isFinite(rawLo) ? rawLo : 0;
  const hi = Number.isFinite(rawHi) ? rawHi : 1;
  return {
    field: spectrumState.field,
    compareField: spectrumState.compareField,
    scope: spectrumState.scope,
    radiusRo: Number.isFinite(rawRadius) ? rawRadius : 1,
    rLoFrac: Math.min(lo, hi),
    rHiFrac: Math.max(lo, hi),
    maxDegree: Math.max(0, Math.round(Number(spectrumState.maxDegree) || 0)),
    plotMode: spectrumState.plotMode,
    normalization: spectrumState.normalization,
    scale: spectrumState.scale,
    excludeZero: Boolean(spectrumState.excludeZero),
  };
}

async function computeSingleFieldSpectrum(fieldName, context, request = snapshotSpectrumRequest()) {
  const settings = context.params;
  const reqLmax = request.maxDegree;
  const rLoFrac = request.rLoFrac;
  const rHiFrac = request.rHiFrac;
  const reqRadiusRo = request.radiusRo;

  // Intersect a field's validated shell index range [domStart, domEnd] with the user's requested
  // radial interval [reqLo, reqHi] without re-expanding single-shell boundaries by tolerance.
  const intersectShellIndices = (rAxis, domStart, domEnd, reqLo, reqHi, rOuter) => {
    const rScale = Math.max(1, Math.abs(rOuter));
    const tol = 1e-6 * rScale;
    const loIdx = Math.max(0, domStart);
    const hiIdx = Math.min(rAxis.length - 1, domEnd);
    if (loIdx > hiIdx) return null;
    if (Math.abs(reqHi - reqLo) <= 1e-12 * rScale) {
      const target = 0.5 * (reqLo + reqHi);
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = loIdx; i <= hiIdx; i++) {
        const dist = Math.abs(rAxis[i] - target);
        if (dist <= tol && dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return bestIdx >= 0 ? { start: bestIdx, end: bestIdx } : null;
    }
    let start = -1;
    let end = -1;
    for (let i = loIdx; i <= hiIdx; i++) {
      const rv = rAxis[i];
      if (rv >= reqLo - tol && rv <= reqHi + tol) {
        if (start < 0) start = i;
        end = i;
      }
    }
    return start >= 0 && end >= start ? { start, end } : null;
  };

  const vecSpec = parseVectorEnergyField(fieldName);
  if (vecSpec) {
    const ref = resolveFieldSource(vecSpec.components[0], settings);
    const rOuter = Number(ref.meta.r_outer) || 1;
    const scope = request.scope;
    const cacheKey = JSON.stringify([
      "VEC", ref.source, ref.basePath, vecSpec.kind, vecSpec.rawComponents,
      vecSpec.rawComponents.map(n => ref.meta.field_domains?.[n] || null),
      ref.meta.nr, ref.meta.ntheta, ref.meta.nphi, ref.meta.r_inner, ref.meta.r_outer,
      scope, scope === "surface" ? roundedCacheNumber(reqRadiusRo) : [roundedCacheNumber(rLoFrac), roundedCacheNumber(rHiFrac)],
      reqLmax, settings.magneticVolumeDomain,
    ]);
    const cached = spectrumCache.get(cacheKey);
    if (cached) return { ...cached, label: vecSpec.label };

    const [vrVol, vtVol, vpVol] = await Promise.all(
      vecSpec.components.map(comp => loadDisplayField(comp, context, { requireCurrentContext: false })),
    );
    const domains = [vrVol, vtVol, vpVol].map((vol, i) => fieldRadialDomain(
      ref.meta,
      ref.coords,
      vol?.viewerDomain || {
        ...ref.meta.field_domains?.[vecSpec.rawComponents[i]],
        magnetic: vecSpec.magnetic,
      },
      settings.magneticVolumeDomain,
    ));
    if (domains.some(d => d.hasShells === false || !Number.isFinite(d.rMin) || !Number.isFinite(d.rMax))) {
      throw new Error(`Vector components for ${vecSpec.label} have no valid radial shells in the dataset.`);
    }
    const domStart = Math.max(...domains.map(d => d.start));
    const domEnd = Math.min(...domains.map(d => d.end));
    if (domStart > domEnd) {
      throw new Error(`Vector components for ${vecSpec.label} have no overlapping radial domain.`);
    }
    const domain = {
      start: domStart,
      end: domEnd,
      rMin: ref.coords.r[domStart],
      rMax: ref.coords.r[domEnd],
    };

    let result, scopeLabel;
    if (scope === "surface") {
      const targetR = reqRadiusRo * rOuter;
      const sampleR = sampleRadialSurface(vrVol, ref.coords, targetR, domain.rMin, domain.rMax);
      const sampleT = sampleRadialSurface(vtVol, ref.coords, targetR, domain.rMin, domain.rMax);
      const sampleP = sampleRadialSurface(vpVol, ref.coords, targetR, domain.rMin, domain.rMax);
      result = await runGeometryJob("vector-surface-spectrum", {
        vr: sampleR.surface,
        vt: sampleT.surface,
        vp: sampleP.surface,
        theta: ref.coords.theta,
        phi: ref.coords.phi,
        ntheta: ref.meta.ntheta,
        nphi: ref.meta.nphi,
        lmax: reqLmax,
        energyKind: vecSpec.kind,
      }, `Computing ${vecSpec.label} spectrum`);
      scopeLabel = `r/r_o = ${Number((sampleR.radius / rOuter).toPrecision(4))}${sampleR.clamped ? " (clamped)" : ""}`;
    } else {
      const selected = intersectShellIndices(
        ref.coords.r, domain.start, domain.end, rLoFrac * rOuter, rHiFrac * rOuter, rOuter,
      );
      if (!selected) {
        throw new Error(
          `No radial shells for ${vecSpec.label} in r/r_o ∈ [${rLoFrac.toFixed(2)}, ${rHiFrac.toFixed(2)}] `
          + `(field domain is [${(domain.rMin / rOuter).toFixed(2)}, ${(domain.rMax / rOuter).toFixed(2)}]).`
        );
      }
      result = await runGeometryJob("vector-volume-spectrum", {
        vr: vrVol,
        vt: vtVol,
        vp: vpVol,
        metadata: {
          nr: ref.meta.nr, ntheta: ref.meta.ntheta, nphi: ref.meta.nphi,
          r_inner: ref.meta.r_inner, r_outer: ref.meta.r_outer,
        },
        coords: ref.coords,
        rMin: ref.coords.r[selected.start],
        rMax: ref.coords.r[selected.end],
        indexStart: selected.start,
        indexEnd: selected.end,
        lmax: reqLmax,
        includeRadialMaps: true,
        energyKind: vecSpec.kind,
      }, `Computing ${vecSpec.label} volume mean spectrum`);
      const r0 = result.radii?.[0] ?? ref.coords.r[selected.start];
      const r1 = result.radii?.[result.radii.length - 1] ?? ref.coords.r[selected.end];
      scopeLabel = result.shellCount === 1
        ? `r/r_o = ${Number((r0 / rOuter).toPrecision(4))} (1 shell)`
        : `volume mean r/r_o ∈ [${(r0 / rOuter).toFixed(2)}, ${(r1 / rOuter).toFixed(2)}] (${result.shellCount} shells)`;
    }

    let unitText = "";
    if (typeof resolveFieldUnit === "function") {
      unitText = withCapturedRenderContext(context, () => {
        for (const comp of vecSpec.components) {
          const found = resolveFieldUnit(comp, comp);
          if (found) return found;
        }
        return "";
      });
    }
    const entry = {
      result,
      label: vecSpec.label,
      unit: unitText,
      scopeLabel,
      lowesValid: isLowesApplicable(result, vecSpec.kind),
    };
    if (spectrumCache.size >= 16) {
      const oldest = spectrumCache.keys().next().value;
      spectrumCache.delete(oldest);
    }
    spectrumCache.set(cacheKey, entry);
    return entry;
  }

  const isPhi = /^PHI:([1-4])$/.test(String(fieldName || ""));
  const ref = resolveFieldSource(fieldName, settings);
  const phiCalc = phiCalculation(fieldName, settings);
  const surfaceInfo = isPhi ? null : ref.meta.surface_fields?.[ref.rawName];
  const rOuter = Number(ref.meta.r_outer) || 1;
  const scope = surfaceInfo ? "surface" : request.scope;
  const fieldLabel = getDisplayFieldLabel(fieldName, settings);

  const cacheKey = JSON.stringify([
    ref.source, ref.basePath, ref.rawName, phiCalc, surfaceInfo || null,
    ref.meta.field_domains?.[ref.rawName] || null,
    ref.meta.nr, ref.meta.ntheta, ref.meta.nphi, ref.meta.r_inner, ref.meta.r_outer,
    scope, surfaceInfo ? "stored" : (scope === "surface" ? roundedCacheNumber(reqRadiusRo) : [roundedCacheNumber(rLoFrac), roundedCacheNumber(rHiFrac)]),
    reqLmax, settings.magneticVolumeDomain,
  ]);
  const cached = spectrumCache.get(cacheKey);
  if (cached) return { ...cached, label: fieldLabel };
  let result, scopeLabel;
  if (surfaceInfo) {
    const values = await loadFloat32ForBase(ref.basePath, surfaceInfo.file, ref.meta.ntheta * ref.meta.nphi);
    result = await runGeometryJob("surface-spectrum", {
      values,
      theta: ref.coords.theta,
      phi: ref.coords.phi,
      ntheta: ref.meta.ntheta,
      nphi: ref.meta.nphi,
      lmax: reqLmax,
    }, `Computing spectrum: ${fieldLabel}`);
    scopeLabel = `${surfaceInfo.surface || "stored"} surface`;
  } else {
    const volume = await loadDisplayField(fieldName, context, { requireCurrentContext: false });
    const domain = fieldRadialDomain(
      ref.meta,
      ref.coords,
      volume?.viewerDomain || {
        ...ref.meta.field_domains?.[ref.rawName],
        magnetic: /^(Br|Bt|Bp|Babs)(_|$)/.test(ref.rawName),
      },
      settings.magneticVolumeDomain
    );
    if (domain.hasShells === false || !Number.isFinite(domain.rMin) || !Number.isFinite(domain.rMax)) {
      throw new Error(`Field ${fieldLabel} has no valid radial shells in the dataset.`);
    }
    if (scope === "surface") {
      const sample = sampleRadialSurface(volume, ref.coords, reqRadiusRo * rOuter, domain.rMin, domain.rMax);
      result = await runGeometryJob("surface-spectrum", {
        values: sample.surface,
        theta: ref.coords.theta,
        phi: ref.coords.phi,
        ntheta: ref.meta.ntheta,
        nphi: ref.meta.nphi,
        lmax: reqLmax,
      }, `Computing spectrum: ${fieldLabel}`);
      scopeLabel = `r/r_o = ${Number((sample.radius / rOuter).toPrecision(4))}${sample.clamped ? " (clamped)" : ""}`;
    } else {
      const selected = intersectShellIndices(
        ref.coords.r, domain.start, domain.end, rLoFrac * rOuter, rHiFrac * rOuter, rOuter,
      );
      if (!selected) {
        throw new Error(
          `No radial shells for ${fieldLabel} in r/r_o ∈ [${rLoFrac.toFixed(2)}, ${rHiFrac.toFixed(2)}] `
          + `(field domain is [${(domain.rMin / rOuter).toFixed(2)}, ${(domain.rMax / rOuter).toFixed(2)}]).`
        );
      }
      const workerField = volume?.mode
        ? (volume.mode === "mean"
          ? { mean: volume.mean, mode: volume.mode, nphi: volume.nphi }
          : { source: volume.source, mean: volume.mean, mode: volume.mode, nphi: volume.nphi })
        : volume;
      result = await runGeometryJob("volume-spectrum", {
        field: workerField,
        metadata: {
          nr: ref.meta.nr, ntheta: ref.meta.ntheta, nphi: ref.meta.nphi,
          r_inner: ref.meta.r_inner, r_outer: ref.meta.r_outer,
        },
        coords: ref.coords,
        rMin: ref.coords.r[selected.start],
        rMax: ref.coords.r[selected.end],
        indexStart: selected.start,
        indexEnd: selected.end,
        lmax: reqLmax,
        includeRadialMaps: true,
      }, `Computing volume mean spectrum: ${fieldLabel}`);
      const r0 = result.radii?.[0] ?? ref.coords.r[selected.start];
      const r1 = result.radii?.[result.radii.length - 1] ?? ref.coords.r[selected.end];
      scopeLabel = result.shellCount === 1
        ? `r/r_o = ${Number((r0 / rOuter).toPrecision(4))} (1 shell)`
        : `volume mean r/r_o ∈ [${(r0 / rOuter).toFixed(2)}, ${(r1 / rOuter).toFixed(2)}] (${result.shellCount} shells)`;
    }
  }

  const unitText = typeof resolveFieldUnit === "function"
    ? withCapturedRenderContext(context, () => resolveFieldUnit(fieldLabel, fieldName))
    : "";
  const entry = {
    result,
    label: fieldLabel,
    unit: unitText,
    scopeLabel,
    lowesValid: isLowesApplicable(result, ref.rawName),
  };
  if (spectrumCache.size >= 16) {
    const oldest = spectrumCache.keys().next().value;
    spectrumCache.delete(oldest);
  }
  spectrumCache.set(cacheKey, entry);
  return entry;
}

async function rebuildSpectrum() {
  const myVersion = ++spectrumRequestVersion;
  if (!spectrumState.show || !metadata) {
    spectrumOverlay.setVisible(false);
    return;
  }
  spectrumOverlay.setVisible(true);
  const available = Object.values(getSpectrumFieldOptions());
  if (!available.length) {
    spectrumOverlay.update({ errorMessage: "No displayable fields in this dataset." });
    return;
  }
  const req = snapshotSpectrumRequest();
  if (!available.includes(req.field)) {
    spectrumOverlay.update({
      errorMessage: `Selected field "${req.field}" is unavailable in this frame or dataset.`,
    });
    return;
  }
  if (req.compareField && !available.includes(req.compareField)) {
    spectrumOverlay.update({
      errorMessage: `Comparison field "${req.compareField}" is unavailable in this frame or dataset.`,
    });
    return;
  }

  const context = captureRenderContext();
  spectrumOverlay.update({
    loadingMessage: `Computing ${req.scope === "volume" ? "volume mean " : ""}spectrum…`,
  });
  try {
    const primary = await computeSingleFieldSpectrum(req.field, context, req);
    if (myVersion !== spectrumRequestVersion || !spectrumState.show) return;
    const secondary = req.compareField
      ? await computeSingleFieldSpectrum(req.compareField, context, req)
      : null;
    if (myVersion !== spectrumRequestVersion || !spectrumState.show) return;
    spectrumOverlay.update({
      primary: primary.result,
      secondary: secondary?.result || null,
      label1: primary.label,
      label2: secondary?.label || "",
      unit1: primary.unit,
      unit2: secondary?.unit || "",
      scopeLabel1: primary.scopeLabel,
      scopeLabel2: secondary?.scopeLabel || "",
      lowesValid1: primary.lowesValid,
      lowesValid2: secondary ? secondary.lowesValid : true,
      plotMode: req.plotMode,
      normalization: req.normalization,
      scale: req.scale,
      excludeZero: req.excludeZero,
    });
  } catch (err) {
    if (err?.name === "AbortError" || myVersion !== spectrumRequestVersion) return;
    console.error("Spectrum computation failed", err);
    spectrumOverlay.update({ errorMessage: err?.message || String(err) });
  }
}

function buildSpectrumControls(gui) {
  const available = Object.values(getSpectrumFieldOptions());
  if (available.length > 0 && !available.includes(spectrumState.field)) {
    spectrumState.field = chooseField(["Br", "Br_CMB_lmax13", "VEC:ME", "VEC:KE", "T", "C", "ur"], available);
  }
  if (spectrumState.compareField && !available.includes(spectrumState.compareField)) {
    spectrumState.compareField = "";
  }

  const folder = gui.addFolder("Spectrum analyzer");
  const refresh = debouncedViewerTask("Spectrum update", rebuildSpectrum);
  spectrumShowController = folder.add(spectrumState, "show").name("Show spectrum").onChange(() => {
    spectrumOverlay.setVisible(spectrumState.show);
    if (spectrumState.show) refresh();
  });

  const fieldCtrl = folder.add(spectrumState, "field", getSpectrumFieldOptions()).name("Field").onChange(() => {
    syncControls();
    if (spectrumState.show) refresh();
  });
  const compareCtrl = folder.add(spectrumState, "compareField", { None: "", ...getSpectrumFieldOptions() })
    .name("Compare with").onChange(() => {
      syncControls();
      if (spectrumState.show) refresh();
    });
  const scopeCtrl = folder.add(spectrumState, "scope", {
    "Surface / radial r/r_o": "surface",
    "Volume mean (r²-weighted)": "volume",
  }).name("Region").onChange(() => {
    syncControls();
    if (spectrumState.show) refresh();
  });
  const radiusCtrl = folder.add(spectrumState, "radiusRo", 0, 1, 0.005).name("Radius r/r_o").onFinishChange(() => {
    if (spectrumState.show) refresh();
  });
  const rMinCtrl = folder.add(spectrumState, "rMinRo", 0, 1, 0.01).name("Volume r min / r_o").onFinishChange(() => {
    if (spectrumState.show) refresh();
  });
  const rMaxCtrl = folder.add(spectrumState, "rMaxRo", 0, 1, 0.01).name("Volume r max / r_o").onFinishChange(() => {
    if (spectrumState.show) refresh();
  });
  const modeCtrl = folder.add(spectrumState, "plotMode", {
    "Degree P(ℓ) / E(ℓ)": "degree",
    "Order P(m) / E(m)": "order",
    "Both ℓ & m": "both",
    "Poloidal / toroidal (ℓ)": "pol-tor",
    "Poloidal / toroidal (m)": "pol-tor-m",
    "Symmetry split (sym / asym)": "symmetry",
    "Depth × ℓ map (r, ℓ)": "depth-degree",
    "Depth × m map (r, m)": "depth-order",
  }).name("Plot").onChange(() => {
    if ((spectrumState.plotMode === "depth-degree" || spectrumState.plotMode === "depth-order")
      && spectrumState.scope !== "volume" && !isStoredSurfaceField(spectrumState.field)) {
      spectrumState.scope = "volume";
      scopeCtrl.updateDisplay();
    }
    syncControls();
    if (spectrumState.show) refresh();
  });
  folder.add(spectrumState, "normalization", {
    "Raw power P / ½⟨|v|²⟩": "power",
    "RMS amplitude √P / √⟨|v|²⟩": "rms",
    "Fraction of total": "fraction",
    "Mauersberger–Lowes R(ℓ) (surface B_r)": "lowes",
  }).name("Normalization").onChange(() => { if (spectrumState.show) refresh(); });
  folder.add(spectrumState, "scale", {
    "Log–log": "log-log",
    "Semilog-y": "semilog-y",
    "Linear": "linear",
  }).name("Axes scale").onChange(() => { if (spectrumState.show) refresh(); });
  folder.add(spectrumState, "excludeZero").name("Exclude ℓ=0 / m=0").onChange(() => {
    if (spectrumState.show) refresh();
  });
  folder.add(spectrumState, "maxDegree", 0, 512, 1).name("Max ℓ (0 = auto)").onFinishChange(() => {
    if (spectrumState.show) refresh();
  });

  function isStoredSurfaceField(name) {
    if (!name || /^PHI:([1-4])$/.test(String(name)) || parseVectorEnergyField(name)) return false;
    const ref = resolveFieldSource(name);
    return Boolean(ref.meta.surface_fields?.[ref.rawName]);
  }

  function syncControls() {
    const valid = Object.values(getSpectrumFieldOptions());
    if (valid.length && !valid.includes(spectrumState.field)) {
      const m = /^PHI:([1-4])$/.exec(String(spectrumState.field || ""));
      if (m) {
        const src = params[`phiAvg${m[1]}Field`];
        spectrumState.field = src && valid.includes(src) ? src : valid[0];
        fieldCtrl.updateDisplay();
      }
    }
    if (spectrumState.compareField && !valid.includes(spectrumState.compareField)) {
      if (/^PHI:([1-4])$/.test(String(spectrumState.compareField || ""))) {
        spectrumState.compareField = "";
        compareCtrl.updateDisplay();
      }
    }
    const storedOnly = isStoredSurfaceField(spectrumState.field)
      && (!spectrumState.compareField || isStoredSurfaceField(spectrumState.compareField));
    scopeCtrl.disable(storedOnly);
    radiusCtrl.disable(storedOnly || spectrumState.scope !== "surface");
    rMinCtrl.disable(storedOnly || spectrumState.scope !== "volume");
    rMaxCtrl.disable(storedOnly || spectrumState.scope !== "volume");
  }

  phiAwareFieldControllers.push({
    controller: fieldCtrl,
    getOptions: () => getSpectrumFieldOptions(),
    onRefresh: syncControls,
  });
  phiAwareFieldControllers.push({
    controller: compareCtrl,
    getOptions: () => ({ None: "", ...getSpectrumFieldOptions() }),
    onRefresh: syncControls,
  });
  enhanceChoice(fieldCtrl);
  syncControls();
  closeGuiFolder(folder);
  return folder;
}

// Experimental local radial-profile analyzer (self-contained for easy removal).
function getRadialFieldOptions() {
  const entries = [];
  const hasAll = (metaObj, names) => Boolean(metaObj?.fields && names.every(n => Boolean(metaObj.fields[n])));
  if (hasAll(metadata, ["ur", "ut", "up"])) entries.push(["½|u|² (raw KE)", "VEC:KE"]);
  if (hasAll(metadata, ["Br", "Bt", "Bp"])) entries.push(["½|B|² (raw ME)", "VEC:ME"]);
  if (secondaryDataset?.metadata) {
    const prefix = secondaryPrefix();
    if (hasAll(secondaryDataset.metadata, ["ur", "ut", "up"])) {
      entries.push([`${prefix}½|u|² (raw KE)`, `${prefix}VEC:KE`]);
    }
    if (hasAll(secondaryDataset.metadata, ["Br", "Bt", "Bp"])) {
      entries.push([`${prefix}½|B|² (raw ME)`, `${prefix}VEC:ME`]);
    }
  }
  for (const [label, value] of Object.entries(getVolumeFieldOptions())) {
    entries.push([label, value]);
  }
  return Object.fromEntries(entries);
}

function snapshotRadialRequest() {
  const rawLo = Number(radialState.rMinRo);
  const rawHi = Number(radialState.rMaxRo);
  const lo = Number.isFinite(rawLo) ? rawLo : 0;
  const hi = Number.isFinite(rawHi) ? rawHi : 1;
  const sphericalEstimator = radialState.sphericalEstimator === "sampled" ? "sampled" : "auto";
  const clampTheta = v => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(180, n)) : 90;
  };
  const wrapPhi = v => {
    const n = Number(v);
    return Number.isFinite(n) ? (((n % 360) + 360) % 360) : 0;
  };
  const slots = [1, 2, 3].map((num, idx) => ({
    slotIndex: idx,
    slotNumber: num,
    enabled: Boolean(radialState[`p${num}Enabled`]),
    field: radialState.syncField ? radialState.p1Field : radialState[`p${num}Field`],
    mode: radialState[`p${num}Mode`] || "point",
    thetaDeg: clampTheta(radialState[`p${num}Theta`]),
    phiDeg: wrapPhi(radialState[`p${num}Phi`]),
    estimator: sphericalEstimator,
    color: PROFILE_COLORS[idx],
  }));
  return {
    showRays: Boolean(radialState.showRays),
    syncField: Boolean(radialState.syncField),
    sphericalEstimator,
    rLoFrac: Math.min(lo, hi),
    rHiFrac: Math.max(lo, hi),
    orientation: radialState.orientation === "r-y" ? "r-y" : "r-x",
    scale: radialState.scale === "log-abs" ? "log-abs" : "linear",
    normalize: radialState.normalize === "max-abs" ? "max-abs" : "none",
    autoX: radialState.autoX !== false,
    xMin: Number(radialState.xMin),
    xMax: Number(radialState.xMax),
    autoY: radialState.autoY !== false,
    yMin: Number(radialState.yMin),
    yMax: Number(radialState.yMax),
    slots,
  };
}

async function computeSingleRadialProfile(slotReq, context, rLoFrac, rHiFrac) {
  const settings = context.params;
  const estimator = slotReq.estimator === "sampled" ? "sampled" : "auto";
  const formatSquaredUnit = (unitText) => {
    const u = unitText ? String(unitText).trim() : "";
    if (!u) return "";
    return /[\/\s]/.test(u) ? `(${u})²` : `${u}²`;
  };
  const intersectShellIndices = (rAxis, domStart, domEnd, reqLo, reqHi, rOuter) => {
    const rScale = Math.max(1, Math.abs(rOuter));
    const tol = 1e-6 * rScale;
    const loIdx = Math.max(0, domStart);
    const hiIdx = Math.min(rAxis.length - 1, domEnd);
    if (loIdx > hiIdx) return null;
    if (Math.abs(reqHi - reqLo) <= 1e-12 * rScale) {
      const target = 0.5 * (reqLo + reqHi);
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = loIdx; i <= hiIdx; i++) {
        const dist = Math.abs(rAxis[i] - target);
        if (dist <= tol && dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return bestIdx >= 0 ? { start: bestIdx, end: bestIdx } : null;
    }
    let start = -1;
    let end = -1;
    for (let i = loIdx; i <= hiIdx; i++) {
      const rv = rAxis[i];
      if (rv >= reqLo - tol && rv <= reqHi + tol) {
        if (start < 0) start = i;
        end = i;
      }
    }
    return start >= 0 && end >= start ? { start, end } : null;
  };

  const angleKey = slotReq.mode === "point"
    ? [roundedCacheNumber(slotReq.thetaDeg), roundedCacheNumber(slotReq.phiDeg)]
    : slotReq.mode === "phi-mean"
      ? [roundedCacheNumber(slotReq.thetaDeg)]
      : null;

  const vecSpec = parseVectorEnergyField(slotReq.field);
  if (vecSpec) {
    const ref = resolveFieldSource(vecSpec.components[0], settings);
    const rOuter = Number(ref.meta.r_outer) || 1;
    const cacheKey = JSON.stringify([
      "RAD-VEC", ref.source, ref.basePath, vecSpec.kind, vecSpec.rawComponents,
      vecSpec.rawComponents.map(n => ref.meta.field_domains?.[n] || null),
      ref.meta.nr, ref.meta.ntheta, ref.meta.nphi, ref.meta.r_inner, ref.meta.r_outer,
      ref.meta.r_icb ?? ref.meta.r_fluid_inner ?? null,
      slotReq.mode, estimator, angleKey,
      roundedCacheNumber(rLoFrac), roundedCacheNumber(rHiFrac),
      settings.magneticVolumeDomain,
    ]);
    const cached = radialCache.get(cacheKey);
    if (cached) {
      return {
        ...cached,
        label: vecSpec.label,
        source: ref.source,
        meta: ref.meta,
        primaryMeta: ref.primaryMeta || metadata,
        slotIndex: slotReq.slotIndex,
        color: slotReq.color,
      };
    }

    const [vrVol, vtVol, vpVol] = await Promise.all(
      vecSpec.components.map(comp => loadDisplayField(comp, context, { requireCurrentContext: false })),
    );
    const domains = [vrVol, vtVol, vpVol].map((vol, i) => fieldRadialDomain(
      ref.meta,
      ref.coords,
      vol?.viewerDomain || {
        ...ref.meta.field_domains?.[vecSpec.rawComponents[i]],
        magnetic: vecSpec.magnetic,
      },
      settings.magneticVolumeDomain,
    ));
    if (domains.some(d => d.hasShells === false || !Number.isFinite(d.rMin) || !Number.isFinite(d.rMax))) {
      throw new Error(`Vector components for ${vecSpec.label} have no valid radial shells in the dataset.`);
    }
    const domStart = Math.max(...domains.map(d => d.start));
    const domEnd = Math.min(...domains.map(d => d.end));
    if (domStart > domEnd) {
      throw new Error(`Vector components for ${vecSpec.label} have no overlapping radial domain.`);
    }
    const selected = intersectShellIndices(
      ref.coords.r, domStart, domEnd, rLoFrac * rOuter, rHiFrac * rOuter, rOuter,
    );
    if (!selected) {
      throw new Error(
        `No radial shells for ${vecSpec.label} in r/r_o ∈ [${rLoFrac.toFixed(2)}, ${rHiFrac.toFixed(2)}] `
        + `(field domain is [${(ref.coords.r[domStart] / rOuter).toFixed(2)}, ${(ref.coords.r[domEnd] / rOuter).toFixed(2)}]).`,
      );
    }

    const result = computeVectorRadialProfile({
      vr: vrVol,
      vt: vtVol,
      vp: vpVol,
      metadata: {
        nr: ref.meta.nr, ntheta: ref.meta.ntheta, nphi: ref.meta.nphi,
        r_inner: ref.meta.r_inner, r_outer: ref.meta.r_outer,
        r_icb: ref.meta.r_icb, r_fluid_inner: ref.meta.r_fluid_inner,
      },
      coords: ref.coords,
      mode: slotReq.mode,
      thetaDeg: slotReq.thetaDeg,
      phiDeg: slotReq.phiDeg,
      energyKind: vecSpec.kind,
      estimator,
      indexStart: selected.start,
      indexEnd: selected.end,
    });
    let rawUnit = "";
    if (typeof resolveFieldUnit === "function") {
      rawUnit = withCapturedRenderContext(context, () => {
        for (const comp of vecSpec.components) {
          const found = resolveFieldUnit(comp, comp);
          if (found) return found;
        }
        return "";
      });
    }
    const displayUnit = slotReq.mode === "spherical-rms" ? rawUnit : formatSquaredUnit(rawUnit);
    const cachedNumeric = {
      result,
      unit: rawUnit,
      displayUnit,
    };
    if (radialCache.size >= 24) {
      const oldest = radialCache.keys().next().value;
      radialCache.delete(oldest);
    }
    radialCache.set(cacheKey, cachedNumeric);
    return {
      ...cachedNumeric,
      label: vecSpec.label,
      source: ref.source,
      meta: ref.meta,
      primaryMeta: ref.primaryMeta || metadata,
      slotIndex: slotReq.slotIndex,
      color: slotReq.color,
    };
  }

  const ref = resolveFieldSource(slotReq.field, settings);
  const phiCalc = phiCalculation(slotReq.field, settings);
  const rOuter = Number(ref.meta.r_outer) || 1;
  const fieldLabel = getDisplayFieldLabel(slotReq.field, settings);
  const cacheKey = JSON.stringify([
    "RAD-SCALAR", ref.source, ref.basePath, ref.rawName, phiCalc,
    ref.meta.field_domains?.[ref.rawName] || null,
    ref.meta.nr, ref.meta.ntheta, ref.meta.nphi, ref.meta.r_inner, ref.meta.r_outer,
    ref.meta.r_icb ?? ref.meta.r_fluid_inner ?? null,
    slotReq.mode, estimator, angleKey,
    roundedCacheNumber(rLoFrac), roundedCacheNumber(rHiFrac),
    settings.magneticVolumeDomain,
  ]);
  const cached = radialCache.get(cacheKey);
  if (cached) {
    return {
      ...cached,
      label: fieldLabel,
      source: ref.source,
      meta: ref.meta,
      primaryMeta: ref.primaryMeta || metadata,
      slotIndex: slotReq.slotIndex,
      color: slotReq.color,
    };
  }

  const volume = await loadDisplayField(slotReq.field, context, { requireCurrentContext: false });
  const domain = fieldRadialDomain(
    ref.meta,
    ref.coords,
    volume?.viewerDomain || {
      ...ref.meta.field_domains?.[ref.rawName],
      magnetic: /^(Br|Bt|Bp|Babs)(_|$)/.test(ref.rawName),
    },
    settings.magneticVolumeDomain,
  );
  if (domain.hasShells === false || !Number.isFinite(domain.rMin) || !Number.isFinite(domain.rMax)) {
    throw new Error(`Field ${fieldLabel} has no valid radial shells in the dataset.`);
  }
  const selected = intersectShellIndices(
    ref.coords.r, domain.start, domain.end, rLoFrac * rOuter, rHiFrac * rOuter, rOuter,
  );
  if (!selected) {
    throw new Error(
      `No radial shells for ${fieldLabel} in r/r_o ∈ [${rLoFrac.toFixed(2)}, ${rHiFrac.toFixed(2)}] `
      + `(field domain is [${(domain.rMin / rOuter).toFixed(2)}, ${(domain.rMax / rOuter).toFixed(2)}]).`,
    );
  }
  const result = computeRadialProfile({
    field: volume,
    metadata: {
      nr: ref.meta.nr, ntheta: ref.meta.ntheta, nphi: ref.meta.nphi,
      r_inner: ref.meta.r_inner, r_outer: ref.meta.r_outer,
      r_icb: ref.meta.r_icb, r_fluid_inner: ref.meta.r_fluid_inner,
    },
    coords: ref.coords,
    mode: slotReq.mode,
    thetaDeg: slotReq.thetaDeg,
    phiDeg: slotReq.phiDeg,
    rawFieldName: ref.rawName,
    estimator,
    indexStart: selected.start,
    indexEnd: selected.end,
  });
  const unitText = typeof resolveFieldUnit === "function"
    ? withCapturedRenderContext(context, () => resolveFieldUnit(fieldLabel, slotReq.field))
    : "";
  const cachedNumeric = {
    result,
    unit: unitText,
    displayUnit: unitText,
  };
  if (radialCache.size >= 24) {
    const oldest = radialCache.keys().next().value;
    radialCache.delete(oldest);
  }
  radialCache.set(cacheKey, cachedNumeric);
  return {
    ...cachedNumeric,
    label: fieldLabel,
    source: ref.source,
    meta: ref.meta,
    primaryMeta: ref.primaryMeta || metadata,
    slotIndex: slotReq.slotIndex,
    color: slotReq.color,
  };
}

function disposeRadialGuideRays() {
  const groups = [];
  if (radialRaysGroup) {
    groups.push(radialRaysGroup);
    radialRaysGroup = null;
  }
  if (typeof datasetGroup !== "undefined" && datasetGroup) {
    datasetGroup.traverse?.(obj => {
      if (obj?.userData?.isRadialProfileRaysGroup && !groups.includes(obj)) groups.push(obj);
    });
  }
  if (!groups.length) return;
  for (const group of groups) {
    const materials = new Set();
    group.traverse?.(obj => {
      obj.geometry?.dispose?.();
      if (Array.isArray(obj.material)) obj.material.forEach(m => materials.add(m));
      else if (obj.material) materials.add(obj.material);
    });
    for (const mat of materials) mat.dispose?.();
    datasetGroup?.remove?.(group);
  }
  if (typeof requestRender === "function") requestRender();
}

function projectRayToSphericalAngles(origin, dir, radius, fallbackPhiDeg = 0, useFarHemisphere = false) {
  if (!(radius > 0)) return null;
  const dx = Number(dir?.x);
  const dy = Number(dir?.y);
  const dz = Number(dir?.z);
  const dLen = Math.hypot(dx, dy, dz);
  if (!(dLen > 0)) return null;
  const ux = dx / dLen;
  const uy = dy / dLen;
  const uz = dz / dLen;
  const ox = Number(origin?.x) || 0;
  const oy = Number(origin?.y) || 0;
  const oz = Number(origin?.z) || 0;
  const b = ox * ux + oy * uy + oz * uz;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const disc = b * b - c;
  let px, py, pz;
  if (disc >= 0) {
    const sqrtDisc = Math.sqrt(disc);
    const tNear = -b - sqrtDisc;
    const tFar = -b + sqrtDisc;
    const t = useFarHemisphere && tFar >= 0
      ? tFar
      : (tNear >= 0 ? tNear : (tFar >= 0 ? tFar : null));
    if (t === null) return null;
    px = ox + t * ux;
    py = oy + t * uy;
    pz = oz + t * uz;
  } else {
    // Pointer dragged beyond sphere silhouette: project closest ray point onto the limb.
    const tClosest = Math.max(0, -b);
    const qx = ox + tClosest * ux;
    const qy = oy + tClosest * uy;
    const qz = oz + tClosest * uz;
    const qLen = Math.hypot(qx, qy, qz);
    if (!(qLen > 1e-12)) return null;
    const s = radius / qLen;
    px = qx * s;
    py = qy * s;
    pz = qz * s;
  }
  const len = Math.hypot(px, py, pz);
  if (!(len > 0)) return null;
  const cosTheta = Math.max(-1, Math.min(1, pz / len));
  let thetaDeg = Math.round((Math.acos(cosTheta) * (180 / Math.PI)) * 10) / 10;
  thetaDeg = Math.max(0, Math.min(180, thetaDeg));
  const xyLen = Math.hypot(px, py);
  let phiDeg;
  if (xyLen <= 1e-12 * len) {
    phiDeg = Number.isFinite(fallbackPhiDeg) ? (((fallbackPhiDeg % 360) + 360) % 360) : 0;
  } else {
    phiDeg = Math.atan2(py, px) * (180 / Math.PI);
    if (phiDeg < 0) phiDeg += 360;
    phiDeg = Math.round(phiDeg * 10) / 10;
    phiDeg = ((phiDeg % 360) + 360) % 360;
  }
  return { thetaDeg, phiDeg };
}

function updateRadialGuideRays(entries = [], showRays = true) {
  disposeRadialGuideRays();
  if (!showRays || !radialState.show || !entries.length || typeof datasetGroup === "undefined" || !datasetGroup) {
    return;
  }
  const baseScale = typeof datasetLengthScale === "function" ? datasetLengthScale() : (Number(metadata?.r_outer) || 1);
  const group = new THREE.Group();
  group.name = "RadialProfileGuideRays";
  group.userData.isRadialProfileRaysGroup = true;
  let added = 0;

  for (const entry of entries) {
    const res = entry?.result;
    if (!res?.rNorm?.length) continue;
    const isSecondary = entry.source === "secondary";
    const secMeta = entry.meta || (typeof secondaryDataset !== "undefined" ? secondaryDataset?.metadata : null);
    const primMeta = entry.primaryMeta || (typeof metadata !== "undefined" ? metadata : null);
    const placementScale = isSecondary && secMeta && primMeta && typeof datasetPlacement === "function"
      ? datasetPlacement(primMeta, secMeta, params).secondaryScale
      : 1;
    const rOuterNative = Number(entry.meta?.r_outer) || Number(res.rOuter) || baseScale;
    const r0 = res.radii?.length ? Number(res.radii[0]) : res.rNorm[0] * rOuterNative;
    const r1 = res.radii?.length ? Number(res.radii[res.radii.length - 1]) : res.rNorm[res.rNorm.length - 1] * rOuterNative;
    const rScale = Math.max(1e-12, Math.abs(rOuterNative));
    const visualScale = Math.max(baseScale, Math.abs(r1) * placementScale);
    const tipR = (0.02 * visualScale) / placementScale;
    const innerTipR = (0.012 * visualScale) / placementScale;
    const poleDotR = (0.018 * visualScale) / placementScale;
    const thetaRad = (res.thetaDeg * Math.PI) / 180;
    const phiRad = (res.phiDeg * Math.PI) / 180;
    const slotIndex = entry.slotIndex ?? 0;
    const slotNumber = slotIndex + 1;
    const color = new THREE.Color(entry.color || PROFILE_COLORS[slotIndex % PROFILE_COLORS.length]);

    const slotGroup = new THREE.Group();
    slotGroup.name = `RadialProfileGuide_${slotNumber}`;
    slotGroup.scale.setScalar(placementScale);
    slotGroup.userData.source = isSecondary ? "secondary" : "primary";
    slotGroup.userData.placementScale = placementScale;

    if (res.mode === "point") {
      const sinT = Math.sin(thetaRad);
      const cosT = Math.cos(thetaRad);
      const dx = sinT * Math.cos(phiRad);
      const dy = sinT * Math.sin(phiRad);
      const dz = cosT;

      if (Math.abs(r1 - r0) > 1e-9 * rScale) {
        const rayGeom = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(r0 * dx, r0 * dy, r0 * dz),
          new THREE.Vector3(r1 * dx, r1 * dy, r1 * dz),
        ]);
        const rayMat = new THREE.LineBasicMaterial({ color });
        slotGroup.add(new THREE.Line(rayGeom, rayMat));
      }
      const dragHandle = {
        slotNumber,
        slotIndex,
        rNative: r1,
        placementScale,
      };
      const outerTip = new THREE.Mesh(
        new THREE.SphereGeometry(tipR, 14, 10),
        new THREE.MeshBasicMaterial({ color }),
      );
      outerTip.name = `RadialTip_${slotNumber}`;
      outerTip.position.set(r1 * dx, r1 * dy, r1 * dz);
      outerTip.userData.radialDragHandle = dragHandle;
      slotGroup.add(outerTip);

      // Larger invisible hit sphere around the outer tip so Shift+drag selection is effortless.
      const hitSphere = new THREE.Mesh(
        new THREE.SphereGeometry(tipR * 2.4, 12, 8),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
      );
      hitSphere.name = `RadialTipHit_${slotNumber}`;
      hitSphere.position.set(r1 * dx, r1 * dy, r1 * dz);
      hitSphere.userData.radialDragHandle = dragHandle;
      slotGroup.add(hitSphere);

      if (Math.abs(r1 - r0) > 1e-9 * rScale) {
        const innerTip = new THREE.Mesh(
          new THREE.SphereGeometry(innerTipR, 12, 8),
          new THREE.MeshBasicMaterial({ color }),
        );
        innerTip.position.set(r0 * dx, r0 * dy, r0 * dz);
        slotGroup.add(innerTip);
      }
      group.add(slotGroup);
      added++;
    } else if (res.mode === "phi-mean") {
      const sinT = Math.sin(thetaRad);
      const cosT = Math.cos(thetaRad);
      const ringRadii = Math.abs(r1 - r0) > 1e-9 * rScale ? [r0, r1] : [r1];
      const segs = 64;
      for (const rr of ringRadii) {
        const ringRad = rr * sinT;
        const zPos = rr * cosT;
        if (ringRad <= 1e-6 * rScale) {
          const poleDot = new THREE.Mesh(
            new THREE.SphereGeometry(poleDotR, 12, 8),
            new THREE.MeshBasicMaterial({ color }),
          );
          poleDot.position.set(0, 0, zPos);
          slotGroup.add(poleDot);
        } else {
          const pts = [];
          for (let i = 0; i < segs; i++) {
            const ang = (2 * Math.PI * i) / segs;
            pts.push(new THREE.Vector3(ringRad * Math.cos(ang), ringRad * Math.sin(ang), zPos));
          }
          const ringGeom = new THREE.BufferGeometry().setFromPoints(pts);
          const ringMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: rr === r1 ? 0.9 : 0.55 });
          slotGroup.add(new THREE.LineLoop(ringGeom, ringMat));
        }
      }
      group.add(slotGroup);
      added++;
    }
  }

  if (added > 0) {
    radialRaysGroup = group;
    datasetGroup.add(group);
    if (typeof requestRender === "function") requestRender();
  }
}

function pickRadialTipHandle(clientX, clientY) {
  if (!radialState.show || !radialState.showRays || !radialRaysGroup || !renderer?.domElement || !camera) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const targets = [];
  radialRaysGroup.traverse?.(obj => {
    if (obj?.userData?.radialDragHandle) targets.push(obj);
  });
  if (!targets.length) return null;
  radialPointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  radialPointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  radialRaycaster.setFromCamera(radialPointerNdc, camera);
  const hits = radialRaycaster.intersectObjects(targets, false);
  for (const hit of hits) {
    const handle = hit.object?.userData?.radialDragHandle;
    if (handle) return { hit, handle };
  }
  return null;
}

function endRadialTipDrag(commit = true) {
  if (!radialDragState) return;
  const state = radialDragState;
  radialDragState = null;
  if (radialDragRafId) {
    cancelAnimationFrame(radialDragRafId);
    radialDragRafId = 0;
  }
  try {
    if (renderer?.domElement?.hasPointerCapture?.(state.pointerId)) {
      renderer.domElement.releasePointerCapture(state.pointerId);
    }
  } catch { /* ignore */ }
  if (renderer?.domElement) renderer.domElement.style.cursor = "";
  if (typeof controls !== "undefined" && controls) {
    if (!datasetLoadInProgress && !videoState.active && !sequencePngExportActive) {
      controls.enabled = state.previousControlsEnabled;
    }
  }
  if (commit && radialState.show) {
    void rebuildRadialProfiles({ silentLoading: true });
  }
}

function bindRadialTipDrag() {
  if (!renderer?.domElement) return;
  const dom = renderer.domElement;

  dom.addEventListener("pointerdown", (event) => {
    if (videoState.active || datasetLoadInProgress || event.button !== 0 || !event.shiftKey) return;
    const picked = pickRadialTipHandle(event.clientX, event.clientY);
    if (!picked) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    hideDataProbe();
    const { hit, handle } = picked;
    const radiusInDataset = handle.rNative * handle.placementScale;
    let useFarHemisphere = false;
    if (datasetGroup && radiusInDataset > 0) {
      datasetGroup.updateWorldMatrix?.(true, false);
      const invMat = datasetGroup.matrixWorld.clone().invert();
      const localRay = radialRaycaster.ray.clone().applyMatrix4(invMat);
      const tipLocal = hit.object.position.clone().multiplyScalar(handle.placementScale);
      useFarHemisphere = (
        tipLocal.x * localRay.direction.x
        + tipLocal.y * localRay.direction.y
        + tipLocal.z * localRay.direction.z
      ) > 0;
    }
    const previousControlsEnabled = Boolean(controls?.enabled);
    if (controls) controls.enabled = false;
    radialDragState = {
      pointerId: event.pointerId,
      slotNumber: handle.slotNumber,
      radiusInDataset,
      useFarHemisphere,
      previousControlsEnabled,
    };
    try { dom.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    dom.style.cursor = "grabbing";
  }, { capture: true });

  window.addEventListener("pointermove", (event) => {
    if (!radialDragState || event.pointerId !== radialDragState.pointerId) return;
    if (!datasetGroup || !camera || !renderer?.domElement) return;
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    radialPointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    radialPointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    radialRaycaster.setFromCamera(radialPointerNdc, camera);
    datasetGroup.updateWorldMatrix?.(true, false);
    const invMat = datasetGroup.matrixWorld.clone().invert();
    const localRay = radialRaycaster.ray.clone().applyMatrix4(invMat);
    const slot = radialDragState.slotNumber;
    const angles = projectRayToSphericalAngles(
      localRay.origin,
      localRay.direction,
      radialDragState.radiusInDataset,
      radialState[`p${slot}Phi`],
      radialDragState.useFarHemisphere,
    );
    if (!angles) return;
    radialState[`p${slot}Theta`] = angles.thetaDeg;
    radialState[`p${slot}Phi`] = angles.phiDeg;
    const ctrls = radialSlotAngleControllers?.[slot - 1];
    ctrls?.thetaCtrl?.updateDisplay?.();
    ctrls?.phiCtrl?.updateDisplay?.();
    setStatus(`Profile ${slot}: θ = ${angles.thetaDeg.toFixed(1)}°, φ = ${angles.phiDeg.toFixed(1)}°`);
    if (!radialDragRafId) {
      radialDragRafId = requestAnimationFrame(() => {
        radialDragRafId = 0;
        if (radialState.show) void rebuildRadialProfiles({ silentLoading: true });
      });
    }
  });

  dom.addEventListener("pointermove", (event) => {
    if (radialDragState) return;
    if (!videoState.active && !controlsInteracting && !event.buttons && event.shiftKey
      && pickRadialTipHandle(event.clientX, event.clientY)) {
      dom.style.cursor = "grab";
    } else if (dom.style.cursor === "grab") {
      dom.style.cursor = "";
    }
  }, { passive: true });

  dom.addEventListener("pointerleave", () => {
    if (!radialDragState && dom.style.cursor === "grab") dom.style.cursor = "";
  }, { passive: true });

  const finishDrag = (event) => {
    if (radialDragState && (!event || event.pointerId === radialDragState.pointerId)) {
      endRadialTipDrag(true);
    }
  };
  window.addEventListener("pointerup", finishDrag);
  window.addEventListener("pointercancel", finishDrag);
  window.addEventListener("blur", () => endRadialTipDrag(false));
  window.addEventListener("keyup", (event) => {
    if (event.key === "Shift" && !radialDragState && dom.style.cursor === "grab") {
      dom.style.cursor = "";
    }
    if (event.key === "Escape" && radialDragState) {
      endRadialTipDrag(true);
    }
  });
}

async function rebuildRadialProfiles(options = {}) {
  const myVersion = ++radialRequestVersion;
  if (!radialState.show || !metadata) {
    radialOverlay.setVisible(false);
    endRadialTipDrag(false);
    disposeRadialGuideRays();
    return;
  }
  radialOverlay.setVisible(true);
  const available = Object.values(getRadialFieldOptions());
  if (!available.length) {
    disposeRadialGuideRays();
    radialOverlay.update({ errorMessage: "No 3-D volume fields available for radial profiles in this dataset." });
    return;
  }
  const req = snapshotRadialRequest();
  const activeSlots = req.slots.filter(s => s.enabled);
  if (!activeSlots.length) {
    disposeRadialGuideRays();
    radialOverlay.update({ errorMessage: "Enable at least one profile slot (Profile 1–3) to plot." });
    return;
  }
  for (const slot of activeSlots) {
    if (!available.includes(slot.field)) {
      disposeRadialGuideRays();
      radialOverlay.update({
        errorMessage: `Profile ${slot.slotNumber} field "${slot.field}" is unavailable in this frame or dataset.`,
      });
      return;
    }
  }

  const context = captureRenderContext();
  if (!options.silentLoading) {
    radialOverlay.update({ loadingMessage: "Computing radial profiles…" });
  }
  try {
    const entries = await Promise.all(
      activeSlots.map(slot => computeSingleRadialProfile(slot, context, req.rLoFrac, req.rHiFrac)),
    );
    if (myVersion !== radialRequestVersion || !radialState.show) return;
    radialOverlay.update({
      entries,
      orientation: req.orientation,
      scale: req.scale,
      normalize: req.normalize,
      autoX: req.autoX,
      xMin: req.xMin,
      xMax: req.xMax,
      autoY: req.autoY,
      yMin: req.yMin,
      yMax: req.yMax,
    });
    if (typeof syncRadialAxisSteps === "function") syncRadialAxisSteps();
    updateRadialGuideRays(entries, req.showRays);
  } catch (err) {
    if (err?.name === "AbortError" || myVersion !== radialRequestVersion) return;
    console.error("Radial profile computation failed", err);
    disposeRadialGuideRays();
    radialOverlay.update({ errorMessage: err?.message || String(err) });
  }
}

function buildRadialControls(gui) {
  const available = Object.values(getRadialFieldOptions());
  if (available.length > 0) {
    const fallback = chooseField(["Br", "T", "C", "ur", "VEC:ME", "VEC:KE"], available);
    for (const num of [1, 2, 3]) {
      const key = `p${num}Field`;
      if (!available.includes(radialState[key])) radialState[key] = fallback;
    }
    if (radialState.syncField) {
      radialState.p2Field = radialState.p1Field;
      radialState.p3Field = radialState.p1Field;
    }
  }

  const folder = gui.addFolder("Radial analyzer");
  const refresh = debouncedViewerTask("Radial profile update", rebuildRadialProfiles);
  radialShowController = folder.add(radialState, "show").name("Show radial profiles").onChange(() => {
    radialOverlay.setVisible(radialState.show);
    if (radialState.show) refresh();
    else {
      endRadialTipDrag(false);
      disposeRadialGuideRays();
    }
  });
  const showRaysCtrl = folder.add(radialState, "showRays").name("Show 3-D rays").onChange(() => {
    if (radialState.show) refresh();
    else {
      endRadialTipDrag(false);
      disposeRadialGuideRays();
    }
  });
  showRaysCtrl.domElement.title = "Draw 3-D guide rays/rings. Hold Shift and drag the outer tip of any point ray to move it in (θ, φ).";
  const syncFieldCtrl = folder.add(radialState, "syncField").name("Same field for all 3").onChange(() => {
    if (radialState.syncField) {
      radialState.p2Field = radialState.p1Field;
      radialState.p3Field = radialState.p1Field;
    }
    syncControls();
    if (radialState.show) refresh();
  });
  const rMinCtrl = folder.add(radialState, "rMinRo", 0, 1, 0.01).name("r min / r_o").onFinishChange(() => {
    if (radialState.show) refresh();
  });
  const rMaxCtrl = folder.add(radialState, "rMaxRo", 0, 1, 0.01).name("r max / r_o").onFinishChange(() => {
    if (radialState.show) refresh();
  });
  const orientationCtrl = folder.add(radialState, "orientation", {
    "Radius on X": "r-x",
    "Depth profile (r on Y)": "r-y",
  }).name("Orientation").onChange(() => {
    if (!radialState.autoX || !radialState.autoY) {
      const prevAutoX = radialState.autoX;
      const prevXMin = radialState.xMin;
      const prevXMax = radialState.xMax;
      radialState.autoX = radialState.autoY;
      radialState.xMin = radialState.yMin;
      radialState.xMax = radialState.yMax;
      radialState.autoY = prevAutoX;
      radialState.yMin = prevXMin;
      radialState.yMax = prevXMax;
      syncAxisControls();
    }
    if (radialState.show) refresh();
  });
  const scaleCtrl = folder.add(radialState, "scale", {
    "Linear": "linear",
    "Log₁₀ |f|": "log-abs",
  }).name("Value scale").onChange(() => { if (radialState.show) refresh(); });
  const normalizeCtrl = folder.add(radialState, "normalize", {
    "Native values": "none",
    "Normalize by max |f|": "max-abs",
  }).name("Normalize").onChange(() => { if (radialState.show) refresh(); });
  const estimatorCtrl = folder.add(radialState, "sphericalEstimator", {
    "Auto (harmonic fit on nonuniform φ)": "auto",
    "Sampled longitudes": "sampled",
  }).name("Spherical estimator").onChange(() => { if (radialState.show) refresh(); });

  function niceRadialAxisStep(value, lo, hi, fallbackSpan = 0) {
    const span = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? (hi - lo) : 0;
    const valMag = Number.isFinite(value) && value !== 0 ? Math.abs(value) : 0;
    const pairMag = Math.max(
      Number.isFinite(lo) ? Math.abs(lo) : 0,
      Number.isFinite(hi) ? Math.abs(hi) : 0,
    );
    let ref = 0;
    if (span > 0 && valMag > 0) ref = Math.min(span, valMag);
    else if (span > 0) ref = span;
    else if (valMag > 0) ref = valMag;
    else if (pairMag > 0) ref = pairMag;
    else if (Number.isFinite(fallbackSpan) && fallbackSpan > 0) ref = fallbackSpan;
    else return 0.05;
    const raw = Number((ref / 20).toPrecision(6));
    if (!(raw > 0) || !Number.isFinite(raw)) return 0.05;
    const exp = Math.floor(Math.log10(raw));
    const base = 10 ** exp;
    const frac = raw / base;
    const mult = frac >= 5 ? 5 : frac >= 2 ? 2 : 1;
    const step = Number((mult * base).toPrecision(12));
    return step > 0 && Number.isFinite(step) ? step : 0.05;
  }
  const autoSpanFor = axis => {
    const b = radialOverlay.getLastAutoBounds?.();
    if (!b) return 0;
    const lo = axis === "x" ? b.xMin : b.yMin;
    const hi = axis === "x" ? b.xMax : b.yMax;
    return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? (hi - lo) : 0;
  };
  const setAxisStep = (ctrl, step) => {
    if (typeof ctrl.step === "function") ctrl.step(step, false);
    else ctrl._step = step;
  };

  const axesFolder = folder.addFolder("Axes range");
  const autoXCtrl = axesFolder.add(radialState, "autoX").name("Auto X axis").onChange(() => {
    if (!radialState.autoX) {
      const bounds = radialOverlay.getLastAutoBounds?.();
      if (bounds && Number.isFinite(bounds.xMin) && Number.isFinite(bounds.xMax) && bounds.xMax > bounds.xMin) {
        radialState.xMin = bounds.xMin;
        radialState.xMax = bounds.xMax;
      }
    }
    syncAxisControls();
    if (radialState.show) refresh();
  });
  const xMinCtrl = axesFolder.add(radialState, "xMin").name("X min").onChange(() => {
    syncAxisSteps();
  }).onFinishChange(() => {
    syncAxisSteps();
    if (radialState.show && !radialState.autoX) refresh();
  });
  const xMaxCtrl = axesFolder.add(radialState, "xMax").name("X max").onChange(() => {
    syncAxisSteps();
  }).onFinishChange(() => {
    syncAxisSteps();
    if (radialState.show && !radialState.autoX) refresh();
  });
  const autoYCtrl = axesFolder.add(radialState, "autoY").name("Auto Y axis").onChange(() => {
    if (!radialState.autoY) {
      const bounds = radialOverlay.getLastAutoBounds?.();
      if (bounds && Number.isFinite(bounds.yMin) && Number.isFinite(bounds.yMax) && bounds.yMax > bounds.yMin) {
        radialState.yMin = bounds.yMin;
        radialState.yMax = bounds.yMax;
      }
    }
    syncAxisControls();
    if (radialState.show) refresh();
  });
  const yMinCtrl = axesFolder.add(radialState, "yMin").name("Y min").onChange(() => {
    syncAxisSteps();
  }).onFinishChange(() => {
    syncAxisSteps();
    if (radialState.show && !radialState.autoY) refresh();
  });
  const yMaxCtrl = axesFolder.add(radialState, "yMax").name("Y max").onChange(() => {
    syncAxisSteps();
  }).onFinishChange(() => {
    syncAxisSteps();
    if (radialState.show && !radialState.autoY) refresh();
  });
  xMinCtrl._getStep = v => {
    const step = niceRadialAxisStep(v, v, radialState.xMax, autoSpanFor("x"));
    setAxisStep(xMinCtrl, step);
    return step;
  };
  xMaxCtrl._getStep = v => {
    const step = niceRadialAxisStep(v, radialState.xMin, v, autoSpanFor("x"));
    setAxisStep(xMaxCtrl, step);
    return step;
  };
  yMinCtrl._getStep = v => {
    const step = niceRadialAxisStep(v, v, radialState.yMax, autoSpanFor("y"));
    setAxisStep(yMinCtrl, step);
    return step;
  };
  yMaxCtrl._getStep = v => {
    const step = niceRadialAxisStep(v, radialState.yMin, v, autoSpanFor("y"));
    setAxisStep(yMaxCtrl, step);
    return step;
  };
  const resetAxesAction = {
    resetAxes() {
      radialState.autoX = true;
      radialState.autoY = true;
      syncAxisControls();
      if (radialState.show) refresh();
    },
  };
  axesFolder.add(resetAxesAction, "resetAxes").name("Reset axes to auto");
  closeGuiFolder(axesFolder);

  function syncAxisSteps() {
    const xFallback = autoSpanFor("x");
    const yFallback = autoSpanFor("y");
    setAxisStep(xMinCtrl, niceRadialAxisStep(radialState.xMin, radialState.xMin, radialState.xMax, xFallback));
    setAxisStep(xMaxCtrl, niceRadialAxisStep(radialState.xMax, radialState.xMin, radialState.xMax, xFallback));
    setAxisStep(yMinCtrl, niceRadialAxisStep(radialState.yMin, radialState.yMin, radialState.yMax, yFallback));
    setAxisStep(yMaxCtrl, niceRadialAxisStep(radialState.yMax, radialState.yMin, radialState.yMax, yFallback));
  }
  if (typeof syncRadialAxisSteps !== "undefined") syncRadialAxisSteps = syncAxisSteps;

  function syncAxisControls() {
    syncAxisSteps();
    autoXCtrl.updateDisplay();
    autoYCtrl.updateDisplay();
    xMinCtrl.updateDisplay();
    xMaxCtrl.updateDisplay();
    yMinCtrl.updateDisplay();
    yMaxCtrl.updateDisplay();
    xMinCtrl.disable(Boolean(radialState.autoX));
    xMaxCtrl.disable(Boolean(radialState.autoX));
    yMinCtrl.disable(Boolean(radialState.autoY));
    yMaxCtrl.disable(Boolean(radialState.autoY));
  }

  const radialFieldOpts = () => {
    const opts = getRadialFieldOptions();
    return Object.keys(opts).length ? opts : { "(no volume fields)": "" };
  };
  const slotControls = [];
  for (let i = 0; i < 3; i++) {
    const num = i + 1;
    const slotFolder = folder.addFolder(`Profile ${num} (${PROFILE_SLOT_NAMES[i]})`);
    const enabledKey = `p${num}Enabled`;
    const fieldKey = `p${num}Field`;
    const modeKey = `p${num}Mode`;
    const thetaKey = `p${num}Theta`;
    const phiKey = `p${num}Phi`;

    const enabledCtrl = slotFolder.add(radialState, enabledKey).name("Enable").onChange(() => {
      syncControls();
      if (radialState.show) refresh();
    });
    const fieldCtrl = slotFolder.add(radialState, fieldKey, radialFieldOpts()).name("Field").onChange(() => {
      if (num === 1 && radialState.syncField) {
        radialState.p2Field = radialState.p1Field;
        radialState.p3Field = radialState.p1Field;
      }
      syncControls();
      if (radialState.show) refresh();
    });
    const modeCtrl = slotFolder.add(radialState, modeKey, {
      "Point (θ, φ)": "point",
      "φ-mean at θ": "phi-mean",
      "Spherical mean ⟨f⟩": "spherical-mean",
      "Spherical RMS": "spherical-rms",
    }).name("Mode").onChange(() => {
      syncControls();
      if (radialState.show) refresh();
    });
    const thetaCtrl = slotFolder.add(radialState, thetaKey, 0, 180, 0.1).name("Colatitude θ (°)").onChange(() => {
      if (radialState.show) refresh();
    });
    const phiCtrl = slotFolder.add(radialState, phiKey, 0, 360, 0.1).name("Longitude φ (°)").onChange(() => {
      if (radialState.show) refresh();
    });
    enhanceChoice(fieldCtrl);
    phiAwareFieldControllers.push({
      controller: fieldCtrl,
      getOptions: radialFieldOpts,
      onRefresh: syncControls,
    });
    slotControls.push({ num, enabledKey, fieldKey, modeKey, enabledCtrl, fieldCtrl, modeCtrl, thetaCtrl, phiCtrl });
    if (num > 1) closeGuiFolder(slotFolder);
  }
  radialSlotAngleControllers = slotControls.map(s => ({ thetaCtrl: s.thetaCtrl, phiCtrl: s.phiCtrl }));

  function syncControls() {
    const valid = Object.values(getRadialFieldOptions());
    for (const s of slotControls) {
      if (valid.length && !valid.includes(radialState[s.fieldKey])) {
        const m = /^PHI:([1-4])$/.exec(String(radialState[s.fieldKey] || ""));
        if (m) {
          const src = params[`phiAvg${m[1]}Field`];
          radialState[s.fieldKey] = src && valid.includes(src) ? src : valid[0];
        }
      }
    }
    if (radialState.syncField) {
      radialState.p2Field = radialState.p1Field;
      radialState.p3Field = radialState.p1Field;
    }
    radialShowController?.updateDisplay();
    showRaysCtrl.updateDisplay();
    rMinCtrl.updateDisplay();
    rMaxCtrl.updateDisplay();
    orientationCtrl.updateDisplay();
    scaleCtrl.updateDisplay();
    normalizeCtrl.updateDisplay();
    estimatorCtrl.updateDisplay();
    for (const s of slotControls) {
      s.enabledCtrl.updateDisplay();
      s.fieldCtrl.updateDisplay();
      s.modeCtrl.updateDisplay();
      s.thetaCtrl.updateDisplay();
      s.phiCtrl.updateDisplay();
      const enabled = Boolean(radialState[s.enabledKey]);
      const mode = radialState[s.modeKey];
      s.fieldCtrl.disable(!enabled || (s.num > 1 && radialState.syncField));
      s.modeCtrl.disable(!enabled);
      s.thetaCtrl.disable(!enabled || (mode !== "point" && mode !== "phi-mean"));
      s.phiCtrl.disable(!enabled || mode !== "point");
    }
    syncFieldCtrl.updateDisplay();
    syncAxisControls();
  }
  syncRadialGuiControllers = syncControls;

  syncControls();
  closeGuiFolder(folder);
  return folder;
}

async function rebuildAllMeshes(options = {}) {
  if (metadata.surface_only && getVolumeFieldNames().length === 0) {
    // A saved volume-view preset must not revive meshes from the previous data.
    params.showICB = params.showRadialSurface = false;
    params.showEquator = params.showEquator2 = false;
    params.showMeridian = params.showMeridian2 = false;
    params.showIsosurfaces = params.showFieldLines = false;
  }
  const context = captureRenderContext();
  const visibleOnly = options.visibleOnly !== false;
  const reuseGeometry = Boolean(options.reuseGeometry);
  const includeHeavy = options.includeHeavy !== false;
  const skipEarthUpdate = Boolean(options.skipEarthUpdate);
  await rebuildMollweide();
  if (!renderContextIsCurrent(context)) return;
  setStatus(reuseGeometry ? "Updating visible fields..." : "Loading selected fields...");

  const subOptions = { reuseGeometry, skipAncillary: true };
  if (!visibleOnly || params.showCMB) await rebuildCMB(subOptions);
  if (!renderContextIsCurrent(context)) return;
  if (!visibleOnly || params.showICB) await rebuildICB({ reuseGeometry });
  if (!renderContextIsCurrent(context)) return;
  if (!visibleOnly || params.showRadialSurface) await rebuildRadialSurface({ reuseGeometry });
  if (!renderContextIsCurrent(context)) return;
  if (!visibleOnly || params.showEquator) await rebuildEquator(subOptions);
  if (!renderContextIsCurrent(context)) return;
  if (!visibleOnly || params.showEquator2) await rebuildEquator2(subOptions);
  if (!renderContextIsCurrent(context)) return;
  if (!visibleOnly || params.showMeridian) await rebuildMeridian(subOptions);
  if (!renderContextIsCurrent(context)) return;
  if (!visibleOnly || params.showMeridian2) await rebuildMeridian2(subOptions);
  if (!renderContextIsCurrent(context)) return;
  if (!skipEarthUpdate && (!visibleOnly || params.showEarthSurface)) await updateEarthSurface(subOptions);
  if (!renderContextIsCurrent(context)) return;
  await rebuildGapFillers();
  if (!renderContextIsCurrent(context)) return;
  if (includeHeavy && (!visibleOnly || params.showIsosurfaces)) await rebuildIsosurfaces();
  if (!renderContextIsCurrent(context)) return;
  if (typeof rebuildSpectrum === "function" && typeof spectrumState !== "undefined") {
    if (spectrumState.show) void rebuildSpectrum();
    else spectrumOverlay?.setVisible?.(false);
  }
  if (typeof rebuildRadialProfiles === "function" && typeof radialState !== "undefined") {
    if (radialState.show) void rebuildRadialProfiles();
    else {
      radialOverlay?.setVisible?.(false);
      if (typeof endRadialTipDrag === "function") endRadialTipDrag(false);
      if (typeof disposeRadialGuideRays === "function") disposeRadialGuideRays();
    }
  }

  updateVisibility();
  setStatusSummary();
}

function updateVisibility() {
  if (cmbMesh) cmbMesh.visible = params.showCMB;
  if (icbMesh) icbMesh.visible = params.showICB && Boolean(resolveFieldSource(params.icbField).meta.has_inner_core);
  if (radialSurfaceMesh) radialSurfaceMesh.visible = params.showRadialSurface;
  if (equatorMesh) equatorMesh.visible = params.showEquator;
  if (equator2Mesh) equator2Mesh.visible = params.showEquator2;
  if (meridianMesh) meridianMesh.visible = params.showMeridian;
  if (meridian2Mesh) meridian2Mesh.visible = params.showMeridian2;
  if (isoPositiveMesh) isoPositiveMesh.visible = params.showIsosurfaces && params.showIsoPositive;
  if (isoNegativeMesh) isoNegativeMesh.visible = params.showIsosurfaces && params.showIsoNegative;
  refreshIsosurfaceLegend();
  const fillerActive = params.showEarthSurface && params.showSliceGapFiller && !secondaryDataset;
  if (equatorFillerMesh) equatorFillerMesh.visible = fillerActive && params.showEquator;
  if (equator2FillerMesh) equator2FillerMesh.visible = fillerActive && params.showEquator2;
  if (meridianFillerMesh) meridianFillerMesh.visible = fillerActive && params.showMeridian;
  if (meridian2FillerMesh) meridian2FillerMesh.visible = fillerActive && params.showMeridian2;

  if (colourbars.cmb?.row) colourbars.cmb.row.style.display = params.showCMB && cmbMesh ? "block" : "none";
  if (colourbars.icb?.row) colourbars.icb.row.style.display = params.showICB && resolveFieldSource(params.icbField).meta.has_inner_core && icbMesh ? "block" : "none";
  if (colourbars.radial?.row) colourbars.radial.row.style.display = params.showRadialSurface && radialSurfaceMesh ? "block" : "none";
  if (colourbars.earth?.row) {
    colourbars.earth.row.style.display = params.showEarthSurface
      && params.earthDisplayMode === "magnetic"
      && earthMesh ? "block" : "none";
  }
  if (colourbars.equator?.row) colourbars.equator.row.style.display = params.showEquator && equatorMesh ? "block" : "none";
  if (colourbars.equator2?.row) colourbars.equator2.row.style.display = params.showEquator2 && equator2Mesh ? "block" : "none";
  if (colourbars.meridian?.row) colourbars.meridian.row.style.display = params.showMeridian && meridianMesh ? "block" : "none";
  if (colourbars.meridianLeft?.row) colourbars.meridianLeft.row.style.display = params.showMeridian && meridianMesh && meridianSidesAreIndependent("meridian") ? "block" : "none";
  if (colourbars.meridian2?.row) colourbars.meridian2.row.style.display = params.showMeridian2 && meridian2Mesh ? "block" : "none";
  if (colourbars.meridian2Left?.row) colourbars.meridian2Left.row.style.display = params.showMeridian2 && meridian2Mesh && meridianSidesAreIndependent("meridian2") ? "block" : "none";
  if (!params.showFieldLines) {
    detachActiveFieldLineGroups();
    hideFieldLineColourbar();
  } else {
    const requested = params.fieldLineDisplay;
    for (const [mode, group] of Object.entries(fieldLineGroups)) {
      if (!group) continue;
      group.visible = requested === "both" || requested === mode;
    }
    if (params.lineColourMode !== "strength") hideFieldLineColourbar();
  }
  setLineLegendMode(params.lineColourMode);
  axes.visible = false;
  if (earthMesh) earthMesh.visible = params.showEarthSurface;
  const earthAttribution = document.getElementById("earth-attribution");
  if (earthAttribution) {
    earthAttribution.style.display = params.showEarthSurface
      && earthMesh?.userData?.viewerTopology?.kind === "earth-texture" ? "block" : "none";
  }
  updateAxesOverlay();
  applyLegendLayout();
  if (typeof requestRender === "function") requestRender();
}

function updateOpacities() {
  if (cmbMesh) applyOpacityAndDepth(cmbMesh.material, params.cmbOpacity);
  if (icbMesh) applyOpacityAndDepth(icbMesh.material, params.icbOpacity);
  if (radialSurfaceMesh) applyOpacityAndDepth(radialSurfaceMesh.material, params.radialOpacity);
  if (equatorMesh) applyOpacityAndDepth(equatorMesh.material, params.equatorOpacity);
  if (equator2Mesh) applyOpacityAndDepth(equator2Mesh.material, params.equator2Opacity);
  if (meridianMesh) meridianMesh.traverse((child) => {
    if (!child.material) return;
    applyOpacityAndDepth(child.material,
      child.userData?.meridianSide === "left" && meridianSidesAreIndependent("meridian")
        ? params.meridianLeftOpacity : params.meridianOpacity);
  });
  if (meridian2Mesh) meridian2Mesh.traverse((child) => {
    if (!child.material) return;
    applyOpacityAndDepth(child.material,
      child.userData?.meridianSide === "left" && meridianSidesAreIndependent("meridian2")
        ? params.meridian2LeftOpacity : params.meridian2Opacity);
  });
  if (earthMesh) applyOpacityAndDepth(earthMesh.material, params.earthOpacity);
  if (isoPositiveMesh) applyOpacityAndDepth(isoPositiveMesh.material, params.isoOpacity, params.isoTransparencyMode);
  if (isoNegativeMesh) applyOpacityAndDepth(isoNegativeMesh.material, params.isoOpacity, params.isoTransparencyMode);
  refreshIsosurfaceLegend();
  if (equatorFillerMesh) applyOpacityAndDepth(equatorFillerMesh.material, params.sliceGapFillerOpacity);
  if (equator2FillerMesh) applyOpacityAndDepth(equator2FillerMesh.material, params.sliceGapFillerOpacity);
  if (meridianFillerMesh) applyOpacityAndDepth(meridianFillerMesh.material, params.sliceGapFillerOpacity);
  if (meridian2FillerMesh) applyOpacityAndDepth(meridian2FillerMesh.material, params.sliceGapFillerOpacity);
  if (typeof requestRender === "function") requestRender();
}

async function fetchFieldLineFile(filename, basePath = dataBasePath) {
  if (!filename) return [];

  const cacheKey = `${basePath}/${filename}`;
  if (fieldLineDataCache.has(cacheKey)) {
    const info = fieldLineDataCacheMeta.get(cacheKey);
    if (info) info.last = ++cacheAccessCounter;
    return fieldLineDataCache.get(cacheKey);
  }

  const response = await fetchDatasetResource(dataUrlForBase(basePath, filename));
  if (!response.ok) {
    releaseDatasetResponse(response);
    throw new Error(`Could not load field lines: ${filename} (HTTP ${response.status}).`);
  }

  const raw = await readDatasetResponse(response, "text");
  const lines = JSON.parse(raw);
  const bytes = new TextEncoder().encode(raw).byteLength;
  fieldLineDataCache.set(cacheKey, lines);
  fieldLineDataCacheMeta.set(cacheKey, { bytes, last: ++cacheAccessCounter });
  fieldLineDataCacheBytes += bytes;
  enforceCacheMemoryLimit({ type: "line-data", key: cacheKey });
  return lines;
}

function inferLineType(line) {
  const region = String(line.region || "").toLowerCase();
  const mode = String(line.mode || "").toLowerCase();

  if (region.includes("outside") || region.includes("exterior") || mode.includes("exterior")) {
    return "exterior";
  }

  if (region.includes("fluid_shell") || region.includes("shell") || mode.includes("shell")) {
    return "shell";
  }

  return "unknown";
}

function getFieldLineFilename(mode, meta = metadata) {
  const fl = meta?.field_lines || {};

  if (mode === "shell") {
    return fl.shell || fl.B_lines_shell || fl.B_lines || fl.B_from_cmb || null;
  }

  if (mode === "exterior") {
    return fl.exterior_poloidal || fl.B_lines_exterior_poloidal || fl.exterior || fl.B_lines_exterior || fl.B_lines || fl.B_from_cmb || null;
  }

  return fl.B_lines || fl.B_from_cmb || null;
}

function getAvailableFieldLineModes(meta = metadata) {
  const fl = meta?.field_lines || {};
  const modes = [];

  if (fl.shell || fl.B_lines_shell || fl.mode === "shell" || fl.mode === "both") modes.push("shell");
  if (fl.exterior_poloidal || fl.B_lines_exterior_poloidal || fl.exterior || fl.B_lines_exterior || fl.mode === "exterior" || fl.mode === "both") modes.push("exterior");

  // Backward compatibility with older combined line files.
  if (modes.length === 0 && (fl.B_lines || fl.B_from_cmb)) {
    if (fl.mode === "exterior") modes.push("exterior");
    else modes.push("shell");
  }

  if (modes.length >= 2) modes.push("both");
  return modes;
}

async function loadLinesForMode(mode, context = captureRenderContext()) {
  const filename = getFieldLineFilename(mode, context.metadata);
  if (!filename) return [];

  const lines = await fetchFieldLineFile(filename, context.basePath);

  // If shell and exterior are stored in separate files, no filtering is needed.
  const fl = context.metadata?.field_lines || {};
  const hasSeparateFiles = Boolean(fl.shell || fl.exterior || fl.exterior_poloidal || fl.B_lines_shell || fl.B_lines_exterior || fl.B_lines_exterior_poloidal);
  if (hasSeparateFiles) return lines;

  // Otherwise filter older combined files by per-line metadata if possible.
  const typed = lines.filter((line) => inferLineType(line) === mode);
  return typed.length > 0 ? typed : lines;
}

function fieldLinePairKey(line, mode) {
  const candidates = mode === "exterior"
    ? [line?.line_group_id, line?.paired_shell_line_id, line?.line_id]
    : [line?.line_group_id, line?.line_id];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

function selectFieldLinesByStride(linesByMode, requestedStride) {
  const independent = requestedStride !== null && typeof requestedStride === "object";
  const ranks = new Map();
  const selected = {};
  // Shell order defines the shared selection. Missing or reordered exterior
  // arcs cannot shift which paired lines are displayed. Exterior-only IDs
  // follow the shell IDs; repeated IDs retain all segments of the same group.
  for (const mode of ["shell", "exterior"]) {
    if (!Array.isArray(linesByMode[mode])) continue;
    const value = Number(independent ? requestedStride[mode] : requestedStride);
    const stride = Number.isFinite(value) ? Math.max(1, Math.round(value)) : 1;
    // Independent density uses each region's own groups. Repeated segments of
    // a connected line stay together, even when exterior ordering differs.
    if (independent) ranks.clear();
    selected[mode] = linesByMode[mode].filter((line, index) => {
      const key = fieldLinePairKey(line, mode);
      // Legacy bundles without IDs retain their independent per-file stride.
      if (key === null) return index % stride === 0;
      if (!ranks.has(key)) ranks.set(key, ranks.size);
      return ranks.get(key) % stride === 0;
    });
  }
  return selected;
}

function makeFieldLineGroup(lines, mode, selectedLines = lines, tubeReference = 1, tubeGeometries = null, sharedRange = null) {
  const group = new THREE.Group();
  group.name = `magnetic-field-lines-${mode}`;
  group.userData.isMagneticFieldLineGroup = true;
  group.userData.lineMode = mode;

  const material = makeLineMaterial();
  const tubeMaterial = params.lineRenderMode === "b2-tubes"
    ? new THREE.MeshPhongMaterial({ vertexColors: true, side: THREE.DoubleSide, shininess: 20 }) : null;
  if (tubeMaterial) applyOpacityAndDepth(tubeMaterial, params.lineOpacity, "stable");
  group.userData.tubeReference = tubeMaterial ? tubeReference : null;
  group.userData.sampledTubeStrengths = false;
  group.userData.missingTubeStrengths = 0;
  const loadedLines = [];

  const [vmin, vmax] = Array.isArray(sharedRange) && sharedRange.length === 2
    ? sharedRange : getFieldLineRange(lines);
  group.userData.strengthRange = [vmin, vmax];

  try {
    for (const [lineIndex, line] of selectedLines.entries()) {
      if (!Array.isArray(line.points) || line.points.length < 2) continue;

      const positions = [];
      const colors = [];
      const strengths = Array.isArray(line.strength) ? line.strength : null;
      for (let j = 0; !(tubeGeometries && tubeMaterial && strengths) && j < line.points.length; j++) {
        const p = line.points[j];
        positions.push(p[0], p[1], p[2]);
        const rawStrength = strengths ? Number(strengths[j]) : NaN;
        const c = getFieldLineVertexColor(rawStrength, line.polarity ?? 1, vmin, vmax, line.radial_field?.[j]);
        colors.push(c.r, c.g, c.b);
      }

      let object;
      if (tubeMaterial && strengths) {
        const radius = Number(metadata.r_outer);
        const geometry = tubeGeometries ? tubeGeometries[lineIndex] : makeMagneticTubeGeometry(line.points, strengths, colors, {
          reference: tubeReference, diameter: params.lineTubeDiameter * radius,
          minimum: params.lineTubeMinDiameter * radius, maximum: params.lineTubeMaxDiameter * radius,
          sides: params.lineTubeSides, lengthScale: radius,
        });
        if (!geometry) continue;
        object = new THREE.Mesh(geometry, tubeMaterial);
        object.userData.isMagneticTube = true;
        if (line.strength_source === "viewer_grid_Babs") group.userData.sampledTubeStrengths = true;
      } else {
        const geometry = new LineGeometry();
        geometry.setPositions(positions);
        geometry.setColors(colors);
        object = new Line2(geometry, material);
        object.computeLineDistances();
        if (tubeMaterial) group.userData.missingTubeStrengths++;
      }
      object.userData.lineMode = mode;
      group.add(object);
      loadedLines.push(line);
    }
  } catch (error) {
    disposeFieldLineGroupResources(group);
    material.dispose();
    tubeMaterial?.dispose();
    throw error;
  }

  if (!group.children.some(object => object.material === material)) material.dispose();
  if (tubeMaterial && !group.children.some(object => object.material === tubeMaterial)) tubeMaterial.dispose();
  group.userData.lines = loadedLines;
  return group;
}

async function loadFieldLines() {
  const request = beginRenderRequest("field-lines");

  if (!params.showFieldLines) {
    detachActiveFieldLineGroups();
    hideFieldLineColourbar();
    setStatusSummary();
    return;
  }

  const availableModes = getAvailableFieldLineModes();
  if (availableModes.length === 0) {
    detachActiveFieldLineGroups();
    hideFieldLineColourbar();
    setStatusSummary();
    return;
  }

  if (!availableModes.includes(params.fieldLineDisplay)) {
    params.fieldLineDisplay = availableModes[0];
    return await loadFieldLines();
  }
  const release = pinHeavyCacheEntry("field-lines", request.signature);
  try {
    const entry = await loadForRender(request, () => ensureFieldLineObjectCacheEntry(request.context));
    if (!renderRequestIsCurrent(request) || !params.showFieldLines) return;
    // The preference can change during the await, including for cached builds.
    checkFieldLineEntryBudget(entry, request.context.params);
    detachActiveFieldLineGroups();
    fieldLineGroups = { shell: null, exterior: null };

    for (const [mode, group] of Object.entries(entry.groups || {})) {
      if (!group) continue;
      group.visible = params.showFieldLines;
      fieldLineGroups[mode] = group;
      datasetGroup.add(group);
    }

    if (params.lineColourMode === "strength" && Array.isArray(entry.strengthRange)) {
      const [vmin, vmax] = entry.strengthRange;
      setFieldLineColourbar(vmin, vmax);
    } else {
      hideFieldLineColourbar();
    }

    setLineLegendMode(params.lineColourMode);
    updateFieldLineVisuals();
    setStatusSummary();
  } finally {
    release();
  }
}

async function onFieldLineVisibilityChanged() {
  if (params.showFieldLines) {
    await loadFieldLines();
  } else {
    detachActiveFieldLineGroups();
    hideFieldLineColourbar();
    setStatusSummary();
  }
}

function chooseField(preferredList, fallbackFields) {
  for (const name of preferredList) {
    if (fallbackFields.includes(name)) return name;
  }
  return fallbackFields[0];
}

function getPrimaryVolumeFieldNames() {
  return Object.keys(metadata.fields || {});
}

function getSecondaryVolumeFieldNames() {
  if (!secondaryDataset?.metadata?.fields) return [];
  return Object.keys(secondaryDataset.metadata.fields).map(prefixedSecondaryFieldName);
}

function getVolumeFieldNames() {
  return [...getPrimaryVolumeFieldNames(), ...getSecondaryVolumeFieldNames()];
}

function phiCalculation(fieldName, settings = params) {
  const match = /^PHI:([1-4])$/.exec(fieldName);
  if (!match) return { name: fieldName, mode: "slice" };
  const i = Number(match[1]);
  if (i > settings.phiAvgCount) throw new Error(`φ calculator output ${i} is disabled.`);
  return { name: settings[`phiAvg${i}Field`], mode: settings[`phiAvg${i}Mode`] };
}

function getDisplayFieldLabel(fieldName, settings = params) {
  const match = /^PHI:([1-4])$/.exec(String(fieldName || ""));
  if (!match) return fieldName;
  const { name, mode } = phiCalculation(fieldName, settings);
  return `φ${match[1]}: ${longitudeFieldLabel(name, mode)}`;
}

function getMeridianFieldLabel(fieldName, settings = params) {
  return getDisplayFieldLabel(fieldName, settings);
}

function getPhiAverageOptionEntries(baseFields = getVolumeFieldNames()) {
  const entries = [];
  for (let i = 1; i <= params.phiAvgCount; i++) {
    if (baseFields.includes(params[`phiAvg${i}Field`])) {
      const id = `PHI:${i}`;
      entries.push([getDisplayFieldLabel(id), id]);
    }
  }
  return entries;
}

function getVolumeFieldOptions() {
  const fields = getVolumeFieldNames();
  return Object.fromEntries([
    ...fields.map(name => [name, name]),
    ...getPhiAverageOptionEntries(fields),
  ]);
}

function getCmbFieldOptions() {
  const fields = getCmbFieldNames();
  return Object.fromEntries([
    ...fields.map(name => [name, name]),
    ...getPhiAverageOptionEntries(getVolumeFieldNames()),
  ]);
}

function getMollweideFieldOptions() {
  const fields = getMollweideFieldNames();
  return Object.fromEntries([
    ...fields.map(name => [name, name]),
    ...getPhiAverageOptionEntries(getVolumeFieldNames()),
  ]);
}

function getMeridianFieldOptions() {
  return getVolumeFieldOptions();
}

function refreshPhiAverageSelections() {
  const volumeOptions = getVolumeFieldOptions();
  const cmbOptions = typeof getCmbFieldOptions === "function" ? getCmbFieldOptions() : volumeOptions;
  const mollweideOptions = typeof getMollweideFieldOptions === "function" ? getMollweideFieldOptions() : volumeOptions;
  const optionsByKind = { volume: volumeOptions, cmb: cmbOptions, mollweide: mollweideOptions };
  const availableByKind = {
    volume: Object.values(volumeOptions),
    cmb: Object.values(cmbOptions),
    mollweide: Object.values(mollweideOptions),
  };
  const fallbackByKind = {
    volume: () => getVolumeFieldNames()[0],
    cmb: () => (typeof getCmbFieldNames === "function" ? getCmbFieldNames()[0] : getVolumeFieldNames()[0]),
    mollweide: () => (typeof getMollweideFieldNames === "function" ? getMollweideFieldNames()[0] : getVolumeFieldNames()[0]),
  };
  const fieldSlots = [
    ["cmbField", "cmb", false],
    ["icbField", "volume", false],
    ["radialField", "volume", false],
    ["equatorField", "volume", false],
    ["equator2Field", "volume", false],
    ["meridianField", "volume", true],
    ["meridianLeftField", "volume", true],
    ["meridian2Field", "volume", true],
    ["meridian2LeftField", "volume", true],
    ["isoField", "volume", false],
    ["mollweideField", "mollweide", false],
  ];
  for (const [key, kind, fallbackAny] of fieldSlots) {
    const available = availableByKind[kind];
    if (!available.length || available.includes(params[key])) continue;
    const match = /^PHI:([1-4])$/.exec(String(params[key] || ""));
    if (!match && !fallbackAny) continue;
    const source = match ? params[`phiAvg${match[1]}Field`] : params[key];
    params[key] = available.includes(source) ? source : fallbackByKind[kind]();
  }
  syncLinkedMeridianSide("meridian");
  syncLinkedMeridianSide("meridian2");
  for (let i = 0; i < meridianFieldControllers.length; i++) {
    meridianFieldControllers[i] = meridianFieldControllers[i].options(volumeOptions);
    meridianFieldControllers[i].updateDisplay();
  }
  if (typeof phiAwareFieldControllers !== "undefined") {
    for (let i = 0; i < phiAwareFieldControllers.length; i++) {
      const entry = phiAwareFieldControllers[i];
      const nextOptions = entry.getOptions ? entry.getOptions() : (optionsByKind[entry.kind] || volumeOptions);
      entry.controller = entry.controller.options(nextOptions);
      entry.controller.updateDisplay();
      entry.onRefresh?.();
    }
  }
}

function addPhiAverageCalculator(gui, fields) {
  const folder = gui.addFolder("φ-average calculator");
  const outputs = [];
  const pendingSlots = new Set();
  const isPhiField = (value) => /^PHI:([1-4])$/.test(String(value || ""));
  const slotChecks = [
    ["cmb", () => params.showCMB, () => isPhiField(params.cmbField), () => rebuildCMB()],
    ["icb", () => params.showICB, () => isPhiField(params.icbField), () => rebuildICB()],
    ["radial", () => params.showRadialSurface, () => isPhiField(params.radialField), () => rebuildRadialSurface()],
    ["equator", () => params.showEquator, () => isPhiField(params.equatorField), () => rebuildEquator()],
    ["equator2", () => params.showEquator2, () => isPhiField(params.equator2Field), () => rebuildEquator2()],
    ["meridian", () => params.showMeridian, () => isPhiField(params.meridianField) || isPhiField(params.meridianLeftField), () => rebuildMeridian()],
    ["meridian2", () => params.showMeridian2, () => isPhiField(params.meridian2Field) || isPhiField(params.meridian2LeftField), () => rebuildMeridian2()],
    ["isosurface", () => params.showIsosurfaces, () => isPhiField(params.isoField), () => rebuildIsosurfaces()],
    ["mollweide", () => params.showMollweide, () => isPhiField(params.mollweideField), () => rebuildMollweide()],
    ["spectrum", () => typeof spectrumState !== "undefined" && spectrumState.show,
      () => typeof spectrumState !== "undefined" && (isPhiField(spectrumState.field) || isPhiField(spectrumState.compareField)),
      () => rebuildSpectrum()],
    ["radial-profile", () => typeof radialState !== "undefined" && radialState.show,
      () => typeof radialState !== "undefined" && [1, 2, 3].some(n => {
        if (!radialState[`p${n}Enabled`]) return false;
        const f = radialState.syncField ? radialState.p1Field : radialState[`p${n}Field`];
        return isPhiField(f);
      }),
      () => rebuildRadialProfiles()],
  ];
  const rebuild = debouncedViewerTask("φ calculator update", async () => {
    const slots = [...pendingSlots];
    pendingSlots.clear();
    for (const [slot, isVisible, , rebuildSlot] of slotChecks) {
      if (slots.includes(slot) && isVisible()) await rebuildSlot();
    }
    setStatusSummary();
  });
  const changed = () => {
    outputs.forEach((output, i) => {
      output.domElement.style.display = i < params.phiAvgCount ? "" : "none";
    });
    for (const [slot, , usesPhi] of slotChecks) {
      if (usesPhi()) pendingSlots.add(slot);
    }
    refreshPhiAverageSelections();
    for (const [slot, , usesPhi] of slotChecks) {
      if (usesPhi()) pendingSlots.add(slot);
    }
    rebuild();
  };
  folder.add(params, "phiAvgCount", 0, 4, 1).name("Number of outputs").onChange(changed);
  for (let i = 1; i <= 4; i++) {
    const output = folder.addFolder(`φ${i} output`);
    output.add(params, `phiAvg${i}Field`, fields).name("Source field").onChange(changed);
    output.add(params, `phiAvg${i}Mode`, {
      "φ average": "mean", "Fluctuation (f − ⟨f⟩φ)": "fluctuation",
    }).name("Calculate").onChange(changed);
    output.domElement.style.display = i <= params.phiAvgCount ? "" : "none";
    outputs.push(output);
  }
  closeGuiFolder(folder);
  return folder;
}

function getPrimaryCmbFieldNames() {
  const volumeFields = getPrimaryVolumeFieldNames();
  const surfaceFields = Object.entries(metadata.surface_fields || {})
    .filter(([, info]) => info.surface === "cmb")
    .map(([name]) => name);
  return [...volumeFields, ...surfaceFields];
}

function getSecondaryCmbFieldNames() {
  if (!secondaryDataset?.metadata) return [];
  const meta2 = secondaryDataset.metadata;
  const volumeFields = Object.keys(meta2.fields || {}).map(prefixedSecondaryFieldName);
  const surfaceFields = Object.entries(meta2.surface_fields || {})
    .filter(([, info]) => info.surface === "cmb")
    .map(([name]) => prefixedSecondaryFieldName(name));
  return [...volumeFields, ...surfaceFields];
}

function getCmbFieldNames() {
  return [...getPrimaryCmbFieldNames(), ...getSecondaryCmbFieldNames()];
}

function getPrimaryEarthFieldNames() {
  return Object.entries(metadata.surface_fields || {})
    .filter(([, info]) => info.surface === "earth")
    .map(([name]) => name);
}

function getSecondaryEarthFieldNames() {
  if (!secondaryDataset?.metadata) return [];
  return Object.entries(secondaryDataset.metadata.surface_fields || {})
    .filter(([, info]) => info.surface === "earth")
    .map(([name]) => prefixedSecondaryFieldName(name));
}

function getEarthFieldNames() {
  return [...getPrimaryEarthFieldNames(), ...getSecondaryEarthFieldNames()];
}

function applyDefaultFields() {
  const fields = getVolumeFieldNames();
  if (fields.length === 0) {
    const surfaces = getCmbFieldNames();
    if (surfaces.length === 0) throw new Error("Dataset has no displayable fields.");
    params.cmbField = surfaces[0];
    params.mollweideField = surfaces[0];
    params.showCMB = true;
    params.showMollweide = true;
    params.cmbScale = params.mollweideScale = "minmax";
    params.showICB = params.showRadialSurface = false;
    params.showEquator = params.showEquator2 = false;
    params.showMeridian = params.showMeridian2 = false;
    params.showIsosurfaces = params.showFieldLines = false;
    params.showEarthSurface = false;
    return;
  }

  params.cmbField = chooseField(["Br", "Br_CMB_lmax13", "Br_CMB_lmax10", "T", "C", "Comp", "ur", "Uabs"], getCmbFieldNames());
  const earthFields = getEarthFieldNames();
  if (earthFields.length > 0) {
    params.earthField = chooseField(["Br_Earth_lmax13"], earthFields);
  }
  params.icbField = chooseField(["Br", "T", "C", "Comp", "ur", "Uabs"], fields);
  params.radialField = chooseField(["Br", "T", "C", "Comp", "ur", "Uabs"], fields);
  params.equatorField = chooseField(["T", "C", "Comp", "Br", "Uabs"], fields);
  params.equator2Field = chooseField(["T", "C", "Comp", "Br", "Uabs"], fields);
  params.meridianField = chooseField(["T", "C", "Comp", "Br", "Uabs"], fields);
  params.meridianLeftField = params.meridianField;
  params.meridian2Field = chooseField(["T", "C", "Comp", "Br", "Uabs"], fields);
  params.meridian2LeftField = params.meridian2Field;
  for (let i = 1; i <= 4; i++) params[`phiAvg${i}Field`] = chooseField(i % 2 ? ["T", "C", "Comp", "ur"] : ["Br", "Bp", "ur"], fields);
  params.isoField = chooseField([params.isoField, "ur", "T", "C", "Comp", "Br", "Uabs"], fields);
  params.mollweideField = chooseField(["Br", "T", "C", "ur"], getMollweideFieldNames());
}

function addDisplayControls(gui, slot, label, fieldParam, showParam, opacityParam, rebuildFn, availableFields) {
  const folder = gui.addFolder(label);
  const rebuild = debouncedViewerTask(`${label} update`, rebuildFn);

  folder.add(params, showParam).name("Show").onChange(viewerTaskCallback(`${label} visibility`, async () => {
    if (params[showParam]) await rebuildFn({ reuseGeometry: true });
    updateVisibility();
    if (slot === "meridian" || slot === "meridian2") {
      await rebuildGapFillers();
      if (params.showIsosurfaces && !params.sequencePlaying) await rebuildIsosurfaces();
    }
  }));
  const fieldController = folder.add(params, fieldParam, availableFields).name("Field").onChange(rebuild);
  phiAwareFieldControllers.push({
    controller: fieldController,
    kind: slot === "cmb" ? "cmb" : "volume",
  });
  folder.add(params, `${slot}Scale`, ["symmetric", "minmax", "manual"]).name("Scale").onChange(rebuild);
  folder.add(params, `${slot}Colormap`, colourMapNames).name("Colour map").onChange(rebuild);
  folder.add(params, `${slot}Min`).name("Manual min").onFinishChange(rebuild);
  folder.add(params, `${slot}Max`).name("Manual max").onFinishChange(rebuild);
  folder.add(params, opacityParam, 0.0, 1.0, 0.01).name("Opacity").onChange(updateOpacities);

  return folder;
}

function addSurfaceAppearanceControls(folder, slot, rebuild) {
  folder.domElement.classList.add("surface-appearance-controls");
  const sectorControls = [], meridianControls = [];
  const refreshCutControls = () => {
    const linked = slot === "cmb" && params.cmbFollowMeridians;
    sectorControls.forEach(control => control.disable(linked));
    meridianControls.forEach(control => control.disable(!linked));
  };
  if (slot === "cmb") {
    folder.add(params, "cmbFollowMeridians").name("Cut along meridians").onChange(() => { refreshCutControls(); rebuild(); })
      .domElement.title = "Optional CMB cut following visible meridional planes. Off: use the independent sectors below. The planet map remains independent.";
    meridianControls.push(folder.add(params, "cmbMeridianMode", { "Half sphere": "rear-half", "Between two meridians": "between-meridians-behind" })
      .name("Meridian cut mode").onChange(rebuild));
    meridianControls.push(folder.add(params, "cmbMeridianSide", { "Positive side": "positive", "Negative side": "negative" })
      .name("Meridian cut side").onChange(rebuild));
  }
  const sectors = folder.addFolder("Surface sectors (checked = shown)");
  sectors.domElement.classList.add("surface-appearance-controls");
  sectorControls.push(sectors.add(params, `${slot}CutLongitude`, 0, 360, 1).name("Sector rotation (deg)").onFinishChange(rebuild));
  for (const [hemisphere, label] of [["N", "North"], ["S", "South"]]) {
    for (let i = 1; i <= 4; i++) {
      sectorControls.push(sectors.add(params, `${slot}Sector${hemisphere}${i}`)
        .name(`${label} ${i}: ${(i - 1) * 90}–${i * 90}°`).onChange(rebuild));
    }
  }
  sectors.domElement.title = "Checked sectors are shown; unchecked sectors are removed. The angles are relative to Sector rotation. These eight choices do not depend on meridional or equatorial cuts.";
  const underside = folder.add(params, `${slot}Underside`, {
    "Custom colour": "custom", Hidden: "hidden", "Original appearance": "original",
  }).name("Underside").onChange(rebuild);
  // Always accessible, even when an older saved view selected Original/Hidden.
  const activateCustom = () => {
    params[`${slot}Underside`] = "custom";
    underside.updateDisplay();
    rebuild();
  };
  folder.addColor(params, `${slot}UndersideColor`).name("Underside colour").onChange(activateCustom);
  folder.add(params, `${slot}UndersideLighting`).name("Light underside").onChange(activateCustom)
    .domElement.title = "On: respond to Lighting angle and intensity. Off: flat custom colour. Changing this enables the custom underside.";
  refreshCutControls();
  folder.refreshControlState = refreshCutControls;
  sectors.open();
}

function addMeridianSideControls(folder, label, slot, fieldParam, opacityParam, rebuildFn, availableFields) {
  const side = folder.addFolder(label);
  const rebuild = debouncedViewerTask(`${label} update`, rebuildFn);
  meridianFieldControllers.push(side.add(params, fieldParam, availableFields).name("Field").onChange(rebuild));
  side.add(params, `${slot}Scale`, ["symmetric", "minmax", "manual"]).name("Scale").onChange(rebuild);
  side.add(params, `${slot}Colormap`, colourMapNames).name("Colour map").onChange(rebuild);
  side.add(params, `${slot}Min`).name("Manual min").onFinishChange(rebuild);
  side.add(params, `${slot}Max`).name("Manual max").onFinishChange(rebuild);
  side.add(params, opacityParam, 0.0, 1.0, 0.01).name("Opacity").onChange(updateOpacities);
  closeGuiFolder(side);
  return side;
}

function addSplitMeridianControls(gui, slot, label, showParam, rebuildFn, availableFields) {
  const folder = gui.addFolder(label);
  folder.add(params, showParam).name("Show").onChange(viewerTaskCallback(`${label} visibility`, async () => {
    if (params[showParam]) await rebuildFn();
    updateVisibility();
    await rebuildGapFillers();
    if (params.cmbFollowMeridians) await rebuildCMB({ reuseGeometry: false });
    if (params.showIsosurfaces && !params.sequencePlaying) await rebuildIsosurfaces();
  }));
  const independentKey = `${slot}IndependentSides`;
  const rightFolder = addMeridianSideControls(folder, "Both sides / right (+s)", slot,
    `${slot}Field`, `${slot}Opacity`, rebuildFn, availableFields);
  // The main field and colour controls should not require opening a side folder.
  for (const controller of [...rightFolder.controllers]) moveControl(controller, folder);
  rightFolder.destroy();
  const leftFolder = addMeridianSideControls(folder, "Independent left (-s, phi + 180°)", `${slot}Left`,
    `${slot}LeftField`, `${slot}LeftOpacity`, rebuildFn, availableFields);
  const showIndependentControls = () => {
    if (leftFolder?.domElement) {
      leftFolder.domElement.style.display = meridianSidesAreIndependent(slot) ? "" : "none";
    }
  };
  folder.add(params, independentKey).name("Independent sides").onChange(
    viewerTaskCallback(`${label} side mode`, async () => {
      syncLinkedMeridianSide(slot);
      showIndependentControls();
      await rebuildFn();
      updateVisibility();
    })
  );
  showIndependentControls();
  folder.refreshControlState = showIndependentControls;
  return folder;
}


const VIEW_STATE_PREFIX = "DTV2:";
const LEGACY_VIEW_STATE_PREFIX = "DTV1:";
const DATASET_VIEW_FILENAME = "view.DTV2";
const DATASET_VIEW_TIMEOUT_MS = 5000;
const MAX_DATASET_VIEW_CODE_LENGTH = 262144;
const VIEW_STATE_EXCLUDED_PARAMS = new Set([
  "datasetPath",
  "secondaryDatasetPath",
  "secondaryDatasetLabel",
  "sequenceFrame",
  "sequencePlaybackFirst",
  "sequencePlaybackLast",
  "sequencePlaying",
  "sequenceMaxCachedFrames",
  "sequenceCacheLimitMB",
  "lineTubeCustomMemoryLimit",
  "lineTubeMemoryLimitMiB",
  "sequencePngFirst",
  "sequencePngLast",
  "sequencePngStep",
  "sequencePngWidthPx",
  "sequencePngRefreshHeavy",
  "sequencePngBackgroundExport",
  "showDataProbe",
]);

const VIEW_STATE_PARAM_TYPES = Object.freeze(Object.fromEntries(
  Object.entries(params).filter(([, value]) => typeof value !== "function")
    .map(([key, value]) => [key, typeof value])
));
// Capture the startup appearance before a dataset or user changes it. Dataset
// paths, playback ranges, cache preferences and action callbacks stay separate.
const DEFAULT_VIEW_PARAMS = Object.freeze(Object.fromEntries(
  Object.entries(params).filter(([key, value]) =>
    typeof value !== "function" && !VIEW_STATE_EXCLUDED_PARAMS.has(key))
));
const VIEW_STATE_SCALE_KEYS = new Set([
  "cmbScale", "icbScale", "radialScale", "earthScale", "equatorScale", "equator2Scale",
  "meridianScale", "meridianLeftScale", "meridian2Scale", "meridian2LeftScale", "lineScale",
  "mollweideScale",
]);
const VIEW_STATE_NUMBER_LIMITS = {
  earthRadiusScale: [1, Infinity], isoResolution: [8, 96], lineStride: [1, 1000],
  lineShellStride: [1, 1000], lineExteriorStride: [1, 1000],
  cmbCutLongitude: [0, 360], earthCutLongitude: [0, 360],
  cmbCutWidth: [0, 360], earthCutWidth: [0, 360],
  cameraDistance: [1e-12, Infinity], cameraFovDeg: [1, 179],
  primaryNativeRadius: [0, Infinity], secondaryNativeRadius: [0, Infinity],
  primaryPhysicalRadius: [1e-30, Infinity], secondaryPhysicalRadius: [1e-30, Infinity],
  radialSurfaceRadiusRo: [0, 1],
  lineTubeDiameter: [0.00001, 0.25], lineTubeReference: [0, 1e100],
  lineTubeMinDiameter: [0, 0.25], lineTubeMaxDiameter: [0.00001, 0.25], lineTubeSides: [3, 16],
  lineTubeAutoMaxShapeError: [0.000001, 0.05],
  lineTubeAutoMaxEnergyErrorPercent: [0.01, 20],
  lineTubeShapeError: [0.000001, 0.05], lineTubeEnergyErrorPercent: [0.01, 20],
  simulationTimePrecision: [2, 12], simulationTimeSize: [6, 96], simulationTimeX: [0, 1], simulationTimeY: [0, 1],
  mollweideRadius: [0, 1], mollweideLongitude: [-180, 180], mollweideWidth: [.1, .9], mollweideX: [0, 1], mollweideY: [0, 1],
};

function getAvailableColormapNames() {
  return colourMapNames;
}

function applyDefaultDatasetView() {
  Object.assign(params, DEFAULT_VIEW_PARAMS);
  if (typeof spectrumState !== "undefined" && typeof createSpectrumState === "function") {
    Object.assign(spectrumState, createSpectrumState());
  }
  if (typeof radialState !== "undefined" && typeof createRadialState === "function") {
    Object.assign(radialState, createRadialState());
  }
  applyDefaultFields();
}

function collectViewState(syncCamera = true) {
  if (syncCamera) syncCameraParamsFromCamera(false);
  syncLinkedMeridianSide("meridian");
  syncLinkedMeridianSide("meridian2");
  const snapshot = {
    version: 2,
    scope: "view-only",
    cameraLengthUnit: "r_outer",
    scalarNamingVersion: Number(metadata?.scalar_naming_version) >= 2 ? 2 : 1,
    params: {},
  };
  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== "function" && !VIEW_STATE_EXCLUDED_PARAMS.has(key)) {
      snapshot.params[key] = value;
    }
  }
  if (typeof captureCameraPose === "function" && typeof camera !== "undefined" && typeof controls !== "undefined" && camera && controls) {
    const pose = captureCameraPose();
    if (typeof validCameraPose !== "function" || validCameraPose(pose)) {
      snapshot.cameraPose = pose;
    }
  }
  if (typeof spectrumState !== "undefined" && spectrumState) {
    const layout = typeof spectrumOverlay !== "undefined" && typeof spectrumOverlay?.getLayout === "function"
      ? spectrumOverlay.getLayout()
      : null;
    snapshot.spectrum = layout ? { ...spectrumState, ...layout } : { ...spectrumState };
  }
  if (typeof radialState !== "undefined" && radialState) {
    const layout = typeof radialOverlay !== "undefined" && typeof radialOverlay?.getLayout === "function"
      ? radialOverlay.getLayout()
      : null;
    snapshot.radial = layout ? { ...radialState, ...layout } : { ...radialState };
  }
  return snapshot;
}

function encodeViewState(snapshot) {
  const json = JSON.stringify(snapshot);
  const base64 = btoa(unescape(encodeURIComponent(json)));
  return `${VIEW_STATE_PREFIX}${base64}`;
}

function decodeViewState(code) {
  const raw = String(code || "").trim();
  const prefix = [VIEW_STATE_PREFIX, LEGACY_VIEW_STATE_PREFIX].find((item) => raw.startsWith(item));
  const payload = prefix ? raw.slice(prefix.length) : raw;
  const json = decodeURIComponent(escape(atob(payload)));
  return JSON.parse(json);
}

function validFieldForState(key, value) {
  if (key === "mollweideField") return Object.values(getMollweideFieldOptions()).includes(value);
  if (/^phiAvg[1-4]Field$/.test(key)) return getVolumeFieldNames().includes(value);
  if (key === "cmbField") return Object.values(getCmbFieldOptions()).includes(value);
  if (key === "earthField") return getEarthFieldNames().includes(value);
  if (["icbField", "radialField", "equatorField", "equator2Field", "isoField"].includes(key)
    || /^meridian(?:2)?(?:Left)?Field$/.test(key)) {
    return Object.values(getVolumeFieldOptions()).includes(value);
  }
  return true;
}

function applySnapshotParam(key, value) {
  if (!Object.prototype.hasOwnProperty.call(VIEW_STATE_PARAM_TYPES, key) || VIEW_STATE_EXCLUDED_PARAMS.has(key)) return false;
  if (typeof value !== VIEW_STATE_PARAM_TYPES[key]) return false;
  if (key.endsWith("Field")) value = canonicalScalarFieldName(value);
  if (typeof value === "number" && !Number.isFinite(value)) return false;
  if (key.endsWith("Opacity") && (value < 0 || value > 1)) return false;
  const limits = VIEW_STATE_NUMBER_LIMITS[key];
  if (limits && (value < limits[0] || value > limits[1])) return false;
  if (typeof params[key] === "function") return false;
  if (key.endsWith("Colormap") && !getAvailableColormapNames().includes(value)) return false;
  if (VIEW_STATE_SCALE_KEYS.has(key) && !["symmetric", "minmax", "manual"].includes(value)) return false;
  if (!validFieldForState(key, value)) return false;
  if (["linePositiveColor", "lineNegativeColor"].includes(key) && !/^#[0-9a-f]{6}$/i.test(value)) return false;
  if (["cmbSurfaceCut", "earthSurfaceCut"].includes(key) && !["follow", "none", "independent"].includes(value)) return false;
  if (key === "cmbMeridianMode" && !["rear-half", "between-meridians-behind"].includes(value)) return false;
  if (key === "cmbMeridianSide" && !["positive", "negative"].includes(value)) return false;
  if (["cmbCutHemisphere", "earthCutHemisphere"].includes(key) && !["north", "south", "both"].includes(value)) return false;
  if (["cmbUnderside", "earthUnderside"].includes(key) && !["original", "hidden", "custom"].includes(value)) return false;
  if (["cmbUndersideColor", "earthUndersideColor", "sliceGapFillerColor"].includes(key) && !/^#[0-9a-f]{6}$/i.test(value)) return false;
  if (["lineShellStride", "lineExteriorStride"].includes(key) && !Number.isInteger(value)) return false;
  if (key === "lineColourMode" && !["strength", "polarity", "radial-polarity"].includes(value)) return false;
  if (key === "lineRenderMode" && !["lines", "b2-tubes"].includes(value)) return false;
  if (key === "lineTubeSides" && !Number.isInteger(value)) return false;
  if (key === "fieldLineDisplay" && !getAvailableFieldLineModes().includes(value)) return false;
  if (key === "earthDisplayMode" && !["texture", "magnetic"].includes(value)) return false;
  if (key === "earthTextureBody" && !Object.prototype.hasOwnProperty.call(SURFACE_TEXTURES, value)) return false;
  if (key === "isoTransparencyMode" && !["stable", "smooth"].includes(value)) return false;
  if (key === "magneticVolumeDomain" && !["all", "fluid", "inner-core"].includes(value)) return false;
  if (/^phiAvg[1-4]Mode$/.test(key) && !["mean", "fluctuation"].includes(value)) return false;
  if (key === "phiAvgCount" && (!Number.isInteger(value) || value < 0 || value > 4)) return false;
  if (key === "simulationTimePosition" && !TIME_BOX_POSITIONS.includes(value)) return false;
  if (key === "mollweidePosition" && !TIME_BOX_POSITIONS.includes(value)) return false;
  if (key === "simulationTimePrecision" && !Number.isInteger(value)) return false;
  if (["legendPosition", "titlePosition", "exportPanelPosition"].includes(key) && !PANEL_POSITIONS.has(value)) return false;
  params[key] = value;
  return true;
}

function applySnapshotPanelLayout(target, snap, resetMissing = false) {
  if (!target || !snap || typeof snap !== "object") return;
  if (resetMissing && typeof snap.panelCustomPos !== "boolean") {
    target.panelLayoutVersion = 2;
    target.panelCustomPos = false;
    target.panelX = 0;
    target.panelY = 0;
    target.panelWidth = 0;
    target.panelPlotHeight = 0;
    target.panelCollapsed = false;
  }
  if (typeof snap.panelLayoutVersion === "number" && Number.isInteger(snap.panelLayoutVersion) && snap.panelLayoutVersion >= 1) {
    target.panelLayoutVersion = snap.panelLayoutVersion >= 2 ? 2 : 1;
  } else if (snap.panelCustomPos === true) {
    target.panelLayoutVersion = 1;
  } else if (snap.panelCustomPos === false) {
    target.panelLayoutVersion = 2;
  } else if (typeof snap.panelY === "number" && Number.isFinite(snap.panelY)) {
    target.panelLayoutVersion = 1;
  }
  if (typeof snap.panelCustomPos === "boolean") target.panelCustomPos = snap.panelCustomPos;
  if (typeof snap.panelCollapsed === "boolean") target.panelCollapsed = snap.panelCollapsed;
  for (const key of ["panelX", "panelY"]) {
    const v = snap[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) target[key] = v;
  }
  for (const key of ["panelWidth", "panelPlotHeight"]) {
    const v = snap[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 4096) target[key] = Math.round(v);
  }
}

function applySnapshotSpectrum(specSnap, failedPhiSlots = new Set(), skippedFields = [], migrateLegacy = false, resetMissingLayout = false) {
  if (typeof spectrumState === "undefined" || !spectrumState
    || !specSnap || typeof specSnap !== "object" || Array.isArray(specSnap)) return;
  const available = typeof getSpectrumFieldOptions === "function" ? Object.values(getSpectrumFieldOptions()) : [];
  const willShow = typeof specSnap.show === "boolean" ? specSnap.show : Boolean(spectrumState.show);
  if (typeof specSnap.show === "boolean") spectrumState.show = specSnap.show;
  if (typeof specSnap.scope === "string" && ["surface", "volume"].includes(specSnap.scope)) {
    spectrumState.scope = specSnap.scope;
  }
  for (const key of ["radiusRo", "rMinRo", "rMaxRo"]) {
    const v = specSnap[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) spectrumState[key] = v;
  }
  if (typeof specSnap.plotMode === "string"
    && ["degree", "order", "both", "symmetry", "depth-degree", "depth-order"].includes(specSnap.plotMode)) {
    spectrumState.plotMode = specSnap.plotMode;
  }
  if (typeof specSnap.normalization === "string"
    && ["power", "rms", "fraction", "lowes"].includes(specSnap.normalization)) {
    spectrumState.normalization = specSnap.normalization;
  }
  if (typeof specSnap.scale === "string" && ["log-log", "semilog-y", "linear"].includes(specSnap.scale)) {
    spectrumState.scale = specSnap.scale;
  }
  if (typeof specSnap.excludeZero === "boolean") spectrumState.excludeZero = specSnap.excludeZero;
  if (typeof specSnap.maxDegree === "number" && Number.isInteger(specSnap.maxDegree)
    && specSnap.maxDegree >= 0 && specSnap.maxDegree <= 4096) {
    spectrumState.maxDegree = specSnap.maxDegree;
  }
  if (typeof applySnapshotPanelLayout === "function") {
    applySnapshotPanelLayout(spectrumState, specSnap, resetMissingLayout);
  }
  for (const key of ["field", "compareField"]) {
    if (!Object.prototype.hasOwnProperty.call(specSnap, key) || typeof specSnap[key] !== "string") continue;
    let val = specSnap[key];
    if (key === "compareField" && val === "") {
      spectrumState.compareField = "";
      continue;
    }
    if (migrateLegacy) val = migrateLegacyScalarFieldName(val);
    val = canonicalScalarFieldName(val);
    const phiMatch = /^PHI:([1-4])$/.exec(val);
    if (phiMatch && failedPhiSlots.has(Number(phiMatch[1]))) {
      if (willShow) skippedFields.push(val);
      continue;
    }
    if (available.includes(val)) spectrumState[key] = val;
    else if (willShow) skippedFields.push(val);
  }
}

const LINKED_RADIAL_KEYS = [
  "show", "showRays", "sphericalEstimator", "rMinRo", "rMaxRo",
  "orientation", "scale", "normalize",
  "autoX", "xMin", "xMax", "autoY", "yMin", "yMax",
  "p1Enabled", "p1Mode", "p1Theta", "p1Phi",
  "p2Enabled", "p2Mode", "p2Theta", "p2Phi",
  "p3Enabled", "p3Mode", "p3Theta", "p3Phi",
];

function applySnapshotRadial(radSnap, failedPhiSlots = new Set(), skippedFields = [], migrateLegacy = false, includeFields = true, resetMissingLayout = false) {
  if (typeof radialState === "undefined" || !radialState
    || !radSnap || typeof radSnap !== "object" || Array.isArray(radSnap)) return;
  const willShow = typeof radSnap.show === "boolean" ? radSnap.show : Boolean(radialState.show);
  for (const key of ["show", "showRays", "autoX", "autoY", "p1Enabled", "p2Enabled", "p3Enabled"]) {
    if (typeof radSnap[key] === "boolean") radialState[key] = radSnap[key];
  }
  if (includeFields && typeof radSnap.syncField === "boolean") radialState.syncField = radSnap.syncField;
  if (typeof radSnap.sphericalEstimator === "string" && ["auto", "sampled"].includes(radSnap.sphericalEstimator)) {
    radialState.sphericalEstimator = radSnap.sphericalEstimator;
  }
  for (const key of ["rMinRo", "rMaxRo"]) {
    const v = radSnap[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) radialState[key] = v;
  }
  if (typeof radSnap.orientation === "string" && ["r-x", "r-y"].includes(radSnap.orientation)) {
    radialState.orientation = radSnap.orientation;
  }
  if (typeof radSnap.scale === "string" && ["linear", "log-abs"].includes(radSnap.scale)) {
    radialState.scale = radSnap.scale;
  }
  if (typeof radSnap.normalize === "string" && ["none", "max-abs"].includes(radSnap.normalize)) {
    radialState.normalize = radSnap.normalize;
  }
  for (const key of ["xMin", "xMax", "yMin", "yMax"]) {
    const v = radSnap[key];
    if (typeof v === "number" && Number.isFinite(v)) radialState[key] = v;
  }
  for (const num of [1, 2, 3]) {
    const modeKey = `p${num}Mode`;
    const thetaKey = `p${num}Theta`;
    const phiKey = `p${num}Phi`;
    if (typeof radSnap[modeKey] === "string"
      && ["point", "phi-mean", "spherical-mean", "spherical-rms"].includes(radSnap[modeKey])) {
      radialState[modeKey] = radSnap[modeKey];
    }
    const th = radSnap[thetaKey];
    if (typeof th === "number" && Number.isFinite(th) && th >= 0 && th <= 180) {
      radialState[thetaKey] = th;
    }
    const ph = radSnap[phiKey];
    if (typeof ph === "number" && Number.isFinite(ph) && ph >= 0 && ph <= 360) {
      radialState[phiKey] = ph === 360 ? 0 : ph;
    }
  }
  if (typeof applySnapshotPanelLayout === "function") {
    applySnapshotPanelLayout(radialState, radSnap, resetMissingLayout);
  }
  if (!includeFields) return;
  const available = typeof getRadialFieldOptions === "function" ? Object.values(getRadialFieldOptions()) : [];
  for (const num of [1, 2, 3]) {
    const fKey = `p${num}Field`;
    if (!Object.prototype.hasOwnProperty.call(radSnap, fKey) || typeof radSnap[fKey] !== "string") continue;
    let val = radSnap[fKey];
    if (migrateLegacy) val = migrateLegacyScalarFieldName(val);
    val = canonicalScalarFieldName(val);
    const active = willShow && Boolean(radialState[`p${num}Enabled`]);
    const phiMatch = /^PHI:([1-4])$/.exec(val);
    if (phiMatch && failedPhiSlots.has(Number(phiMatch[1]))) {
      if (active) skippedFields.push(val);
      continue;
    }
    if (available.includes(val)) radialState[fKey] = val;
    else if (active) skippedFields.push(val);
  }
  if (radialState.syncField && available.includes(radialState.p1Field)) {
    radialState.p2Field = radialState.p1Field;
    radialState.p3Field = radialState.p1Field;
  }
}

function captureLinkedRadialState() {
  if (typeof radialState === "undefined" || !radialState) return null;
  return Object.fromEntries(LINKED_RADIAL_KEYS.map(key => [key, radialState[key]]));
}

function applyLinkedRadialState(patch) {
  if (typeof radialState === "undefined" || !radialState || !patch || typeof patch !== "object") return;
  applySnapshotRadial(patch, new Set(), [], false, false);
  if (typeof syncRadialGuiControllers === "function") syncRadialGuiControllers();
  if (typeof radialOverlay !== "undefined" && radialOverlay) {
    radialOverlay.setVisible(Boolean(radialState.show));
  }
  if (radialState.show) {
    if (typeof rebuildRadialProfiles === "function") void rebuildRadialProfiles({ silentLoading: true });
  } else {
    if (typeof endRadialTipDrag === "function") endRadialTipDrag(false);
    if (typeof disposeRadialGuideRays === "function") disposeRadialGuideRays();
  }
}

function applyViewStateParams(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)
    || (snapshot.params !== undefined && (!snapshot.params || typeof snapshot.params !== "object" || Array.isArray(snapshot.params)))) {
    throw new Error("View state must contain a parameter object.");
  }
  let snap = snapshot?.params ? snapshot : { params: snapshot || {} };
  // Older full view codes stored camera lengths in the dataset's native units.
  // New codes and plain partial parameter updates use the displayed r / r_o.
  if (snapshot.params && snap.cameraLengthUnit !== "r_outer") {
    const migrated = { ...snap.params };
    for (const key of ["cameraDistance", "cameraTargetX", "cameraTargetY", "cameraTargetZ"]) {
      if (typeof migrated[key] === "number") migrated[key] /= datasetLengthScale();
    }
    snap = { ...snap, cameraLengthUnit: "r_outer", params: migrated };
  }
  const migrateLegacy = Number(snap.scalarNamingVersion || 1) < 2 && Number(metadata?.scalar_naming_version) >= 2;
  if (migrateLegacy) {
    const migrated = { ...snap.params };
    for (const [key, value] of Object.entries(migrated)) {
      if (key.endsWith("Field") && typeof value === "string") {
        migrated[key] = migrateLegacyScalarFieldName(value);
      }
    }
    snap = { ...snap, scalarNamingVersion: 2, params: migrated };
  }
  // Full view codes created before body selection always used the Earth image.
  // Partial parameter objects still change only the supplied options.
  if (snapshot.params && snapshot.version && !Object.prototype.hasOwnProperty.call(snap.params, "earthTextureBody")) {
    params.earthTextureBody = "earth";
  }
  // Older full view codes recover shared strides and all eight surface sectors.
  // Surface masks in current view codes are restored independently of slices.
  if (snapshot.params && snapshot.version) {
    for (const key of Object.keys(DEFAULT_VIEW_PARAMS)) {
      if (/^(lineSeparateStrides|lineShellStride|lineExteriorStride|cmbFollowMeridians|cmbMeridianMode|cmbMeridianSide|(?:cmb|earth)(?:SurfaceCut|Sector[NS][1-4]|CutLongitude|CutWidth|CutHemisphere|Underside.*)|sliceGapFiller(?:Color|Lighting))$/.test(key)
          && !Object.prototype.hasOwnProperty.call(snap.params, key)) params[key] = DEFAULT_VIEW_PARAMS[key];
    }
  }
  // Calculator definitions must be restored before validating derived selections,
  // regardless of the JSON property order in a saved or partial view.
  if (snapshot.params && snapshot.version && !("phiAvgCount" in snap.params)) params.phiAvgCount = 0;
  const failedPhiSlots = new Set();
  if (Object.prototype.hasOwnProperty.call(snap.params, "phiAvgCount")) {
    applySnapshotParam("phiAvgCount", snap.params.phiAvgCount);
  }
  for (let i = 1; i <= 4; i++) {
    const fKey = `phiAvg${i}Field`;
    if (Object.prototype.hasOwnProperty.call(snap.params, fKey)) {
      if (!applySnapshotParam(fKey, snap.params[fKey])) failedPhiSlots.add(i);
    }
  }
  for (let i = 1; i <= 4; i++) {
    const mKey = `phiAvg${i}Mode`;
    if (Object.prototype.hasOwnProperty.call(snap.params, mKey)) {
      if (failedPhiSlots.has(i) || !applySnapshotParam(mKey, snap.params[mKey])) failedPhiSlots.add(i);
    }
  }

  const skippedFields = [];
  const appliedKeys = new Set();
  for (const [key, value] of Object.entries(snap.params || {})) {
    if (key.startsWith("phiAvg")) {
      const phiField = /^phiAvg([1-4])Field$/.exec(key);
      if (phiField && failedPhiSlots.has(Number(phiField[1]))) skippedFields.push(String(value));
      continue;
    }
    const depPhi = key.endsWith("Field") ? /^PHI:([1-4])$/.exec(String(value || "")) : null;
    if (depPhi && failedPhiSlots.has(Number(depPhi[1]))) {
      skippedFields.push(String(value));
      continue;
    }
    const applied = applySnapshotParam(key, value);
    if (applied) appliedKeys.add(key);
    else if (key.endsWith("Field")) skippedFields.push(String(value));
  }

  // View codes created before split meridians used one field/scale per plane.
  // Mirror validated settings to the left (-s) half when the left keys are absent.
  for (const prefix of ["meridian", "meridian2"]) {
    const leftPrefix = `${prefix}Left`;
    const independentKey = `${prefix}IndependentSides`;
    const hasMeridianSetting = Object.keys(snap.params).some((key) =>
      key.startsWith(prefix) && (prefix === "meridian2" || !key.startsWith("meridian2"))
    );
    if (hasMeridianSetting && !Object.prototype.hasOwnProperty.call(snap.params, independentKey)) {
      params[independentKey] = ["Field", "Scale", "Min", "Max", "Colormap", "Opacity"].some((suffix) => {
        const rightKey = `${prefix}${suffix}`;
        const leftKey = `${leftPrefix}${suffix}`;
        if (!Object.prototype.hasOwnProperty.call(snap.params, leftKey)) return false;
        const rightValue = Object.prototype.hasOwnProperty.call(snap.params, rightKey)
          ? snap.params[rightKey] : params[rightKey];
        return snap.params[leftKey] !== rightValue;
      });
    }
    for (const suffix of ["Field", "Scale", "Min", "Max", "Colormap", "Opacity"]) {
      const oldKey = `${prefix}${suffix}`;
      const newKey = `${leftPrefix}${suffix}`;
      if (appliedKeys.has(oldKey)
        && !Object.prototype.hasOwnProperty.call(snap.params, newKey)) {
        applySnapshotParam(newKey, snap.params[oldKey]);
      }
    }
  }
  const isFullSnapshot = Boolean(snapshot.params && snapshot.version);
  if (snap.spectrum !== undefined) {
    applySnapshotSpectrum(snap.spectrum, failedPhiSlots, skippedFields, migrateLegacy, isFullSnapshot);
  } else if (isFullSnapshot && typeof spectrumState !== "undefined" && typeof createSpectrumState === "function") {
    Object.assign(spectrumState, createSpectrumState());
  }
  if (snap.radial !== undefined) {
    applySnapshotRadial(snap.radial, failedPhiSlots, skippedFields, migrateLegacy, true, isFullSnapshot);
  } else if (isFullSnapshot && typeof radialState !== "undefined" && typeof createRadialState === "function") {
    Object.assign(radialState, createRadialState());
  }
  refreshPhiAverageSelections();
  syncLinkedMeridianSide("meridian");
  syncLinkedMeridianSide("meridian2");
  return skippedFields;
}

function refreshViewPresentation(cameraPose = null) {
  updateDisplayScale();
  updateLighting();
  updateBackgroundColor();
  if (cameraPose && typeof restoreCameraPose === "function"
    && (typeof validCameraPose !== "function" || validCameraPose(cameraPose))) {
    restoreCameraPose(cameraPose);
  } else {
    applyCameraViewFromParams();
  }
  applyTitleLayout();
  applyLegendLayout();
  applyExportPanelLayout();
  if (typeof spectrumOverlay !== "undefined" && typeof spectrumState !== "undefined") {
    spectrumOverlay?.setLayout?.(spectrumState);
  }
  if (typeof radialOverlay !== "undefined" && typeof radialState !== "undefined") {
    radialOverlay?.setLayout?.(radialState);
  }
  buildGui();
}

async function applyViewState(snapshot) {
  const skippedFields = applyViewStateParams(snapshot);
  pauseSequence(false);
  cancelPendingViewerTasks();
  const context = captureRenderContext();
  refreshViewPresentation(snapshot?.cameraPose);
  await rebuildAllMeshes();
  if (!renderContextIsCurrent(context)) return;
  await loadFieldLines();
  if (!renderContextIsCurrent(context)) return;
  await updateEarthSurface();
  if (!renderContextIsCurrent(context)) return;
  updateFieldLineVisuals();
  updateOpacities();
  updateVisibility();
  applyTitleLayout();
  applyLegendLayout();
  applyExportPanelLayout();
  setStatus(
    skippedFields.length > 0
      ? `View state loaded; unavailable fields skipped: ${[...new Set(skippedFields)].join(", ")}.`
      : "View state loaded without changing the current dataset."
  );
}

// Derive command names, choices and bounds from the same controls as the GUI.
function getCommandSettings() {
  const controllers = [...(guiRoot?.controllersRecursive() || []), ...(povGuiRoot?.controllersRecursive() || [])];
  const human = key => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");
  const fieldNames = key => {
    if (!metadata) return [];
    if (key === "cmbField") return Object.values(getCmbFieldOptions());
    if (key === "earthField") return getEarthFieldNames();
    if (key === "mollweideField") return Object.values(getMollweideFieldOptions());
    if (/^phiAvg[1-4]Field$/.test(key)) return getVolumeFieldNames();
    return Object.values(getVolumeFieldOptions());
  };
  return Object.entries(params).filter(([key, value]) =>
    typeof value !== "function" && !VIEW_STATE_EXCLUDED_PARAMS.has(key)).map(([key, value]) => {
    const control = controllers.find(c => c.object === params && c.property === key);
    const path = [];
    for (let folder = control?.parent; folder?.parent; folder = folder.parent) path.unshift(folder._title);
    const label = control ? [...path, control._name].join(" / ") : human(key);
    let options = control?._values?.map((value, i) => ({ value, label: String(control._names[i]) }));
    if (key.endsWith("Field")) options = fieldNames(key).map(value => ({ value, label: getDisplayFieldLabel(value) }));
    if (key.endsWith("Colormap")) options = getAvailableColormapNames().map(value => ({value, label:value}));
    const bounds = VIEW_STATE_NUMBER_LIMITS[key] || [];
    const min = Math.max(bounds[0] ?? -Infinity, control?._min ?? -Infinity);
    const max = Math.min(bounds[1] ?? Infinity, control?._max ?? Infinity);
    const aliases = [human(key), ...(control ? [control._name] : [])];
    const friendly = { cameraAzimuthDeg: "camera azimuth", cameraElevationDeg: "camera elevation",
      cameraDistance: "camera distance", cameraFovDeg: "camera field of view",
      isoPositiveColor: "positive isosurface colour", isoNegativeColor: "negative isosurface colour",
      phiAvgCount: "phi average count", earthTextureBody: "planet image", showEarthSurface: "show planet image" };
    if (friendly[key]) aliases.push(friendly[key]);
    return { key, label, aliases, type: typeof value, value, options, available: Boolean(control),
      min: Number.isFinite(min) ? min : undefined, max: Number.isFinite(max) ? max : undefined,
      integer: ["phiAvgCount", "simulationTimePrecision", "lineTubeSides"].includes(key) || control?._step === 1,
      color: /(?:Color|ColourLow|ColourHigh)$/.test(key),
    };
  }).filter(setting => setting.available);
}

// Commands share the view-code rebuild path, including linked halves and legends.
function bindViewerCommands() {
  let identityKey = null, identityValue = null;
  const identity = () => {
    const key = [metadata, secondaryDataset, dataBasePath, params.secondaryDatasetLabel];
    if (!identityKey || key.some((value, i) => value !== identityKey[i])) {
      identityKey = key; identityValue = {};
    }
    return identityValue;
  };
  const history = createCommandHistory({
    identity, capture: collectViewState, initial: () => initialDatasetView?.snapshot, apply: async snapshot => {
      datasetPlacement(metadata, secondaryDataset?.metadata, snapshot.params);
      if (["primaryNativeRadius", "primaryPhysicalRadius", "secondaryNativeRadius", "secondaryPhysicalRadius"]
        .some(key => snapshot.params[key] !== params[key])) disposeHeavyPlaybackCaches();
      await applyViewState(snapshot);
      refreshDatasetRadiusSummary();
    },
    ready: () => {
      if (!metadata) throw new Error("Load a dataset before changing the view.");
      if (datasetLoadInProgress || sequenceFrameLoading || videoState.active || sequencePngExportActive) {
        throw new Error("Wait for loading or export to finish before applying a command.");
      }
    },
  });
  createCommandBox({ getSettings: getCommandSettings, execute: async text => {
    const entries = names => names.map(value => {
      const phiMatch = /^PHI:([1-4])$/.exec(value);
      const sourceName = phiMatch ? params[`phiAvg${Number(phiMatch[1])}Field`] : value;
      return {
        value,
        name: phiMatch ? value : (isSecondaryFieldName(value) ? rawSecondaryFieldName(value) : value),
        dataset: isSecondaryFieldName(sourceName) ? 2 : 1,
      };
    });
    syncCameraParamsFromCamera(false);
    const volumes = metadata ? entries(Object.values(getVolumeFieldOptions())) : [];
    const command = parseViewerCommand(text, { params, cameraAzimuth: params.cameraAzimuthDeg,
      settings: getCommandSettings(), colormaps: getAvailableColormapNames(),
      fields: { meridian: volumes, meridian2: volumes,
        equator: volumes, equator2: volumes, radial: volumes, icb: volumes, iso: volumes,
        cmb: metadata ? entries(Object.values(getCmbFieldOptions())) : [],
        mollweide: metadata ? entries(Object.values(getMollweideFieldOptions())) : [],
        earth: metadata ? entries(getEarthFieldNames()) : [],
      },
    });
    if (command.action === "help") return { help: true };
    if (command.patch?.showICB && !resolveFieldSource(command.patch.icbField || params.icbField).meta.has_inner_core) {
      throw new Error("This field's dataset has no inner-core boundary to display.");
    }
    if (command.patch?.showFieldLines && !getAvailableFieldLineModes().length) {
      throw new Error("This dataset has no magnetic field lines.");
    }
    const previousControlsEnabled = controls.enabled;
    controls.enabled = false;
    document.body.classList.add("command-applying");
    try {
      await (viewWorkspace ? viewWorkspace.runCommand(command) : history.run(command));
      if (command.patch?.showIsosurfaces && command.patch.isoField) {
        for (const [enabled, mesh, value] of [
          [command.patch.showIsoPositive, isoPositiveMesh, command.patch.isoPositiveValue],
          [command.patch.showIsoNegative, isoNegativeMesh, command.patch.isoNegativeValue],
        ]) {
          if (enabled && !mesh?.geometry?.getAttribute("position")?.count) {
            command.descriptions.push(`No surface was found at ${value} in the sampled field/domain. Try another value or check isosurface clipping.`);
          }
        }
      }
      const message = command.action === "undo" ? "Previous view restored."
        : command.action === "redo" ? "Next view restored."
        : command.action === "reset" ? `Initial ${initialDatasetView.source} restored; current dataset and sequence frame retained.`
        : command.descriptions.join("\n");
      setStatus(command.action === "apply" ? "View command applied." : message);
      return { message };
    } finally {
      document.body.classList.remove("command-applying");
      if (!datasetLoadInProgress && !videoState.active && !sequencePngExportActive) controls.enabled = previousControlsEnabled;
    }
  } });
}

async function copyViewStateCode() {
  const code = encodeViewState(collectViewState());
  try {
    await navigator.clipboard.writeText(code);
    setStatus("View state code copied to clipboard.");
  } catch (err) {
    window.prompt("Copy this view state code:", code);
  }
}

function showViewStateCode() {
  const code = encodeViewState(collectViewState());
  window.prompt("Copy this view state code:", code);
}

async function loadViewStateCode() {
  const code = window.prompt("Paste a saved view state code:");
  if (!code) return;
  try {
    const snapshot = decodeViewState(code);
    await applyViewState(snapshot);
  } catch (err) {
    console.error(err);
    setStatus(`Could not load view state: ${err.message}`, { level: "error" });
    window.alert(`Could not load view state code.\n${err.message}`);
  }
}

async function loadDatasetViewState(rootPath, basePath = rootPath, signal = datasetRequestSignal) {
  const warnings = [];
  // A sequence-wide view takes precedence over its initial frame's view.
  for (const folder of [...new Set([rootPath, basePath])]) {
    const url = dataUrlForBase(folder, DATASET_VIEW_FILENAME);
    try {
      if (signal?.aborted) throw signal.reason || new DOMException("Dataset load cancelled", "AbortError");
      const response = await fetchDatasetResource(url, {
        signal, timeoutMs: DATASET_VIEW_TIMEOUT_MS, cache: "no-store",
      });
      if (!response.ok) {
        releaseDatasetResponse(response);
        if (response.status === 404 || response.status === 410) continue;
        throw new Error(`HTTP ${response.status}`);
      }
      const code = (await readDatasetResponse(response, "text")).trim();
      if (signal?.aborted) throw signal.reason || new DOMException("Dataset load cancelled", "AbortError");
      // Static SPA hosts may return index.html for a missing optional file.
      if (/^(?:<!doctype\s+html|<html\b)/i.test(code)) continue;
      if (!code.startsWith(VIEW_STATE_PREFIX) || code.length > MAX_DATASET_VIEW_CODE_LENGTH) {
        throw new Error("expected a DTV2: view code");
      }
      const snapshot = decodeViewState(code);
      if (snapshot?.version !== 2 || snapshot?.scope !== "view-only"
        || !snapshot.params || typeof snapshot.params !== "object" || Array.isArray(snapshot.params)) {
        throw new Error("expected a version 2 view-only parameter object");
      }
      return { snapshot, source: url, warnings };
    } catch (error) {
      if (signal?.aborted) throw error;
      warnings.push(`${DATASET_VIEW_FILENAME} at ${folder} ignored: ${error?.message || error}`);
    }
  }
  return { snapshot: null, source: null, warnings };
}

function viewStateBlob() {
  return new Blob([encodeViewState(collectViewState()) + "\n"], { type: "text/plain;charset=utf-8" });
}

async function writeDatasetViewFile(source, relativePath, blob) {
  if (source?.type !== "handle" || typeof source.handle?.requestPermission !== "function") return false;
  // Request permission directly from the Save button's user gesture, before
  // traversing subdirectories. Reading a dataset never requests write access.
  const permission = await source.handle.requestPermission({ mode: "readwrite" });
  if (permission !== "granted") return false;
  let directory = source.handle;
  for (const part of String(relativePath || "").split("/").filter(Boolean)) {
    if (part === "." || part === "..") throw new Error("Invalid dataset subdirectory.");
    directory = await directory.getDirectoryHandle(part);
  }
  const handle = await directory.getFileHandle(DATASET_VIEW_FILENAME, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    try { await writable.abort(); } catch { /* The stream may already be closed. */ }
    throw error;
  }
  return true;
}

async function downloadViewStateCode() {
  return await saveBlob(viewStateBlob(), DATASET_VIEW_FILENAME, "view-state");
}

async function saveViewStateCode() {
  if (datasetLoadInProgress || sequenceFrameLoading) {
    setStatus("Wait for dataset/frame loading to finish before saving its view.");
    return;
  }
  if (datasetViewSaveInProgress) return;
  datasetViewSaveInProgress = true;
  // Capture both the code and its destination before any permission prompt.
  const root = datasetRootPath;
  const folder = parseFolderSourcePath(root);
  const source = activeDatasetFolderSource;
  try {
    const blob = viewStateBlob();
    if (folder && await writeDatasetViewFile(source, folder.relativePath, blob)) {
      setStatus(`Saved ${DATASET_VIEW_FILENAME} in ${source.handle.name || root}. It will be applied when this dataset opens.`);
      return;
    }
    const result = await saveBlob(blob, DATASET_VIEW_FILENAME, "view-state");
    if (result !== "cancelled") {
      setStatus(`${DATASET_VIEW_FILENAME} ${result === "saved" ? "saved" : "download requested"}. Place it beside metadata.json (or sequence.json for a sequence), then reopen the dataset. Reselect read-only folders to include the new file.`);
    }
  } catch (error) {
    if (error?.name === "AbortError") {
      setStatus(`Save cancelled for ${DATASET_VIEW_FILENAME}.`);
    } else {
      console.error("Could not save dataset view", error);
      setStatus(`Could not save ${DATASET_VIEW_FILENAME}: ${error?.message || error}. Use Download view.DTV2 to save a copy.`, { level: "error" });
    }
  } finally {
    datasetViewSaveInProgress = false;
  }
}

const DATASET_FIELD_PARAM_KEYS = [
  "phiAvg1Field", "phiAvg2Field", "phiAvg3Field", "phiAvg4Field",
  "mollweideField",
  "cmbField",
  "earthField",
  "icbField",
  "radialField",
  "equatorField",
  "equator2Field",
  "meridianField",
  "meridianLeftField",
  "meridian2Field",
  "meridian2LeftField",
  "isoField",
];

function setDatasetLoadingState(loading) {
  datasetLoadInProgress = Boolean(loading);
  for (const element of [
    openLocalDatasetButtonEl,
    openDemoDatasetButtonEl,
    openUrlDatasetButtonEl,
    datasetUrlInputEl,
  ]) {
    if (element) element.disabled = datasetLoadInProgress;
  }
  document.body.classList.toggle("viewer-busy", datasetLoadInProgress);
  if (controls && !videoState.active && !sequencePngExportActive) {
    controls.enabled = !datasetLoadInProgress;
  }
}

function validateDatasetMetadata(meta, label) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    throw new Error(`${label} is not a JSON object.`);
  }
  for (const key of ["nr", "ntheta", "nphi"]) {
    const value = Number(meta[key]);
    if (!Number.isSafeInteger(value) || value < 2) {
      throw new Error(`${label} has an invalid ${key} value: ${meta[key]}.`);
    }
  }
  if (!Number.isFinite(meta.r_inner) || !Number.isFinite(meta.r_outer)
    || meta.r_inner < 0 || meta.r_outer <= meta.r_inner) {
    throw new Error(`${label} must define finite radii with 0 <= r_inner < r_outer.`);
  }
  const fields = Object.entries(meta.fields || {}).filter(
    ([name, filename]) => Boolean(name) && typeof filename === "string" && filename.trim()
  );
  if (meta.surface_only === true && fields.length > 0) {
    throw new Error(`${label} mixes surface-only geometry with volume fields.`);
  }
  if (fields.length === 0) {
    const surfaces = Object.entries(meta.surface_fields || {}).filter(
      ([name, info]) => Boolean(name) && info?.surface === "cmb"
        && typeof info.file === "string" && info.file.trim()
    );
    if (meta.surface_only !== true || surfaces.length === 0) {
      throw new Error(`${label} contains no usable volume fields.`);
    }
    return surfaces.map(([name, info]) => [name, info.file]);
  }
  return fields;
}

function uniformDatasetCoordinates(meta) {
  const linear = (a, b, n, periodic = false) => Array.from({ length: n }, (_, i) => a + (b - a) * i / (periodic ? n : n - 1));
  return {
    r: linear(Number(meta.r_inner), Number(meta.r_outer), Number(meta.nr)),
    theta: linear(Number(meta.theta_min ?? 0), Number(meta.theta_max ?? Math.PI), Number(meta.ntheta)),
    phi: linear(Number(meta.phi_min ?? 0), Number(meta.phi_min ?? 0) + 2 * Math.PI, Number(meta.nphi), true),
  };
}

function validateDatasetCoordinates(candidateCoords, meta, label) {
  const expected = { r: Number(meta.nr), theta: Number(meta.ntheta), phi: Number(meta.nphi) };
  for (const [axis, length] of Object.entries(expected)) {
    const values = candidateCoords?.[axis];
    if (!Array.isArray(values) || values.length !== length) {
      throw new Error(
        `${label} must contain ${length} ${axis} coordinates (received ${values?.length ?? "none"}).`
      );
    }
    if (values.some((value, i) => typeof value !== "number" || !Number.isFinite(value)
      || (i > 0 && value <= values[i - 1]))) {
      throw new Error(`${label}: ${axis} coordinates must be finite and strictly increasing.`);
    }
  }
  const { r, theta, phi } = candidateCoords;
  const last = (values) => values[values.length - 1];
  if (r[0] < 0 || theta[0] < -1e-6 || last(theta) > Math.PI + 1e-6
    || last(phi) - phi[0] >= 2 * Math.PI - 1e-10) {
    throw new Error(`${label}: coordinates are outside the spherical domain or duplicate the longitude seam.`);
  }
  const tolerance = 1e-6 * Math.max(1, Math.abs(meta.r_outer));
  if (Math.abs(r[0] - meta.r_inner) > tolerance || Math.abs(last(r) - meta.r_outer) > tolerance) {
    throw new Error(`${label}: radial endpoints do not match metadata.r_inner/r_outer.`);
  }
}

function captureDatasetState() {
  const pose = typeof captureCameraPose === "function" && typeof camera !== "undefined" && typeof controls !== "undefined" && camera && controls
    ? captureCameraPose()
    : null;
  return {
    datasetRootPath,
    dataBasePath,
    metadata,
    coords,
    sequenceIndex,
    secondaryDataset,
    activeDatasetFolderSource,
    viewParams: { ...params },
    cameraPose: pose && (typeof validCameraPose !== "function" || validCameraPose(pose)) ? pose : null,
    spectrumState: typeof spectrumState !== "undefined" && spectrumState ? { ...spectrumState } : null,
    radialState: typeof radialState !== "undefined" && radialState ? { ...radialState } : null,
    sequenceFrame: params.sequenceFrame,
    fields: Object.fromEntries(DATASET_FIELD_PARAM_KEYS.map((key) => [key, params[key]])),
  };
}

function restoreDatasetState(state) {
  if (state.viewParams) Object.assign(params, state.viewParams);
  if (state.spectrumState && typeof spectrumState !== "undefined" && spectrumState) Object.assign(spectrumState, state.spectrumState);
  if (state.radialState && typeof radialState !== "undefined" && radialState) Object.assign(radialState, state.radialState);
  // Loading deliberately paused the old sequence; its timer was cancelled.
  params.sequencePlaying = false;
  datasetRootPath = state.datasetRootPath;
  dataBasePath = state.dataBasePath;
  metadata = state.metadata;
  coords = state.coords;
  sequenceIndex = state.sequenceIndex;
  secondaryDataset = state.secondaryDataset;
  activeDatasetFolderSource = state.activeDatasetFolderSource || null;
  params.datasetPath = state.datasetRootPath;
  params.sequenceFrame = state.sequenceFrame;
  for (const [key, value] of Object.entries(state.fields)) params[key] = value;
}


async function loadDatasetFromParams() {
  if (datasetLoadInProgress) {
    lastDatasetLoadError = "A dataset is already loading. Please wait for it to finish or time out.";
    setStatus(lastDatasetLoadError);
    return false;
  }
  lastDatasetLoadError = "";

  const previousNoticeVersion = viewerStatus.version;
  const requestedRoot = normaliseDatasetRoot(params.datasetPath);
  const requestedFolder = parseFolderSourcePath(requestedRoot);
  const requestedFolderSource = requestedFolder ? datasetFolderSources.get(requestedFolder.role) : null;
  syncCameraParamsFromCamera(false);
  const previous = captureDatasetState();
  const controller = new AbortController();
  let committed = false;
  const loadProgress = workProgress.begin("Opening dataset", () => {
    controller.abort(new DOMException("Dataset loading cancelled", "AbortError"));
    geometryClient.cancelAll();
  });
  const loadStartedAt = performance.now();
  setDatasetLoadingState(true);
  datasetRequestSignal = controller.signal;
  const progressTimer = window.setInterval(() => {
    const elapsed = Math.round((performance.now() - loadStartedAt) / 1000);
    const current = String(statusEl?.textContent || "Loading dataset").replace(/ \[\d+ s\]$/, "");
    setStatus(`${current} [${elapsed} s]`);
  }, 5000);

  try {
    cancelPendingViewerTasks();
    pauseSequence(false);
    setStatus(`Checking dataset ${requestedRoot}...`);
    refreshRepositoryLookup(requestedRoot);

    controller.signal.throwIfAborted();
    const candidateSequence = await fetchSequenceIndexForRoot(requestedRoot, true);
    const candidateBasePath = candidateSequence?.frames?.length > 0
      ? sequenceFrameBasePathForRoot(requestedRoot, candidateSequence.frames[0])
      : requestedRoot;
    const candidateMetadata = await loadMetadataForBase(candidateBasePath);
    const candidateFields = validateDatasetMetadata(
      candidateMetadata,
      `metadata.json at ${candidateBasePath}`
    );
    const candidateCoords = await loadCoordinatesForBase(candidateBasePath, candidateMetadata);
    validateDatasetCoordinates(candidateCoords, candidateMetadata, "coordinates.json");

    // Read one complete field before replacing the working scene. This catches
    // truncated downloads and incorrect dimensions while the old view is intact.
    const [, firstFieldFile] = candidateFields[0];
    await loadFloat32ForBase(
      candidateBasePath,
      firstFieldFile,
      (candidateMetadata.surface_only ? 1 : Number(candidateMetadata.nr)) * Number(candidateMetadata.ntheta) * Number(candidateMetadata.nphi)
    );
    const datasetView = await loadDatasetViewState(requestedRoot, candidateBasePath, controller.signal);

    controller.signal.throwIfAborted();
    loadProgress.update({ label: "Building dataset surfaces" });
    datasetRootPath = requestedRoot;
    dataBasePath = candidateBasePath;
    sequenceIndex = candidateSequence;
    metadata = candidateMetadata;
    coords = candidateCoords;
    secondaryDataset = null;
    activeDatasetFolderSource = requestedFolderSource || null;
    params.datasetPath = requestedRoot;
    params.sequenceFrame = 0;
    if (sequenceIndex?.frames?.length > 0) {
      params.sequencePlaybackFirst = 0;
      params.sequencePlaybackLast = sequenceIndex.frames.length - 1;
      params.sequencePngFirst = 0;
      params.sequencePngLast = sequenceIndex.frames.length - 1;
    }
    disposeHeavyPlaybackCaches();
    committed = true;

    // Opening or explicitly reloading a primary dataset starts a new view.
    // A deleted/missing preset must not leave the preceding preset in memory.
    applyDefaultDatasetView();
    const fallbackParams = { ...params };
    let usedDatasetView = false;
    let skippedViewFields = [];
    if (datasetView.snapshot) {
      skippedViewFields = applyViewStateParams(datasetView.snapshot);
      usedDatasetView = true;
    }
    try {
      refreshViewPresentation(usedDatasetView ? datasetView.snapshot?.cameraPose : null);
      await rebuildAllMeshes();
      await loadFieldLines();
    } catch (viewError) {
      if (!usedDatasetView || controller.signal.aborted) throw viewError;
      // Optional appearance settings must not prevent a valid dataset opening.
      Object.assign(params, fallbackParams);
      if (typeof spectrumState !== "undefined" && typeof createSpectrumState === "function") {
        Object.assign(spectrumState, createSpectrumState());
      }
      if (typeof radialState !== "undefined" && typeof createRadialState === "function") {
        Object.assign(radialState, createRadialState());
      }
      disposeHeavyPlaybackCaches();
      refreshViewPresentation();
      datasetView.warnings.push(`${DATASET_VIEW_FILENAME} could not be rendered; default view used: ${viewError?.message || viewError}`);
      usedDatasetView = false;
      await rebuildAllMeshes();
      await loadFieldLines();
    }
    controller.signal.throwIfAborted();
    updateFieldLineVisuals();
    updateOpacities();
    updateVisibility();
    rememberDatasetRoot(requestedRoot);
    const viewStatus = usedDatasetView
      ? `; ${DATASET_VIEW_FILENAME} applied${skippedViewFields.length ? `; unavailable fields skipped: ${[...new Set(skippedViewFields)].join(", ")}` : ""}`
      : "; default view applied";
    viewerStatus.clear(null, previousNoticeVersion);
    setStatusSummary(`dataset:${datasetRootPath}${viewStatus}`);
    if (datasetView.warnings.length) setStatus(datasetView.warnings.join("\n"), { level: "warning", scope: "Dataset view" });
    hideDatasetLauncher();
    initialDatasetView = { snapshot: collectViewState(false), source: usedDatasetView ? DATASET_VIEW_FILENAME : "default view" };
    return true;
  } catch (err) {
    if (err?.name !== "AbortError") console.error(err);
    datasetRequestSignal = null;
    loadProgress.finish();
    if (committed) {
      restoreDatasetState(previous);
      disposeHeavyPlaybackCaches();
      if (metadata) {
        try {
          refreshViewPresentation(previous.cameraPose);
          await rebuildAllMeshes();
          await loadFieldLines();
          updateVisibility();
        } catch (restoreError) {
          console.error("Could not restore the previous dataset view", restoreError);
        }
      }
    } else {
      params.datasetPath = previous.datasetRootPath;
    }
    const reason = err?.name === "TimeoutError"
      ? `a network request exceeded ${Math.round(DATASET_FETCH_TIMEOUT_MS / 1000)} seconds`
      : (err?.message || String(err));
    lastDatasetLoadError = err?.name === "AbortError"
      ? "Dataset loading cancelled; previous dataset retained."
      : `Could not load dataset ${requestedRoot}: ${reason}`;
    setStatus(lastDatasetLoadError, { level: err?.name === "AbortError" ? "info" : "error" });
    return false;
  } finally {
    loadProgress.finish();
    window.clearInterval(progressTimer);
    datasetRequestSignal = null;
    controller.abort();
    setDatasetLoadingState(false);
  }
}

function closeGuiFolder(folder) {
  if (folder && typeof folder.close === "function") folder.close();
}

function buildPointOfViewGui() {
  if (povMovableCleanup) {
    povMovableCleanup.dispose();
    povMovableCleanup = null;
  }
  if (povGuiRoot) povGuiRoot.destroy();
  cameraParamControllers.length = 0;

  const povGui = new GUI({ title: "Point of view" });
  povGui.domElement.classList.add("point-of-view-gui");
  povGuiRoot = povGui;
  if (typeof povGui.onChange === "function") povGui.onChange(() => requestRender());
  povGui.add(controls, "touchGesture", { "Zoom only": "zoom", "Pan only": "pan" })
    .name("Two fingers");
  povGui.add(params, "resetCamera").name("Reset / fit view");

  cameraParamControllers.push(povGui.add(params, "cameraDistance", 0.2, 20.0, 0.01).name("Distance / r_o").onChange(applyCameraViewFromParams));
  cameraParamControllers.push(povGui.add(params, "cameraAzimuthDeg", -180, 180, 1).name("Azimuth phi").onChange(applyCameraViewFromParams));
  cameraParamControllers.push(povGui.add(params, "cameraElevationDeg", -89, 89, 1).name("Elevation theta").onChange(applyCameraViewFromParams));
  cameraParamControllers.push(povGui.add(params, "cameraTargetX", -2.0, 2.0, 0.01).name("Target x / r_o").onChange(applyCameraViewFromParams));
  cameraParamControllers.push(povGui.add(params, "cameraTargetY", -2.0, 2.0, 0.01).name("Target y / r_o").onChange(applyCameraViewFromParams));
  cameraParamControllers.push(povGui.add(params, "cameraTargetZ", -2.0, 2.0, 0.01).name("Target z / r_o").onChange(applyCameraViewFromParams));
  cameraParamControllers.push(povGui.add(params, "cameraFovDeg", 10, 90, 1).name("FOV").onChange(applyCameraFovFromParams));
  povGui.add(params, "captureCameraView").name("Use current mouse view");
  povGui.add(params, "applyCameraView").name("Apply view");

  // Start collapsed so the viewer opens with controls out of the way.
  enhanceNumericControls(povGui);
  povGui.close();
  if (povGui.$title) {
    povGui.$title.title = "Click to expand / reduce; drag bar to move";
    povMovableCleanup = attachMovableBar({
      element: povGui.domElement,
      handle: povGui.$title,
      state: povPanelState,
      isOpen: () => !povGui._closed,
      document,
    });
    if (typeof povGui.onOpenClose === "function") {
      povGui.onOpenClose(() => {
        povMovableCleanup?.clamp(!povGui._closed);
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => povMovableCleanup?.clamp(!povGui._closed));
        }
      });
    }
  }
}

function addTubeMemoryControls(lineFolder, refreshFieldLines) {
  const memoryFolder = lineFolder.addFolder("Tube memory");
  const custom = memoryFolder.add(params, "lineTubeCustomMemoryLimit").name("Custom limit");
  const limit = memoryFolder.add(params, "lineTubeMemoryLimitMiB",
    TUBE_MEMORY_LIMITS.minMiB, TUBE_MEMORY_LIMITS.maxMiB, 16).name("Limit (MiB)");
  custom.domElement.title = `Off uses the default ${TUBE_MEMORY_LIMITS.defaultMiB} MiB tube geometry limit.`;
  limit.domElement.title = "Estimated tube geometry per view, after stride and simplification. Total browser and graphics memory can be higher.";
  limit.enable(params.lineTubeCustomMemoryLimit);
  memoryFolder.refreshControlState = () => limit.enable(params.lineTubeCustomMemoryLimit);
  custom.onChange(() => {
    limit.enable(params.lineTubeCustomMemoryLimit);
    setStatusSummary();
    refreshFieldLines();
  });
  limit.onFinishChange(() => {
    params.lineTubeMemoryLimitMiB = tubeGeometryLimitMiB({ ...params, lineTubeCustomMemoryLimit: true });
    limit.updateDisplay();
    setStatusSummary();
    refreshFieldLines();
  });
}

function installLayerControls(gui, specs) {
  for (const spec of specs) {
    const controllers = spec.folder.controllersRecursive().filter(c => c.object === params);
    if (!controllers.some(c => c.property === spec.show)) continue;
    // These legacy clipping settings are shared; a layer reset must not alter
    // another layer's clipping configuration or the phi calculator definitions.
    const keys = [...new Set(controllers.map(c => c.property))]
      .filter(key => !["cmbClipMode", "cmbRearSide"].includes(key));
    const fallback = Object.fromEntries(keys.map(key => [key, params[key]]));
    const sectors = spec.folder.folders.filter(f => f._title.startsWith("Surface sectors"));
    const left = spec.folder.folders.filter(f => f._title.startsWith("Independent left"));
    for (const side of left) {
      const prefix = `${spec.meridian}Left`;
      organiseLayer(side, ["Field", "Scale", "Colormap", "Min", "Max"].map(s => prefix + s));
    }
    organiseLayer(spec.folder, spec.primary, sectors, left);
    sectors.forEach(folder => folder.close());
    const reset = viewerTaskCallback(`Reset ${spec.label}`, async () => {
      restoreLayerValues(params, initialDatasetView?.snapshot?.params, fallback, keys, validFieldForState);
      if (spec.meridian) syncLinkedMeridianSide(spec.meridian);
      [spec.folder, ...spec.folder.foldersRecursive()].forEach(folder => folder.refreshControlState?.());
      gui.controllersRecursive().forEach(c => c.updateDisplay());
      await spec.rebuild();
      if (spec.meridian || spec.show === "showEarthSurface") await rebuildGapFillers();
      updateOpacities();
      updateFieldLineVisuals();
      updateVisibility();
      setStatus(`${spec.label} restored to its initial dataset view; other layer settings retained.`);
    });
    spec.folder.add({ reset }, "reset").name("Reset layer")
      .domElement.title = "Restore this layer from the dataset's initial view.DTV2 or default view. Camera, frame, other layers and shared clipping settings are retained.";
  }
  addLayerOverview(gui, params, specs);
  for (const controller of gui.controllersRecursive()) {
    if (controller.property.endsWith("Field")) enhanceChoice(controller);
    if (controller.property.endsWith("Colormap")) enhanceChoice(controller, name => colourbarCssGradient(name));
  }
}

function buildGui() {
  meridianFieldControllers.length = 0;
  phiAwareFieldControllers.length = 0;
  datasetRadiusControllers.length = 0;
  if (guiRoot) guiRoot.destroy();
  if (povMovableCleanup) {
    povMovableCleanup.dispose();
    povMovableCleanup = null;
  }
  if (povGuiRoot) {
    povGuiRoot.destroy();
    povGuiRoot = null;
  }
  sequenceControllers.length = 0;
  cameraParamControllers.length = 0;
  panelLayoutControllers.length = 0;
  const gui = new GUI({ title: "Controls" });
  gui.domElement.classList.add("main-controls-gui");
  guiRoot = gui;
  if (typeof gui.onChange === "function") gui.onChange(() => requestRender());

  viewWorkspace?.mountHistory(gui.$children);
  gui.add(params, "resetCamera").name("Reset camera view");
  if (viewWorkspace) {
    const viewsFolder = gui.addFolder("Views & comparison");
    viewWorkspace.mount(viewsFolder.$children);
    viewsFolder.add(params, "copyShareLink").name("Copy share link");
    closeGuiFolder(viewsFolder);
  }

  const stateFolder = gui.addFolder("View state");
  stateFolder.add(params, "copyViewStateCode").name("Copy code");
  stateFolder.add(params, "showViewStateCode").name("Show code");
  stateFolder.add(params, "loadViewStateCode").name("Load code");
  stateFolder.add(params, "saveViewStateCode").name("Save view.DTV2");
  stateFolder.add(params, "downloadViewStateCode").name("Download view.DTV2");

  const datasetFolder = gui.addFolder("Dataset");
  datasetFolder.add(params, "chooseDatasetSource").name("Choose data source…");
  datasetFolder.add(params, "datasetPath").name("Primary path / URL");
  datasetFolder.add(params, "selectPrimaryDatasetFolder").name("Select primary folder");
  datasetFolder.add(params, "reloadDataset").name("Load primary path");
  datasetFolder.add(params, "secondaryDatasetPath").name("Secondary path / URL");
  datasetFolder.add(params, "secondaryDatasetLabel").name("Secondary label");
  datasetFolder.add(params, "selectSecondaryDatasetFolder").name("Select secondary folder");
  datasetFolder.add(params, "loadSecondaryDataset").name("Load secondary path");
  datasetFolder.add(params, "clearSecondaryDataset").name("Clear secondary");
  if (secondaryDataset) {
    datasetFolder.add({ loaded: `${secondaryDataset.label}: ${secondaryDataset.basePath}` }, "loaded").name("Loaded secondary");
  }

  addDatasetRadiusControls(datasetFolder);

  const sequenceFolder = gui.addFolder("Sequence playback");
  const mapFolder = gui.addFolder("Mollweide map");
  const refreshMap = debouncedViewerTask("Mollweide map", rebuildMollweide);
  mapFolder.add(params, "showMollweide").name("Show map and export").onChange(refreshMap);
  const mapFieldController = mapFolder.add(params, "mollweideField", getMollweideFieldOptions()).name("Field").onChange(() => {
    syncMapRadius(); refreshMap();
  });
  const mapRadius = mapFolder.add(params, "mollweideRadius", 0, 1, .001).name("Volume radius r/ro").onChange(refreshMap);
  const syncMapRadius = () => {
    const isPhi = /^PHI:([1-4])$/.test(String(params.mollweideField || ""));
    const ref = resolveFieldSource(params.mollweideField);
    mapRadius.disable(!isPhi && Boolean(ref.meta.surface_fields?.[ref.rawName]));
  };
  phiAwareFieldControllers.push({ controller: mapFieldController, kind: "mollweide", onRefresh: syncMapRadius });
  syncMapRadius();
  mapFolder.refreshControlState = syncMapRadius;
  mapRadius.domElement.title = "Volume fields: interpolate at this radius. Stored surface maps use their fixed surface.";
  mapFolder.add(params, "mollweideLongitude", -180, 180, 1).name("Central longitude °").onChange(refreshMap);
  mapFolder.add(params, "mollweideScale", ["symmetric", "minmax", "manual"]).name("Colour scale").onChange(refreshMap);
  mapFolder.add(params, "mollweideMin").name("Manual minimum").onFinishChange(refreshMap);
  mapFolder.add(params, "mollweideMax").name("Manual maximum").onFinishChange(refreshMap);
  mapFolder.add(params, "mollweideColormap", colourMapNames).name("Colour map").onChange(refreshMap);
  mapFolder.add(params, "mollweideGraticule").name("Graticule").onChange(refreshMap);
  mapFolder.add(params, "mollweidePosition", OVERLAY_POSITION_OPTIONS).name("Position").listen();
  mapFolder.add(params, "mollweideWidth", .1, .9, .01).name("Width / viewport").listen();
  closeGuiFolder(mapFolder);
  buildSpectrumControls(gui);
  buildRadialControls(gui);
  const timeFolder = sequenceFolder.addFolder("Simulation time box");
  timeFolder.add(params, "showSimulationTime").name("Show in view and exports");
  timeFolder.add(params, "simulationTimePosition", OVERLAY_POSITION_OPTIONS).name("Position").listen();
  timeFolder.add(params, "simulationTimePrecision", 2, 12, 1).name("Significant digits");
  timeFolder.add(params, "simulationTimeSize", 6, 96, 1).name("Text size").listen();
  sequenceFolder.add(params, "reloadSequence").name("Reload sequence.json");
  const sequenceLength = Math.max(1, sequenceIndex?.frames?.length || 1);
  normaliseSequencePlaybackRange();
  sequenceControllers.push(
    sequenceFolder.add(params, "sequenceFrame", 0, sequenceLength - 1, 1)
      .name("Frame")
      .onFinishChange(viewerTaskCallback("Sequence frame load", loadFrameByIndex))
  );
  sequenceControllers.push(
    sequenceFolder.add(params, "sequencePlaybackFirst", 0, sequenceLength - 1, 1)
      .name("First played frame")
      .onChange(() => { normaliseSequencePlaybackRange("first"); refreshSequenceControllers(); })
  );
  sequenceControllers.push(
    sequenceFolder.add(params, "sequencePlaybackLast", 0, sequenceLength - 1, 1)
      .name("Last played frame")
      .onChange(() => { normaliseSequencePlaybackRange("last"); refreshSequenceControllers(); })
  );
  sequenceFolder.add(params, "sequenceFps", 0.5, 30, 0.5).name("FPS").onChange(() => {
    if (sequenceTimer) void runViewerTask("Sequence speed update", () => playSequence());
  });
  params.sequenceMaxCachedFrames = clamp(
    Math.round(Number(params.sequenceMaxCachedFrames) || 10),
    1,
    sequenceLength
  );
  sequenceControllers.push(
    sequenceFolder.add(params, "sequenceMaxCachedFrames", 1, sequenceLength, 1).name("Preload frames")
  );
  sequenceFolder.add(params, "sequenceCacheLimitMB", 128, 65536, 64).name("Cache limit MB").onChange(enforceDataCacheLimit);
  sequenceFolder.add(params, "sequenceDeferIsosurfaces").name("Defer isosurfaces").onChange(() => { if (params.sequencePlaying) setDeferredSequenceObjectVisibility(true); });
  sequenceFolder.add(params, "sequenceDeferFieldLines").name("Defer field lines").onChange(() => { if (params.sequencePlaying) setDeferredSequenceObjectVisibility(true); });
  sequenceFolder.add(params, "preloadSequenceFrames").name("Preload N frames");
  sequenceFolder.add(params, "preloadEntireSequence").name("Preload selected range");
  sequenceFolder.add(params, "clearSequenceCache").name("Clear cache");
  sequenceFolder.add(params, "playSequence").name("Play");
  sequenceFolder.add(params, "pauseSequence").name("Pause");

  const volumeFields = getVolumeFieldNames();
  const volumeFieldOptions = getVolumeFieldOptions();
  const cmbFieldOptions = getCmbFieldOptions();

  const cmbFolder = addDisplayControls(gui, "cmb", `${displayBoundaryName("cmb")} surface`, "cmbField", "showCMB", "cmbOpacity", rebuildCMB, cmbFieldOptions);
  addSurfaceAppearanceControls(cmbFolder, "cmb", debouncedViewerTask("Boundary surface cut", () => rebuildCMB({ reuseGeometry: false })));
  if (metadata.inner_core?.available || (metadata.has_inner_core && metadata.r_inner < metadata.r_icb)) {
    gui.add(params, "magneticVolumeDomain", { "Whole core": "all", "Fluid outer core": "fluid", "Inner core only": "inner-core" })
      .name("Magnetic volume region").onChange(() => runViewerTask("Magnetic region", async () => {
        await rebuildAllMeshes({ visibleOnly: true });
        updateVisibility();
      }));
  }
  const icbFolder = addDisplayControls(gui, "icb", `${displayBoundaryName("icb")} surface`, "icbField", "showICB", "icbOpacity", rebuildICB, volumeFieldOptions);
  const radialFolder = addDisplayControls(gui, "radial", "Radial spherical surface", "radialField", "showRadialSurface", "radialOpacity", rebuildRadialSurface, volumeFieldOptions);
  radialFolder.add(params, "radialSurfaceRadiusRo", 0.0, 1.0, 0.001).name("Radius r / r_o").onFinishChange(() => rebuildRadialSurface({ reuseGeometry: false }));
  const eqFolder = addDisplayControls(gui, "equator", "Equatorial slice 1", "equatorField", "showEquator", "equatorOpacity", rebuildEquator, volumeFieldOptions);
  const eq2Folder = addDisplayControls(gui, "equator2", "Equatorial slice 2", "equator2Field", "showEquator2", "equator2Opacity", rebuildEquator2, volumeFieldOptions);
  eq2Folder.add(params, "equator2Z", -0.95, 0.95, 0.01).name("z / r_o")
    .onFinishChange(viewerTaskCallback("Equatorial slice position", rebuildEquator2));
  const phiAverageFolder = addPhiAverageCalculator(gui, volumeFields);
  const meridianFields = getMeridianFieldOptions();
  const merFolder = addSplitMeridianControls(gui, "meridian", "Meridional slice 1", "showMeridian", rebuildMeridian, meridianFields);
  const rebuildMeridianView = async () => {
    await rebuildMeridian();
    if (params.cmbFollowMeridians) await rebuildCMB({ reuseGeometry: false });
    await rebuildIsosurfaces();
  };
  merFolder.add(params, "meridianPhiDeg", 0, 360, 1).name("Longitude phi")
    .onFinishChange(viewerTaskCallback("Meridian 1 position", rebuildMeridianView));

  const mer2Folder = addSplitMeridianControls(gui, "meridian2", "Meridional slice 2", "showMeridian2", rebuildMeridian2, meridianFields);
  const rebuildMeridian2View = async () => {
    await rebuildMeridian2();
    if (params.cmbFollowMeridians) await rebuildCMB({ reuseGeometry: false });
    await rebuildIsosurfaces();
  };
  mer2Folder.add(params, "meridian2PhiDeg", 0, 360, 1).name("Longitude phi")
    .onFinishChange(viewerTaskCallback("Meridian 2 position", rebuildMeridian2View));

  const lighting = gui.addFolder("Lighting");
  lighting.add(params, "ambientIntensity", 0.0, 2.0, 0.01).name("Ambient").onChange(updateLighting);
  lighting.add(params, "directionalIntensity", 0.0, 4.0, 0.01).name("Directional").onChange(updateLighting);
  lighting.add(params, "lightAzimuthDeg", 0, 360, 1).name("Light azimuth").onChange(updateLighting);
  lighting.add(params, "lightElevationDeg", -89, 89, 1).name("Light elevation").onChange(updateLighting);

  const appearance = gui.addFolder("Appearance and legends");
  appearance.addColor(params, "backgroundColor").name("Background").onChange(updateBackgroundColor);
  appearance.addColor(params, "customColourLow").name("Custom low colour").onChange(scheduleCustomColourRefresh);
  appearance.addColor(params, "customColourHigh").name("Custom high colour").onChange(scheduleCustomColourRefresh);
  panelLayoutControllers.push(
    appearance.add(params, "titleVisible").name("Show title box").onChange(applyTitleLayout),
    appearance.add(params, "titleCollapsed").name("Collapse title box").onChange(applyTitleLayout),
    appearance.add(params, "titlePosition", PANEL_POSITION_OPTIONS).name("Title position").onChange(applyTitleLayout),
    appearance.add(params, "titleWidth", 220, 900, 10).name("Title width px").onChange(applyTitleLayout),
    appearance.add(params, "titleHeight", 0, 1000, 10).name("Title height (0 auto)").onChange(applyTitleLayout),
    appearance.add(params, "legendVisible").name("Show legends").onChange(applyLegendLayout),
    appearance.add(params, "legendCollapsed").name("Collapse legends").onChange(applyLegendLayout),
    appearance.add(params, "legendPosition", PANEL_POSITION_OPTIONS).name("Legend position").onChange(applyLegendLayout),
    appearance.add(params, "legendWidth", 220, 900, 10).name("Legend width px").onChange(applyLegendLayout),
    appearance.add(params, "legendHeight", 0, 1400, 10).name("Legend height (0 auto)").onChange(applyLegendLayout),
    appearance.add(params, "exportPanelVisible").name("Show quick export").onChange(applyExportPanelLayout),
    appearance.add(params, "exportPanelCollapsed").name("Collapse quick export").onChange(applyExportPanelLayout),
    appearance.add(params, "exportPanelPosition", PANEL_POSITION_OPTIONS).name("Quick export position").onChange(applyExportPanelLayout),
    appearance.add(params, "exportPanelWidth", 190, 900, 10).name("Quick export width px").onChange(applyExportPanelLayout),
    appearance.add(params, "exportPanelHeight", 0, 1000, 10).name("Quick export height (0 auto)").onChange(applyExportPanelLayout)
  );

  const exportFolder = gui.addFolder("Export");
  exportFolder.add(params, "exportWidthPx", 800, 6000, 100).name("PNG/PDF width px");
  exportFolder.add(params, "exportPngWhite").name("Save PNG + colourbars");
  exportFolder.add(params, "exportPdfWhite").name("Save PDF + colourbars");
  exportFolder.add(params, "videoWidthPx", 800, 6000, 100).name("Video width px");
  exportFolder.add(params, "videoDurationSec", 2, 120, 1).name("Video duration s");
  exportFolder.add(params, "videoFps", 10, 60, 1).name("Video FPS");
  exportFolder.add(params, "videoRotationMode", {
    "No motion (current view)": "none",
    "360° in phi": "phi360",
    "360° phi + 180° theta": "phi360Theta180",
    "Personalized motion": "custom",
  }).name("Rotation mode");
  exportFolder.add(params, "videoCustomMotion").name("Custom motion");
  exportFolder.add(params, "videoActivatePlayback").name("Activate playback");
  exportFolder.add(params, "videoBackgroundExport").name("Hidden-tab export (WebM)");
  exportFolder.add(params, "recordFullRotation").name("Record video");
  const pngSequenceFolder = exportFolder.addFolder("PNG snapshot sequence");
  const nSequenceFrames = Math.max(1, sequenceIndex?.frames?.length || 1);
  pngSequenceFolder.add(params, "sequencePngFirst", 0, nSequenceFrames - 1, 1).name("First frame");
  pngSequenceFolder.add(params, "sequencePngLast", 0, nSequenceFrames - 1, 1).name("Last frame");
  pngSequenceFolder.add(params, "sequencePngStep", 1, Math.max(1, nSequenceFrames - 1), 1).name("Frame step");
  pngSequenceFolder.add(params, "sequencePngWidthPx", 800, 6000, 100).name("PNG width px");
  pngSequenceFolder.add(params, "sequencePngRefreshHeavy").name("Refresh iso/lines");
  pngSequenceFolder.add(params, "sequencePngBackgroundExport").name("Hidden-tab export");
  pngSequenceFolder.add(params, "renderSequencePng").name("Render PNG sequence");
  pngSequenceFolder.add(params, "cancelSequencePng").name("Cancel PNG render");

  const lineFolder = gui.addFolder("Magnetic field lines");
  const lineModes = getAvailableFieldLineModes();
  if (lineModes.length > 0) {
    const refreshFieldLines = debouncedViewerTask("Magnetic field-line update", loadFieldLines);
    if (!lineModes.includes(params.fieldLineDisplay)) params.fieldLineDisplay = lineModes[0];
    lineFolder.add(params, "showFieldLines").name("Show")
      .onChange(viewerTaskCallback("Magnetic field-line visibility", onFieldLineVisibilityChanged));
    const lineModeOptions = {};
    if (lineModes.includes("shell")) lineModeOptions["Shell/internal"] = "shell";
    if (lineModes.includes("exterior")) lineModeOptions["Exterior potential/poloidal"] = "exterior";
    if (lineModes.includes("both")) lineModeOptions["Both"] = "both";
    lineFolder.add(params, "fieldLineDisplay", lineModeOptions).name("Line type").onChange(refreshFieldLines);
    const sharedStride = lineFolder.add(params, "lineStride", 1, 100, 1).name("Shared stride").onFinishChange(refreshFieldLines);
    const shellStride = lineFolder.add(params, "lineShellStride", 1, 100, 1).name("Internal stride").onFinishChange(refreshFieldLines);
    const exteriorStride = lineFolder.add(params, "lineExteriorStride", 1, 100, 1).name("Exterior stride").onFinishChange(refreshFieldLines);
    const updateStrideControls = () => {
      sharedStride.show(!params.lineSeparateStrides);
      shellStride.show(params.lineSeparateStrides && lineModes.includes("shell"));
      exteriorStride.show(params.lineSeparateStrides && lineModes.includes("exterior"));
    };
    lineFolder.add(params, "lineSeparateStrides").name("Separate strides").onChange(() => {
      updateStrideControls();
      refreshFieldLines();
    }).domElement.title = "Choose independent internal and exterior densities. Stride 1 shows all available line groups, 2 every second group, etc. Shared stride preserves paired internal/exterior selections.";
    updateStrideControls();
    lineFolder.refreshControlState = updateStrideControls;
    lineFolder.add(params, "lineColourMode", { Strength: "strength", "Starting CMB Br (whole line)": "polarity", "Local Br (along line)": "radial-polarity" }).name("Colour by").onChange(refreshFieldLines);
    lineFolder.addColor(params, "linePositiveColor").name("Br > 0 colour").onChange(refreshFieldLines);
    lineFolder.addColor(params, "lineNegativeColor").name("Br < 0 colour").onChange(refreshFieldLines);
    lineFolder.add(params, "lineColormap", colourMapNames).name("Colour map").onChange(refreshFieldLines);
    lineFolder.add(params, "lineValueTransform", { Linear: "linear", "log10(|B|)": "log10" }).name("Value scale").onChange(refreshFieldLines);
    lineFolder.add(params, "lineScale", ["minmax", "manual"]).name("Range").onChange(refreshFieldLines);
    lineFolder.add(params, "lineMin").name("Manual min").onFinishChange(refreshFieldLines);
    lineFolder.add(params, "lineMax").name("Manual max").onFinishChange(refreshFieldLines);
    lineFolder.add(params, "lineRenderMode", { "Constant-width lines": "lines", "B² tubes": "b2-tubes" })
      .name("Render as").onChange(refreshFieldLines);
    const tubeFolder = lineFolder.addFolder("B² tube diameter");
    tubeFolder.add(params, "lineTubeDiameter", 0.00001, 0.25, 0.0001).name("Diameter / ro at ref").onFinishChange(refreshFieldLines);
    tubeFolder.add(params, "lineTubeReference").min(0).name("Ref |B| (0 = auto)").onFinishChange(refreshFieldLines);
    tubeFolder.add(params, "lineTubeMinDiameter", 0, 0.25, 0.0001).name("Minimum / ro").onFinishChange(refreshFieldLines);
    tubeFolder.add(params, "lineTubeMaxDiameter", 0.00001, 0.25, 0.0001).name("Maximum / ro").onFinishChange(refreshFieldLines);
    tubeFolder.add(params, "lineTubeSides", 3, 16, 1).name("Tube sides").onFinishChange(refreshFieldLines);
    const simplificationFolder = lineFolder.addFolder("Tube simplification");
    simplificationFolder.add(params, "lineTubeSimplify").name("Simplify tubes").onChange(refreshFieldLines);
    simplificationFolder.add(params, "lineTubeShapeError", 0.000001, 0.05, 0.0001)
      .name("Shape error / ro").onFinishChange(refreshFieldLines);
    simplificationFolder.add(params, "lineTubeEnergyErrorPercent", 0.01, 20, 0.1)
      .name("B² error (%)").onFinishChange(refreshFieldLines);
    simplificationFolder.add(params, "lineTubeAutoDetail").name("Auto fit budget").onChange(refreshFieldLines)
      .domElement.title = "Requires Simplify tubes. Keeps every selected line and its endpoints; relaxes errors only within the automatic bounds.";
    simplificationFolder.add(params, "lineTubeAutoMaxShapeError", 0.000001, 0.05, 0.0001)
      .name("Auto max shape / ro").onFinishChange(refreshFieldLines);
    simplificationFolder.add(params, "lineTubeAutoMaxEnergyErrorPercent", 0.01, 20, 0.1)
      .name("Auto max B² error %").onFinishChange(refreshFieldLines);
    addTubeMemoryControls(lineFolder, refreshFieldLines);
    lineFolder.add(params, "lineWidthPx", 1, 12, 0.25).name("Thickness px").onChange(updateFieldLineVisuals);
    lineFolder.add(params, "lineOpacity", 0.05, 1.0, 0.01).name("Opacity").onChange(updateFieldLineVisuals);
  } else {
    params.showFieldLines = false;
  }

  const isoFolder = gui.addFolder("Isosurfaces");
  const refreshIsosurfaces = debouncedViewerTask("Isosurface update", rebuildIsosurfaces);
  if (!Object.values(volumeFieldOptions).includes(params.isoField) && volumeFields.length > 0) params.isoField = volumeFields[0];
  isoFolder.add(params, "showIsosurfaces").name("Show").onChange(refreshIsosurfaces);
  const isoFieldController = isoFolder.add(params, "isoField", volumeFieldOptions).name("Field").onChange(refreshIsosurfaces);
  phiAwareFieldControllers.push({ controller: isoFieldController, kind: "volume" });
  isoFolder.add(params, "isoResolution", 16, 80, 2).name("Resolution").onFinishChange(refreshIsosurfaces);
  isoFolder.add(params, "isoClipWithMeridian").name("Clip with meridians").onChange(refreshIsosurfaces);
  isoFolder.add(params, "cmbClipMode", { "Rear half": "rear-half", "Between meridional planes": "between-meridians-behind" })
    .name("Clip mode").onChange(refreshIsosurfaces);
  isoFolder.add(params, "cmbRearSide", { Rear: "positive", Front: "negative" })
    .name("Clip side").onChange(refreshIsosurfaces);
  isoFolder.add(params, "isoClipOffsetMeridian1", -1.0, 1.0, 0.01).name("Clip offset M1").onFinishChange(refreshIsosurfaces);
  isoFolder.add(params, "isoClipOffsetMeridian2", -1.0, 1.0, 0.01).name("Clip offset M2").onFinishChange(refreshIsosurfaces);
  isoFolder.add(params, "showIsoPositive").name("Show positive").onChange(refreshIsosurfaces);
  isoFolder.add(params, "isoPositiveValue").name("Positive value").onFinishChange(refreshIsosurfaces);
  isoFolder.addColor(params, "isoPositiveColor").name("Positive color").onChange(() => { if (isoPositiveMesh) isoPositiveMesh.material.color.set(params.isoPositiveColor); refreshIsosurfaceLegend(); });
  isoFolder.add(params, "showIsoNegative").name("Show negative").onChange(refreshIsosurfaces);
  isoFolder.add(params, "isoNegativeValue").name("Negative value").onFinishChange(refreshIsosurfaces);
  isoFolder.addColor(params, "isoNegativeColor").name("Negative color").onChange(() => { if (isoNegativeMesh) isoNegativeMesh.material.color.set(params.isoNegativeColor); refreshIsosurfaceLegend(); });
  isoFolder.add(params, "isoOpacity", 0.05, 1.0, 0.01).name("Opacity").onChange(updateOpacities);
  isoFolder.add(params, "isoTransparencyMode", {
    "Stable (dithered)": "stable",
    "Smooth (may reorder)": "smooth",
  }).name("Transparency").onChange(refreshIsosurfaces);

  const earthFolder = gui.addFolder("Sun / planet / moon surface");
  const rebuildEarth = debouncedViewerTask("Outer surface update", () => updateEarthSurface({ reuseGeometry: false }));
  const recolourEarth = debouncedViewerTask("Outer surface colour update", () => updateEarthSurface({ reuseGeometry: true }));
  const earthFields = getEarthFieldNames();
  const earthModes = { "Surface image": "texture" };
  if (earthFields.length > 0) earthModes["Magnetic B_r"] = "magnetic";
  if (params.earthDisplayMode === "magnetic" && earthFields.length === 0) {
    params.earthDisplayMode = "texture";
  }
  if (earthFields.length > 0 && !earthFields.includes(params.earthField)) {
    params.earthField = chooseField(["Br_Earth_lmax13"], earthFields);
  }
  earthFolder.add(params, "showEarthSurface").name("Show").onChange(rebuildEarth);
  earthFolder.add(params, "earthDisplayMode", earthModes).name("Display").onChange(rebuildEarth);
  earthFolder.add(params, "earthTextureBody", SURFACE_TEXTURE_OPTIONS).name("Image body").onChange(rebuildEarth);
  if (earthFields.length > 0) {
    earthFolder.add(params, "earthField", earthFields).name("Magnetic field").onChange(rebuildEarth);
    earthFolder.add(params, "earthScale", ["symmetric", "minmax", "manual"]).name("Scale").onChange(recolourEarth);
    earthFolder.add(params, "earthColormap", colourMapNames).name("Colour map").onChange(recolourEarth);
    earthFolder.add(params, "earthMin").name("Manual min").onFinishChange(recolourEarth);
    earthFolder.add(params, "earthMax").name("Manual max").onFinishChange(recolourEarth);
  }
  earthFolder.add(params, "earthLongitudeDeg", -180, 180, 1).name("Texture longitude").onFinishChange(rebuildEarth);
  earthFolder.add(params, "earthRadiusScale", 1.0, 2.5, 0.01).name("Image radius / outer").onFinishChange(rebuildEarth);
  earthFolder.add(params, "earthOpacity", 0.05, 1.0, 0.01).name("Opacity").onChange(updateOpacities);
  addSurfaceAppearanceControls(earthFolder, "earth", rebuildEarth);
  earthFolder.add(params, "showSliceGapFiller").name("Slice gap filler")
    .onChange(viewerTaskCallback("Slice gap filler", rebuildGapFillers));
  earthFolder.addColor(params, "sliceGapFillerColor").name("Filler colour")
    .onChange(debouncedViewerTask("Gap filler colour", rebuildGapFillers));
  earthFolder.add(params, "sliceGapFillerLighting").name("Light filler")
    .onChange(viewerTaskCallback("Gap filler lighting", rebuildGapFillers));
  earthFolder.add(params, "sliceGapFillerOpacity", 0.0, 1.0, 0.01).name("Filler opacity").onChange(updateOpacities);

  const other = gui.addFolder("Other visualisation");
  other.add(params, "showAxes").name("Axes").onChange(updateVisibility);
  other.add(params, "showDataProbe").name("Data probe (Shift+hover)").onChange((v) => {
    if (!v) hideDataProbe();
  });

  // Open the viewer with all control panels collapsed.
  [
    datasetFolder,
    sequenceFolder,
    cmbFolder,
    icbFolder,
    radialFolder,
    eqFolder,
    eq2Folder,
    merFolder,
    mer2Folder,
    lighting,
    appearance,
    exportFolder,
    pngSequenceFolder,
    lineFolder,
    isoFolder,
    earthFolder,
    stateFolder,
    other,
  ].filter(Boolean).forEach(closeGuiFolder);
  if (volumeFields.length === 0) {
    [icbFolder, radialFolder, eqFolder, eq2Folder, merFolder, mer2Folder,
      phiAverageFolder, isoFolder].filter(Boolean).forEach(folder => folder.hide());
  }
  installLayerControls(gui, [
    { folder: cmbFolder, label: displayBoundaryName("cmb"), show: "showCMB", rebuild: () => rebuildCMB({ reuseGeometry: false }),
      primary: ["showCMB", "cmbField", "cmbFollowMeridians", "cmbMeridianMode", "cmbMeridianSide", "cmbScale", "cmbColormap", "cmbMin", "cmbMax"] },
    { folder: icbFolder, label: displayBoundaryName("icb"), show: "showICB", rebuild: rebuildICB,
      primary: ["showICB", "icbField", "icbScale", "icbColormap", "icbMin", "icbMax"] },
    { folder: radialFolder, label: "Radial surface", show: "showRadialSurface", rebuild: () => rebuildRadialSurface({ reuseGeometry: false }),
      primary: ["showRadialSurface", "radialField", "radialSurfaceRadiusRo", "radialScale", "radialColormap", "radialMin", "radialMax"] },
    { folder: eqFolder, label: "Equatorial slice 1", show: "showEquator", rebuild: rebuildEquator,
      primary: ["showEquator", "equatorField", "equatorScale", "equatorColormap", "equatorMin", "equatorMax"] },
    { folder: eq2Folder, label: "Equatorial slice 2", show: "showEquator2", rebuild: rebuildEquator2,
      primary: ["showEquator2", "equator2Field", "equator2Z", "equator2Scale", "equator2Colormap", "equator2Min", "equator2Max"] },
    { folder: merFolder, label: "Meridional slice 1", show: "showMeridian", rebuild: rebuildMeridianView, meridian: "meridian",
      primary: ["showMeridian", "meridianField", "meridianPhiDeg", "meridianIndependentSides", "meridianScale", "meridianColormap", "meridianMin", "meridianMax"] },
    { folder: mer2Folder, label: "Meridional slice 2", show: "showMeridian2", rebuild: rebuildMeridian2View, meridian: "meridian2",
      primary: ["showMeridian2", "meridian2Field", "meridian2PhiDeg", "meridian2IndependentSides", "meridian2Scale", "meridian2Colormap", "meridian2Min", "meridian2Max"] },
    { folder: lineFolder, label: "Magnetic field lines", show: "showFieldLines", rebuild: onFieldLineVisibilityChanged,
      primary: ["showFieldLines", "fieldLineDisplay", "lineSeparateStrides", "lineStride", "lineShellStride", "lineExteriorStride", "lineColourMode", "lineColormap", "lineScale", "lineMin", "lineMax", "linePositiveColor", "lineNegativeColor"] },
    { folder: isoFolder, label: "Isosurfaces", show: "showIsosurfaces", rebuild: rebuildIsosurfaces,
      primary: ["showIsosurfaces", "isoField", "showIsoPositive", "isoPositiveValue", "showIsoNegative", "isoNegativeValue", "isoPositiveColor", "isoNegativeColor"] },
    { folder: earthFolder, label: "Planet / star surface", show: "showEarthSurface", rebuild: () => updateEarthSurface({ reuseGeometry: false }),
      primary: ["showEarthSurface", "earthDisplayMode", "earthTextureBody", "earthField", "earthLongitudeDeg", "earthRadiusScale", "earthScale", "earthColormap", "earthMin", "earthMax"] },
    { folder: mapFolder, label: "Mollweide map", show: "showMollweide", rebuild: rebuildMollweide,
      primary: ["showMollweide", "mollweideField", "mollweideRadius", "mollweideLongitude", "mollweideScale", "mollweideColormap", "mollweideMin", "mollweideMax"] },
  ]);
  enhanceNumericControls(gui);
  gui.close();

  buildPointOfViewGui();
  if (typeof mobileLayout !== "undefined") mobileLayout.attach(gui, povGuiRoot);
}


async function saveBlob(blob, filename, description = "file") {
  if (!(blob instanceof Blob) || blob.size === 0) {
    throw new Error(`No ${description} data were produced.`);
  }

  setStatus(`Saving ${filename}...`);

  if (window.isSecureContext && "showSaveFilePicker" in window) {
    try {
      const extension = filename.split(".").pop()?.toLowerCase() || "dat";
      const pickerTypes = {
        png: [{ description: "PNG image", accept: { "image/png": [".png"] } }],
        pdf: [{ description: "PDF document", accept: { "application/pdf": [".pdf"] } }],
        dtv2: [{ description: "DEEPscope view code", accept: { "text/plain": [".DTV2"] } }],
        webm: [{ description: "WebM video", accept: { "video/webm": [".webm"] } }],
        webm: [{ description: "WebM video", accept: { "video/webm": [".webm"] } }],
      };
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: pickerTypes[extension] || undefined,
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      setStatus(`Saved ${filename}.`);
      return "saved";
    } catch (err) {
      if (err?.name === "AbortError") {
        setStatus(`Save cancelled for ${filename}.`);
        return "cancelled";
      }
      console.warn("Save picker failed; falling back to download link.", err);
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  setStatus(`Download requested for ${filename}. Check your browser Downloads.`);
  return "downloaded";
}


function drawColourbarGradient(ctx, x, y, w, h, scheme, stops = getColourStops(scheme)) {
  drawExportGradient(ctx, x, y, w, h, scheme, stops);
}

function getVisibleColourbarSlots() {
  if (!params.legendVisible || params.legendCollapsed) return [];
  return displaySlots.filter((slot) => {
    const bar = colourbars[slot];
    return bar?.row && bar.row.style.display !== "none";
  });
}

function drawExportColourbars(ctx, width, height) {
  renderExportColourbars(ctx, width, height, {
    params,
    slots: getVisibleColourbarSlots(),
    colourbars,
    isoMeshes: [isoPositiveMesh, isoNegativeMesh],
    displayBoundaryName,
    innerWidth: window.innerWidth,
    getStops: getColourStops,
    drawGradient: drawColourbarGradient,
  });
}

function resolveExportBackground() {
  return resolveExportBgColor(params.backgroundColor);
}

function exportIncludesOverlays() {
  return shouldCompositeExportOverlays(params);
}

function drawExportAxesOverlay(ctx, width, height, backgroundHex = resolveExportBackground(), options = {}) {
  renderExportAxesOverlay(ctx, width, height, {
    params,
    axesRenderer,
    axesCamera,
    updateAxesOverlay,
    THREE,
    innerWidth: window.innerWidth,
    backgroundHex,
  }, options);
}

function compositeExportFrame(ctx, width, height, exportBackground = resolveExportBackground(), options = {}) {
  renderCompositeExportFrame(ctx, width, height, {
    rendererDomElement: renderer.domElement,
    exportBackground,
    drawColourbars: drawExportColourbars,
    drawAxes: (c, w, h, bg) => drawExportAxesOverlay(c, w, h, bg, options),
  });
}

function makeCompositeExportCanvas(widthPx = null) {
  const prevSize = renderer.getSize(new THREE.Vector2());
  const prevPixelRatio = renderer.getPixelRatio();
  const prevAspect = camera.aspect;
  const previousBackground = scene.background;
  let needResize = false;

  if (widthPx && Number.isFinite(widthPx) && widthPx > 0) {
    const width = Math.round(widthPx);
    const height = Math.round(width / prevAspect);
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    updateFieldLineVisuals();
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    needResize = true;
  }

  const exportBackground = resolveExportBackground();
  scene.background = new THREE.Color(exportBackground);
  renderScene();

  const canvas = document.createElement("canvas");
  canvas.width = renderer.domElement.width;
  canvas.height = renderer.domElement.height;
  const ctx = canvas.getContext("2d");
  compositeExportFrame(ctx, canvas.width, canvas.height, exportBackground, { highResAxes: true });

  scene.background = previousBackground;
  if (needResize) {
    renderer.setPixelRatio(prevPixelRatio);
    renderer.setSize(prevSize.x, prevSize.y, false);
    updateFieldLineVisuals();
    camera.aspect = prevAspect;
    camera.updateProjectionMatrix();
  }
  renderScene();

  return canvas;
}

function exportCanvasDataUrl(type = "image/png", quality = 0.95, widthPx = null) {
  const canvas = makeCompositeExportCanvas(widthPx);
  return canvas.toDataURL(type, quality);
}

async function exportCanvasBlob(type = "image/png", quality = 0.95, widthPx = null) {
  const canvas = makeCompositeExportCanvas(widthPx);
  if (canvas.toBlob) {
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Canvas export produced no blob."));
      }, type, quality);
    });
  }
  const { dataUrlToBlob } = await import("./export-encoders.js");
  return dataUrlToBlob(canvas.toDataURL(type, quality));
}

function waitForRenderedFrame() {
  if (typeof requestRender === "function") requestRender();
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

async function writeBlobToDirectory(directoryHandle, filename, blob) {
  const fileHandle = await directoryHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}

async function renderSequencePngFrames() {
  if (sequencePngExportActive) return;
  if (!sequenceIndex) await loadSequenceIndex(false);
  if (!sequenceIndex?.frames?.length) {
    setStatus("No sequence.json frames available for PNG rendering.", { level: "warning" });
    return;
  }

  const n = sequenceIndex.frames.length;
  const first = clamp(Math.round(params.sequencePngFirst), 0, n - 1);
  const last = clamp(Math.round(params.sequencePngLast), first, n - 1);
  const step = Math.max(1, Math.round(params.sequencePngStep));
  const indices = [];
  for (let i = first; i <= last; i += step) indices.push(i);
  if (indices.length === 0) return;

  let directoryHandle = null;
  if (typeof window.showDirectoryPicker === "function") {
    try {
      directoryHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    } catch (err) {
      if (err?.name === "AbortError") {
        setStatus("PNG sequence export cancelled.");
        return;
      }
      console.warn("Directory picker unavailable; using ZIP fallback.", err);
    }
  }

  const originalFrame = Math.round(params.sequenceFrame);
  const zipFiles = [];
  let completionMessage = null;
  let completionLevel = "info";
  sequencePngExportActive = true;
  sequencePngCancelRequested = false;
  pauseSequence(false);
  controls.enabled = false;
  if (params.sequencePngBackgroundExport) {
    setViewportHiddenForExport(true, "Background PNG-sequence export running...");
  }
  setStatus(`${params.sequencePngBackgroundExport ? "Preparing background PNG sequence render" : "Preparing PNG sequence render"}... browser resize is ignored until export completes.`);

  try {
    for (let k = 0; k < indices.length; k++) {
      if (sequencePngCancelRequested) break;
      const frameIndex = indices[k];
      setStatus(`Rendering PNG ${k + 1}/${indices.length}: frame ${frameIndex}...`);
      await loadFrameByIndex(frameIndex, {
        includeHeavy: Boolean(params.sequencePngRefreshHeavy),
        skipEarthUpdate: true,
      });
      setDeferredSequenceObjectVisibility(!params.sequencePngRefreshHeavy);
      if (params.sequencePngBackgroundExport) {
        renderScene();
      } else {
        await waitForRenderedFrame();
      }
      const blob = await exportCanvasBlob("image/png", 1.0, params.sequencePngWidthPx);
      const filename = `frame_${String(frameIndex).padStart(5, "0")}.png`;
      if (directoryHandle) {
        await writeBlobToDirectory(directoryHandle, filename, blob);
      } else {
        zipFiles.push({ name: filename, bytes: new Uint8Array(await blob.arrayBuffer()) });
      }
    }

    if (!directoryHandle && zipFiles.length > 0) {
      setStatus(`Packaging ${zipFiles.length} PNG files into an uncompressed ZIP...`);
      const { makeStoredZip } = await import("./export-encoders.js");
      const zipBlob = makeStoredZip(zipFiles);
      await saveBlob(zipBlob, `deepscope-frames-${first}-${last}.zip`, "PNG sequence ZIP");
    }

    completionMessage = sequencePngCancelRequested
      ? `PNG sequence stopped after ${directoryHandle ? "the current frame" : zipFiles.length + " frames"}.`
      : `PNG sequence complete: ${indices.length} frames.`;
  } catch (err) {
    console.error(err);
    completionMessage = `PNG sequence export failed: ${err.message}`;
    completionLevel = "error";
  } finally {
    sequencePngExportActive = false;
    sequencePngCancelRequested = false;
    controls.enabled = true;
    setViewportHiddenForExport(false);
    await loadFrameByIndex(originalFrame, { includeHeavy: true, skipEarthUpdate: false });
    setDeferredSequenceObjectVisibility(false);
    syncRendererToWindowSize();
    if (completionMessage) setStatus(completionMessage, { level: completionLevel });
  }
}

async function exportCurrentViewPNG() {
  try {
    setStatus("Preparing PNG export...");
    const blob = await exportCanvasBlob("image/png", 1.0, params.exportWidthPx);
    await saveBlob(blob, `deepscope-${Date.now()}.png`, "PNG");
  } catch (err) {
    console.error(err);
    setStatus(`PNG export failed: ${err.message}`, { level: "error" });
  }
}

async function exportCurrentViewPDF() {
  try {
    setStatus("Preparing PDF export...");
    const requestedWidth = Number.isFinite(Number(params.exportWidthPx)) && Number(params.exportWidthPx) > 0
      ? Math.round(Number(params.exportWidthPx))
      : null;
    const canvas = makeCompositeExportCanvas(requestedWidth);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.95);
    const { makeSimplePdfFromJpegDataUrl } = await import("./export-encoders.js");
    const blob = makeSimplePdfFromJpegDataUrl(dataUrl, canvas.width, canvas.height);
    await saveBlob(blob, `deepscope-${Date.now()}.pdf`, "PDF");
  } catch (err) {
    console.error(err);
    setStatus(`PDF export failed: ${err.message}`, { level: "error" });
  }
}


function getSupportedVideoMimeType() {
  const candidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm"
  ];

  for (const type of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type)) return type;
  }

  return "";
}

function resizeRendererForVideoIfNeeded(forceEvenDimensions = false) {
  let width = Math.round(Number(params.videoWidthPx));
  if (!Number.isFinite(width) || width <= 0) return;
  if (forceEvenDimensions && width % 2 !== 0) width -= 1;

  videoState.previousRendererSize = renderer.getSize(new THREE.Vector2());
  videoState.previousPixelRatio = renderer.getPixelRatio();
  videoState.previousAspect = camera.aspect;

  let height = Math.max(1, Math.round(width / camera.aspect));
  if (forceEvenDimensions && height % 2 !== 0) height -= 1;
  height = Math.max(2, height);
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  updateFieldLineVisuals();
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  videoState.resizedRenderer = true;
}

function restoreRendererAfterVideo() {
  if (!videoState.resizedRenderer) return;
  renderer.setPixelRatio(videoState.previousPixelRatio);
  renderer.setSize(videoState.previousRendererSize.x, videoState.previousRendererSize.y, false);
  updateFieldLineVisuals();
  camera.aspect = videoState.previousAspect;
  camera.updateProjectionMatrix();
  videoState.resizedRenderer = false;
}

function syncRendererToWindowSize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  if (typeof controls.handleResize === "function") controls.handleResize();
  axesRenderer.setSize(120, 120);
  updateFieldLineVisuals();
  syncCameraParamsFromCamera(true);
  updateAxesOverlay();
  if (typeof requestRender === "function") requestRender();
}

function cameraPositionFromRawSpherical(target, radius, polarAngle, azimuthAngle) {
  return new THREE.Vector3(
    target.x + radius * Math.sin(polarAngle) * Math.cos(azimuthAngle),
    target.y + radius * Math.sin(polarAngle) * Math.sin(azimuthAngle),
    target.z + radius * Math.cos(polarAngle)
  );
}


function parseVideoCustomMotion(specification) {
  const source = String(specification ?? "").trim();
  if (!source) {
    throw new Error("Personalized motion is empty. Example: -180p,45t;180p");
  }

  const rawStages = source
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean);

  if (rawStages.length === 0) {
    throw new Error("Personalized motion contains no rotation commands.");
  }

  const stages = rawStages.map((stageText, stageIndex) => {
    const rawCommands = stageText
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);

    if (rawCommands.length === 0) {
      throw new Error(`Empty personalized-motion stage at position ${stageIndex + 1}.`);
    }

    const commands = rawCommands.map((token, commandIndex) => {
      const match = token.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*([pt])$/i);
      if (!match) {
        throw new Error(
          `Invalid personalized-motion command "${token}" in stage ${stageIndex + 1}. `
          + `Use signed degrees followed by p or t, for example -180p or 45t.`
        );
      }

      const degrees = Number(match[1]);
      if (!Number.isFinite(degrees)) {
        throw new Error(`Invalid angle in personalized-motion command "${token}".`);
      }

      return {
        axis: match[2].toLowerCase(),
        degrees,
        radians: THREE.MathUtils.degToRad(degrees),
        weight: Math.abs(degrees),
        token,
        commandIndex,
      };
    }).filter((command) => command.weight > 0);

    if (commands.length === 0) {
      throw new Error(`Stage ${stageIndex + 1} has only zero-angle commands.`);
    }

    return {
      commands,
      weight: Math.max(...commands.map((command) => command.weight)),
      normalized: commands.map((command) => `${command.degrees}${command.axis}`).join(","),
    };
  }).filter((stage) => stage.weight > 0);

  const totalDegrees = stages.reduce((sum, stage) => sum + stage.weight, 0);

  if (totalDegrees <= 0) {
    throw new Error("Personalized motion must contain at least one non-zero rotation.");
  }

  return {
    segments: stages,
    totalDegrees,
    normalized: stages.map((stage) => stage.normalized).join(";"),
  };
}

function evaluateVideoCustomMotion(frac, startAzimuth, startPolar, segments, totalDegrees) {
  const travelledDegrees = clamp(frac, 0, 1) * totalDegrees;
  let remaining = travelledDegrees;
  let azimuth = startAzimuth;
  let polar = startPolar;

  for (const stage of segments) {
    if (remaining <= 0) break;

    const completedDegrees = Math.min(stage.weight, remaining);
    const completion = stage.weight > 0 ? completedDegrees / stage.weight : 1;

    for (const command of stage.commands) {
      const increment = command.radians * completion;
      if (command.axis === "p") {
        azimuth += increment;
      } else {
        polar += increment;
      }
    }

    remaining -= completedDegrees;
  }

  return { azimuth, polar };
}



function getVideoCameraAnglesAtFraction(frac) {
  let azimuth = videoState.startAngle;
  let polar = videoState.polarAngle;

  if (videoState.mode === "phi360") {
    azimuth = videoState.startAngle + 2.0 * Math.PI * frac;
  } else if (videoState.mode === "phi360Theta180") {
    const phiPhase = Math.min(1.0, frac / 0.75);
    const thetaPhase = frac <= 0.75 ? 0.0 : (frac - 0.75) / 0.25;
    azimuth = videoState.startAngle + 2.0 * Math.PI * phiPhase;
    polar = videoState.polarAngle + Math.PI * thetaPhase;
  } else if (videoState.mode === "custom") {
    const customPosition = evaluateVideoCustomMotion(
      frac,
      videoState.startAngle,
      videoState.polarAngle,
      videoState.customSegments,
      videoState.customTotalDegrees
    );
    azimuth = customPosition.azimuth;
    polar = customPosition.polar;
  }

  return { azimuth, polar };
}

function applyVideoCameraAtFraction(frac) {
  const { azimuth, polar } = getVideoCameraAnglesAtFraction(clamp(frac, 0, 1));
  camera.position.copy(
    cameraPositionFromRawSpherical(videoState.target, videoState.radius, polar, azimuth)
  );
  camera.up.set(
    -Math.cos(polar) * Math.cos(azimuth),
    -Math.cos(polar) * Math.sin(azimuth),
    Math.sin(polar)
  );
  camera.lookAt(videoState.target);
}

async function requestOfflineVideoFileHandle(filename) {
  if (!(window.isSecureContext && "showSaveFilePicker" in window)) {
    return { handle: null, cancelled: false };
  }

  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: filename,
      types: [{
        description: "VP8 WebM video",
        accept: { "video/webm": [".webm"] },
      }],
    });
    return { handle, cancelled: false };
  } catch (err) {
    if (err?.name === "AbortError") return { handle: null, cancelled: true };
    console.warn("Offline video save picker failed; using browser download.", err);
    return { handle: null, cancelled: false };
  }
}

async function chooseOfflineVideoEncoderConfig(width, height, fps) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    throw new Error(
      "Background WebM encoding requires WebCodecs. Use a recent Chromium-based browser over localhost or HTTPS."
    );
  }

  const bitrate = Math.max(2_000_000, Math.round(width * height * fps * 0.12));
  const config = {
    codec: "vp8",
    width,
    height,
    bitrate,
    framerate: fps,
    latencyMode: "quality",
  };

  if (typeof VideoEncoder.isConfigSupported === "function") {
    const support = await VideoEncoder.isConfigSupported(config);
    if (!support?.supported) {
      throw new Error("This browser does not provide a supported VP8 WebCodecs encoder.");
    }
    return support.config || config;
  }
  return config;
}

async function writeBlobToFileHandleOrDownload(fileHandle, blob, filename, description) {
  if (fileHandle) {
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
    setStatus(`Saved ${filename}.`);
    return;
  }
  await saveBlob(blob, filename, description);
}

async function renderBackgroundVideoOffline(options) {
  const {
    activatePlayback,
    playbackWasPlaying,
    customMotion,
    offset,
    videoSequencePreloadCount,
    fileHandle,
    filename,
    playbackRange,
    originalFrameBeforeVideo,
  } = options;

  const fps = Math.max(1, Math.round(Number(params.videoFps) || 30));
  const durationSec = Math.max(1, Number(params.videoDurationSec) || 1);
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const originalFrame = Math.round(originalFrameBeforeVideo);
  const originalPosition = camera.position.clone();
  const originalUp = camera.up.clone();

  resizeRendererForVideoIfNeeded(true);
  const width = renderer.domElement.width;
  const height = renderer.domElement.height;
  const encoderConfig = await chooseOfflineVideoEncoderConfig(width, height, fps);
  const encodedChunks = [];
  let encoderError = null;

  const encoder = new VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      encodedChunks.push({
        data,
        timestamp: Number(chunk.timestamp) || 0,
        duration: Number(chunk.duration) || 0,
        type: chunk.type,
      });
    },
    error: (err) => {
      encoderError = err;
      console.error("Offline video encoder error", err);
    },
  });

  encoder.configure(encoderConfig);

  videoState.active = true;
  videoState.offline = true;
  videoState.recorder = null;
  videoState.startAngle = Math.atan2(offset.y, offset.x);
  videoState.radiusXY = Math.hypot(offset.x, offset.y);
  videoState.zOffset = offset.z;
  videoState.radius = offset.length();
  videoState.polarAngle = Math.acos(clamp(offset.z / videoState.radius, -1.0, 1.0));
  videoState.mode = params.videoRotationMode;
  videoState.customSegments = customMotion?.segments || [];
  videoState.customTotalDegrees = customMotion?.totalDegrees || 0;
  videoState.customDescription = customMotion?.normalized || "";
  videoState.target.copy(controls.target);
  videoState.startPosition.copy(originalPosition);
  videoState.activatePlayback = activatePlayback;
  videoState.playbackWasPlaying = playbackWasPlaying;
  videoState.sequenceStartFrame = playbackRange.first;
  videoState.sequenceCurrentFrame = playbackRange.first;
  videoState.sequenceFrameCount = videoSequencePreloadCount;

  controls.enabled = false;
  params.sequencePlaying = false;
  setDeferredSequenceObjectVisibility(activatePlayback);
  setViewportHiddenForExport(true, "Deterministic background video encoding running...");

  const frameDurationUs = Math.max(1, Math.round(1_000_000 / fps));
  const includeOverlays = exportIncludesOverlays();
  let compositeCanvas = null;
  let compositeCtx = null;
  const exportBackground = resolveExportBackground();
  if (includeOverlays) {
    compositeCanvas = document.createElement("canvas");
    compositeCanvas.width = width;
    compositeCanvas.height = height;
    compositeCtx = compositeCanvas.getContext("2d");
  }

  try {
    for (let frameNumber = 0; frameNumber < totalFrames; frameNumber++) {
      const frac = totalFrames <= 1 ? 1 : frameNumber / (totalFrames - 1);

      if (activatePlayback && sequenceIndex?.frames?.length) {
        const sequenceStep = Math.floor(
          (frameNumber / fps) * Math.max(0.1, Number(params.sequenceFps))
        );
        const targetFrame = playbackRange.first + (sequenceStep % playbackRange.count);

        if (targetFrame !== videoState.sequenceCurrentFrame) {
          await loadFrameByIndex(targetFrame, {
            playback: true,
            skipEarthUpdate: true,
          });
          videoState.sequenceCurrentFrame = targetFrame;
        }
      }

      applyVideoCameraAtFraction(frac);
      renderScene();

      let frameSource = renderer.domElement;
      if (compositeCtx && compositeCanvas) {
        compositeExportFrame(compositeCtx, width, height, exportBackground, { highResAxes: false });
        frameSource = compositeCanvas;
      }

      const frame = new VideoFrame(frameSource, {
        timestamp: frameNumber * frameDurationUs,
        duration: frameDurationUs,
      });
      encoder.encode(frame, { keyFrame: frameNumber % fps === 0 });
      frame.close();

      if (encoder.encodeQueueSize > 8 || frameNumber === totalFrames - 1) {
        await encoder.flush();
      }
      if (encoderError) throw encoderError;

      if (frameNumber % Math.max(1, Math.round(fps / 2)) === 0) {
        setStatus(`Encoding background video frame ${frameNumber + 1}/${totalFrames}...`);
      }
    }

    await encoder.flush();
    if (encoderError) throw encoderError;
    if (encodedChunks.length === 0) throw new Error("The offline encoder produced no video frames.");

    const { makeWebMVideoBlob } = await import("./export-encoders.js");
    const blob = makeWebMVideoBlob(encodedChunks, width, height, fps);
    await writeBlobToFileHandleOrDownload(fileHandle, blob, filename, "background video");
  } finally {
    try { encoder.close(); } catch (_) {}

    videoState.active = false;
    videoState.offline = false;
    videoState.sequenceDriverActive = false;
    params.sequencePlaying = false;
    setViewportHiddenForExport(false);
    controls.enabled = true;
    camera.position.copy(originalPosition);
    camera.up.copy(originalUp);
    restoreRendererAfterVideo();
    controls.update();
    syncCameraParamsFromCamera(true);

    if (activatePlayback && Math.round(params.sequenceFrame) !== originalFrame) {
      await loadFrameByIndex(originalFrame, { includeHeavy: true, skipEarthUpdate: false });
    }
    setDeferredSequenceObjectVisibility(false);
    enforceCacheMemoryLimit();
    requestRender();

    videoState.activatePlayback = false;
    videoState.playbackStartedByVideo = false;
    videoState.playbackWasPlaying = false;
    videoState.customSegments = [];
    videoState.customTotalDegrees = 0;
    videoState.customDescription = "";
    videoState.sequenceFrameLoading = false;
    videoState.sequenceFrameCount = 0;

    if (playbackWasPlaying) {
      await playSequence({ skipPreload: true });
    } else {
      await refreshDeferredSequenceObjects();
    }
  }
}

function waitForMediaRecorderState(recorder, expectedState, eventName, timeoutMs = 1500) {
  if (!recorder || recorder.state === expectedState) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      recorder.removeEventListener(eventName, finish);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    recorder.addEventListener(eventName, finish, { once: true });
  });
}

async function updateVideoSequenceFrame(targetIndex) {
  if (
    !videoState.active
    || !videoState.sequenceDriverActive
    || videoState.sequenceFrameLoading
    || !sequenceIndex?.frames?.length
  ) return;

  const n = sequenceIndex.frames.length;
  const target = ((Math.round(targetIndex) % n) + n) % n;
  if (target === videoState.sequenceCurrentFrame) return;

  videoState.sequenceFrameLoading = true;
  videoState.sequenceTargetFrame = target;
  const recorder = videoState.recorder;
  const pauseStarted = performance.now();

  try {
    if (recorder?.state === "recording") {
      recorder.pause();
      await waitForMediaRecorderState(recorder, "paused", "pause");
    }

    await loadFrameByIndex(target, {
      playback: true,
      skipEarthUpdate: true,
    });

    // Ensure the fully updated scene reaches the canvas before recording resumes.
    renderScene();
    updateAxesOverlay();
    if (videoState.compositeCtx && videoState.compositeCanvas) {
      compositeExportFrame(
        videoState.compositeCtx,
        videoState.compositeCanvas.width,
        videoState.compositeCanvas.height,
        videoState.compositeBackground,
        { highResAxes: false }
      );
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
    renderScene();
    if (videoState.compositeCtx && videoState.compositeCanvas) {
      compositeExportFrame(
        videoState.compositeCtx,
        videoState.compositeCanvas.width,
        videoState.compositeCanvas.height,
        videoState.compositeBackground,
        { highResAxes: false }
      );
    }

    videoState.sequenceCurrentFrame = target;
  } catch (err) {
    console.error(err);
    setStatus(`Video sequence frame ${target + 1} failed: ${err.message}`, { level: "error" });
  } finally {
    // Remove loading time from the camera/video timeline. The recorder was
    // paused, so no duplicated frozen frames are encoded during the swap.
    const pausedDuration = Math.max(0, performance.now() - pauseStarted);
    videoState.startTime += pausedDuration;

    if (recorder?.state === "paused") {
      recorder.resume();
      await waitForMediaRecorderState(recorder, "recording", "resume");
    }

    videoState.sequenceFrameLoading = false;
  }
}

async function startFullRotationRecording() {
  if (videoState.active) return;

  const backgroundExport = Boolean(params.videoBackgroundExport);
  const offlineFilename = `deepscope-background-${Date.now()}.webm`;
  let offlineFileHandle = null;

  if (backgroundExport) {
    if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
      setStatus(
        "Background WebM video requires WebCodecs. Use a recent Chromium browser over localhost or HTTPS.",
        { level: "warning" }
      );
      return;
    }
    const target = await requestOfflineVideoFileHandle(offlineFilename);
    if (target.cancelled) {
      setStatus("Background video export cancelled.");
      return;
    }
    offlineFileHandle = target.handle;
  } else if (typeof MediaRecorder === "undefined" || !renderer.domElement.captureStream) {
    setStatus("Video recording is not supported in this browser.", { level: "warning" });
    return;
  }

  const activatePlayback = Boolean(params.videoActivatePlayback);
  const playbackWasPlaying = Boolean(params.sequencePlaying);
  if (activatePlayback) {
    if (!sequenceIndex) await loadSequenceIndex(false);
    if (!sequenceIndex || !Array.isArray(sequenceIndex.frames) || sequenceIndex.frames.length === 0) {
      setStatus("Cannot activate playback during video export: no sequence frames are available.", { level: "warning" });
      return;
    }
  }

  const originalFrameBeforeVideo = Math.round(params.sequenceFrame);
  const playbackRange = activatePlayback
    ? normaliseSequencePlaybackRange()
    : { first: originalFrameBeforeVideo, last: originalFrameBeforeVideo, count: 1 };

  if (activatePlayback && playbackRange.count <= 0) {
    setStatus("Cannot activate playback during video export: the selected frame range is empty.", { level: "warning" });
    return;
  }

  let customMotion = null;
  if (params.videoRotationMode === "custom") {
    try {
      customMotion = parseVideoCustomMotion(params.videoCustomMotion);
    } catch (err) {
      setStatus(`Cannot record personalized motion: ${err.message}`, { level: "error" });
      return;
    }
  }

  const offset = camera.position.clone().sub(controls.target);
  const radius = offset.length();
  const radiusXY = Math.hypot(offset.x, offset.y);

  if (radius <= 1.0e-8 || radiusXY <= 1.0e-8) {
    setStatus("Cannot record rotation from current camera position.", { level: "warning" });
    return;
  }

  let videoSequencePreloadCount = 0;
  if (activatePlayback) {
    pauseSequence(false);
    if (Math.round(params.sequenceFrame) !== playbackRange.first) {
      await loadFrameByIndex(playbackRange.first, { includeHeavy: true, skipEarthUpdate: true });
    }
    videoSequencePreloadCount = sequencePreloadFrameCount();
    await preloadSequenceFrames({
      automatic: true,
      forVideo: true,
      frameCount: videoSequencePreloadCount,
    });
  }

  if (backgroundExport) {
    try {
      await renderBackgroundVideoOffline({
        activatePlayback,
        playbackWasPlaying,
        customMotion,
        offset,
        videoSequencePreloadCount,
        fileHandle: offlineFileHandle,
        filename: offlineFilename,
        playbackRange,
        originalFrameBeforeVideo,
      });
    } catch (err) {
      console.error(err);
      setViewportHiddenForExport(false);
      videoState.active = false;
      videoState.offline = false;
      controls.enabled = true;
      restoreRendererAfterVideo();
      setStatus(`Background video export failed: ${err.message}`, { level: "error" });
    }
    return;
  }

  resizeRendererForVideoIfNeeded();
  renderScene();

  const fps = Math.max(1, Math.round(params.videoFps));
  const mimeType = getSupportedVideoMimeType();
  const exportBackground = resolveExportBackground();
  let captureTarget = renderer.domElement;
  videoState.compositeCanvas = null;
  videoState.compositeCtx = null;
  videoState.compositeBackground = exportBackground;
  if (exportIncludesOverlays()) {
    const compositeCanvas = document.createElement("canvas");
    compositeCanvas.width = renderer.domElement.width;
    compositeCanvas.height = renderer.domElement.height;
    const compositeCtx = compositeCanvas.getContext("2d");
    if (compositeCtx && typeof compositeCanvas.captureStream === "function") {
      compositeExportFrame(compositeCtx, compositeCanvas.width, compositeCanvas.height, exportBackground, { highResAxes: false });
      videoState.compositeCanvas = compositeCanvas;
      videoState.compositeCtx = compositeCtx;
      captureTarget = compositeCanvas;
    }
  }
  const stream = captureTarget.captureStream(fps);
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);

  videoState.active = true;
  videoState.offline = false;
  videoState.recorder = recorder;
  videoState.chunks = [];
  videoState.startTime = performance.now();
  videoState.durationMs = 1000 * Math.max(1, Number(params.videoDurationSec));
  videoState.startAngle = Math.atan2(offset.y, offset.x);
  videoState.radiusXY = radiusXY;
  videoState.zOffset = offset.z;
  videoState.radius = radius;
  videoState.polarAngle = Math.acos(clamp(offset.z / radius, -1.0, 1.0));
  videoState.mode = params.videoRotationMode;
  videoState.customSegments = customMotion?.segments || [];
  videoState.customTotalDegrees = customMotion?.totalDegrees || 0;
  videoState.customDescription = customMotion?.normalized || "";
  videoState.target.copy(controls.target);
  videoState.startPosition.copy(camera.position);
  videoState.startUp.copy(camera.up);
  videoState.activatePlayback = activatePlayback;
  videoState.playbackWasPlaying = playbackWasPlaying;
  videoState.playbackStartedByVideo = activatePlayback;
  videoState.sequenceDriverActive = activatePlayback;
  videoState.sequenceFrameLoading = false;
  videoState.sequenceStartFrame = playbackRange.first;
  videoState.sequenceCurrentFrame = playbackRange.first;
  videoState.sequenceTargetFrame = playbackRange.first;
  videoState.originalSequenceFrame = originalFrameBeforeVideo;
  videoState.sequenceFrameCount = videoSequencePreloadCount;

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) videoState.chunks.push(event.data);
  };

  recorder.onstop = async () => {
    const blob = new Blob(videoState.chunks, { type: mimeType || "video/webm" });
    try {
      await saveBlob(blob, `deepscope-rotation-${Date.now()}.webm`, "video");
    } catch (err) {
      console.error(err);
      setStatus(`Video save failed: ${err.message}`, { level: "error" });
    } finally {
      stream.getTracks().forEach((t) => t.stop());

      videoState.sequenceDriverActive = false;
      params.sequencePlaying = false;
      if (sequenceTimer) {
        window.clearTimeout(sequenceTimer);
        sequenceTimer = null;
      }

      controls.enabled = true;
      setViewportHiddenForExport(false);
      videoState.active = false;
      videoState.compositeCanvas = null;
      videoState.compositeCtx = null;
      camera.position.copy(videoState.startPosition);
      camera.up.copy(videoState.startUp);
      restoreRendererAfterVideo();
      controls.update();
      syncCameraParamsFromCamera(true);

      const resumeNormalPlayback = videoState.playbackWasPlaying;
      videoState.activatePlayback = false;
      videoState.playbackStartedByVideo = false;
      videoState.customSegments = [];
      videoState.customTotalDegrees = 0;
      videoState.customDescription = "";
      videoState.sequenceFrameLoading = false;
      videoState.sequenceFrameCount = 0;
      if (activatePlayback && Math.round(params.sequenceFrame) !== videoState.originalSequenceFrame) {
        await loadFrameByIndex(videoState.originalSequenceFrame, { includeHeavy: true, skipEarthUpdate: false });
      }
      enforceCacheMemoryLimit();

      if (resumeNormalPlayback) {
        await playSequence({ skipPreload: true });
      } else {
        await refreshDeferredSequenceObjects();
      }
      videoState.playbackWasPlaying = false;
    }
  };

  controls.enabled = false;
  params.sequencePlaying = activatePlayback;
  setDeferredSequenceObjectVisibility(activatePlayback);
  recorder.start();
  requestRender();

  const playbackSuffix = activatePlayback
    ? ` with synchronized sequence playback at ${params.sequenceFps} fps`
    : "";
  const motionSuffix = videoState.mode === "custom"
    ? `; motion=${videoState.customDescription}`
    : "";
  setStatus(
    `Recording video at ${renderer.domElement.width} x ${renderer.domElement.height} px`
    + `${playbackSuffix}${motionSuffix}...`
  );
}

function updateVideoRecordingFrame(nowMs) {
  if (!videoState.active || videoState.offline) return;

  const elapsedMs = Math.max(0, nowMs - videoState.startTime);
  const frac = Math.min(1, elapsedMs / videoState.durationMs);

  if (videoState.sequenceDriverActive && sequenceIndex?.frames?.length) {
    const sequenceStep = Math.floor(
      (elapsedMs / 1000) * Math.max(0.1, Number(params.sequenceFps))
    );
    const range = normaliseSequencePlaybackRange();
    const targetFrame = range.first + (sequenceStep % range.count);

    if (
      targetFrame !== videoState.sequenceCurrentFrame
      && !videoState.sequenceFrameLoading
    ) {
      updateVideoSequenceFrame(targetFrame);
    }
  }

  applyVideoCameraAtFraction(frac);

  if (
    frac >= 1
    && !videoState.sequenceFrameLoading
    && videoState.recorder
    && videoState.recorder.state !== "inactive"
  ) {
    videoState.recorder.stop();
  }
}



let keyboardFrameStepInProgress = false;

function keyboardShortcutTargetIsEditable(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'input, textarea, select, button, [contenteditable="true"], [role="textbox"]'
    )
  );
}

function rotateCameraByKeyboard(deltaPhiDeg, deltaThetaDeg) {
  if (videoState.active || sequencePngExportActive) return;

  const target = controls.target.clone();
  const offset = camera.position.clone().sub(target);
  const radius = Math.max(offset.length(), 1.0e-6);
  let azimuth = Math.atan2(offset.y, offset.x);
  let polar = Math.acos(clamp(offset.z / radius, -1.0, 1.0));

  azimuth += THREE.MathUtils.degToRad(Number(deltaPhiDeg) || 0.0);
  polar = clamp(
    polar + THREE.MathUtils.degToRad(Number(deltaThetaDeg) || 0.0),
    THREE.MathUtils.degToRad(0.5),
    THREE.MathUtils.degToRad(179.5)
  );

  camera.position.copy(
    cameraPositionFromRawSpherical(target, radius, polar, azimuth)
  );
  camera.up.set(0.0, 0.0, 1.0);
  camera.lookAt(target);
  controls.update();
  syncCameraParamsFromCamera(true);
  updateAxesOverlay();

  setStatus(
    `Camera: phi=${THREE.MathUtils.radToDeg(azimuth).toFixed(1)}°, `
    + `theta=${THREE.MathUtils.radToDeg(polar).toFixed(1)}°.`
  );
}

function zoomCameraByKeyboard(scaleFactor) {
  if (videoState.active || sequencePngExportActive) return;

  const target = controls.target.clone();
  const offset = camera.position.clone().sub(target);
  const currentDistance = Math.max(offset.length(), 1.0e-6);
  const nextDistance = clamp(currentDistance * Number(scaleFactor), 0.05, 80.0);

  offset.setLength(nextDistance);
  camera.position.copy(target).add(offset);
  camera.lookAt(target);
  controls.update();
  syncCameraParamsFromCamera(true);
  updateAxesOverlay();

  setStatus(`Camera distance: ${nextDistance.toFixed(3)}.`);
}

async function waitForSequenceFrameIdle() {
  while (sequenceFrameLoading || videoState.sequenceFrameLoading) {
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
}

async function stepSequenceFrameByKeyboard(delta) {
  if (videoState.active || sequencePngExportActive || keyboardFrameStepInProgress) return;
  keyboardFrameStepInProgress = true;

  const wasPlaying = Boolean(params.sequencePlaying);
  try {
    if (!sequenceIndex || !Array.isArray(sequenceIndex.frames) || sequenceIndex.frames.length === 0) {
      await loadSequenceIndex(false);
    }
    if (!sequenceIndex || !Array.isArray(sequenceIndex.frames) || sequenceIndex.frames.length === 0) {
      setStatus('No sequence is available for keyboard frame stepping.', { level: "warning" });
      return;
    }

    if (wasPlaying) pauseSequence(false);
    await waitForSequenceFrameIdle();

    const range = normaliseSequencePlaybackRange();
    const current = sequenceFrameInPlaybackRange(params.sequenceFrame)
      ? Math.round(params.sequenceFrame)
      : range.first;
    const next = sequenceFrameAtRangeOffset(Math.sign(delta), current);

    await loadFrameByIndex(next, {
      playback: wasPlaying,
      skipEarthUpdate: true,
    });
  } catch (err) {
    console.error(err);
    setStatus(`Could not change sequence frame: ${err.message}`, { level: "error" });
  } finally {
    if (wasPlaying && sequenceIndex?.frames?.length > 0 && !videoState.active) {
      params.sequencePlaying = true;
      setDeferredSequenceObjectVisibility(true);
      scheduleNextSequenceFrame();
    }
    keyboardFrameStepInProgress = false;
  }
}

function handleViewerKeyboardShortcut(event) {
  if (document.body.classList.contains("command-applying")) return;
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (keyboardShortcutTargetIsEditable(event.target)) return;

  const key = String(event.key || '');
  const code = String(event.code || '');
  let handled = true;

  if (key === '+' || key === '=' || code === 'NumpadAdd') {
    void stepSequenceFrameByKeyboard(1);
  } else if (key === '-' || key === '_' || code === 'NumpadSubtract') {
    void stepSequenceFrameByKeyboard(-1);
  } else if (key === 'ArrowUp') {
    rotateCameraByKeyboard(0.0, -5.0);
  } else if (key === 'ArrowDown') {
    rotateCameraByKeyboard(0.0, 5.0);
  } else if (key === 'ArrowRight') {
    rotateCameraByKeyboard(5.0, 0.0);
  } else if (key === 'ArrowLeft') {
    rotateCameraByKeyboard(-5.0, 0.0);
  } else if (key.toLowerCase() === 'i') {
    zoomCameraByKeyboard(0.9);
  } else if (key.toLowerCase() === 'o') {
    zoomCameraByKeyboard(1.0 / 0.9);
  } else {
    handled = false;
  }

  if (handled) {
    event.preventDefault();
    if (typeof requestRender === "function") requestRender();
  }
}


function bindExportPanelButtons() {
  document.getElementById("export-png-button")?.addEventListener("click", () => exportCurrentViewPNG());
  document.getElementById("export-pdf-button")?.addEventListener("click", () => exportCurrentViewPDF());
  document.getElementById("export-video-button")?.addEventListener("click", () => startFullRotationRecording());
  document.getElementById("copy-share-link-button")?.addEventListener("click", () => { void copyShareableViewerLink(); });
}

function captureCameraPose() {
  return { position: camera.position.toArray(), target: controls.target.toArray(), up: camera.up.toArray(), fov: camera.fov };
}

function restoreCameraPose(pose) {
  if (!validCameraPose(pose)) throw new Error("Invalid camera pose.");
  controls.stopMotion();
  camera.position.fromArray(pose.position);
  controls.target.fromArray(pose.target);
  camera.up.fromArray(pose.up).normalize();
  camera.fov = pose.fov;
  camera.lookAt(controls.target);
  camera.updateProjectionMatrix();
  controls.update();
  syncCameraParamsFromCamera(true);
  if (typeof requestRender === "function") requestRender();
}

function captureWorkspaceView() {
  return { ...collectViewState(), cameraPose: captureCameraPose() };
}

function comparisonColourSettings() {
  return Object.fromEntries(Object.entries(params).filter(([key]) =>
    /^(?:cmb|icb|radial|equator2?|meridian2?(?:Left)?|mollweide|earth|line)(?:Scale|Min|Max|Colormap)$/.test(key)
    || /^customColour(?:Low|High)$/.test(key)));
}

function workspaceIsReady() {
  return Boolean(metadata) && !datasetLoadInProgress && !sequenceFrameLoading && !params.sequencePlaying
    && !videoState.active && !sequencePngExportActive && !comparisonBridge?.busy;
}

async function restoreWorkspaceView(snapshot) {
  // Preflight the displayed fields on this dataset; never silently replace a
  // requested diagnostic with another variable when transferring named views.
  const context = captureRenderContext();
  context.params = { ...params, ...snapshot.params };
  withCapturedRenderContext(context, () => assertVisibleFrameFields(params.sequenceFrame + 1, {
    spectrum: snapshot.spectrum,
    radial: snapshot.radial,
  }));
  datasetPlacement(metadata, secondaryDataset?.metadata, context.params);
  if (["primaryNativeRadius", "primaryPhysicalRadius", "secondaryNativeRadius", "secondaryPhysicalRadius"]
    .some(key => context.params[key] !== params[key])) disposeHeavyPlaybackCaches();
  const enabled = controls.enabled;
  const guiState = captureGuiFolders(guiRoot), povState = captureGuiFolders(povGuiRoot);
  controls.enabled = false;
  document.body.classList.add("command-applying");
  try {
    await applyViewState(snapshot);
    if (renderContextIsCurrent(context) && snapshot.cameraPose) restoreCameraPose(snapshot.cameraPose);
    refreshDatasetRadiusSummary();
  } finally {
    restoreGuiFolders(guiRoot, guiState);
    restoreGuiFolders(povGuiRoot, povState);
    document.body.classList.remove("command-applying");
    if (!datasetLoadInProgress && !videoState.active) controls.enabled = enabled;
  }
}

function captureComparisonDataset() {
  if (!workspaceIsReady()) throw new Error("Pause playback and wait for loading before copying a comparison view.");
  const roots = [datasetRootPath, secondaryDataset?.rootPath].filter(Boolean);
  const folders = roots.map(root => parseFolderSourcePath(root)?.role).filter(Boolean)
    .map(key => [key, datasetFolderSources.get(key)]);
  return { root: datasetRootPath, secondaryRoot: secondaryDataset?.rootPath || "",
    secondaryLabel: params.secondaryDatasetLabel, frame: params.sequenceFrame,
    folders, snapshot: captureWorkspaceView() };
}

async function loadComparisonDataset(bundle) {
  if (datasetLoadInProgress || sequenceFrameLoading || videoState.active || sequencePngExportActive) {
    throw new Error("Wait for this pane to finish loading or exporting.");
  }
  if (!bundle || typeof bundle.root !== "string" || !bundle.snapshot?.params) throw new Error("Invalid comparison view.");
  pauseSequence(false);
  try {
    const copiedRoots = new Map();
    for (const [key, source] of bundle.folders || []) {
      if (typeof key !== "string" || !["files", "handle"].includes(source?.type)) throw new Error("Invalid comparison folder.");
      const unique = `comparison-${++datasetFolderSourceCounter}`;
      datasetFolderSources.set(unique, source);
      copiedRoots.set(key, unique);
    }
    const remap = root => {
      const folder = parseFolderSourcePath(root);
      return folder && copiedRoots.has(folder.role) ? root.replace(`fsdir:${folder.role}`, `fsdir:${copiedRoots.get(folder.role)}`) : root;
    };
    params.datasetPath = remap(bundle.root);
    if (!await loadDatasetFromParams()) throw new Error("Could not open the copied dataset. Select its folder in this pane.");
    if (bundle.secondaryRoot) {
      params.secondaryDatasetPath = remap(bundle.secondaryRoot);
      params.secondaryDatasetLabel = bundle.secondaryLabel || "Dataset 2";
      if (!await loadSecondaryDatasetFromParams()) throw new Error("Could not open the copied secondary dataset.");
    } else if (secondaryDataset) {
      await clearSecondaryDataset();
    }
    if (sequenceIndex?.frames?.length && Number.isInteger(bundle.frame) && bundle.frame !== params.sequenceFrame) {
      // Stage the target frame without assuming that its fields also exist in
      // frame zero. Restore the selected layers only after its metadata is active.
      const visibility = Object.fromEntries(Object.entries(params).filter(([key,value]) => key.startsWith("show") && typeof value === "boolean"));
      try {
        for (const key of Object.keys(visibility)) params[key] = false;
        if (!await loadFrameByIndex(bundle.frame, {includeHeavy:false})) throw new Error("Could not open the copied sequence frame.");
      } finally { Object.assign(params, visibility); updateVisibility(); }
    }
    await restoreWorkspaceView(bundle.snapshot);
    viewWorkspace?.journal.sync();
    viewWorkspace?.journal.record();
  } finally {
    const active = new Set([datasetRootPath, secondaryDataset?.rootPath]
      .map(root => parseFolderSourcePath(root)?.role).filter(Boolean));
    for (const key of datasetFolderSources.keys()) if (!active.has(key)) datasetFolderSources.delete(key);
  }
}

function captureComparisonViewCode() {
  return encodeViewState(portableView(captureWorkspaceView(), true));
}

async function applyComparisonViewCode(code) {
  const snapshot = validateView(decodeViewState(code));
  if (snapshot.cameraPose && !validCameraPose(snapshot.cameraPose)) throw new Error("Invalid comparison camera pose.");
  await viewWorkspace.journal.restore(mergeNamedView(captureWorkspaceView(), snapshot, true));
}

function bindViewWorkspace() {
  let identityParts = [], identityToken = {};
  viewWorkspace = createViewWorkspace({
    capture: captureWorkspaceView, apply: restoreWorkspaceView, ready: workspaceIsReady,
    identity: () => {
      const parts = [datasetRootPath, secondaryDataset?.rootPath, params.secondaryDatasetLabel, initialDatasetView];
      if (parts.some((value, i) => value !== identityParts[i])) { identityParts = parts; identityToken = {}; }
      return identityToken;
    },
    initial: () => initialDatasetView?.snapshot,
    storage: {getItem: key => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value)},
    openComparison: () => comparisonBridge.open(),
    onError: message => setStatus(message, {level:"error", scope:"Views"}),
  });
  comparisonBridge = createComparisonBridge({
    captureCamera: captureCameraPose, applyCamera: restoreCameraPose,
    captureDataset: captureComparisonDataset, applyDataset: loadComparisonDataset,
    captureDatasetRef: () => datasetRootPath,
    captureView: captureComparisonViewCode,
    applyView: applyComparisonViewCode,
    ready: () => Boolean(metadata) && !datasetLoadInProgress && !sequenceFrameLoading && !videoState.active && !sequencePngExportActive,
    captureFrame: () => sequenceIndex?.frames?.length ? Math.round(params.sequenceFrame) : null,
    applyFrame: async index => {
      if (!sequenceIndex?.frames?.length || index >= sequenceIndex.frames.length) throw new Error(`This pane has no sequence frame ${index}. Unlink frame indices to compare independently.`);
      if (index === params.sequenceFrame) return;
      pauseSequence(false);
      if (!await loadFrameByIndex(index, {includeHeavy:true})) throw new Error(`Linked frame ${index} could not be loaded. Check this pane's selected fields and files.`);
    },
    captureColours: comparisonColourSettings,
    applyColours: async values => {
      const allowed = comparisonColourSettings(), selected = Object.fromEntries(Object.entries(values).filter(([key]) => Object.hasOwn(allowed, key)));
      await restoreWorkspaceView({...captureWorkspaceView(),params:{...params,...selected}});
    },
    captureRadial: captureLinkedRadialState,
    applyRadial: applyLinkedRadialState,
    onError: message => setStatus(message, {level:"error", scope:"Comparison"}),
  });
}

function animate(now = performance.now()) {
  renderLoopRafId = null;
  if (videoState.offline || renderLoopRunning) return;
  renderLoopRunning = true;
  let cameraMoved = false;
  try {
    if (videoState.active) {
      updateVideoRecordingFrame(now);
      renderDirty = false;
      renderScene();
      if (videoState.compositeCtx && videoState.compositeCanvas) {
        compositeExportFrame(
          videoState.compositeCtx,
          videoState.compositeCanvas.width,
          videoState.compositeCanvas.height,
          videoState.compositeBackground,
          { highResAxes: false }
        );
      } else {
        updateAxesOverlay();
      }
    } else {
      prevAnimCamPos.copy(camera.position);
      prevAnimCamUp.copy(camera.up);
      prevAnimTarget.copy(controls.target);
      controls.update();
      cameraMoved = prevAnimCamPos.distanceToSquared(camera.position) > 1.0e-12
        || prevAnimCamUp.distanceToSquared(camera.up) > 1.0e-12
        || prevAnimTarget.distanceToSquared(controls.target) > 1.0e-12;
      if (renderDirty || cameraMoved) {
        renderDirty = false;
        renderScene();
        updateAxesOverlay();
      }
      if (wasCameraMoving && !cameraMoved && !controlsInteracting) {
        syncCameraParamsToGuiIfIdle(true);
      }
      wasCameraMoving = cameraMoved;
    }
  } catch (err) {
    renderDirty = false;
    console.error("Render loop error", err);
    if (!animate.lastErrorAt || now - animate.lastErrorAt > 3000) {
      setStatus(`Rendering failed: ${err?.message || err}`, { level: "error" });
      animate.lastErrorAt = now;
    }
  } finally {
    renderLoopRunning = false;
  }
  if (videoState.active || controlsInteracting || cameraMoved || renderDirty) {
    scheduleRenderFrame();
  }
}

async function init() {
  syncCameraParamsFromCamera(false);
  bindViewWorkspace();
  bindExportPanelButtons();
  bindViewerCommands();
  bindDatasetLauncher();
  bindPanelLayoutControls();
  bindDataProbe();
  bindRadialTipDrag();
  updateLighting();
  updateBackgroundColor();
  applyTitleLayout();
  applyLegendLayout();
  applyExportPanelLayout();
  requestRender();

  const queryPath = getDatasetPathFromQuery();
  const secondaryQueryPath = getSecondaryDatasetPathFromQuery();
  if (queryPath) {
    params.datasetPath = queryPath;
    showDatasetLauncher(`Loading dataset: ${queryPath}`);
    const ok = await loadDatasetFromParams();
    if (!ok) {
      showDatasetLauncher("The requested dataset could not be loaded. Choose another source.");
      return;
    }
    if (secondaryQueryPath) {
      params.secondaryDatasetPath = normaliseDatasetRoot(secondaryQueryPath);
      await loadSecondaryDatasetFromParams();
    }
    return;
  }

  setStatus("Choose a converted dataset to begin.");
  showDatasetLauncher();
}

window.addEventListener("keydown", handleViewerKeyboardShortcut);

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  if (reason?.name === "AbortError") return;
  console.error("Unhandled viewer task", reason);
  setStatus(`A viewer task failed safely: ${reason?.message || reason || "unknown error"}`, { level: "error" });
});

renderer.domElement.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  setStatus("WebGL context was lost. Waiting for the browser to restore it...", { level: "error", scope: "WebGL recovery" });
});

renderer.domElement.addEventListener("webglcontextrestored", () => {
  void runViewerTask("WebGL recovery", async () => {
    for (const texture of surfaceTextures.values()) texture.dispose();
    surfaceTextures.clear();
    simulationTimeOverlay.resetContext?.();
    mollweideOverlay.resetContext?.();
    if (!metadata) return;
    await rebuildAllMeshes({ visibleOnly: true, reuseGeometry: false, includeHeavy: true });
    await loadFieldLines();
    updateVisibility();
    setStatus("WebGL context restored.");
  });
});

window.addEventListener("resize", () => {
  if (videoState.active || sequencePngExportActive) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  if (typeof controls.handleResize === "function") controls.handleResize();
  axesRenderer.setSize(120, 120);
  updateFieldLineVisuals();
  syncCameraParamsFromCamera(true);
  updateAxesOverlay();
  applyTitleLayout();
  applyLegendLayout();
  applyExportPanelLayout();
  requestRender();
});

init();

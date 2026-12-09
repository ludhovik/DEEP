// Code-level regressions against the actual viewer functions. Rendering and
// network objects are small test doubles; this is not a browser/GPU test suite.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { datasetPlacement, placementSummary } from "../src/dataset-placement.js";
import { SURFACE_TEXTURES } from "../src/surface-textures.js";
import { LongitudeAverageCache, longitudeDisplayField, volumeDisplayValue,
  longitudeFieldLabel, computeLongitudeAverage } from "../src/longitude-average.js";
import { createSliceSampler, createPolarSliceSampler, regularPoleField, stencilValue, appendSliceStencil, cachedSliceValue } from "../src/slice-sampling.js";
import { setSliceColours } from "../src/slice-colours.js";
import * as RealTHREE from "three";
import { fieldRadialDomain } from "../src/volume-domain.js";
import { isosurfaceLegendEntries, updateIsosurfaceLegend } from "../src/isosurface-legend.js";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { peakLineStrength, estimateTubeBytes, makeMagneticTubeGeometry, simplifyMagneticLine } from "../src/field-line-tubes.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { prepareTubeLines, executeGeometryJob, unpackGeometry } from "../src/geometry-jobs.js";
import { readResponseWithProgress } from "../src/work-progress.js";
import { simulationTimeLabel, TIME_BOX_POSITIONS } from "../src/simulation-time.js";
import { captureGuiFolders, restoreGuiFolders, mergeNamedView, portableView, validateView, validCameraPose, ViewJournal } from "../src/view-workspace.js";
import { sampleRadialSurface, surfaceRange } from "../src/mollweide.js";
import { buildSphericalIsosurface } from "../src/isosurface-geometry.js";
import { resolveLocalFilesystemPath } from "../vite.config.js";
import { dataUrlToBlob, makeStoredZip, makeSimplePdfFromJpegDataUrl, makeWebMVideoBlob } from "../src/export-encoders.js";
import {
  normaliseExternalDatasetReference,
  normaliseDatasetRoot as normaliseDatasetRootPath,
  parseLocalFilesystemPath,
  encodeLocalFilesystemPath,
  parseFolderSourcePath,
  fileFromDirectoryHandle,
  normaliseRepositoryPath,
  stripRepositoryDatasetPrefix,
  createRemoteRepositoryClient,
} from "../src/dataset-sources.js";
import {
  CUSTOM_COLOURMAP,
  colourMapNames,
  colourStops,
  cssHexToRgb,
  getColourStops as getBuiltinOrCustomStops,
  interpolateStops,
  colourMapColor,
  colourbarCssGradient,
} from "../src/colourmaps.js";
import {
  resolveExportBackground as resolveExportBgColor,
  isLightHexColor,
  exportIncludesOverlays as shouldCompositeExportOverlays,
  drawRoundedRectPath,
  drawColourbarGradient as drawExportGradient,
  drawExportColourbars as renderExportColourbars,
  drawExportAxesOverlay as renderExportAxesOverlay,
  compositeExportFrame as renderCompositeExportFrame,
  buildShareableViewerUrl,
  isShareableDatasetRoot,
} from "../src/export-pipeline.js";
import { sampleFieldAtPoint } from "../src/data-probe.js";
import { Window as HappyDomWindow } from "happy-dom";
import RealGUI from "lil-gui";
import { enhanceNumericControls } from "../src/numeric-controls.js";

const source = fs.readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
function definition(name) {
  const match = source.match(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(match, `Viewer function ${name} exists`);
  const code = source.slice(match.index, source.indexOf("\n}", match.index) + 2);
  return code + (source.includes(`function ${name}OnGrid(`) ? "\n" + definition(`${name}OnGrid`) : "");
}
function constant(name, end = ";") {
  const start = source.indexOf(`const ${name} = `);
  assert.ok(start >= 0, `Viewer constant ${name} exists`);
  return source.slice(start, source.indexOf(end, start) + end.length);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
class Geometry {
  constructor(field, value) {
    this.field = field;
    this.value = value;
    this.attributes = { position: { array: new Float32Array(9) } };
    this.disposed = false;
  }
  dispose() { this.disposed = true; }
}
class Color {
  constructor(value) { this.value = value; }
  set(value) { this.value = value; return this; }
}
class Material {
  constructor(options = {}) {
    Object.assign(this, options);
    this.color = options.color instanceof Color ? options.color : new Color(options.color);
    this.disposed = false;
  }
  dispose() { this.disposed = true; }
}
class Mesh {
  constructor(geometry, material) { this.geometry = geometry; this.material = material; this.userData = {}; this.scale = new RealTHREE.Vector3(1, 1, 1); }
}

function viewer() {
  const ctx = vm.createContext({
    createSliceSampler, createPolarSliceSampler, regularPoleField, stencilValue, appendSliceStencil, cachedSliceValue, setSliceColours,
    CUSTOM_COLOURMAP, colourMapNames, colourStops, cssHexToRgb, getBuiltinOrCustomStops, interpolateStops, colourMapColor, colourbarCssGradient,
    resolveExportBgColor, isLightHexColor, shouldCompositeExportOverlays, drawRoundedRectPath,
    drawExportGradient, drawColourbarGradient: drawExportGradient, renderExportColourbars, renderExportAxesOverlay, renderCompositeExportFrame,
    buildShareableViewerUrl, isShareableDatasetRoot,
    getColourStops: () => [[0, [0,0,0]], [1, [255,255,255]]],
    datasetPlacement, placementSummary, fieldSourceViews: new WeakMap(),
    simulationTimeLabel, TIME_BOX_POSITIONS, simulationTimeOverlay: { render() {} },
    syncOverlayFloaters() {},
    sampleRadialSurface, mollweideRange: surfaceRange, mollweideRequest: null,
    mollweideOverlay: { prepare: options => ({ width: 688, height: 456, options }), show() {}, clear() {}, render() {} },
    mollweideImageCache: new Map(), mollweideBuildPromises: new Map(), activeMollweideEntry: null,
    LongitudeAverageCache, longitudeDisplayField, volumeDisplayValue, longitudeFieldLabel,
    longitudeAverageCache: new LongitudeAverageCache(), meridianFieldControllers: [], phiAwareFieldControllers: [],
    fieldRadialDomain, isosurfaceLegendEntries, updateIsosurfaceLegend, isoLegendEl: null,
    colourbars: {}, URLSearchParams,
    console, DOMException, Response, Blob, AbortController, performance, TextEncoder, Float32Array, btoa, atob,
    SURFACE_TEXTURES, peakLineStrength, estimateTubeBytes, makeMagneticTubeGeometry, simplifyMagneticLine,
    viewerStatus: { clear: () => {}, version: 0 },
    geometryClient: { cancelAll() {} },
    workProgress: { begin: () => ({ update() {}, finish() {} }) },
    buildIsosurfaceInBackground: async (context, field, value) =>
      ctx.makeSphericalGridIsosurfaceMesh(field, value).geometry,
    buildTubeGeometriesInBackground: async () => null,
    prepareTubeLinesInBackground: async (selected, context) => prepareTubeLines({
      selected, settings: context.params, radius: Number(context.metadata.r_outer),
      limitBytes: ctx.tubeGeometryLimitMiB() * 1024 ** 2,
    }),
    window: { setInterval, clearInterval, setTimeout, clearTimeout },
    DEFAULT_DATASET_ROOT: "demo", DEFAULT_SECONDARY_DATASET_ROOT: "secondary",
    THREE: { Mesh, Color, MeshPhongMaterial: Material, DoubleSide: 2, NormalBlending: 1, NoBlending: 0 },
    metadata: { nr: 3, ntheta: 3, nphi: 4, r_inner: 0.35, r_outer: 1,
      fields: { ur: "ur.f32", Br: "Br.f32", T: "T.f32", C: "C.f32" } },
    coords: { r: [0.35, 0.7, 1], theta: [0.1, 1.5, 3.0], phi: [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2] },
    dataBasePath: "demo", datasetRootPath: "demo", secondaryDataset: null, initialDatasetView: null,
    activeDatasetFolderSource: null, datasetFolderSources: new Map(),
    datasetFolderSourceCounter: 0, datasetFolderSelectionInProgress: false,
    lastDatasetLoadError: "", datasetLoadInProgress: false, sequenceFrameLoading: false, datasetViewSaveInProgress: false,
    datasetRequestSignal: null, sequenceIndex: null,
    renderEpoch: 0, heavyCacheGeneration: 0, cacheAccessCounter: 0,
    heavyObjectCacheBytes: 0, dataCacheBytes: 0, fieldLineDataCacheBytes: 0,
    renderRequestVersions: new Map(), heavyCachePins: new Map(),
    isosurfaceObjectCache: new Map(), isosurfaceBuildPromises: new Map(),
    fieldLineObjectCache: new Map(), fieldLineBuildPromises: new Map(),
    dataCache: new Map(), dataCacheMeta: new Map(), jsonCache: new Map(), remoteRepositoryIndexCache: new Map(),
    fieldLineDataCache: new Map(), fieldLineDataCacheMeta: new Map(),
    fieldLineGroups: { shell: null, exterior: null },
    scene: { objects: new Set(), add(obj) { this.objects.add(obj); }, remove(obj) { this.objects.delete(obj); } },
    getActiveIsoClipOptions: () => null,
    setStatusSummary: () => {}, setStatus: () => {},
    syncCameraParamsFromCamera: () => {},
    hideColourbarForSlot: () => {}, setColourbarForSlot: () => {},
    hideFieldLineColourbar: () => {}, setFieldLineColourbar: () => {},
    setLineLegendMode: () => {}, updateLineMaterialResolution: () => {},
    getFieldLineRange: () => [0, 1],
    horizontalSliceRange: () => [-1, 1], rebuildGapFillers: async () => {},
    makeHorizontalSliceMesh: field => new Mesh(new Geometry(field), new Material()),
    normaliseDatasetRoot: root => root,
    normaliseExternalDatasetReference,
    normaliseDatasetRootPath,
    parseFolderSourcePath,
    fileFromDirectoryHandle,
    parseLocalFilesystemPath,
    encodeLocalFilesystemPath,
    normaliseRepositoryPath,
    stripRepositoryDatasetPrefix,
    refreshRepositoryLookup(rootPath) {
      const match = String(rootPath).match(/^(figshare|zenodo):([^/]+)(?:\/|$)/i);
      if (!match) return;
      const key = `${match[1].toLowerCase()}:${match[2]}`;
      ctx.remoteRepositoryIndexCache.delete(key);
      for (const path of ctx.jsonCache.keys()) if (path.startsWith(`${key}/`)) ctx.jsonCache.delete(path);
    },
    updateLighting: () => {}, updateBackgroundColor: () => {},
    applyCameraViewFromParams: () => {}, applyTitleLayout: () => {}, applyLegendLayout: () => {},
    applyExportPanelLayout: () => {}, buildGui: () => {}, updateVisibility: () => {},
    getAvailableColormapNames: () => ["blue-white-red", "viridis"],
    getCmbFieldNames: () => ["Br", "T", "C", "ur"],
    getEarthFieldNames: () => ["Br_Earth_lmax13"],
    PANEL_POSITIONS: new Set(["custom", "top-left", "left-center", "bottom-right"]),
    OPAQUE_OPACITY: 0.999,
    CUSTOM_COLOURMAP: "custom",
    fetchDatasetResource: async () => { throw new Error("Unexpected network request in unit test"); },
    readDatasetResponse: (response, method) => response[method](),
    releaseDatasetResponse: () => {},
    dataUrlForBase: (base, file) => `${base}/${file}`,
    loadField: async name => ({ name }),
    makeSphericalGridIsosurfaceMesh: (field, value, color, opacity) => {
      const mesh = new Mesh(new Geometry(field, value), new Material({ color, opacity }));
      mesh.userData.triangleCount = 1;
      return mesh;
    },
    makeFieldLineGroup: (lines, mode, selectedLines = lines) => {
      const group = new Mesh(new Geometry(mode), new Material({ linewidth: 2 }));
      group.userData.lines = selectedLines;
      group.traverse = callback => callback(group);
      return group;
    },
  });
  ctx.datasetGroup = ctx.scene;
  ctx.datasetGroup.scale = new RealTHREE.Vector3(1, 1, 1);
  for (const name of ["cmbMesh", "icbMesh", "radialSurfaceMesh", "equatorMesh", "equator2Mesh", "meridianMesh", "meridian2Mesh", "earthMesh", "isoPositiveMesh", "isoNegativeMesh", "equatorFillerMesh", "equator2FillerMesh", "meridianFillerMesh", "meridian2FillerMesh"]) ctx[name] = null;
  vm.runInContext(constant("TUBE_MEMORY_LIMITS"), ctx);
  vm.runInContext(constant("params", "\n};") + "\nglobalThis.params = params;", ctx);
  for (const name of ["VIEW_STATE_PREFIX", "LEGACY_VIEW_STATE_PREFIX", "VIEW_STATE_EXCLUDED_PARAMS", "VIEW_STATE_PARAM_TYPES", "DEFAULT_VIEW_PARAMS", "VIEW_STATE_SCALE_KEYS", "VIEW_STATE_NUMBER_LIMITS", "DATASET_FIELD_PARAM_KEYS", "DATASET_VIEW_FILENAME", "DATASET_VIEW_TIMEOUT_MS", "MAX_DATASET_VIEW_CODE_LENGTH", "DATASET_FETCH_TIMEOUT_MS"]) {
    vm.runInContext(constant(name), ctx);
  }
  Object.assign(ctx.params, { showIsosurfaces: true, showIsoNegative: false });
  for (const name of [
    "displayBoundaryName", "resolveFieldUnit", "datasetLengthScale", "updateDisplayScale", "updateCameraClipping", "renderScene",
    "sourceWithPrimary", "fieldViewForSource", "fieldSourceGrid", "withFieldGrid", "fieldPlacementScale", "placeFieldMesh", "meshMatchesFieldGrid",
    "fieldDisplayDomain", "refreshIsosurfaceLegend", "clamp", "formatBytes", "roundedCacheNumber", "captureRenderContext", "renderContextIsCurrent",
    "withCapturedRenderContext", "renderSignature", "beginRenderRequest", "renderRequestIsCurrent",
    "invalidateRenderRequests", "loadForRender", "pinHeavyCacheEntry", "isEffectivelyOpaque", "applyOpacityAndDepth",
    "normaliseDatasetLabel", "secondaryPrefix", "isSecondaryFieldName", "rawSecondaryFieldName", "prefixedSecondaryFieldName",
    "resolveFieldSource", "getPrimaryVolumeFieldNames", "getSecondaryVolumeFieldNames", "getVolumeFieldNames",
    "getMollweideFieldNames", "rebuildMollweide", "ensureMollweideCacheEntry", "buildMollweideImage",
    "normaliseScalarFieldMetadata", "canonicalScalarFieldName", "migrateLegacyScalarFieldName",
    "normalizePhi", "isAngleInCCWSector", "getFourSectorBoundaries", "getSectorIndexForPhi", "shouldKeepSurfaceCellForClip",
    "meridianSidesAreIndependent", "syncLinkedMeridianSide", "meridianFieldSummary", "meridianDisplayLabel",
    "loadDisplayField", "loadMeridianDisplayField", "phiCalculation", "getDisplayFieldLabel", "getMeridianFieldLabel",
    "getPhiAverageOptionEntries", "getVolumeFieldOptions", "getCmbFieldOptions", "getMollweideFieldOptions", "getMeridianFieldOptions",
    "refreshPhiAverageSelections",
    "getIsosurfaceObjectCacheKey", "getFieldLineObjectCacheKey", "buildIsosurfaceObjectCacheEntry",
    "ensureIsosurfaceObjectCacheEntry", "detachActiveIsosurfaces", "rebuildIsosurfaces", "makeIsoMaterial",
    "geometryMemoryBytes", "object3DMemoryBytes", "isActiveIsosurfaceEntry", "isActiveFieldLineEntry",
    "removeIsosurfaceCacheEntry", "removeFieldLineObjectCacheEntry", "enforceCacheMemoryLimit", "cacheLimitBytes", "totalCacheBytes",
    "disposeMeshResources", "disposeFieldLineGroupResources", "detachActiveFieldLineGroups", "disposeHeavyPlaybackCaches",
    "primaryGridSignature", "sameGridSignature", "sameCoordinateArrays", "samePlaybackGrid",
    "uniformDatasetCoordinates", "validateDatasetCoordinates", "validateDatasetMetadata", "loadCoordinatesForBase",
    "validFieldForState", "applySnapshotParam", "collectViewState", "encodeViewState", "decodeViewState",
    "getAvailableFieldLineModes", "updateOpacities", "preloadHeavyObjectsForFrame",
    "assertVisibleFrameFields", "loadFrameByIndex", "rebuildEquator", "disposeObject", "fetchFieldLineFile",
    "getFieldLineFilename", "loadLinesForMode", "inferLineType", "fieldLinePairKey", "selectFieldLinesByStride",
    "buildFieldLineObjectCacheEntry", "ensureFieldLineObjectCacheEntry", "loadFieldLines", "updateFieldLineVisuals",
    "tubeGeometryLimitMiB", "checkTubeGeometryBudget", "checkFieldLineEntryBudget", "addTubeMemoryControls",
    "applyViewStateParams", "applyDefaultDatasetView", "refreshViewPresentation", "applyViewState", "loadDatasetViewState",
    "configureSurfaceUnderside", "getSurfaceClipOptions", "updateEarthSurface", "ensureEarthTexture", "updateSurfaceAttribution",
    "viewStateBlob", "writeDatasetViewFile", "saveViewStateCode", "downloadViewStateCode",
    "captureDatasetState", "restoreDatasetState", "loadDatasetFromParams",
  ]) vm.runInContext(definition(name), ctx);
  for (const name of ["fieldSliceSampler", "sliceRange", "meridianHalfRange"]) vm.runInContext(definition(name), ctx);
  return ctx;
}

function presetCode(ctx, values = {}) {
  return ctx.encodeViewState({ version: 2, scope: "view-only", params: values });
}

function mapViewer() {
  const ctx = viewer(), maps = [];
  ctx.params.showMollweide = true;
  ctx.params.mollweideField = "T";
  ctx.getColourStops = () => [];
  ctx.interpolateStops = () => [0,0,0];
  ctx.mollweideOverlay.show = canvas => maps.push(canvas.options);
  ctx.loadField = async () => Float32Array.from(ctx.coords.r.flatMap(r => Array(12).fill(r)));
  return { ctx, maps };
}

test("Mollweide volume radius and stored surfaces update directly with independent scales", async () => {
  const { ctx, maps } = mapViewer();
  ctx.params.mollweideRadius = .5;
  await ctx.rebuildMollweide();
  assert.ok(maps[0].values.every(value => Math.abs(value - .5) < 1e-6));
  assert.match(maps[0].title, /r\/ro = 0.5/);
  ctx.params.mollweideRadius = .8;
  await ctx.rebuildMollweide();
  assert.ok(maps[1].values.every(value => Math.abs(value - .8) < 1e-6));
  ctx.metadata.surface_fields = { map: { file: "map.f32", surface: "cmb" } };
  ctx.params.mollweideField = "map"; ctx.params.mollweideScale = "minmax";
  ctx.loadFloat32ForBase = async (base, file, count) => {
    assert.equal(file, "map.f32"); assert.equal(count, 12);
    return Float32Array.from({ length: count }, (_, i) => i);
  };
  await ctx.rebuildMollweide();
  assert.match(maps[2].title, /cmb surface/);
  assert.deepEqual(Array.from(maps[2].range), [0,11]);
  assert.ok(ctx.getMollweideFieldNames().includes("map"));
  assert.equal(ctx.validFieldForState("mollweideField", "map"), true);
});

test("late Mollweide reads cannot overwrite another field, hidden map or switched dataset", async () => {
  const { ctx, maps } = mapViewer();
  const old = deferred();
  ctx.loadField = name => name === "T" ? old.promise : Promise.resolve(new Float32Array(36).fill(2));
  const pending = ctx.rebuildMollweide();
  ctx.params.mollweideField = "Br";
  await ctx.rebuildMollweide();
  old.resolve(new Float32Array(36).fill(1)); await pending;
  assert.equal(maps.length, 1); assert.match(maps[0].title, /^Br/);
  const request = ctx.mollweideRequest;
  ctx.params.showMollweide = false;
  assert.equal(ctx.renderRequestIsCurrent(request), false);
  ctx.params.showMollweide = true; ctx.invalidateRenderRequests();
  assert.equal(ctx.renderRequestIsCurrent(request), false);
});

test("Mollweide settings and surface selections survive saved views", () => {
  const ctx = cameraViewer();
  ctx.metadata.surface_fields = { map: { file: "map.f32", surface: "earth" } };
  const settings = { showMollweide: true, mollweideField: "map", mollweideRadius: .62,
    mollweideLongitude: -80, mollweideScale: "manual", mollweideMin: -3, mollweideMax: 8,
    mollweideWidth: .42, mollweidePosition: "custom", mollweideX: .27, mollweideY: .63, mollweideGraticule: false,
    simulationTimePosition: "custom", simulationTimeX: .31, simulationTimeY: .81, simulationTimeSize: 43 };
  Object.assign(ctx.params, settings);
  const saved = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  ctx.applyDefaultDatasetView(); ctx.applyViewStateParams(saved);
  for (const [key, value] of Object.entries(settings)) assert.equal(ctx.params[key], value, key);
  assert.equal(ctx.applySnapshotParam("mollweideRadius", -1), false);
  assert.equal(ctx.applySnapshotParam("mollweideField", "missing"), false);
});

test("sequence mesh refresh awaits the visible Mollweide map", async () => {
  const { ctx, maps } = mapViewer();
  for (const key of ["showCMB", "showICB", "showRadialSurface", "showEquator", "showEquator2",
    "showMeridian", "showMeridian2", "showEarthSurface", "showIsosurfaces"]) ctx.params[key] = false;
  ctx.updateVisibility = () => {};
  vm.runInContext(definition("rebuildAllMeshes"), ctx);
  await ctx.rebuildAllMeshes();
  assert.equal(maps.length, 1);
  ctx.invalidateRenderRequests(); ctx.dataBasePath = "next-frame";
  ctx.loadField = async () => new Float32Array(36).fill(7);
  await ctx.rebuildAllMeshes();
  assert.equal(maps.length, 2); assert.equal(maps[1].values[0], 7);
  assert.equal(ctx.renderRequestIsCurrent(ctx.mollweideRequest), true);
});

test("sequence preloading prepares volume and surface maps and playback reuses them", async () => {
  for (const surface of [false, true]) {
    const { ctx, maps } = mapViewer();
    for (const key of ["showCMB", "showICB", "showRadialSurface", "showEquator", "showEquator2",
      "showMeridian", "showMeridian2", "showEarthSurface", "showIsosurfaces", "showFieldLines"]) ctx.params[key] = false;
    if (surface) {
      ctx.metadata.surface_fields = { map: { surface: "cmb", file: "surface.f32" } };
      ctx.params.mollweideField = "map";
    }
    const firstMeta = { ...ctx.metadata }, secondMeta = { ...ctx.metadata };
    const metadataByPath = { "demo/frames/0": firstMeta, "demo/frames/1": secondMeta };
    const originalMetadata = ctx.metadata;
    ctx.sequenceIndex = { frames: [{ path: "frames/0" }, { path: "frames/1" }] };
    ctx.sequenceFrameBasePathForRoot = (root, frame) => `${root}/${frame.path}`;
    ctx.loadMetadataForBase = async base => metadataByPath[base];
    ctx.loadCoordinatesForBase = async () => ctx.coords;
    ctx.refreshSequenceControllers = () => {};
    ctx.document = { hidden: true }; ctx.videoState = { offline: true };
    const arrays = new Map(); let reads = 0, paints = 0;
    ctx.loadFloat32ForBase = async (base, file, count) => {
      const key = `${base}/${file}`;
      if (!arrays.has(key)) { reads++; arrays.set(key, new Float32Array(count).fill(base.endsWith("1") ? 7 : 3)); }
      return arrays.get(key);
    };
    ctx.loadField = name => ctx.loadFloat32ForBase(ctx.dataBasePath, ctx.metadata.fields[name], 36);
    ctx.mollweideOverlay.prepare = options => { paints++; return { width: 688, height: 456, options }; };
    for (const name of ["normaliseSequencePlaybackRange", "sequenceFrameInPlaybackRange", "sequenceFrameAtRangeOffset",
      "sequencePreloadFrameCount", "getPreloadFieldRequests", "preloadSequenceFrames"])
      vm.runInContext(definition(name), ctx);
    await ctx.preloadSequenceFrames({ frameCount: 2 });
    assert.equal(reads, 2); assert.equal(paints, 2); assert.equal(maps.length, 0);
    assert.equal(ctx.metadata, originalMetadata); assert.equal(ctx.dataBasePath, "demo");
    assert.equal(ctx.mollweideImageCache.size, 2);
    ctx.dataBasePath = "demo/frames/1"; ctx.metadata = secondMeta;
    await ctx.rebuildMollweide();
    assert.equal(reads, 2); assert.equal(paints, 2); assert.equal(maps[0].values[0], 7);
    const request = ctx.mollweideRequest;
    Object.assign(ctx.params, { mollweidePosition: "custom", mollweideX: .3, mollweideY: .7, mollweideWidth: .51 });
    assert.equal(ctx.renderRequestIsCurrent(request), true);
    await ctx.rebuildMollweide();
    assert.equal(paints, 2, "Moving/resizing must not invalidate the preloaded map");
    ctx.params.mollweideLongitude = 45;
    await ctx.rebuildMollweide();
    assert.equal(reads, 2); assert.equal(paints, 3, "Map content settings must invalidate prepared images");
  }
});

test("map preloads share the cache budget and cache clearing cancels pending preparation", async () => {
  const { ctx } = mapViewer();
  const bytes = 688 * 456 * 4;
  ctx.cacheLimitBytes = () => bytes * 2;
  for (let i = 0; i < 4; i++) {
    const context = ctx.captureRenderContext(`frame${i}`);
    await ctx.ensureMollweideCacheEntry(context);
  }
  assert.equal(ctx.mollweideImageCache.size, 2);
  assert.equal(ctx.heavyObjectCacheBytes, bytes * 2);
  const gate = deferred(); ctx.loadField = () => gate.promise;
  const pending = ctx.ensureMollweideCacheEntry(ctx.captureRenderContext("pending"));
  ctx.disposeHeavyPlaybackCaches();
  gate.resolve(new Float32Array(36));
  await assert.rejects(pending, error => error.name === "AbortError");
  assert.equal(ctx.mollweideImageCache.size, 0);
  assert.equal(ctx.mollweideBuildPromises.size, 0);
  assert.equal(ctx.heavyObjectCacheBytes, 0);
});

test("all middle presets and dragged overlay coordinates round-trip in saved views", () => {
  const ctx = cameraViewer();
  for (const position of TIME_BOX_POSITIONS) {
    Object.assign(ctx.params, { simulationTimePosition: position, mollweidePosition: position });
    const saved = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
    ctx.applyDefaultDatasetView(); ctx.applyViewStateParams(saved);
    assert.equal(ctx.params.simulationTimePosition, position);
    assert.equal(ctx.params.mollweidePosition, position);
  }
  assert.equal(ctx.applySnapshotParam("simulationTimeX", 2), false);
  assert.equal(ctx.applySnapshotParam("mollweideY", -1), false);
});

test("duplicate scalar choices disappear for old primary and secondary bundles without mutating their metadata", () => {
  const ctx = viewer();
  const old = { fields: { Cnom0: "Cnom0.f32", C_nom0: "duplicate.f32", Comp_nom0: "legacy-comp.f32", C: "C.f32" },
    ranges: { Cnom0: { min: -1 }, C_nom0: { min: -2 }, Comp_nom0: { min: -3 } } };
  ctx.metadata = ctx.normaliseScalarFieldMetadata(old);
  ctx.secondaryDataset = { metadata: ctx.normaliseScalarFieldMetadata(old) };
  ctx.params.secondaryDatasetLabel = "D2";
  assert.deepEqual(Array.from(ctx.getVolumeFieldNames()), ["Cnom0", "C", "Compnom0", "D2:Cnom0", "D2:C", "D2:Compnom0"]);
  assert.equal(ctx.metadata.fields.Cnom0, "Cnom0.f32");
  assert.equal(ctx.metadata.fields.Compnom0, "legacy-comp.f32");
  assert.equal(ctx.metadata.ranges.Cnom0.min, -1);
  assert.equal(ctx.metadata.ranges.Compnom0.min, -3);
  assert.equal(old.fields.C_nom0, "duplicate.f32");
  assert.deepEqual(ctx.normaliseScalarFieldMetadata(ctx.metadata), ctx.metadata);
});

test("version-2 composition C_nom0 remains a canonical viewer field", () => {
  const ctx = viewer();
  const current = { scalar_naming_version: 2,
    fields: { T: "T_volume.f32", C: "C_volume.f32", C_nom0: "C_nom0_volume.f32" } };
  assert.equal(ctx.normaliseScalarFieldMetadata(current), current);
  ctx.metadata = current;
  assert.equal(ctx.canonicalScalarFieldName("C_nom0"), "C_nom0");
});

test("legacy scalar selections in view codes map to canonical primary and secondary fields", () => {
  const ctx = viewer();
  ctx.metadata.fields = { Cnom0: "Cnom0.f32", Compnom0: "Compnom0.f32" };
  ctx.secondaryDataset = { metadata: ctx.metadata };
  ctx.params.secondaryDatasetLabel = "D2";
  const code = presetCode(ctx, { equatorField: "C_nom0", meridianField: "D2:Comp_nom0", isoField: "Comp_nom0" });
  assert.equal(ctx.applyViewStateParams(ctx.decodeViewState(code)).length, 0);
  assert.equal(ctx.params.equatorField, "Cnom0");
  assert.equal(ctx.params.meridianField, "D2:Compnom0");
  assert.equal(ctx.params.isoField, "Compnom0");
  assert.equal(ctx.canonicalScalarFieldName("grad_rC_full"), "grad_rC_full");
});

test("legacy scalar view names migrate by meaning for naming-version-2 bundles", () => {
  const ctx = viewer();
  ctx.metadata = {
    scalar_naming_version: 2,
    fields: {
      T: "T_volume.f32", C: "C_volume.f32",
      T_nom0: "T_nom0_volume.f32", C_nom0: "C_nom0_volume.f32",
      grad_sT: "grad_sT_volume.f32", grad_sT_nom0: "grad_sT_nom0_volume.f32",
      grad_sC: "grad_sC_volume.f32", grad_sC_nom0: "grad_sC_nom0_volume.f32",
      N2: "N2_volume.f32", N2_nom0: "N2_nom0_volume.f32",
    },
  };
  const legacy = ctx.decodeViewState(presetCode(ctx, {
    equatorField: "C", equator2Field: "Comp",
    meridianField: "grad_sC_full", meridianLeftField: "grad_sC",
    meridian2Field: "grad_sComp_full", meridian2LeftField: "grad_sComp",
    isoField: "N2_full",
  }));
  assert.deepEqual(Array.from(ctx.applyViewStateParams(legacy)), []);
  assert.equal(ctx.params.equatorField, "T");
  assert.equal(ctx.params.equator2Field, "C");
  assert.equal(ctx.params.meridianField, "grad_sT");
  assert.equal(ctx.params.meridianLeftField, "grad_sT_nom0");
  assert.equal(ctx.params.meridian2Field, "grad_sC");
  assert.equal(ctx.params.meridian2LeftField, "grad_sC_nom0");
  assert.equal(ctx.params.isoField, "N2");
  assert.equal(ctx.collectViewState().scalarNamingVersion, 2);
});

test("older view codes mirror each meridian setting to its new left half", () => {
  const ctx = viewer();
  ctx.metadata.fields = { C: "C.f32", Br: "Br.f32" };
  const old = ctx.decodeViewState(presetCode(ctx, {
    meridianField: "Br", meridianScale: "manual", meridianMin: -4,
    meridianMax: 7, meridianColormap: "viridis", meridianOpacity: .35,
    meridian2Field: "C", meridian2Colormap: "viridis",
  }));
  assert.deepEqual(Array.from(ctx.applyViewStateParams(old)), []);
  assert.equal(ctx.params.meridianLeftField, "Br");
  assert.equal(ctx.params.meridianLeftScale, "manual");
  assert.equal(ctx.params.meridianLeftMin, -4);
  assert.equal(ctx.params.meridianLeftMax, 7);
  assert.equal(ctx.params.meridianLeftColormap, "viridis");
  assert.equal(ctx.params.meridianLeftOpacity, .35);
  assert.equal(ctx.params.meridian2LeftField, "C");
  assert.equal(ctx.params.meridian2LeftColormap, "viridis");
  assert.equal(ctx.params.meridianIndependentSides, false);
  assert.equal(ctx.params.meridian2IndependentSides, false);
  const roundTrip = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  assert.equal(roundTrip.params.meridianLeftField, "Br");
});

test("meridian halves are linked by default and preserve explicit independent legacy views", () => {
  const ctx = viewer();
  ctx.metadata.fields = { C: "C.f32", Br: "Br.f32" };
  ctx.params.meridianField = "Br";
  ctx.params.meridianLeftField = "C";
  ctx.params.meridianLeftColormap = "viridis";
  ctx.syncLinkedMeridianSide("meridian");
  assert.equal(ctx.params.meridianLeftField, "Br");
  assert.equal(ctx.params.meridianLeftColormap, ctx.params.meridianColormap);
  assert.equal(ctx.meridianFieldSummary("meridian"), "Br");

  const split = ctx.decodeViewState(presetCode(ctx, {
    meridianField: "C", meridianLeftField: "Br",
    meridianColormap: "blue-white-red", meridianLeftColormap: "viridis",
  }));
  assert.deepEqual(Array.from(ctx.applyViewStateParams(split)), []);
  assert.equal(ctx.params.meridianIndependentSides, true);
  assert.equal(ctx.params.meridianLeftField, "Br");
  assert.equal(ctx.meridianFieldSummary("meridian"), "C/Br");
  assert.deepEqual(Array.from(ctx.applyViewStateParams({ backgroundColor: "#112233" })), []);
  assert.equal(ctx.params.meridianIndependentSides, true,
    "an unrelated partial view must not relink an existing split meridian");
});

function meridianViewer() {
  const ctx = viewer();
  ctx.params.showMeridian = ctx.params.showMeridian2 = true;
  ctx.meridianRange = ctx.meridianHalfRange = () => [-1, 1];
  ctx.makeSplitMeridionalSliceGroup = (right, left, phi, settings) => {
    const mesh = new Mesh(new Geometry(right.name, left.name), new Material());
    mesh.userData.settings = settings;
    return mesh;
  };
  for (const name of ["rebuildMeridian", "rebuildMeridian2"]) vm.runInContext(definition(name), ctx);
  return ctx;
}

test("four calculator outputs appear as meridional variables and refresh labels and disabled selections", () => {
  const ctx = viewer();
  ctx.params.phiAvgCount = 4;
  const options = ctx.getMeridianFieldOptions();
  assert.equal(options["φ1: ⟨T⟩φ"], "PHI:1");
  assert.equal(options["φ4: ⟨Br⟩φ"], "PHI:4");
  ctx.params.meridianIndependentSides = true;
  ctx.params.meridianField = "PHI:1";
  ctx.params.meridianLeftField = "PHI:4";
  let displayed;
  ctx.meridianFieldControllers.push({ options(value) { displayed = value; return this; }, updateDisplay() {} });
  ctx.params.phiAvg1Field = "ur";
  ctx.params.phiAvg1Mode = "fluctuation";
  ctx.refreshPhiAverageSelections();
  assert.equal(displayed["φ1: ur − ⟨ur⟩φ"], "PHI:1");
  assert.equal(ctx.params.meridianField, "PHI:1", "source edits preserve the chosen output slot");
  ctx.params.phiAvgCount = 1;
  ctx.refreshPhiAverageSelections();
  assert.equal(ctx.params.meridianLeftField, "Br", "disabled outputs fall back to their source variable");
  assert.equal(ctx.getVolumeFieldNames().includes("PHI:1"), false, "calculator views do not masquerade as stored volumes");
});

test("calculator definitions and four selected halves round-trip independent of saved property order", () => {
  const ctx = viewer();
  ctx.applyViewStateParams({ version: 2, cameraLengthUnit: "r_outer", params: {
    meridianField: "PHI:1", meridianLeftField: "PHI:2", meridianIndependentSides: true,
    meridian2Field: "PHI:3", meridian2LeftField: "PHI:4", meridian2IndependentSides: true,
    phiAvg4Mode: "fluctuation", phiAvg4Field: "ur", phiAvgCount: 4,
    phiAvg1Field: "Br", phiAvg2Field: "C", phiAvg3Field: "T",
  } });
  const restored = viewer();
  restored.applyViewStateParams(ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState())));
  assert.equal(restored.params.meridian2LeftField, "PHI:4");
  assert.equal(restored.params.phiAvg4Field, "ur");
  assert.equal(restored.params.phiAvg4Mode, "fluctuation");
  assert.equal(restored.params.meridianIndependentSides, true);
  restored.applyViewStateParams({ phiAvgCount: 1 });
  assert.equal(restored.params.meridianField, "PHI:1");
  assert.equal(restored.params.meridian2LeftField, "ur");
  assert.equal(restored.applySnapshotParam("phiAvgCount", 5), false);
  assert.equal(restored.applySnapshotParam("phiAvg1Field", "PHI:1"), false);
  assert.equal(restored.applySnapshotParam("phiAvg1Mode", "invalid"), false);
  restored.applyViewStateParams({ version: 2, params: { meridianField: "T" } });
  assert.equal(restored.params.phiAvgCount, 0, "older full views keep their ordinary slices");
});

test("both meridians update averages, fluctuations and independent halves on the first calculator edit", async () => {
  for (const [slot, rebuild] of [["meridian", "rebuildMeridian"], ["meridian2", "rebuildMeridian2"]]) {
    const ctx = meridianViewer();
    const thermal = Float32Array.from({ length: 36 }, (_, i) => 6 + 2 * Math.cos(i % 4 * Math.PI / 2));
    const magnetic = Float32Array.from(thermal, value => value + 10);
    ctx.loadField = async name => name === "Br" ? magnetic : thermal;
    let reductions = 0;
    ctx.runGeometryJob = async (type, payload) => { reductions++; return executeGeometryJob(type, payload); };
    ctx.makeSplitMeridionalSliceGroup = (right, left) => {
      const mesh = new Mesh(new Geometry(), new Material());
      mesh.right = right; mesh.left = left; return mesh;
    };
    ctx.params.phiAvgCount = 2;
    ctx.params[`${slot}Field`] = "PHI:1";
    await ctx[rebuild]();
    let mesh = ctx[`${slot}Mesh`];
    assert.equal(volumeDisplayValue(mesh.right, 0), 6);
    assert.equal(mesh.right, mesh.left);
    ctx.params.phiAvg1Mode = "fluctuation";
    await ctx[rebuild]();
    mesh = ctx[`${slot}Mesh`];
    assert.equal(volumeDisplayValue(mesh.right, 0), 2);
    assert.equal(volumeDisplayValue(mesh.left, 2), -2);
    assert.equal(reductions, 1, "switching operation reuses the source mean");
    ctx.params[`${slot}IndependentSides`] = true;
    ctx.params[`${slot}LeftField`] = "PHI:2";
    await ctx[rebuild]();
    mesh = ctx[`${slot}Mesh`];
    assert.equal(volumeDisplayValue(mesh.right, 0), 2);
    assert.equal(volumeDisplayValue(mesh.left, 2), 16);
    ctx.params.phiAvg1Field = "Br";
    ctx.params.phiAvg1Mode = "mean";
    await ctx[rebuild]();
    assert.equal(volumeDisplayValue(ctx[`${slot}Mesh`].right, 0), 16);
    assert.equal(reductions, 2);
  }
});

test("late reductions cannot overwrite a newer calculator source or operation", async () => {
  const ctx = meridianViewer(), pending = deferred();
  const thermal = new Float32Array(36).fill(6), magnetic = new Float32Array(36).fill(16);
  ctx.loadField = async name => name === "Br" ? magnetic : thermal;
  ctx.runGeometryJob = (type, payload) => payload.field === thermal
    ? pending.promise : Promise.resolve(executeGeometryJob(type, payload));
  ctx.makeSplitMeridionalSliceGroup = right => {
    const mesh = new Mesh(new Geometry(), new Material()); mesh.right = right; return mesh;
  };
  ctx.params.phiAvgCount = 1;
  ctx.params.meridianField = "PHI:1";
  const stale = ctx.rebuildMeridian();
  await new Promise(resolve => setImmediate(resolve));
  ctx.params.phiAvg1Field = "Br";
  ctx.params.phiAvg1Mode = "fluctuation";
  await ctx.rebuildMeridian();
  const current = ctx.meridianMesh;
  assert.equal(volumeDisplayValue(current.right, 0), 0);
  pending.resolve(new Float64Array(9).fill(6));
  await stale;
  assert.equal(ctx.meridianMesh, current);
  assert.equal(current.geometry.disposed, false);
});

test("both visible meridians refresh fields, colour maps, and linked/independent halves on the first change", async () => {
  for (const [slot, rebuild] of [["meridian", "rebuildMeridian"], ["meridian2", "rebuildMeridian2"]]) {
    const ctx = meridianViewer(), meshKey = `${slot}Mesh`;
    await ctx[rebuild]();
    const initial = ctx[meshKey];
    ctx.params[`${slot}Field`] = "Br";
    await ctx[rebuild]();
    assert.notEqual(ctx[meshKey], initial, "A field change replaces the displayed cut immediately");
    assert.equal(initial.geometry.disposed, true);
    assert.equal(ctx[meshKey].geometry.field, "Br");
    assert.equal(ctx[meshKey].geometry.value, "Br");
    ctx.params[`${slot}Colormap`] = "viridis";
    await ctx[rebuild]();
    assert.equal(ctx[meshKey].userData.settings.right.colormap, "viridis");
    assert.equal(ctx[meshKey].userData.settings.left.colormap, "viridis");
    ctx.params[`${slot}IndependentSides`] = true;
    ctx.params[`${slot}LeftField`] = "C";
    await ctx[rebuild]();
    assert.equal(ctx[meshKey].geometry.field, "Br");
    assert.equal(ctx[meshKey].geometry.value, "C");
    ctx.params[`${slot}Field`] = "ur";
    await ctx[rebuild]();
    assert.equal(ctx[meshKey].geometry.field, "ur");
    assert.equal(ctx[meshKey].geometry.value, "C");
    ctx.params[`${slot}IndependentSides`] = false;
    await ctx[rebuild]();
    assert.equal(ctx[meshKey].geometry.value, "ur", "Relinking halves updates the left field immediately");
    assert.equal(ctx[meshKey].visible, true);
    assert.ok(ctx.scene.objects.has(ctx[meshKey]));
  }
});

test("late field reads cannot replace a newer meridian selection", async () => {
  for (const [slot, rebuild] of [["meridian", "rebuildMeridian"], ["meridian2", "rebuildMeridian2"]]) {
    const ctx = meridianViewer(), oldRead = deferred();
    ctx.loadField = name => name === "Br" ? oldRead.promise : Promise.resolve({name});
    ctx.params[`${slot}Field`] = "Br";
    const oldRequest = ctx[rebuild]();
    ctx.params[`${slot}Field`] = "ur";
    await ctx[rebuild]();
    const current = ctx[`${slot}Mesh`];
    assert.equal(current.geometry.field, "ur");
    oldRead.resolve({name:"Br"});
    await oldRequest;
    assert.equal(ctx[`${slot}Mesh`], current);
    assert.equal(current.geometry.disposed, false);
  }
});

test("front and rear choose opposite CMB sectors between two meridians", () => {
  const ctx = viewer();
  const options = {
    enabled: true, mode: "between-meridians-behind", hasTwoPlanes: true,
    phiA: 0, phiB: Math.PI / 2, side: "positive",
  };
  assert.equal(ctx.shouldKeepSurfaceCellForClip(Math.PI / 2, Math.PI / 4, options), false);
  assert.equal(ctx.shouldKeepSurfaceCellForClip(Math.PI / 2, Math.PI, options), true);
  options.side = "negative";
  assert.equal(ctx.shouldKeepSurfaceCellForClip(Math.PI / 2, Math.PI / 4, options), true);
  assert.equal(ctx.shouldKeepSurfaceCellForClip(Math.PI / 2, Math.PI, options), false);
});

function surfaceViewer() {
  const ctx = viewer(), loads = [], elements = new Map();
  const element = () => ({ style: {}, children: [], textContent: "",
    replaceChildren(...children) { this.children = children; } });
  Object.assign(ctx, {
    surfaceTextures: new Map(), surfaceTexturePromises: new Map(), SURFACE_TEXTURE_CACHE_SIZE: 3,
    renderer: { capabilities: { getMaxAnisotropy: () => 16 } },
    appPublicUrl: path => `https://example.test/DEEP/${path}`,
    document: {
      getElementById: id => elements.get(id), createElement: element,
      createTextNode: text => ({ textContent: text }),
      body: { appendChild: node => elements.set(node.id, node) },
    },
    getActiveCmbClipOptions: () => null,
    makeEarthSurfaceMesh: (radius, opacity, texture, longitude) => {
      const obj = new Mesh(new Geometry(radius, longitude), new Material({ opacity, map: texture.clone() }));
      return obj;
    },
    THREE: { ...RealTHREE, TextureLoader: class {
      setCrossOrigin() {}
      load(url, resolve, _progress, reject) { loads.push({ url, resolve, reject }); }
    } },
  });
  ctx.params.showEarthSurface = true;
  return { ctx, loads, elements };
}

test("all planet selections survive view-code round trips without loading a different dataset", () => {
  const ctx = viewer();
  for (const body of Object.keys(SURFACE_TEXTURES)) {
    ctx.params.earthTextureBody = body;
    ctx.params.earthLongitudeDeg = 42;
    ctx.params.earthRadiusScale = 1.2;
    const snapshot = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
    ctx.params.earthTextureBody = "earth";
    ctx.applyViewStateParams(snapshot);
    assert.equal(ctx.params.earthTextureBody, body);
    assert.equal(ctx.params.earthRadiusScale, 1.2);
    assert.equal(ctx.params.earthLongitudeDeg, 42);
    assert.equal(ctx.dataBasePath, "demo");
    assert.equal(ctx.params.earthField, "Br_Earth_lmax13");
  }
  assert.equal(ctx.applySnapshotParam("earthTextureBody", "unknown"), false);
  assert.equal(ctx.applySnapshotParam("earthTextureBody", "__proto__"), false);
  assert.equal(ctx.applySnapshotParam("earthTextureBody", "constructor"), false);
});

test("older full view codes select Earth while partial changes preserve the selected body", () => {
  const ctx = viewer();
  ctx.params.earthTextureBody = "mars";
  ctx.applyViewStateParams({ earthOpacity: 0.5 });
  assert.equal(ctx.params.earthTextureBody, "mars");
  ctx.applyViewStateParams({ version: 2, scope: "view-only", params: { earthOpacity: 0.7 } });
  assert.equal(ctx.params.earthTextureBody, "earth");
});

test("rapid body changes display only the latest requested image and its matching credit", async () => {
  const { ctx, loads, elements } = surfaceViewer();
  ctx.params.earthTextureBody = "mars";
  const first = ctx.updateEarthSurface();
  ctx.params.earthTextureBody = "moon";
  const second = ctx.updateEarthSurface();
  assert.match(loads[0].url, /\/DEEP\/assets\/surfaces\/mars.jpg$/);
  const moon = new RealTHREE.Texture();
  loads[1].resolve(moon);
  await second;
  const displayed = ctx.earthMesh;
  assert.equal(displayed.userData.viewerTopology.body, "moon");
  assert.equal(displayed.material.map.source, moon.source);
  loads[0].resolve(new RealTHREE.Texture());
  await first;
  assert.equal(ctx.earthMesh, displayed);
  assert.match(elements.get("earth-attribution").children[0].textContent, /^Moon:/);
  assert.equal(elements.get("earth-attribution").style.display, "block");
  assert.equal(ctx.scene.objects.size, 1);
});

test("a failed image keeps the displayed body and can be retried", async () => {
  const { ctx, loads, elements } = surfaceViewer();
  let pending = ctx.updateEarthSurface();
  loads[0].resolve(new RealTHREE.Texture());
  await pending;
  const earth = ctx.earthMesh;
  let disposed = false;
  earth.material.map.addEventListener("dispose", () => { disposed = true; });
  ctx.console = { warn() {} };
  let status;
  ctx.setStatus = message => { status = message; };
  ctx.params.earthTextureBody = "venus";
  pending = ctx.updateEarthSurface();
  loads[1].reject(new Error("Network error"));
  await pending;
  assert.equal(ctx.earthMesh, earth);
  assert.equal(disposed, false);
  assert.match(elements.get("earth-attribution").children[0].textContent, /^Earth:/);
  assert.match(status, /Venus.*retry/);
  pending = ctx.updateEarthSurface();
  loads[2].resolve(new RealTHREE.Texture());
  await pending;
  assert.equal(ctx.earthMesh.userData.viewerTopology.body, "venus");
  assert.equal(disposed, true, "Release the replaced mesh's texture");
  assert.equal(earth.geometry.disposed, true);
});

test("hiding the surface while an image loads prevents a late mesh or credit", async () => {
  const { ctx, loads, elements } = surfaceViewer();
  const pending = ctx.updateEarthSurface();
  ctx.params.showEarthSurface = false;
  await ctx.updateEarthSurface();
  loads[0].resolve(new RealTHREE.Texture());
  await pending;
  assert.equal(ctx.earthMesh, null);
  assert.equal(elements.has("earth-attribution"), false);
});

test("reusing a surface cannot retain the wrong body or longitude", async () => {
  const { ctx, loads } = surfaceViewer();
  let pending = ctx.updateEarthSurface();
  loads[0].resolve(new RealTHREE.Texture());
  await pending;
  const earth = ctx.earthMesh;
  ctx.params.earthTextureBody = "ganymede";
  ctx.params.earthRadiusScale = 1.3;
  pending = ctx.updateEarthSurface({ reuseGeometry: true });
  loads[1].resolve(new RealTHREE.Texture());
  await pending;
  const ganymede = ctx.earthMesh;
  assert.notEqual(ganymede, earth);
  assert.equal(ganymede.userData.viewerTopology.body, "ganymede");
  assert.equal(ganymede.userData.viewerTopology.radius, 1.3);
  ctx.params.earthLongitudeDeg = 57;
  await ctx.updateEarthSurface({ reuseGeometry: true });
  assert.notEqual(ctx.earthMesh, ganymede);
  assert.equal(ctx.earthMesh.userData.viewerTopology.longitudeDeg, 57);
  const rotated = ctx.earthMesh;
  ctx.params.earthOpacity = 0.2;
  await ctx.updateEarthSurface({ reuseGeometry: true });
  assert.equal(ctx.earthMesh, rotated);
  assert.equal(ctx.earthMesh.material.opacity, 0.2);
  assert.equal(loads.length, 2, "Changing longitude or opacity reuses the downloaded image");
});

test("texture loads are shared and decoded-image cache eviction leaves displayed clones alive", async () => {
  const { ctx, loads } = surfaceViewer();
  const pending = ctx.ensureEarthTexture("mars");
  const shared = ctx.ensureEarthTexture("mars");
  assert.equal(loads.length, 1);
  const original = new RealTHREE.Texture(), clone = original.clone();
  let originalDisposed = false, cloneDisposed = false;
  original.addEventListener("dispose", () => { originalDisposed = true; });
  clone.addEventListener("dispose", () => { cloneDisposed = true; });
  loads[0].resolve(original);
  assert.equal(await pending, original);
  assert.equal(await shared, original);
  assert.equal(original.wrapS, RealTHREE.RepeatWrapping);
  assert.equal(original.wrapT, RealTHREE.ClampToEdgeWrapping);
  assert.equal(original.colorSpace, RealTHREE.SRGBColorSpace);
  assert.equal(original.anisotropy, 8);
  for (const body of ["moon", "ganymede", "mercury"]) {
    const loading = ctx.ensureEarthTexture(body);
    loads.at(-1).resolve(new RealTHREE.Texture());
    await loading;
  }
  assert.equal(ctx.surfaceTextures.size, 3);
  assert.equal(originalDisposed, true);
  assert.equal(cloneDisposed, false);
  assert.equal(clone.source, original.source);
  const reload = ctx.ensureEarthTexture("mars");
  loads.at(-1).resolve(new RealTHREE.Texture());
  assert.notEqual(await reload, original);
  assert.equal(ctx.surfaceTexturePromises.size, 0);
});

function datasetLoader(ctx, code) {
  const meta = structuredClone(ctx.metadata), grid = structuredClone(ctx.coords);
  Object.assign(ctx, {
    setDatasetLoadingState: loading => { ctx.datasetLoadInProgress = loading; },
    cancelPendingViewerTasks: () => ctx.invalidateRenderRequests(),
    pauseSequence: () => { ctx.params.sequencePlaying = false; },
    fetchSequenceIndexForRoot: async () => null,
    loadMetadataForBase: async () => meta,
    loadCoordinatesForBase: async () => grid,
    loadFloat32ForBase: async () => new Float32Array(36),
    fetchDatasetResource: async () => new Response(code, { status: code === null ? 404 : 200 }),
    applyDefaultFields: () => {}, rebuildAllMeshes: async () => {}, loadFieldLines: async () => {},
    rememberDatasetRoot: () => {}, hideDatasetLauncher: () => {},
    sequenceFrameBasePathForRoot: (root, frame) => `${root}/${frame.path}`,
  });
  ctx.params.datasetPath = "new-dataset";
  return { meta, grid };
}

test("the URL launcher shows the exact loading error instead of hiding it", async () => {
  const ctx = viewer(), messages = [];
  datasetLoader(ctx, null);
  Object.assign(ctx, {
    datasetUrlInputEl: { value: "https://doi.org/10.6084/m9.figshare.33455986" },
    setDatasetLauncherStatus: (message, error) => messages.push({ message, error }),
    console: { ...console, error() {} },
    loadMetadataForBase: async () => { throw new Error("metadata.json HTTP 403 at figshare:33455986/metadata.json"); },
  });
  for (const name of ["loadRemoteDatasetFromLauncher"])
    vm.runInContext(definition(name), ctx);
  await ctx.loadRemoteDatasetFromLauncher();
  assert.equal(messages.at(-1).error, true);
  assert.match(messages.at(-1).message, /metadata.json HTTP 403/);
  assert.match(messages.at(-1).message, /figshare:33455986/);
  ctx.loadMetadataForBase = async () => structuredClone(ctx.metadata);
  await ctx.loadRemoteDatasetFromLauncher();
  assert.equal(ctx.lastDatasetLoadError, "");
});

test("optional sequences hide only missing files, not download or JSON errors", async () => {
  const ctx = viewer();
  for (const name of ["fetchJsonStrict", "fetchSequenceIndexForRoot", "normaliseSequenceFramePathForRoot"])
    vm.runInContext(definition(name), ctx);
  ctx.fetchDatasetResource = async () => new Response("Not found", { status: 404 });
  assert.equal(await ctx.fetchSequenceIndexForRoot("figshare:33455986", true), null);
  ctx.fetchDatasetResource = async () => new Response("Forbidden", { status: 403 });
  await assert.rejects(ctx.fetchSequenceIndexForRoot("figshare:33455986", true), /sequence.json.*HTTP 403/);
  ctx.fetchDatasetResource = async () => new Response("invalid json");
  await assert.rejects(ctx.fetchSequenceIndexForRoot("figshare:33455986", true), /not valid JSON/);
  ctx.fetchDatasetResource = async () => Object.assign(new Response("failure", { status: 502 }),
    { deepDatasetError: "Network request failed for https://ndownloader.figshare.com/files/68811319" });
  await assert.rejects(ctx.fetchSequenceIndexForRoot("figshare:33455986", true), /68811319/);
});

function localDatasetViewer() {
  const ctx = viewer(), selections = [], messages = [];
  datasetLoader(ctx, null);
  Object.assign(ctx, {
    chooseDatasetDirectory: async () => selections.shift(),
    fetchRemoteRepositoryResource: async () => null,
    setStatus: message => messages.push(message),
    console: { ...console, error: () => {} },
  });
  for (const name of [
    "selectDatasetFolder", "fetchDatasetResource", "fetchJsonStrict", "stripLegacyCpsMetadata",
    "loadMetadataForBase", "loadCoordinatesForBase", "loadFloat32ForBase",
    "fetchSequenceIndexForRoot", "normaliseSequenceFramePathForRoot",
    "resolveDatasetBasePath", "loadSecondaryDatasetFromParams", "chooseField", "applyDefaultFields",
    "getPrimaryCmbFieldNames", "getSecondaryCmbFieldNames", "getCmbFieldNames",
    "getPrimaryEarthFieldNames", "getSecondaryEarthFieldNames", "getEarthFieldNames",
  ]) vm.runInContext(definition(name), ctx);
  ctx.rebuildAllMeshes = async () => {
    const field = ctx.resolveFieldSource(ctx.params.equatorField);
    ctx.displayed = await ctx.loadFloat32ForBase(field.basePath, field.meta.fields[field.rawName],
      field.meta.nr * field.meta.ntheta * field.meta.nphi);
  };
  return { ctx, selections, messages };
}

function selectedFolder(ctx, value, { type = "files", sequence = false, middleRadius = 0.7, nphi = ctx.metadata.nphi } = {}) {
  const meta = { ...structuredClone(ctx.metadata), nphi, title: `Dataset ${value}`, coordinates: "coordinates.json" };
  const grid = structuredClone(ctx.coords);
  grid.r[1] = middleRadius;
  grid.phi = Array.from({ length: nphi }, (_, i) => 2 * Math.PI * i / nphi);
  const prefix = sequence ? "frames/first/" : "";
  const files = new Map([
    [`${prefix}metadata.json`, new Blob([JSON.stringify(meta)])],
    [`${prefix}coordinates.json`, new Blob([JSON.stringify(grid)])],
  ]);
  for (const filename of Object.values(meta.fields)) {
    files.set(prefix + filename, new Blob([new Float32Array(meta.nr * meta.ntheta * meta.nphi).fill(value)]));
  }
  if (sequence) files.set("sequence.json", new Blob([JSON.stringify({ frames: [{ path: "frames/first", label: `Frame ${value}` }] })]));
  function directory(prefix = "") {
    return {
      getDirectoryHandle: async name => directory(`${prefix}${name}/`),
      getFileHandle: async name => {
        if (!files.has(prefix + name)) throw new DOMException("File not found", "NotFoundError");
        return { getFile: async () => files.get(prefix + name) };
      },
    };
  }
  return type === "handle" ? { type, handle: directory() } : { type, files };
}

test("switching local folders reads the new metadata, coordinates and field values without a refresh", async () => {
  for (const type of ["files", "handle"]) {
    const { ctx, selections } = localDatasetViewer();
    const first = selectedFolder(ctx, 1, { type }), second = selectedFolder(ctx, 2, { type, middleRadius: 0.8, nphi: 6 });
    selections.push(first, second, first);
    await ctx.selectDatasetFolder("primary");
    assert.equal(ctx.displayed[0], 1);
    const firstPath = ctx.datasetRootPath;
    await ctx.selectDatasetFolder("primary");
    assert.equal(ctx.displayed[0], 2);
    assert.equal(ctx.metadata.title, "Dataset 2");
    assert.equal(ctx.metadata.nphi, 6);
    assert.equal(ctx.displayed.length, 54);
    assert.equal(ctx.coords.r[1], 0.8);
    assert.notEqual(ctx.datasetRootPath, firstPath);
    await ctx.selectDatasetFolder("primary");
    assert.equal(ctx.displayed[0], 1);
    assert.equal(ctx.coords.r[1], 0.7);
    assert.equal(ctx.activeDatasetFolderSource, first);
    assert.equal(ctx.datasetFolderSources.size, 1);
  }
});

test("two selected sequences with identical frame paths keep their own index and volumes", async () => {
  const { ctx, selections } = localDatasetViewer();
  selections.push(selectedFolder(ctx, 3, { sequence: true }), selectedFolder(ctx, 4, { sequence: true }));
  await ctx.selectDatasetFolder("primary");
  assert.equal(ctx.displayed[0], 3);
  await ctx.selectDatasetFolder("primary");
  assert.equal(ctx.displayed[0], 4);
  assert.equal(ctx.sequenceIndex.frames[0].label, "Frame 4");
  assert.match(ctx.dataBasePath, /\/frames\/first$/);
});

test("a failed local folder switch restores the previous source for uncached reads and saving", async () => {
  const { ctx, selections, messages } = localDatasetViewer();
  const first = selectedFolder(ctx, 1), second = selectedFolder(ctx, 2);
  selections.push(first, second);
  await ctx.selectDatasetFolder("primary");
  const firstPath = ctx.datasetRootPath, render = ctx.rebuildAllMeshes;
  ctx.rebuildAllMeshes = async () => {
    if (ctx.metadata.title === "Dataset 2") throw new Error("failed new surface");
    await render();
  };
  await ctx.selectDatasetFolder("primary");
  assert.match(messages.at(-1), /failed new surface/);
  assert.equal(ctx.datasetRootPath, firstPath);
  assert.equal(ctx.params.datasetPath, firstPath);
  assert.equal(ctx.displayed[0], 1);
  assert.equal(ctx.activeDatasetFolderSource, first);
  const fresh = await ctx.fetchDatasetResource(`${firstPath}/metadata.json`);
  assert.equal((await fresh.json()).title, "Dataset 1");
  assert.equal(ctx.datasetFolderSources.size, 1);
});

test("replacing a secondary folder refreshes its data while preserving the primary folder", async () => {
  const { ctx, selections } = localDatasetViewer();
  selections.push(selectedFolder(ctx, 1), selectedFolder(ctx, 2), selectedFolder(ctx, 3));
  await ctx.selectDatasetFolder("primary");
  const primaryPath = ctx.datasetRootPath;
  Object.assign(ctx.params, { backgroundColor: "#345678", cameraDistance: 7, legendCollapsed: true });
  await ctx.selectDatasetFolder("secondary");
  const oldSecondary = ctx.secondaryDataset.basePath;
  assert.equal((await ctx.loadFloat32ForBase(oldSecondary, "ur.f32", 36))[0], 2);
  ctx.params.equatorField = "D2:ur";
  await ctx.rebuildAllMeshes();
  assert.equal(ctx.displayed[0], 2);
  await ctx.selectDatasetFolder("secondary");
  assert.equal((await ctx.loadFloat32ForBase(ctx.secondaryDataset.basePath, "ur.f32", 36))[0], 3);
  assert.notEqual(ctx.secondaryDataset.basePath, oldSecondary);
  assert.equal(ctx.datasetRootPath, primaryPath);
  assert.equal(ctx.displayed[0], 3);
  assert.equal(ctx.params.equatorField, "D2:ur");
  assert.equal(ctx.params.backgroundColor, "#345678");
  assert.equal(ctx.params.cameraDistance, 7);
  assert.equal(ctx.params.legendCollapsed, true);
  assert.equal((await ctx.loadFloat32ForBase(primaryPath, "ur.f32", 36))[0], 1);
  assert.equal(ctx.datasetFolderSources.size, 2);
});

test("an incomplete replacement folder leaves the displayed data and source intact", async () => {
  const { ctx, selections, messages } = localDatasetViewer();
  const first = selectedFolder(ctx, 1), broken = selectedFolder(ctx, 2);
  broken.files.set("ur.f32", new Blob([new Float32Array(1)]));
  selections.push(first, broken);
  assert.equal(await ctx.selectDatasetFolder("primary"), true);
  const original = ctx.metadata;
  assert.equal(await ctx.selectDatasetFolder("primary"), false);
  assert.match(messages.at(-1), /Unexpected array length/);
  assert.equal(ctx.metadata, original);
  assert.equal(ctx.displayed[0], 1);
  assert.equal(ctx.activeDatasetFolderSource, first);
  assert.equal(ctx.datasetFolderSources.size, 1);
  assert.equal(ctx.datasetLoadInProgress, false);
});

test("a malformed secondary grid keeps the previous comparison path and files usable", async () => {
  const { ctx, selections, messages } = localDatasetViewer();
  selections.push(selectedFolder(ctx, 1), selectedFolder(ctx, 2), selectedFolder(ctx, 3, { middleRadius: 1.2 }));
  await ctx.selectDatasetFolder("primary");
  await ctx.selectDatasetFolder("secondary");
  const previous = ctx.secondaryDataset;
  assert.equal(await ctx.selectDatasetFolder("secondary"), false);
  assert.match(messages.at(-1), /strictly increasing/);
  assert.equal(ctx.secondaryDataset, previous);
  assert.equal(ctx.params.secondaryDatasetPath, previous.rootPath);
  const fresh = await ctx.fetchDatasetResource(`${previous.rootPath}/metadata.json`);
  assert.equal((await fresh.json()).title, "Dataset 2");
  assert.equal(ctx.datasetFolderSources.size, 2);
});

test("a comparison render failure restores its previous selected field and folder", async () => {
  const { ctx, selections, messages } = localDatasetViewer();
  selections.push(selectedFolder(ctx, 1), selectedFolder(ctx, 2), selectedFolder(ctx, 3));
  await ctx.selectDatasetFolder("primary");
  await ctx.selectDatasetFolder("secondary");
  ctx.params.equatorField = "D2:ur";
  await ctx.rebuildAllMeshes();
  const previous = ctx.secondaryDataset, render = ctx.rebuildAllMeshes;
  ctx.rebuildAllMeshes = async () => {
    if (ctx.secondaryDataset?.metadata.title === "Dataset 3") throw new Error("comparison surface unavailable");
    await render();
  };
  assert.equal(await ctx.selectDatasetFolder("secondary"), false);
  assert.match(messages.at(-1), /comparison surface unavailable/);
  assert.equal(ctx.secondaryDataset, previous);
  assert.equal(ctx.params.equatorField, "D2:ur");
  assert.equal(ctx.displayed[0], 2);
  assert.equal(ctx.datasetLoadInProgress, false);
  const fresh = await ctx.fetchDatasetResource(`${previous.rootPath}/metadata.json`);
  assert.equal((await fresh.json()).title, "Dataset 2");
});

test("overlapping folder selection and a load started while the picker is open cannot replace its source", async () => {
  const { ctx, selections } = localDatasetViewer();
  const folder = selectedFolder(ctx, 1), picker = deferred();
  selections.push(folder);
  await ctx.selectDatasetFolder("primary");
  const originalPath = ctx.datasetRootPath;
  ctx.chooseDatasetDirectory = () => picker.promise;
  const pending = ctx.selectDatasetFolder("primary");
  assert.equal(await ctx.selectDatasetFolder("secondary"), false);
  ctx.datasetLoadInProgress = true;
  picker.resolve(selectedFolder(ctx, 2));
  assert.equal(await pending, false);
  assert.equal(ctx.datasetRootPath, originalPath);
  assert.equal(ctx.activeDatasetFolderSource, folder);
  assert.equal(ctx.datasetFolderSources.size, 1);
  assert.equal(ctx.datasetFolderSelectionInProgress, false);
});

test("cancelling the fallback directory picker releases the selection lock", async () => {
  const { ctx, selections } = localDatasetViewer();
  const folder = selectedFolder(ctx, 1), input = new EventTarget();
  let removed = false;
  Object.assign(input, { style: {}, setAttribute: () => {}, click: () => {}, remove: () => { removed = true; } });
  ctx.document = { createElement: () => input, body: { appendChild: () => {} } };
  for (const name of ["chooseDatasetDirectory", "selectDirectoryUsingFileInput"]) vm.runInContext(definition(name), ctx);
  const pending = ctx.selectDatasetFolder("primary");
  input.dispatchEvent(new Event("cancel"));
  assert.equal(await pending, false);
  assert.equal(removed, true);
  assert.equal(ctx.datasetFolderSelectionInProgress, false);
  assert.equal(ctx.datasetFolderSources.size, 0);
  ctx.chooseDatasetDirectory = async () => selections.shift();
  selections.push(folder);
  assert.equal(await ctx.selectDatasetFolder("primary"), true);
});

test("a shell-to-full-sphere switch removes the preceding inner boundary", async () => {
  const ctx = viewer();
  const original = new Mesh(new Geometry("old shell"), new Material());
  ctx.icbMesh = original;
  ctx.scene.add(original);
  ctx.metadata.has_inner_core = false;
  for (const key of ["showCMB", "showRadialSurface", "showEquator", "showEquator2", "showMeridian", "showMeridian2", "showEarthSurface", "showIsosurfaces"]) ctx.params[key] = false;
  ctx.params.showICB = true;
  for (const name of ["rebuildICB", "rebuildAllMeshes"]) vm.runInContext(definition(name), ctx);
  await ctx.rebuildAllMeshes();
  assert.equal(ctx.icbMesh, null);
  assert.equal(original.geometry.disposed, true);
  assert.equal(original.material.disposed, true);
  assert.equal(ctx.scene.objects.has(original), false);
});

test("a frame missing a displayed field is rejected without substituting fields or changing the scene", async () => {
  const ctx = viewer(), nextMetadata = structuredClone(ctx.metadata), nextCoords = structuredClone(ctx.coords);
  ctx.metadata.fields.Comp = "Comp.f32";
  ctx.params.isoField = "Comp";
  ctx.params.showIsosurfaces = true;
  ctx.params.sequenceFrame = 1; // GUI slider already moved; displayed data is still frame zero.
  let status = "", renders = 0;
  Object.assign(ctx, {
    sequenceIndex: { frames: [{ path: "demo" }, { path: "frames/second" }] },
    sequenceFrameBasePath: frame => frame.path,
    loadMetadataForBase: async () => nextMetadata, loadCoordinatesForBase: async () => nextCoords,
    refreshSequenceControllers: () => {}, setDeferredSequenceObjectVisibility: () => {}, formatBytes: String,
    loadField: async name => {
      if (!ctx.metadata.fields[name]) throw new Error(`Unavailable field ${name}`);
      return { name };
    },
    rebuildAllMeshes: async () => { renders++; },
    setStatus: message => { status = message; },
    console: { error() {} },
  });
  ctx.params.showFieldLines = false;
  const previousMetadata = ctx.metadata, previousCoords = ctx.coords;
  assert.equal(await ctx.loadFrameByIndex(1), false);
  assert.equal(ctx.params.isoField, "Comp");
  assert.equal(ctx.metadata, previousMetadata);
  assert.equal(ctx.coords, previousCoords);
  assert.equal(ctx.dataBasePath, "demo");
  assert.equal(ctx.params.sequenceFrame, 0);
  assert.equal(renders, 0);
  assert.match(status, /Frame 2.*Isosurfaces: Comp.*previous frame/);
  assert.equal(ctx.sequenceFrameLoading, false);
});

test("manual and playback frame changes retain fields, phi calculators and scales despite unavailable hidden selections", async () => {
  const ctx = viewer();
  ctx.secondaryDataset = { label: "Mantle", metadata: { fields: { T: "T.f32" } } };
  const mantle = ctx.prefixedSecondaryFieldName("T");
  Object.assign(ctx.params, {
    showFieldLines: false, showEarthSurface: true, earthDisplayMode: "texture", earthField: "missing-earth",
    showIsosurfaces: false, isoField: "missing-iso", phiAvgCount: 2,
    phiAvg1Field: "ur", phiAvg1Mode: "mean", phiAvg2Field: "C", phiAvg2Mode: "fluctuation",
    phiAvg3Field: "missing-disabled", phiAvg4Field: "also-missing",
    showMeridian: true, meridianField: "PHI:1", meridianIndependentSides: true, meridianLeftField: "PHI:2",
    showMeridian2: true, meridian2Field: mantle, meridian2IndependentSides: false, meridian2LeftField: mantle,
    equatorField: "ur", showEquator2: true, equator2Field: "C",
    showMollweide: true, mollweideField: "ur", cmbField: "T",
    meridianScale: "manual", meridianMin: -12, meridianMax: 34, meridianColormap: "viridis",
  });
  const selected = JSON.parse(JSON.stringify(ctx.params));
  const rendered = [];
  Object.assign(ctx, {
    sequenceIndex: { frames: [{ path: "frames/one" }, { path: "frames/two" }] },
    sequenceFrameBasePath: frame => frame.path,
    loadMetadataForBase: async () => structuredClone(ctx.metadata),
    loadCoordinatesForBase: async () => structuredClone(ctx.coords),
    refreshSequenceControllers() {}, setDeferredSequenceObjectVisibility() {},
    applyDefaultFields: () => assert.fail("Frame changes must not reset fields"),
    rebuildAllMeshes: async () => { rendered.push([ctx.params.equatorField, ctx.params.meridianField, ctx.params.meridianLeftField]); },
  });
  for (const [index, options] of [[0, {}], [1, {playback:true}], [0, {}]]) {
    assert.equal(await ctx.loadFrameByIndex(index, options), true);
    for (const [key, value] of Object.entries(selected)) {
      if (key.endsWith("Field") || key.startsWith("phiAvg") || /meridian(?:Scale|Min|Max|Colormap)$/.test(key))
        assert.equal(ctx.params[key], value, key);
    }
  }
  assert.deepEqual(rendered, Array.from({length:3}, () => ["ur", "PHI:1", "PHI:2"]));
  delete ctx.metadata.fields.ur;
  assert.throws(() => ctx.assertVisibleFrameFields(4), /Meridional slice 1: PHI:1 \(ur\)/);
});

test("a failed frame rebuild retains field choices made while it was loading", async () => {
  const ctx = viewer(), pending = deferred();
  Object.assign(ctx.params, {showFieldLines:false, equatorField:"ur"});
  let renders = 0;
  Object.assign(ctx, {
    sequenceIndex: { frames: [{path:"demo"}, {path:"frames/second"}] },
    sequenceFrameBasePath: frame => frame.path,
    loadMetadataForBase: async () => structuredClone(ctx.metadata),
    loadCoordinatesForBase: async () => structuredClone(ctx.coords),
    refreshSequenceControllers() {}, loadFieldLines: async () => {},
    rebuildAllMeshes: async () => { if (++renders === 1) await pending.promise; },
    console: {error() {}},
  });
  const loading = ctx.loadFrameByIndex(1);
  while (!renders) await new Promise(resolve => setImmediate(resolve));
  ctx.params.equatorField = "C";
  pending.reject(new Error("broken field file"));
  assert.equal(await loading, false);
  assert.equal(ctx.params.equatorField, "C");
  assert.equal(ctx.dataBasePath, "demo");
  assert.equal(ctx.params.sequenceFrame, 0);
  assert.equal(renders, 2);
});

test("playback stops on a rejected frame without replacing its specific error", async () => {
  const ctx = viewer();
  let callback, notice = "", preloads = 0;
  Object.assign(ctx, {
    sequencePngExportActive: false, sequenceTimer: null, sequenceIndex: {frames:[{},{}]},
    window: {setTimeout: fn => { callback = fn; return 1; }},
    normaliseSequencePlaybackRange: () => ({count:2,first:0,last:1}),
    sequenceFrameInPlaybackRange: () => true, sequenceFrameAtRangeOffset: () => 1,
    pauseSequence: () => { ctx.params.sequencePlaying = false; },
    loadFrameByIndex: async () => { notice = "Frame 2: missing ur"; return false; },
    setStatus: message => { notice = message; },
    preloadSequenceFrames: async () => { preloads++; },
  });
  for (const name of ["scheduleNextSequenceFrame", "playSequence"]) vm.runInContext(definition(name), ctx);
  ctx.params.sequencePlaying = true;
  ctx.scheduleNextSequenceFrame();
  await callback();
  assert.equal(ctx.params.sequencePlaying, false);
  assert.equal(notice, "Frame 2: missing ur");
  ctx.sequenceFrameInPlaybackRange = () => false;
  await ctx.playSequence();
  assert.equal(ctx.params.sequencePlaying, false);
  assert.equal(preloads, 0);
  assert.equal(notice, "Frame 2: missing ur");
});

function writableFolder(permission = "granted") {
  const state = { files: new Map(), requests: [], aborted: false };
  function directory(prefix = "") {
    return {
      name: "test-dataset",
      requestPermission: async options => { state.requests.push(options.mode); return permission; },
      getDirectoryHandle: async name => directory(`${prefix}${name}/`),
      getFileHandle: async name => ({
        getFile: async () => new Blob([state.files.get(prefix + name)]),
        createWritable: async () => {
          let pending;
          return {
            write: async blob => { pending = await blob.text(); if (state.failWrite) throw new Error("disk full"); },
            close: async () => { state.files.set(prefix + name, pending); },
            abort: async () => { state.aborted = true; },
          };
        },
      }),
    };
  }
  return { source: { type: "handle", handle: directory() }, state };
}

test("comparison bootstrap opens local datasets under fresh keys and restores fields on the selected frame", async () => {
  const ctx = viewer(), source = {type:'files',files:new Map([['metadata.json',new Blob(['{}'])]])};
  const oldSource={type:'files',files:new Map()};ctx.datasetFolderSources.set('primary-1',oldSource);
  const calls=[];ctx.sequenceIndex={frames:[{},{},{}]};ctx.params.sequenceFrame=0;
  Object.assign(ctx,{
    pauseSequence(){},viewWorkspace:null,videoState:{active:false},sequencePngExportActive:false,
    loadDatasetFromParams:async()=>{ctx.datasetRootPath=ctx.params.datasetPath;calls.push(['primary',ctx.params.datasetPath]);return true;},
    loadSecondaryDatasetFromParams:async()=>{ctx.secondaryDataset={rootPath:ctx.params.secondaryDatasetPath};calls.push(['secondary',ctx.params.secondaryDatasetPath]);return true;},
    restoreWorkspaceView:async snapshot=>{calls.push(['view',snapshot.params.meridianField]);},
    loadFrameByIndex:async index=>{assert.equal(ctx.params.showCMB,false);calls.push(['frame',index]);return true;},
  });
  vm.runInContext(definition('loadComparisonDataset'),ctx);
  await ctx.loadComparisonDataset({root:'fsdir:primary-1/subfolder',secondaryRoot:'fsdir:secondary-2',secondaryLabel:'Mantle',
    folders:[['primary-1',source],['secondary-2',source]],frame:2,snapshot:{params:{meridianField:'ur'}}});
  assert.deepEqual(calls,[['primary','fsdir:comparison-1/subfolder'],['secondary','fsdir:comparison-2'],['frame',2],['view','ur']]);
  assert.equal(ctx.datasetFolderSources.has('primary-1'),false,'release unused local folder references');
  assert.equal(ctx.datasetFolderSources.get('comparison-1'),source);
});

test("comparison DTV2 copies fields, phi averages and colour limits, keeps datasets and radii, and can be undone",async()=>{
  const ctx=viewer(), pose={position:[2,-4,1],target:[0,0,0],up:[0,0,1],fov:40};
  let current={version:2,params:{datasetPath:'mantle',secondaryDatasetPath:'core',sequenceFrame:8,
    primaryNativeRadius:1.2,primaryPhysicalRadius:3480,secondaryNativeRadius:1.53,secondaryPhysicalRadius:3480,
    placementUnit:'km',meridianField:'PHI:2',phiAvgCount:2,phiAvg2Field:'T',equatorField:'ur',equatorColormap:'old',equatorMin:0,showEquator:false}};
  const before=structuredClone(current);
  const journal=new ViewJournal({capture:()=>current,apply:async value=>{current=value;},identity:()=>1,ready:()=>true});
  Object.assign(ctx,{mergeNamedView,portableView,validateView,validCameraPose,captureWorkspaceView:()=>current,
    viewWorkspace:{journal},VIEW_STATE_PREFIX:'DTV2:',LEGACY_VIEW_STATE_PREFIX:'DTV1:',
    atob:value=>Buffer.from(value,'base64').toString('binary'),btoa:value=>Buffer.from(value,'binary').toString('base64')});
  for(const name of ['encodeViewState','decodeViewState','captureComparisonViewCode','applyComparisonViewCode'])vm.runInContext(definition(name),ctx);
  const source={version:2,cameraPose:pose,params:{datasetPath:'other',secondaryDatasetPath:'different',sequenceFrame:42,
    primaryNativeRadius:9,primaryPhysicalRadius:60000,secondaryNativeRadius:3,secondaryPhysicalRadius:999,
    placementUnit:'m',meridianField:'PHI:1',phiAvgCount:1,phiAvg1Field:'ur',phiAvg1Mode:'mean',phiAvg2Field:'C',equatorField:'Br',equatorColormap:'new',equatorScale:'manual',equatorMin:-2,equatorMax:3,showEquator:true}};
  for(const field of ['cmbField','icbField','radialField','equator2Field','meridianLeftField','meridian2Field','meridian2LeftField','isoField','mollweideField','earthField'])source.params[field]='Br';
  const encode=value=>'DTV2:'+Buffer.from(JSON.stringify(value)).toString('base64');
  // Exercise the sending side too: field selections must survive encoding.
  ctx.captureWorkspaceView=()=>source;
  const code=ctx.captureComparisonViewCode(),sent=ctx.decodeViewState(code);
  assert.equal(sent.params.meridianField,'PHI:1');assert.equal(sent.params.phiAvg1Field,'ur');
  assert.equal(sent.params.datasetPath,undefined);assert.equal(sent.params.primaryNativeRadius,undefined);
  ctx.captureWorkspaceView=()=>current;
  await ctx.applyComparisonViewCode(code);
  for(const key of ['datasetPath','secondaryDatasetPath','sequenceFrame','primaryNativeRadius','primaryPhysicalRadius','secondaryNativeRadius','secondaryPhysicalRadius','placementUnit'])assert.equal(current.params[key],before.params[key],key);
  for(const key of Object.keys(source.params).filter(key=>key.endsWith('Field')||key.startsWith('phiAvg')))assert.equal(current.params[key],source.params[key],key);
  assert.equal(current.params.equatorScale,'manual');assert.equal(current.params.equatorMax,3);
  assert.deepEqual(current.cameraPose,pose);assert.equal(current.params.equatorColormap,'new');
  assert.equal(current.params.equatorMin,-2);assert.equal(current.params.showEquator,true);
  await journal.step(-1);assert.deepEqual(current,before);
  await journal.step(1);assert.equal(current.params.equatorColormap,'new');
  await assert.rejects(ctx.applyComparisonViewCode(encode({...source,cameraPose:{...pose,fov:0}})),/camera pose/);
  await assert.rejects(ctx.applyComparisonViewCode(encode({version:2,params:{bad:[]}})),/Invalid view/);
});

test("restoring workspace views checks requested fields before rendering and retains the current radius mapping",async()=>{
  const ctx=viewer();Object.assign(ctx.params,{showEquator:true,equatorField:'ur',primaryNativeRadius:1.53,primaryPhysicalRadius:3480});
  let applied=null,pose=null;
  Object.assign(ctx,{
    controls:{enabled:true},videoState:{active:false},document:{body:{classList:{add(){},remove(){}}}},
    guiRoot:null,povGuiRoot:null,captureGuiFolders,restoreGuiFolders,
    applyViewState:async value=>{applied=value;},restoreCameraPose:value=>{pose=value;},refreshDatasetRadiusSummary(){},
  });
  vm.runInContext(definition('restoreWorkspaceView'),ctx);
  await assert.rejects(ctx.restoreWorkspaceView({params:{equatorField:'missing'}}),/missing selected fields/);
  assert.equal(applied,null);
  const snapshot={params:{equatorField:'T'},cameraPose:{position:[0,-3,1],target:[0,0,0],up:[0,0,1],fov:45}};
  await ctx.restoreWorkspaceView(snapshot);
  assert.equal(applied,snapshot);assert.equal(pose,snapshot.cameraPose);
  assert.equal(ctx.params.primaryNativeRadius,1.53);assert.equal(ctx.params.primaryPhysicalRadius,3480);
  assert.equal(ctx.controls.enabled,true);
});

test("newer isosurface selection wins even when older fetch finishes last", async () => {
  const ctx = viewer(), old = deferred(), newer = deferred();
  ctx.loadField = name => name === "ur" ? old.promise : newer.promise;
  const a = ctx.rebuildIsosurfaces();
  ctx.params.isoField = "Br";
  ctx.params.isoPositiveValue = 0.2;
  const b = ctx.rebuildIsosurfaces();
  newer.resolve({ name: "Br" }); await b;
  old.resolve({ name: "ur" }); await a;
  assert.equal(ctx.isoPositiveMesh.geometry.field.name, "Br");
  assert.equal(ctx.scene.objects.size, 1);
  for (const [key, entry] of ctx.isosurfaceObjectCache) {
    assert.equal(entry.positive.field.name, JSON.parse(key).field);
    assert.equal(entry.positive.value, JSON.parse(key).positiveValue);
  }
});

test("failed replacement preserves the last displayed isosurface", async () => {
  const ctx = viewer();
  await ctx.rebuildIsosurfaces();
  const original = ctx.isoPositiveMesh;
  ctx.params.isoField = "Br";
  ctx.loadField = async () => { throw new Error("file unavailable"); };
  await assert.rejects(ctx.rebuildIsosurfaces(), /file unavailable/);
  assert.equal(ctx.isoPositiveMesh, original);
  assert.ok(ctx.scene.objects.has(original));
  assert.equal(original.material.disposed, false);
});

test("appearance changes reuse geometry, not stale materials", async () => {
  const ctx = viewer();
  await ctx.rebuildIsosurfaces();
  const geometry = ctx.isoPositiveMesh.geometry;
  ctx.params.isoOpacity = 1;
  ctx.updateOpacities();
  ctx.params.isoPositiveValue = 0.2;
  await ctx.rebuildIsosurfaces();
  ctx.params.isoOpacity = 0.45;
  ctx.params.isoPositiveColor = "#123456";
  ctx.params.isoTransparencyMode = "smooth";
  ctx.params.isoPositiveValue = 0.1;
  await ctx.rebuildIsosurfaces();
  assert.equal(ctx.isoPositiveMesh.geometry, geometry);
  assert.equal(ctx.isoPositiveMesh.material.opacity, 0.45);
  assert.equal(ctx.isoPositiveMesh.material.color.value, "#123456");
  assert.equal(ctx.isoPositiveMesh.material.transparent, true);
  assert.equal(geometry.disposed, false);
});

test("concurrent requests for one geometry share one pending build", async () => {
  const ctx = viewer(), data = deferred();
  let loads = 0;
  ctx.loadField = () => { loads++; return data.promise; };
  const a = ctx.rebuildIsosurfaces(), b = ctx.rebuildIsosurfaces();
  data.resolve({ name: "ur" });
  await Promise.all([a, b]);
  assert.equal(loads, 1);
  assert.equal(ctx.isosurfaceObjectCache.size, 1);
  assert.equal(ctx.scene.objects.size, 1);
  assert.equal(ctx.heavyObjectCacheBytes, 36);
  assert.equal(ctx.heavyCachePins.size, 0);
});

test("clearing geometry cache discards pending results", async () => {
  const ctx = viewer(), data = deferred();
  ctx.loadField = () => data.promise;
  const pending = assert.rejects(ctx.rebuildIsosurfaces(), { name: "AbortError" });
  ctx.disposeHeavyPlaybackCaches();
  data.resolve({ name: "ur" });
  await pending;
  assert.equal(ctx.isosurfaceObjectCache.size, 0);
  assert.equal(ctx.heavyObjectCacheBytes, 0);
  assert.equal(ctx.scene.objects.size, 0);
  assert.equal(ctx.heavyCachePins.size, 0);
});

test("a dataset switch prevents an old request from restoring an old mesh", async () => {
  const ctx = viewer(), data = deferred();
  ctx.loadField = () => data.promise;
  const pending = ctx.rebuildIsosurfaces();
  ctx.invalidateRenderRequests();
  ctx.dataBasePath = "other-dataset";
  data.resolve({ name: "ur" });
  await pending;
  assert.equal(ctx.isoPositiveMesh, null);
  assert.equal(ctx.scene.objects.size, 0);
});

test("preloading a frame never changes the active dataset context while awaiting data", async () => {
  const ctx = viewer(), data = deferred();
  const originalMetadata = ctx.metadata, originalCoords = ctx.coords;
  ctx.params.sequenceDeferIsosurfaces = false;
  ctx.params.showFieldLines = false;
  ctx.loadCoordinatesForBase = async () => structuredClone(originalCoords);
  ctx.loadField = () => data.promise;
  const pending = ctx.preloadHeavyObjectsForFrame("frames/second", { ...originalMetadata });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.dataBasePath, "demo");
  assert.equal(ctx.metadata, originalMetadata);
  assert.equal(ctx.coords, originalCoords);
  data.resolve({ name: "ur" });
  await pending;
  assert.equal(ctx.dataBasePath, "demo");
  assert.equal(ctx.scene.objects.size, 0);
});

test("grid compatibility includes every coordinate, not only dimensions/endpoints", () => {
  const ctx = viewer(), other = structuredClone(ctx.coords);
  other.r[1] = 0.8;
  assert.equal(ctx.samePlaybackGrid(ctx.metadata, { ...ctx.metadata }, ctx.coords, other), false);
  assert.equal(ctx.samePlaybackGrid(ctx.metadata, { ...ctx.metadata }, ctx.coords, structuredClone(ctx.coords)), true);
  other.r[1] = ctx.coords.r[1]; other.phi[1] += 0.1;
  assert.equal(ctx.sameCoordinateArrays(ctx.coords, other), false);
});

test("coordinate validation rejects missing, nonfinite, unordered and inconsistent axes", () => {
  const ctx = viewer();
  for (const mutate of [
    c => { c.r = null; }, c => { c.r[1] = NaN; }, c => { c.r[1] = c.r[0]; },
    c => { c.theta[1] = 4; }, c => { c.phi[3] = 2 * Math.PI; }, c => { c.r[2] = 1.1; },
  ]) {
    const coords = structuredClone(ctx.coords); mutate(coords);
    assert.throws(() => ctx.validateDatasetCoordinates(coords, ctx.metadata, "test"));
  }
  ctx.validateDatasetCoordinates(ctx.coords, ctx.metadata, "test");
});

test("a declared coordinates file is required; legacy uniform demo remains supported", async () => {
  const ctx = viewer();
  ctx.fetchDatasetResource = async () => new Response("missing", { status: 404 });
  await assert.rejects(ctx.loadCoordinatesForBase("demo", { ...ctx.metadata, coordinates: "coordinates.json" }), /Required coordinates/);
  const uniform = await ctx.loadCoordinatesForBase("demo", ctx.metadata);
  assert.equal(uniform.r.length, 3);
  assert.equal(uniform.r[0], 0.35);
  assert.equal(uniform.r[2], 1);
  assert.equal(uniform.phi[3], 3 * Math.PI / 2);
});

test("the actual bundled demo passes coordinate and binary-size checks", async () => {
  const ctx = viewer(), root = new URL("../public/data/", import.meta.url);
  const meta = JSON.parse(fs.readFileSync(new URL("metadata.json", root), "utf8"));
  ctx.validateDatasetMetadata(meta, "bundled demo");
  ctx.fetchDatasetResource = async url => new Response(fs.readFileSync(new URL(url.split("/").at(-1), root)));
  const coordinates = await ctx.loadCoordinatesForBase("demo", meta);
  ctx.validateDatasetCoordinates(coordinates, meta, "bundled demo");
  for (const filename of Object.values(meta.fields)) {
    assert.equal(fs.statSync(new URL(filename, root)).size, meta.nr * meta.ntheta * meta.nphi * 4);
  }
});

test("all available saved options round-trip, including numeric Earth radius", () => {
  const ctx = viewer();
  ctx.metadata.field_lines = { mode: "both", shell: "shell.json", exterior: "exterior.json" };
  const state = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  assert.equal(state.params.datasetPath, undefined);
  assert.equal(state.params.secondaryDatasetPath, undefined);
  assert.equal(state.params.sequenceFrame, undefined);
  for (const [key, value] of Object.entries(state.params)) {
    if (typeof value === "number") ctx.params[key] = value + 0.1;
    if (typeof value === "boolean") ctx.params[key] = !value;
    assert.equal(ctx.applySnapshotParam(key, value), true, key);
    assert.equal(ctx.params[key], value, key);
  }
  assert.equal(ctx.applySnapshotParam("earthRadiusScale", 2.2), true);
  assert.equal(ctx.params.earthRadiusScale, 2.2);
});

test("view state rejects malformed types and skips unavailable isosurface fields", () => {
  const ctx = viewer();
  for (const [key, value] of [["cameraDistance", NaN], ["showCMB", "false"], ["earthRadiusScale", "2.2"], ["isoOpacity", 2], ["isoField", "missing"], ["__proto__", {}]]) {
    assert.equal(ctx.applySnapshotParam(key, value), false, key);
  }
  assert.equal(ctx.params.isoField, "ur");
});

test("active cache entries remain alive under memory pressure; inactive entries can be freed", async () => {
  const ctx = viewer();
  await ctx.rebuildIsosurfaces();
  const oldGeometry = ctx.isoPositiveMesh.geometry;
  ctx.cacheLimitBytes = () => 0;
  ctx.enforceCacheMemoryLimit();
  assert.equal(oldGeometry.disposed, false);
  ctx.params.isoPositiveValue = 0.2;
  await ctx.rebuildIsosurfaces();
  assert.equal(oldGeometry.disposed, true);
  assert.equal(ctx.isoPositiveMesh.geometry.disposed, false);
});

test("ordinary slices commit only the latest selection and keep the mesh on failure", async () => {
  const ctx = viewer(), old = deferred(), newer = deferred();
  ctx.params.equatorField = "C";
  ctx.loadField = name => name === "C" ? old.promise : newer.promise;
  const a = ctx.rebuildEquator();
  ctx.params.equatorField = "Br";
  const b = ctx.rebuildEquator();
  newer.resolve({ name: "Br" }); await b;
  old.resolve({ name: "C" }); await a;
  const original = ctx.equatorMesh;
  assert.equal(original.geometry.field.name, "Br");
  assert.equal(ctx.scene.objects.size, 1);
  ctx.loadField = async () => { throw new Error("slice unavailable"); };
  await assert.rejects(ctx.rebuildEquator(), /slice unavailable/);
  assert.equal(ctx.equatorMesh, original);
  assert.equal(original.geometry.disposed, false);
});

test("field-line loads use captured filenames and only the latest mode is displayed", async () => {
  const ctx = viewer(), shell = deferred(), exterior = deferred();
  ctx.metadata.field_lines = { shell: "shell.json", exterior: "exterior.json" };
  ctx.params.showFieldLines = true;
  ctx.params.fieldLineDisplay = "shell";
  const fetched = [];
  ctx.fetchDatasetResource = url => {
    fetched.push(url);
    return url.endsWith("shell.json") ? shell.promise : exterior.promise;
  };
  const a = ctx.loadFieldLines();
  ctx.params.fieldLineDisplay = "exterior";
  const b = ctx.loadFieldLines();
  exterior.resolve(new Response("[]")); await b;
  shell.resolve(new Response("[]")); await a;
  assert.equal(ctx.fieldLineGroups.shell, null);
  assert.ok(ctx.fieldLineGroups.exterior);
  assert.equal(ctx.scene.objects.size, 1);
  assert.deepEqual(fetched, ["demo/shell.json", "demo/exterior.json"]);
  const cached = ctx.fieldLineGroups.exterior;
  ctx.params.lineOpacity = 0.4;
  ctx.params.lineWidthPx = 5;
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.exterior, cached);
  assert.equal(cached.material.opacity, 0.4);
  assert.equal(cached.material.linewidth, 5);
});

function pairedLineFixture() {
  const shell = Array.from({ length: 12 }, (_, i) => {
    const foot = [Math.cos(i), Math.sin(i), 0];
    return { line_id: `seed-${i}`, points: [foot.map(x => 0.8 * x), foot],
      strength: [2, 1], region: "fluid_shell" };
  });
  // Missing arcs and reordered records reproduce the independent-stride bug.
  const exterior = [11, 8, 6, 5, 3, 2, 0].map(i => ({
    line_id: `seed-${i}`, paired_shell_line_id: `seed-${i}`,
    points: [shell[i].points[1], shell[i].points[1].map(x => 1.2 * x)],
    strength: [1, 0.5], region: "outside_cmb_potential_poloidal",
  }));
  return { shell, exterior };
}

test("every viewer stride preserves all available shell/exterior pairs despite missing and reordered arcs", () => {
  const ctx = viewer(), lines = pairedLineFixture();
  for (let stride = 1; stride <= 10; stride++) {
    const shown = ctx.selectFieldLinesByStride(lines, stride);
    const selectedIds = new Set(shown.shell.map(line => line.line_id));
    assert.equal(shown.shell.length, Math.ceil(lines.shell.length / stride));
    for (const arc of lines.exterior) {
      assert.equal(shown.exterior.includes(arc), selectedIds.has(arc.paired_shell_line_id));
    }
    for (const arc of shown.exterior) {
      const internal = shown.shell.find(line => line.line_id === arc.paired_shell_line_id);
      assert.deepEqual(arc.points[0], internal.points.at(-1));
    }
  }
  assert.equal(lines.shell.length, 12);
  assert.equal(lines.exterior.length, 7);
});

test("explicit pairing takes precedence and all segments with one identifier stay together", () => {
  const ctx = viewer();
  const shell = [{ line_id: 0 }, { line_id: "skip" }, { line_id: "last" }];
  const exterior = [
    { line_id: "last", paired_shell_line_id: "skip" },
    { line_id: "different-exterior-id", paired_shell_line_id: 0 },
    { line_id: "second-segment", paired_shell_line_id: "0" },
    { line_id: "last" },
    { line_id: "unpaired-extra" },
  ];
  const shown = ctx.selectFieldLinesByStride({ shell, exterior }, 2);
  assert.deepEqual(Array.from(shown.shell), [shell[0], shell[2]]);
  assert.deepEqual(Array.from(shown.exterior), exterior.slice(1, 4));
  assert.equal(ctx.selectFieldLinesByStride({ shell, exterior }, 1).exterior.length, 5);
});

test("stride retains the original internal line, exterior arc and return branch as one group", () => {
  const ctx = viewer(), fixture = pairedLineFixture();
  const returns = fixture.exterior.map(arc => ({
    line_id: `${arc.line_id}:return`, line_group_id: arc.line_id,
    points: [arc.points.at(-1), arc.points.at(-1).map(x => .7*x)],
  }));
  const shell = fixture.shell.concat(returns);
  for (let stride=1; stride<=10; stride++) {
    const selected = ctx.selectFieldLinesByStride({ shell, exterior: fixture.exterior }, stride);
    const ids = new Set(selected.shell.map(line => line.line_id));
    for (const arc of fixture.exterior) {
      assert.equal(ids.has(arc.line_id), ids.has(`${arc.line_id}:return`));
      assert.equal(ids.has(arc.line_id), selected.exterior.includes(arc));
    }
  }
});

test("legacy lines without identifiers and single-domain selections retain ordinary stride", () => {
  const ctx = viewer();
  const shell = Array.from({ length: 5 }, (_, i) => ({ points: [[i, 0, 0], [i, 1, 0]] }));
  const exterior = shell.slice().reverse();
  const shown = ctx.selectFieldLinesByStride({ shell, exterior }, 2);
  assert.deepEqual(Array.from(shown.shell), [shell[0], shell[2], shell[4]]);
  assert.deepEqual(Array.from(shown.exterior), [exterior[0], exterior[2], exterior[4]]);
  const fixture = pairedLineFixture();
  const single = ctx.selectFieldLinesByStride({ exterior: fixture.exterior }, 3);
  assert.deepEqual(Array.from(single.exterior), [fixture.exterior[0], fixture.exterior[3], fixture.exterior[6]]);
  assert.equal(single.shell, undefined);
});

test("paired selection is applied during loading and cached separately for each stride", async () => {
  const ctx = viewer(), fixture = pairedLineFixture();
  ctx.metadata.field_lines = { shell: "shell.json", exterior: "exterior.json" };
  Object.assign(ctx.params, { showFieldLines: true, fieldLineDisplay: "both", lineStride: 3 });
  let fetches = 0;
  ctx.fetchDatasetResource = async url => {
    fetches++;
    return new Response(JSON.stringify(url.endsWith("shell.json") ? fixture.shell : fixture.exterior));
  };
  await ctx.loadFieldLines();
  const cached = { ...ctx.fieldLineGroups };
  assert.deepEqual(Array.from(cached.shell.userData.lines, line => line.line_id), ["seed-0", "seed-3", "seed-6", "seed-9"]);
  assert.deepEqual(Array.from(cached.exterior.userData.lines, line => line.paired_shell_line_id), ["seed-6", "seed-3", "seed-0"]);
  ctx.params.lineStride = 1;
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.shell.userData.lines.length, 12);
  assert.equal(ctx.fieldLineGroups.exterior.userData.lines.length, 7);
  ctx.params.lineStride = 3;
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.shell, cached.shell);
  assert.equal(ctx.fieldLineGroups.exterior, cached.exterior);
  assert.equal(fetches, 2);
  assert.equal(ctx.scene.objects.size, 2);
});

test("real Three.js line geometry keeps every selected pair with coincident CMB endpoints", async () => {
  const ctx = viewer(), fixture = pairedLineFixture();
  Object.assign(ctx, {
    THREE: RealTHREE, Line2, LineGeometry,
    makeLineMaterial: () => new LineMaterial({ vertexColors: true }),
    getFieldLineVertexColor: () => new RealTHREE.Color("red"),
    loadLinesForMode: async mode => fixture[mode],
  });
  vm.runInContext(definition("makeFieldLineGroup"), ctx);
  ctx.metadata.field_lines = { mode: "both" };
  Object.assign(ctx.params, { fieldLineDisplay: "both", lineStride: 3 });
  const { groups } = await ctx.buildFieldLineObjectCacheEntry();
  assert.equal(groups.shell.children.length, 4);
  assert.equal(groups.exterior.children.length, 3);
  for (let i = 0; i < groups.exterior.children.length; i++) {
    const id = groups.exterior.userData.lines[i].paired_shell_line_id;
    const j = groups.shell.userData.lines.findIndex(line => line.line_id === id);
    const end = groups.shell.children[j].geometry.getAttribute("instanceEnd");
    const start = groups.exterior.children[i].geometry.getAttribute("instanceStart");
    assert.deepEqual([end.getX(0), end.getY(0), end.getZ(0)], [start.getX(0), start.getY(0), start.getZ(0)]);
  }
  for (const group of Object.values(groups)) ctx.disposeFieldLineGroupResources(group);
});

test("a field-line HTTP failure does not erase the working lines", async () => {
  const ctx = viewer();
  ctx.metadata.field_lines = { shell: "shell.json", exterior: "exterior.json" };
  ctx.params.showFieldLines = true;
  ctx.params.fieldLineDisplay = "shell";
  ctx.fetchDatasetResource = async () => new Response("[]");
  await ctx.loadFieldLines();
  const original = ctx.fieldLineGroups.shell;
  ctx.params.fieldLineDisplay = "exterior";
  ctx.fetchDatasetResource = async () => new Response("missing", { status: 404 });
  await assert.rejects(ctx.loadFieldLines(), /HTTP 404/);
  assert.equal(ctx.fieldLineGroups.shell, original);
  assert.ok(ctx.scene.objects.has(original));
  assert.equal(original.geometry.disposed, false);
});

test("B² tube controls round-trip through DTV2 and reject invalid settings", () => {
  const ctx = viewer();
  const values = { lineRenderMode: "b2-tubes", lineTubeReference: 2.5, lineTubeDiameter: 0.03,
    lineTubeMinDiameter: 0.001, lineTubeMaxDiameter: 0.1, lineTubeSides: 12,
    lineTubeSimplify: false, lineTubeShapeError: 0.001, lineTubeEnergyErrorPercent: 2.5 };
  Object.assign(ctx.params, values);
  const saved = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  ctx.params.lineRenderMode = "lines";
  ctx.applyViewStateParams(saved);
  for (const [key, value] of Object.entries(values)) assert.equal(ctx.params[key], value);
  assert.equal(ctx.applySnapshotParam("lineRenderMode", "dmfi"), false);
  assert.equal(ctx.applySnapshotParam("lineTubeReference", -1), false);
  assert.equal(ctx.applySnapshotParam("lineTubeSides", 4.5), false);
  assert.equal(ctx.applySnapshotParam("lineTubeDiameter", 1e100), false);
  assert.equal(ctx.applySnapshotParam("lineTubeSimplify", "false"), false);
  assert.equal(ctx.applySnapshotParam("lineTubeShapeError", -1), false);
  assert.equal(ctx.applySnapshotParam("lineTubeEnergyErrorPercent", 100), false);
});

test("tube simplification runs before the budget check and keeps paired footpoints and the original data", async () => {
  const ctx = viewer(), count = 110_000;
  const shell = { line_id: 17, points: Array.from({ length: count }, (_, i) => [0, 0, 0.35 + 0.65 * i / (count - 1)]),
    strength: Array(count).fill(2) };
  const exterior = { paired_shell_line_id: 17, points: Array.from({ length: count }, (_, i) => [0, 0, 1 + i / (count - 1)]),
    strength: Array(count).fill(2) };
  ctx.metadata.field_lines = { mode: "both" };
  ctx.loadLinesForMode = async mode => [mode === "shell" ? shell : exterior];
  Object.assign(ctx.params, { showFieldLines: true, fieldLineDisplay: "both", lineStride: 1,
    lineRenderMode: "b2-tubes", lineTubeSimplify: true });
  await ctx.loadFieldLines();
  const good = ctx.fieldLineGroups;
  const goodShell = good.shell;
  const reducedShell = good.shell.userData.lines[0], reducedExterior = good.exterior.userData.lines[0];
  assert.equal(reducedShell.points.length, 2);
  assert.equal(reducedExterior.points.length, 2);
  assert.deepEqual(reducedShell.points.at(-1), reducedExterior.points[0]);
  assert.equal(reducedShell.line_id, reducedExterior.paired_shell_line_id);
  assert.equal(shell.points.length, count); assert.equal(exterior.points.length, count);
  assert.equal(good.shell.userData.tubeOriginalPoints, count);
  assert.equal(good.shell.userData.tubePoints, 2);
  ctx.params.lineTubeSimplify = false;
  await assert.rejects(ctx.loadFieldLines(), /geometry budget.*Enable Simplify tubes/);
  assert.equal(ctx.fieldLineGroups, good, "an oversized unsimplified request keeps the working display");
  ctx.params.lineTubeSimplify = true;
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.shell, goodShell, "switching back reuses the matching geometry");
});

test("tube memory controls switch between the default and a bounded custom limit", () => {
  const ctx = viewer(), controls = new Map();
  let refreshes = 0;
  const folder = {
    addFolder(name) { assert.equal(name, "Tube memory"); return this; },
    add(object, key, min, max) {
      const controller = {
        domElement: {}, min, max,
        name() { return this; },
        enable(value) { this.enabled = value; return this; },
        onChange(callback) { this.change = callback; return this; },
        onFinishChange(callback) { this.finish = callback; return this; },
        updateDisplay() {},
      };
      controls.set(key, controller);
      return controller;
    },
  };
  ctx.addTubeMemoryControls(folder, () => refreshes++);
  const custom = controls.get("lineTubeCustomMemoryLimit"), limit = controls.get("lineTubeMemoryLimitMiB");
  assert.equal(ctx.tubeGeometryLimitMiB(), 192);
  assert.equal(limit.enabled, false);
  assert.equal(limit.min, 32); assert.equal(limit.max, 2048);
  ctx.params.lineTubeCustomMemoryLimit = true;
  custom.change();
  assert.equal(limit.enabled, true);
  for (const [input, expected] of [[512, 512], [0, 192], [NaN, 192], [Infinity, 192], [-5, 192], [1, 32], [1e6, 2048], [300.7, 301]]) {
    ctx.params.lineTubeMemoryLimitMiB = input;
    limit.finish();
    assert.equal(ctx.params.lineTubeMemoryLimitMiB, expected);
    assert.equal(ctx.tubeGeometryLimitMiB(), expected);
  }
  ctx.params.lineTubeCustomMemoryLimit = false;
  custom.change();
  assert.equal(limit.enabled, false);
  assert.equal(ctx.tubeGeometryLimitMiB(), 192);
  ctx.params.lineTubeCustomMemoryLimit = true;
  custom.change();
  assert.equal(ctx.tubeGeometryLimitMiB(), 301, "turning off retains the user's custom value");
  assert.equal(refreshes, 11);
});

function budgetViewer() {
  const ctx = viewer();
  ctx.metadata.field_lines = { mode: "both" };
  Object.assign(ctx.params, { showFieldLines: true, fieldLineDisplay: "both", lineStride: 1 });
  // The real estimator sees ~142 MiB per domain, ~284 MiB combined. The renderer
  // double avoids allocating hundreds of megabytes in this policy regression.
  ctx.loadLinesForMode = async mode => [{ line_id: 1, paired_shell_line_id: 1,
    type: mode, points: { length: 150_000 }, strength: [2] }];
  return ctx;
}

test("custom tube memory counts both domains and checks cached geometry without rebuilding it", async () => {
  const ctx = budgetViewer();
  await ctx.loadFieldLines();
  const original = ctx.fieldLineGroups.shell;
  ctx.params.lineRenderMode = "b2-tubes";
  await assert.rejects(ctx.loadFieldLines(), /estimated 283\.8 MiB, limit 192 MiB.*Tube memory/);
  assert.equal(ctx.fieldLineGroups.shell, original);
  Object.assign(ctx.params, { lineTubeCustomMemoryLimit: true, lineTubeMemoryLimitMiB: 384 });
  await ctx.loadFieldLines();
  const tubes = ctx.fieldLineGroups.shell, key = ctx.getFieldLineObjectCacheKey();
  assert.notEqual(tubes, original);
  ctx.params.lineTubeCustomMemoryLimit = false;
  await assert.rejects(ctx.loadFieldLines(), /limit 192 MiB/);
  assert.equal(ctx.fieldLineGroups.shell, tubes, "lowering the limit preserves the last working display");
  ctx.params.lineRenderMode = "lines";
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.shell, original, "the cap does not block ordinary lines");
  ctx.params.lineRenderMode = "b2-tubes";
  ctx.loadLinesForMode = async () => { throw new Error("Cached geometry should be reused"); };
  await assert.rejects(ctx.loadFieldLines(), /limit 192 MiB/);
  assert.equal(ctx.fieldLineGroups.shell, original, "an over-budget cached entry cannot replace the display");
  Object.assign(ctx.params, { lineTubeCustomMemoryLimit: true, lineTubeMemoryLimitMiB: 512 });
  assert.equal(ctx.getFieldLineObjectCacheKey(), key, "memory preferences do not duplicate geometry");
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.shell, tubes);
  assert.equal(ctx.fieldLineObjectCache.size, 2);
});

test("pending shared tube builds use the latest memory limit before allocation", async () => {
  for (const raising of [true, false]) {
    const ctx = budgetViewer(), gate = deferred();
    await ctx.loadFieldLines();
    const original = ctx.fieldLineGroups.shell, load = ctx.loadLinesForMode;
    let reads = 0, allocations = 0;
    const makeGroup = ctx.makeFieldLineGroup;
    ctx.makeFieldLineGroup = (...args) => { allocations++; return makeGroup(...args); };
    ctx.loadLinesForMode = async mode => { reads++; await gate.promise; return load(mode); };
    Object.assign(ctx.params, { lineRenderMode: "b2-tubes", lineTubeCustomMemoryLimit: !raising,
      lineTubeMemoryLimitMiB: 384 });
    const first = ctx.loadFieldLines();
    ctx.params.lineTubeCustomMemoryLimit = raising;
    const latest = ctx.loadFieldLines();
    const checked = raising ? latest : assert.rejects(latest, /limit 192 MiB/);
    gate.resolve();
    await Promise.all([first, checked]);
    assert.equal(reads, 2, "requests share one build for shell and exterior");
    assert.equal(allocations, raising ? 2 : 0);
    if (raising) assert.notEqual(ctx.fieldLineGroups.shell, original);
    else assert.equal(ctx.fieldLineGroups.shell, original);
  }
});

test("a memory change while accepting a cached entry is checked before replacing visible lines", async () => {
  const ctx = budgetViewer();
  Object.assign(ctx.params, { lineRenderMode: "b2-tubes", lineTubeCustomMemoryLimit: true,
    lineTubeMemoryLimitMiB: 384 });
  await ctx.loadFieldLines();
  ctx.params.lineRenderMode = "lines";
  await ctx.loadFieldLines();
  const original = ctx.fieldLineGroups.shell;
  ctx.params.lineRenderMode = "b2-tubes";
  const ensure = ctx.ensureFieldLineObjectCacheEntry;
  ctx.ensureFieldLineObjectCacheEntry = async context => {
    const entry = await ensure(context);
    ctx.params.lineTubeCustomMemoryLimit = false;
    return entry;
  };
  await assert.rejects(ctx.loadFieldLines(), /limit 192 MiB/);
  assert.equal(ctx.fieldLineGroups.shell, original);
});

test("view codes and dataset defaults preserve the session's tube memory preference", () => {
  const ctx = viewer();
  Object.assign(ctx.params, { lineTubeCustomMemoryLimit: true, lineTubeMemoryLimitMiB: 512 });
  const state = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  assert.equal(Object.hasOwn(state.params, "lineTubeCustomMemoryLimit"), false);
  assert.equal(Object.hasOwn(state.params, "lineTubeMemoryLimitMiB"), false);
  ctx.applyViewStateParams({ version: 2, scope: "view-only",
    params: { lineTubeCustomMemoryLimit: false, lineTubeMemoryLimitMiB: 2048, lineTubeSides: 12 } });
  assert.equal(ctx.params.lineTubeSides, 12, "the appearance still applies");
  ctx.applyDefaultFields = () => {};
  ctx.applyDefaultDatasetView();
  assert.equal(ctx.params.lineTubeCustomMemoryLimit, true);
  assert.equal(ctx.params.lineTubeMemoryLimitMiB, 512);
});

test("automatic tube limits round-trip and geometry caching includes the fitting budget", () => {
  const ctx = viewer();
  Object.assign(ctx.params, { lineTubeAutoDetail: true, lineTubeAutoMaxShapeError: 0.003,
    lineTubeAutoMaxEnergyErrorPercent: 3, lineTubeCustomMemoryLimit: true, lineTubeMemoryLimitMiB: 256 });
  const key = ctx.getFieldLineObjectCacheKey();
  const saved = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  ctx.params.lineTubeAutoDetail = false;
  ctx.applyViewStateParams(saved);
  assert.equal(ctx.params.lineTubeAutoDetail, true);
  assert.equal(ctx.params.lineTubeAutoMaxShapeError, 0.003);
  assert.equal(ctx.params.lineTubeAutoMaxEnergyErrorPercent, 3);
  ctx.params.lineTubeMemoryLimitMiB = 512;
  assert.notEqual(ctx.getFieldLineObjectCacheKey(), key);
  assert.equal(ctx.applySnapshotParam("lineTubeAutoMaxShapeError", 1), false);
  assert.equal(ctx.applySnapshotParam("lineTubeAutoMaxEnergyErrorPercent", 100), false);
});

test("the viewer uses background-prepared tube geometry with captured colours and connected lines", async () => {
  const ctx = viewer(), fixture = pairedLineFixture(), jobs = [];
  for (const lines of Object.values(fixture)) for (const line of lines) line.strength = line.points.map(() => 2);
  Object.assign(ctx, {
    THREE: RealTHREE, Line2, LineGeometry, unpackGeometry,
    makeLineMaterial: () => new LineMaterial({ vertexColors: true }),
    getFieldLineVertexColor: () => new RealTHREE.Color("red"),
    loadLinesForMode: async mode => fixture[mode],
    runGeometryJob: async (type, payload) => { jobs.push(type); return executeGeometryJob(type, structuredClone(payload)); },
  });
  for (const name of ["makeFieldLineGroup", "prepareTubeLinesInBackground", "buildTubeGeometriesInBackground"]) {
    vm.runInContext(definition(name), ctx);
  }
  ctx.metadata.field_lines = { mode: "both" };
  Object.assign(ctx.params, { showFieldLines: true, lineStride: 3, fieldLineDisplay: "both", lineRenderMode: "b2-tubes" });
  await ctx.loadFieldLines();
  assert.deepEqual(jobs, ["prepare-tubes", "tubes", "tubes"]);
  const { shell, exterior } = ctx.fieldLineGroups;
  assert.equal(shell.children.length, 4); assert.equal(exterior.children.length, 3);
  for (const group of [shell, exterior]) for (const mesh of group.children) {
    assert.ok(mesh.geometry.boundingSphere.radius > 0);
    assert.ok(mesh.geometry.attributes.normal.array.every(Number.isFinite));
    assert.equal(mesh.geometry.attributes.color.getX(0), 1);
    assert.equal(mesh.geometry.attributes.color.getY(0), 0);
    assert.equal(mesh.userData.isMagneticTube, true);
  }
  for (const line of exterior.userData.lines) assert.ok(shell.userData.lines.some(s => s.line_id === line.paired_shell_line_id));
  ctx.disposeHeavyPlaybackCaches();
});

test("dataset response progress displays the logical filename and releases the operation", async () => {
  const ctx = viewer(), updates = [];
  Object.assign(ctx, { readResponseWithProgress });
  for (const name of ["RESPONSE_CLEANUP", "RESPONSE_ABORT_CONTROLLER", "RESPONSE_PROGRESS"]) vm.runInContext(constant(name), ctx);
  vm.runInContext(definition("readDatasetResponse"), ctx);
  let finished = 0;
  ctx.workProgress.begin = text => ({ update: p => updates.push(p), finish: () => finished++ });
  const response = new Response(new Uint8Array([0, 1, 2, 3]), { headers: { "Content-Length": "4" } });
  response.deepDatasetLabel = "Loading Br_volume.f32";
  const result = await ctx.readDatasetResponse(response, "arrayBuffer");
  assert.equal(result.byteLength, 4);
  assert.match(updates.at(-1).label, /Br_volume\.f32/);
  assert.equal(updates.at(-1).fraction, 1);
  assert.equal(finished, 1);
});

test("cancelling before dataset commit keeps the previous dataset and allows retry", async () => {
  const ctx = viewer();
  datasetLoader(ctx, null);
  const previousMetadata = ctx.metadata, previousCoords = ctx.coords;
  const gate = deferred(), started = deferred();
  let cancel, message;
  ctx.workProgress.begin = (_, onCancel) => { cancel = onCancel; return { update() {}, finish() {} }; };
  ctx.setStatus = text => { message = text; };
  ctx.loadMetadataForBase = async () => { started.resolve(); await gate.promise; return previousMetadata; };
  const pending = ctx.loadDatasetFromParams();
  await started.promise;
  cancel(); gate.resolve();
  assert.equal(await pending, false);
  assert.equal(ctx.metadata, previousMetadata); assert.equal(ctx.coords, previousCoords);
  assert.equal(ctx.datasetRootPath, "demo"); assert.equal(ctx.datasetLoadInProgress, false);
  assert.match(message, /cancelled/);
  assert.equal(ctx.datasetRequestSignal, null);
  datasetLoader(ctx, null);
  assert.equal(await ctx.loadDatasetFromParams(), true);
});

test("cancelling after dataset commit restores the old appearance with an un-aborted read context", async () => {
  const ctx = viewer();
  datasetLoader(ctx, null);
  ctx.params.backgroundColor = "#abcdef";
  const previousMetadata = ctx.metadata;
  let cancel, renders = 0, message;
  ctx.workProgress.begin = (_, onCancel) => { cancel = onCancel; return { update() {}, finish() {} }; };
  ctx.setStatus = text => { message = text; };
  ctx.rebuildAllMeshes = async () => {
    renders++;
    if (renders === 1) {
      assert.equal(ctx.datasetRootPath, "new-dataset");
      cancel();
      throw new DOMException("Cancelled", "AbortError");
    }
    assert.equal(ctx.datasetRequestSignal, null, "old uncached files can be read during rollback");
    assert.equal(ctx.params.backgroundColor, "#abcdef");
    assert.equal(ctx.metadata, previousMetadata);
  };
  assert.equal(await ctx.loadDatasetFromParams(), false);
  assert.equal(renders, 2); assert.equal(ctx.datasetRootPath, "demo");
  assert.equal(ctx.datasetLoadInProgress, false);
  assert.match(message, /cancelled.*previous dataset/);
});

test("the title reports tube geometry against the user's current limit", () => {
  const ctx = viewer();
  vm.runInContext(definition("setStatusSummary"), ctx);
  let status;
  ctx.setStatus = value => { status = value; };
  ctx.formatNumber = String;
  Object.assign(ctx.params, { showFieldLines: true, lineRenderMode: "b2-tubes",
    lineTubeCustomMemoryLimit: true, lineTubeMemoryLimitMiB: 512 });
  ctx.fieldLineGroups.shell = { userData: { tubeEstimatedBytes: 20 * 1024 ** 2 } };
  ctx.setStatusSummary();
  assert.match(status, /mesh estimate 20\.0\/512 MiB/);
  ctx.params.lineTubeCustomMemoryLimit = false;
  ctx.setStatusSummary();
  assert.match(status, /mesh estimate 20\.0\/192 MiB/);
});

test("tube stride preserves connected groups and uses one reference before thinning", async () => {
  const ctx = viewer(), fixture = pairedLineFixture();
  for (const [mode, lines] of Object.entries(fixture)) {
    for (const [index, line] of lines.entries()) line.strength = line.points.map(() => mode === "shell" && index === 1 ? 20 : 2);
  }
  Object.assign(ctx, {
    THREE: RealTHREE, Line2, LineGeometry,
    makeLineMaterial: () => new LineMaterial({ vertexColors: true }),
    getFieldLineVertexColor: () => new RealTHREE.Color("red"),
    loadLinesForMode: async mode => fixture[mode],
  });
  vm.runInContext(definition("makeFieldLineGroup"), ctx);
  ctx.metadata.field_lines = { mode: "both" };
  Object.assign(ctx.params, { showFieldLines: true, fieldLineDisplay: "both", lineStride: 3, lineRenderMode: "b2-tubes" });
  await ctx.loadFieldLines();
  const { shell, exterior } = ctx.fieldLineGroups;
  assert.equal(shell.children.length, 4);
  assert.equal(exterior.children.length, 3);
  assert.equal(shell.userData.tubeReference, 20);
  assert.equal(exterior.userData.tubeReference, 20);
  for (const line of exterior.userData.lines) {
    assert.ok(shell.userData.lines.some(s => s.line_id === line.paired_shell_line_id));
  }
  assert.ok(shell.children.every(object => object.isMesh && object.userData.isMagneticTube));
  const key = ctx.getFieldLineObjectCacheKey();
  ctx.params.lineTubeReference = 10;
  assert.notEqual(ctx.getFieldLineObjectCacheKey(), key);
  ctx.params.lineTubeReference = 0;
  ctx.params.lineOpacity = 0.5;
  ctx.updateFieldLineVisuals();
  for (const group of [shell, exterior]) for (const object of group.children) {
    assert.equal(object.material.alphaHash, true);
    assert.equal(object.material.depthWrite, true);
    assert.equal(object.material.transparent, false);
  }
  ctx.params.lineValueTransform = "log10";
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.shell.userData.tubeReference, 20, "colour transform cannot change tube scaling");
  for (const entry of ctx.fieldLineObjectCache.values()) {
    for (const group of Object.values(entry.groups)) ctx.disposeFieldLineGroupResources(group);
  }
});

test("legacy internal tube strengths use the captured Babs grid without mutating line data", async () => {
  const ctx = viewer();
  const original = [{ points: [[0.5, 0, 0], [1, 0, 0]] }];
  ctx.metadata.fields.Babs = "Babs.f32";
  ctx.metadata.field_lines = { mode: "shell" };
  Object.assign(ctx.params, { fieldLineDisplay: "shell", lineRenderMode: "b2-tubes" });
  ctx.loadLinesForMode = async () => original;
  ctx.loadField = async name => { assert.equal(name, "Babs"); return new Float32Array([2, 4]); };
  ctx.sampleVolumeNearest = (field, x) => field[x === 0.5 ? 0 : 1];
  const entry = await ctx.buildFieldLineObjectCacheEntry();
  assert.deepEqual(Array.from(entry.groups.shell.userData.lines[0].strength), [2, 4]);
  assert.equal(entry.groups.shell.userData.lines[0].strength_source, "viewer_grid_Babs");
  assert.equal(original[0].strength, undefined);
});

test("excessive tube geometry leaves the last displayed field lines intact", async () => {
  const ctx = viewer();
  ctx.metadata.field_lines = { mode: "shell" };
  Object.assign(ctx.params, { showFieldLines: true, fieldLineDisplay: "shell", lineStride: 1 });
  ctx.loadLinesForMode = async () => [{ points: [[0, 0, 0], [0, 0, 1]], strength: [1, 1] }];
  await ctx.loadFieldLines();
  const original = ctx.fieldLineGroups.shell;
  ctx.params.lineRenderMode = "b2-tubes";
  ctx.loadLinesForMode = async () => [{ points: { length: 10_000_000 }, strength: [1] }];
  await assert.rejects(ctx.loadFieldLines(), /geometry budget.*limit 192 MiB/);
  assert.equal(ctx.fieldLineGroups.shell, original);
  assert.ok(ctx.scene.objects.has(original));
  assert.equal(original.geometry.disposed, false);
});

test("sequence frames read their own coordinate file even when dimensions match", async () => {
  const ctx = viewer(), newCoords = structuredClone(ctx.coords);
  newCoords.r[1] = 0.8;
  Object.assign(ctx, {
    sequenceFrameLoading: false, sequenceIndex: { frames: [{ path: "frames/second" }] },
    sequenceFrameBasePath: frame => frame.path,
    loadMetadataForBase: async () => ({ ...ctx.metadata }),
    refreshSequenceControllers: () => {}, applyDefaultFields: () => {}, updateVisibility: () => {},
    setDeferredSequenceObjectVisibility: () => {}, formatBytes: String,
  });
  let coordinateReads = 0, reuseGeometry;
  ctx.loadCoordinatesForBase = async base => {
    assert.equal(base, "frames/second"); coordinateReads++; return newCoords;
  };
  ctx.rebuildAllMeshes = async options => { reuseGeometry = options.reuseGeometry; };
  ctx.params.showFieldLines = false;
  Object.assign(ctx.params, { backgroundColor: "#345678", cameraDistance: 7, legendCollapsed: true });
  assert.equal(await ctx.loadFrameByIndex(0), true);
  assert.equal(coordinateReads, 1);
  assert.equal(ctx.coords, newCoords);
  assert.equal(reuseGeometry, false);
  assert.equal(ctx.sequenceFrameLoading, false);
  assert.equal(ctx.params.backgroundColor, "#345678");
  assert.equal(ctx.params.cameraDistance, 7);
  assert.equal(ctx.params.legendCollapsed, true);
});

test("dataset view is applied before the first render, without changing its data source", async () => {
  const ctx = viewer();
  const code = presetCode(ctx, { cameraDistance: 5, backgroundColor: "#123456", earthRadiusScale: 2.1,
    legendCollapsed: true, isoField: "missing", datasetPath: "wrong", sequenceFrame: 99 });
  datasetLoader(ctx, code);
  let renders = 0;
  ctx.rebuildAllMeshes = async () => {
    renders++;
    assert.equal(ctx.params.cameraDistance, 5);
    assert.equal(ctx.params.backgroundColor, "#123456");
    assert.equal(ctx.params.earthRadiusScale, 2.1);
    assert.equal(ctx.params.legendCollapsed, true);
  };
  let status;
  ctx.setStatusSummary = message => { status = message; };
  assert.equal(await ctx.loadDatasetFromParams(), true);
  assert.equal(renders, 1);
  assert.equal(ctx.datasetRootPath, "new-dataset");
  assert.equal(ctx.params.datasetPath, "new-dataset");
  assert.equal(ctx.params.sequenceFrame, 0);
  assert.equal(ctx.params.isoField, "ur");
  assert.match(status, /view.DTV2 applied.*unavailable fields skipped: missing/);
  assert.equal(ctx.datasetLoadInProgress, false);
});

function cameraViewer() {
  const ctx = viewer();
  ctx.datasetGroup = new RealTHREE.Group();
  Object.assign(ctx.THREE, { Vector3: RealTHREE.Vector3, MathUtils: RealTHREE.MathUtils });
  ctx.camera = new RealTHREE.PerspectiveCamera(45, 1, 0.001, 100);
  ctx.controls = { target: new RealTHREE.Vector3(), update() {
    ctx.camera.lookAt(this.target);
    ctx.camera.updateMatrixWorld(true);
  } };
  ctx.applyDefaultFields = () => {};
  for (const name of ["syncCameraParamsFromCamera", "applyCameraViewFromParams", "resetCameraView"]) {
    vm.runInContext(definition(name), ctx);
  }
  return ctx;
}

test("viewer normalizes solar, benchmark, and small native shells without changing their data", () => {
  const ctx = cameraViewer();
  // Changing units must not alter coordinates, field amplitudes, or view-code units.
  for (const radius of [65860209000, 1.53846153846, 1e-6, 1]) {
    ctx.metadata.r_outer = radius;
    const metadataBefore = JSON.stringify(ctx.metadata), coordsBefore = JSON.stringify(ctx.coords);
    ctx.applyDefaultDatasetView();
    ctx.updateDisplayScale();
    ctx.datasetGroup.updateMatrixWorld(true);
    ctx.applyCameraViewFromParams();
    assert.ok(Math.abs(ctx.camera.position.length() - 3.29) < 1e-12);
    const frustum = new RealTHREE.Frustum().setFromProjectionMatrix(
      new RealTHREE.Matrix4().multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse));
    for (const point of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const displayed = new RealTHREE.Vector3(...point).multiplyScalar(radius)
        .applyMatrix4(ctx.datasetGroup.matrixWorld);
      assert.ok(Math.abs(displayed.length() - 1) < 1e-12);
      assert.ok(frustum.containsPoint(displayed),
        `The shell at radius ${radius} must be visible through the camera frustum`);
    }
    assert.ok(ctx.camera.near < ctx.camera.position.length() - 1);
    assert.ok(ctx.camera.far > ctx.camera.position.length() + 1);
    assert.equal(JSON.stringify(ctx.metadata), metadataBefore);
    assert.equal(JSON.stringify(ctx.coords), coordsBefore);
  }
  assert.equal(ctx.camera.near, 0.001, "Switching back restores unit-scale clipping");
  assert.equal(ctx.camera.far, 100);
});

test("legacy camera positions migrate once and new presets use outer-radius units", () => {
  const ctx = cameraViewer(), radius = 65860209000;
  ctx.metadata.r_outer = radius;
  ctx.applyViewStateParams({version:2,params:{cameraDistance:7 * radius,
    cameraTargetX:0.2 * radius,cameraTargetY:-0.1 * radius,cameraTargetZ:0.3 * radius}});
  assert.equal(ctx.params.cameraDistance, 7);
  assert.equal(ctx.params.cameraTargetX, 0.2);
  ctx.applyCameraViewFromParams();
  const position = ctx.camera.position.clone(), target = ctx.controls.target.clone();
  const code = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  assert.equal(code.cameraLengthUnit, "r_outer");
  ctx.metadata.r_outer = 1.5;
  ctx.applyDefaultDatasetView();
  ctx.applyViewStateParams(code);
  ctx.applyCameraViewFromParams();
  assert.ok(ctx.camera.position.distanceTo(position) < 1e-12);
  assert.ok(ctx.controls.target.distanceTo(target) < 1e-12);
  ctx.resetCameraView();
  assert.ok(Math.abs(ctx.camera.position.length() - Math.hypot(3, 1.35)) < 1e-12);
  assert.equal(ctx.controls.target.length(), 0);
  ctx.camera.position.multiplyScalar(1000);
  ctx.updateCameraClipping();
  assert.ok(ctx.camera.far > ctx.camera.position.length() + 1);
});

test("simulation time settings survive saved views and reject invalid values", () => {
  const ctx = cameraViewer();
  ctx.params.showSimulationTime = false;
  ctx.params.simulationTimePosition = "top-right";
  ctx.params.simulationTimePrecision = 9;
  ctx.params.simulationTimeSize = 24;
  const saved = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  ctx.applyDefaultDatasetView();
  ctx.applyViewStateParams(saved);
  assert.equal(ctx.params.showSimulationTime, false);
  assert.equal(ctx.params.simulationTimePosition, "top-right");
  assert.equal(ctx.params.simulationTimePrecision, 9);
  assert.equal(ctx.params.simulationTimeSize, 24);
  assert.equal(ctx.applySnapshotParam("simulationTimePosition", "outside"), false);
  assert.equal(ctx.applySnapshotParam("simulationTimePrecision", 2.5), false);
  assert.equal(ctx.applySnapshotParam("simulationTimeSize", -1), false);
});

test("all render paths scale native geometry together while preserving buffers and lighting", () => {
  const ctx = cameraViewer(), radius = 65860209000;
  ctx.scene = new RealTHREE.Scene();
  ctx.scene.add(ctx.datasetGroup);
  const light = new RealTHREE.DirectionalLight();
  light.position.set(5, 0, 0);ctx.scene.add(light);
  const surface = new RealTHREE.Mesh(new RealTHREE.SphereGeometry(radius, 8, 8), new RealTHREE.MeshBasicMaterial());
  const line = new RealTHREE.Line(new RealTHREE.BufferGeometry().setFromPoints([
    new RealTHREE.Vector3(radius, 0, 0), new RealTHREE.Vector3(3 * radius, 0, 0)]));
  ctx.datasetGroup.add(surface, line);
  const original = line.geometry.attributes.position.array.slice();
  let renders = 0;
  ctx.renderer = {render(scene, camera) {
    assert.equal(scene, ctx.scene);assert.equal(camera, ctx.camera);
    scene.updateMatrixWorld(true);renders++;
    const end = new RealTHREE.Vector3().fromBufferAttribute(line.geometry.attributes.position, 1);
    assert.ok(Math.abs(line.localToWorld(end).length() - 3) < 1e-6);
    assert.equal(light.getWorldPosition(new RealTHREE.Vector3()).x, 5);
  }};
  ctx.metadata.r_outer = radius;
  ctx.renderScene();
  assert.equal(renders, 1);
  assert.deepEqual(line.geometry.attributes.position.array, original);
  assert.equal((source.match(/renderer\.render\(scene, camera\)/g) || []).length, 1,
    "Interactive and export rendering must share the normalization setup");
});

test("reloading after deleting a Figshare or Zenodo view resets the rendered appearance and camera", async () => {
  for (const provider of ["figshare", "zenodo"]) {
    const { ctx, state, root } = repositoryViewLoader(provider, "33455530");
    const readResource = ctx.fetchDatasetResource, fetch = ctx.fetchWithTimeout;
    datasetLoader(ctx, null);
    ctx.fetchDatasetResource = readResource;
    ctx.params.datasetPath = root;
    ctx.params.sequenceCacheLimitMB = 768;
    ctx.params.secondaryDatasetPath = "keep-this-comparison-path";
    ctx.fetchWithTimeout = (url, options, timeout) => url.includes("/view-")
      ? Promise.resolve(new Response(presetCode(ctx, {
        cameraDistance: 7, cameraAzimuthDeg: 25, cameraElevationDeg: 60,
        cameraTargetX: 0.2, cameraTargetY: -0.1, cameraTargetZ: 0.5, cameraFovDeg: 30,
        backgroundColor: "#abcdef", cmbScale: "manual", cmbMin: -8, cmbMax: 9,
        showCMB: false, showIsosurfaces: true, isoPositiveValue: 0.8,
        legendCollapsed: true, titleVisible: false, titleWidth: 700,
        exportPanelCollapsed: true, earthTextureBody: "mars", lineRenderMode: "b2-tubes",
      }))) : fetch(url, options, timeout);
    Object.assign(ctx.THREE, { Vector3: RealTHREE.Vector3, MathUtils: RealTHREE.MathUtils });
    ctx.camera = new RealTHREE.PerspectiveCamera(45, 1, 0.001, 100);
    ctx.camera.position.set(0, -3, 1.35);
    ctx.controls = { target: new RealTHREE.Vector3(), update: () => {} };
    for (const name of ["syncCameraParamsFromCamera", "applyCameraViewFromParams"]) {
      vm.runInContext(definition(name), ctx);
    }
    const renders = [];
    ctx.rebuildAllMeshes = async () => renders.push({ ...ctx.params });
    let message;
    ctx.setStatusSummary = text => { message = text; };
    assert.equal(await ctx.loadDatasetFromParams(), true);
    assert.equal(ctx.params.cameraDistance, 7);
    assert.equal(ctx.initialDatasetView.source, "view.DTV2");
    assert.equal(ctx.initialDatasetView.snapshot.params.cameraDistance, 7);
    assert.equal(ctx.initialDatasetView.snapshot.params.cmbMin, -8);
    assert.equal(ctx.camera.fov, 30);
    assert.equal(renders[0].backgroundColor, "#abcdef");
    assert.match(message, /view\.DTV2 applied/);

    state.hasView = false;
    assert.equal(await ctx.loadDatasetFromParams(), true);
    assert.equal(ctx.initialDatasetView.source, "default view");
    assert.equal(ctx.initialDatasetView.snapshot.params.cmbScale, "minmax");
    const displayed = renders.at(-1);
    assert.equal(renders.length, 2);
    assert.equal(displayed.cameraDistance, 3.29);
    assert.equal(displayed.cameraAzimuthDeg, -90);
    assert.equal(displayed.cameraElevationDeg, 24);
    assert.ok(Math.abs(ctx.camera.position.length() - 3.29) < 1e-12);
    assert.deepEqual(ctx.controls.target.toArray(), [0, 0, 0]);
    assert.deepEqual(ctx.camera.up.toArray(), [0, 0, 1]);
    assert.equal(ctx.camera.fov, 45);
    assert.equal(displayed.backgroundColor, "#050505");
    assert.equal(displayed.cmbScale, "minmax");
    assert.equal(displayed.cmbMin, -1);
    assert.equal(displayed.cmbMax, 1);
    assert.equal(displayed.showCMB, true);
    assert.equal(displayed.showIsosurfaces, false);
    assert.equal(displayed.isoPositiveValue, 0.1);
    assert.equal(displayed.legendCollapsed, false);
    assert.equal(displayed.titleVisible, true);
    assert.equal(displayed.titleWidth, 390);
    assert.equal(displayed.exportPanelCollapsed, false);
    assert.equal(displayed.earthTextureBody, "earth");
    assert.equal(displayed.lineRenderMode, "lines");
    assert.equal(ctx.params.datasetPath, root);
    assert.equal(ctx.params.secondaryDatasetPath, "keep-this-comparison-path");
    assert.equal(ctx.params.sequenceCacheLimitMB, 768);
    assert.match(message, /default view applied/);
    assert.doesNotMatch(message, /view\.DTV2 applied/);
  }
});

test("a new local dataset without a view starts with defaults and fields from its own metadata", async () => {
  const { ctx, selections } = localDatasetViewer();
  const first = selectedFolder(ctx, 1), second = selectedFolder(ctx, 2);
  first.files.set("view.DTV2", new Blob([presetCode(ctx, {
    cameraDistance: 7, backgroundColor: "#abcdef", showCMB: false,
    legendCollapsed: true, isoField: "Br",
  })]));
  const meta = JSON.parse(await second.files.get("metadata.json").text());
  meta.fields = { Comp: "Comp.f32" };
  second.files.set("metadata.json", new Blob([JSON.stringify(meta)]));
  second.files.set("Comp.f32", new Blob([new Float32Array(36).fill(2)]));
  selections.push(first, second);
  assert.equal(await ctx.selectDatasetFolder("primary"), true);
  assert.equal(ctx.params.cameraDistance, 7);
  const firstPath = ctx.datasetRootPath;
  assert.equal(await ctx.selectDatasetFolder("primary"), true);
  assert.notEqual(ctx.datasetRootPath, firstPath);
  assert.equal(ctx.params.cameraDistance, 3.29);
  assert.equal(ctx.params.backgroundColor, "#050505");
  assert.equal(ctx.params.showCMB, true);
  assert.equal(ctx.params.legendCollapsed, false);
  for (const key of ["cmbField", "icbField", "equatorField", "isoField"]) {
    assert.equal(ctx.params[key], "Comp");
  }
  assert.equal(ctx.displayed[0], 2);
  assert.equal(ctx.activeDatasetFolderSource, second);
});

test("sequence view removal tries the first-frame fallback then defaults when both are absent", async () => {
  const ctx = viewer();
  datasetLoader(ctx, null);
  let rootView = true, frameView = true;
  ctx.params.datasetPath = "sequence";
  ctx.fetchSequenceIndexForRoot = async () => ({ frames: [{ path: "frames/first" }, { path: "frames/second" }] });
  ctx.fetchDatasetResource = async url => {
    const isRoot = url === "sequence/view.DTV2";
    return (isRoot ? rootView : frameView)
      ? new Response(presetCode(ctx, { cameraDistance: isRoot ? 6 : 8 }))
      : new Response("", { status: 404 });
  };
  assert.equal(await ctx.loadDatasetFromParams(), true);
  assert.equal(ctx.params.cameraDistance, 6);
  rootView = false;
  assert.equal(await ctx.loadDatasetFromParams(), true);
  assert.equal(ctx.params.cameraDistance, 8);
  frameView = false;
  assert.equal(await ctx.loadDatasetFromParams(), true);
  assert.equal(ctx.params.cameraDistance, 3.29);
  assert.equal(ctx.dataBasePath, "sequence/frames/first");
  assert.equal(ctx.params.sequencePlaybackFirst, 0);
  assert.equal(ctx.params.sequencePlaybackLast, 1);
});

test("a partial new dataset view starts from defaults while failed no-view loads preserve the old view", async () => {
  const ctx = viewer();
  datasetLoader(ctx, presetCode(ctx, { backgroundColor: "#fedcba" }));
  Object.assign(ctx.params, { cameraDistance: 9, backgroundColor: "#123456", legendCollapsed: true });
  assert.equal(await ctx.loadDatasetFromParams(), true);
  assert.equal(ctx.params.backgroundColor, "#fedcba");
  assert.equal(ctx.params.cameraDistance, 3.29);
  assert.equal(ctx.params.legendCollapsed, false);
  for (const stage of ["metadata", "volume", "render"]) {
    const ctx = viewer();
    datasetLoader(ctx, null);
    ctx.console = { ...console, error: () => {} };
    Object.assign(ctx.params, { cameraDistance: 9, backgroundColor: "#123456", legendCollapsed: true });
    const oldMetadata = ctx.metadata;
    const fail = async () => { throw new Error(`New dataset ${stage} failure`); };
    if (stage === "metadata") ctx.loadMetadataForBase = fail;
    else if (stage === "volume") ctx.loadFloat32ForBase = fail;
    else ctx.rebuildAllMeshes = async () => { if (ctx.datasetRootPath === "new-dataset") await fail(); };
    assert.equal(await ctx.loadDatasetFromParams(), false);
    assert.equal(ctx.params.cameraDistance, 9);
    assert.equal(ctx.params.backgroundColor, "#123456");
    assert.equal(ctx.params.legendCollapsed, true);
    assert.equal(ctx.datasetRootPath, "demo");
    assert.equal(ctx.metadata, oldMetadata);
  }
});

test("missing, malformed and unsupported optional view files do not block dataset loading", async () => {
  for (const contents of [null, "not a code", "DTV2:bad", "<!doctype html><html></html>",
    "DTV2:" + btoa(JSON.stringify({ version: 2, scope: "view-only", params: [] })),
    "DTV2:" + btoa(JSON.stringify({ version: 1, params: { cameraDistance: 9 } }))]) {
    const ctx = viewer();
    datasetLoader(ctx, contents);
    Object.assign(ctx.params, { cameraDistance: 9, backgroundColor: "#abcdef", showCMB: false, legendCollapsed: true });
    assert.equal(await ctx.loadDatasetFromParams(), true);
    assert.equal(ctx.params.cameraDistance, 3.29);
    assert.equal(ctx.params.backgroundColor, "#050505");
    assert.equal(ctx.params.showCMB, true);
    assert.equal(ctx.params.legendCollapsed, false);
  }
});

test("an unrenderable optional view falls back to the normal view of the new dataset", async () => {
  const ctx = viewer();
  datasetLoader(ctx, presetCode(ctx, { cameraDistance: 6, isoPositiveValue: 0.8 }));
  Object.assign(ctx.params, { cameraDistance: 9, backgroundColor: "#abcdef", legendCollapsed: true });
  const seen = [];
  ctx.rebuildAllMeshes = async () => {
    seen.push(ctx.params.cameraDistance);
    if (ctx.params.cameraDistance === 6) throw new Error("saved surface cannot be built");
  };
  let message;
  ctx.setStatus = (text, options) => { if (options?.level === "warning") message = text; };
  assert.equal(await ctx.loadDatasetFromParams(), true);
  assert.deepEqual(seen, [6, 3.29]);
  assert.equal(ctx.datasetRootPath, "new-dataset");
  assert.equal(ctx.params.isoPositiveValue, 0.1);
  assert.equal(ctx.params.backgroundColor, "#050505");
  assert.equal(ctx.params.legendCollapsed, false);
  assert.match(message, /default view used/);
});

test("a failed dataset switch restores the previous appearance and folder save target", async () => {
  const ctx = viewer(), old = writableFolder();
  ctx.activeDatasetFolderSource = old.source;
  ctx.console = { ...console, error: () => {} };
  datasetLoader(ctx, presetCode(ctx, { cameraDistance: 6, backgroundColor: "#abcdef" }));
  Object.assign(ctx.params, { cameraDistance: 9, backgroundColor: "#123456", legendCollapsed: true });
  ctx.params.sequencePlaying = true;
  const oldMetadata = ctx.metadata, oldColour = ctx.params.backgroundColor;
  ctx.rebuildAllMeshes = async () => {
    if (ctx.datasetRootPath === "new-dataset") throw new Error("new bundle unavailable");
  };
  assert.equal(await ctx.loadDatasetFromParams(), false);
  assert.equal(ctx.datasetRootPath, "demo");
  assert.equal(ctx.metadata, oldMetadata);
  assert.equal(ctx.params.backgroundColor, oldColour);
  assert.equal(ctx.params.cameraDistance, 9);
  assert.equal(ctx.params.legendCollapsed, true);
  assert.equal(ctx.activeDatasetFolderSource, old.source);
  assert.equal(ctx.params.sequencePlaying, false);
});

test("sequence root view takes precedence; initial frame view is a fallback only", async () => {
  const ctx = viewer(), requests = [];
  let rootMissing = false;
  ctx.fetchDatasetResource = async (url, options) => {
    requests.push(url);
    assert.equal(options.timeoutMs, 5000);
    assert.equal(options.cache, "no-store");
    if (url === "sequence/view.DTV2" && rootMissing) return new Response("", { status: 404 });
    return new Response(presetCode(ctx, { cameraDistance: url === "sequence/view.DTV2" ? 4 : 7 }));
  };
  let loaded = await ctx.loadDatasetViewState("sequence", "sequence/frames/first");
  assert.equal(loaded.snapshot.params.cameraDistance, 4);
  assert.deepEqual(requests, ["sequence/view.DTV2"]);
  rootMissing = true; requests.length = 0;
  loaded = await ctx.loadDatasetViewState("sequence", "sequence/frames/first");
  assert.equal(loaded.snapshot.params.cameraDistance, 7);
  assert.deepEqual(requests, ["sequence/view.DTV2", "sequence/frames/first/view.DTV2"]);
});

test("optional view timeout is nonfatal, while dataset cancellation is respected", async () => {
  const ctx = viewer();
  ctx.fetchDatasetResource = async () => { throw new DOMException("view lookup timed out", "TimeoutError"); };
  let loaded = await ctx.loadDatasetViewState("remote");
  assert.equal(loaded.snapshot, null);
  assert.match(loaded.warnings[0], /timed out/);
  const controller = new AbortController();
  controller.abort();
  ctx.fetchDatasetResource = async () => new Response(presetCode(ctx));
  await assert.rejects(ctx.loadDatasetViewState("remote", "remote", controller.signal), { name: "AbortError" });
});

test("view files use existing HTTP, local filesystem, Figshare and Zenodo routing", async () => {
  const ctx = viewer(), calls = [];
  const repoClient = createRemoteRepositoryClient({
    fetchWithTimeout: (...args) => ctx.fetchWithTimeout(...args),
    readDatasetResponse: (...args) => ctx.readDatasetResponse(...args),
    releaseDatasetResponse: (...args) => ctx.releaseDatasetResponse(...args),
    jsonCache: ctx.jsonCache,
    indexCache: ctx.remoteRepositoryIndexCache,
    setTimeoutFn: (...args) => ctx.window.setTimeout(...args),
    clearTimeoutFn: (...args) => ctx.window.clearTimeout(...args),
  });
  ctx.fetchRemoteRepositoryResource = repoClient.fetchResource;
  ctx.fetchWithTimeout = async (url, options, timeout) => {
    calls.push({ url, cache: options.cache, timeout });
    if (url === "https://api.figshare.com/v3/items/123") {
      return Response.json({ files: [{ id: 7, name: "view.DTV2", download_url: "https://files.example/figshare-view" }] });
    }
    if (url === "https://zenodo.org/api/records/456") {
      return Response.json({ files: [{ key: "view.DTV2", links: { content: "https://files.example/zenodo-view" } }] });
    }
    return new Response(presetCode(ctx, { cameraDistance: 8 }));
  };
  vm.runInContext(definition("fetchDatasetResource"), ctx);
  for (const root of ["https://example.org/data", "localfs:/tmp/data", "figshare:123", "zenodo:456"]) {
    const loaded = await ctx.loadDatasetViewState(root);
    assert.equal(loaded.snapshot.params.cameraDistance, 8);
  }
  const fileCalls = calls.filter(c => !c.url.includes("/api/") && !c.url.includes("api.figshare.com"));
  assert.equal(fileCalls[0].url, "https://example.org/data/view.DTV2");
  assert.ok(fileCalls[1].url.startsWith("/__localfs__/"));
  assert.equal(fileCalls[2].url, "https://files.example/figshare-view");
  assert.equal(fileCalls[3].url, "https://files.example/zenodo-view");
  assert.ok(calls.every(call => call.cache === "no-store" && call.timeout === 5000));
});

function repositoryViewLoader(provider, recordId = "33455986") {
  const ctx = viewer(), calls = [];
  const state = { revision: 1, hasView: true };
  const root = `${provider}:${recordId}`;
  const apiUrl = provider === "figshare"
    ? `https://api.figshare.com/v3/items/${recordId}`
    : `https://zenodo.org/api/records/${recordId}`;
  const apiV2Url = provider === "figshare"
    ? `https://api.figshare.com/v2/articles/${recordId}`
    : null;
  ctx.remoteRepositoryIndexCache = new Map();
  ctx.fetchWithTimeout = async (url, options, timeout) => {
    calls.push({ url, ...options, timeout });
    if (url === apiUrl) {
      const files = [["metadata.json", "https://files.example/metadata"]];
      if (state.hasView) files.push(["view.DTV2", `https://files.example/view-${state.revision}`]);
      return Response.json(provider === "figshare"
        ? { files: files.map(([name, download_url], id) => ({ id, name, download_url })) }
        : { files: files.map(([key, content]) => ({ key, links: { content } })) });
    }
    if (url === "https://files.example/metadata") return Response.json({ fields: {} });
    const revision = Number(url.match(/view-(\d+)$/)?.[1]);
    assert.ok(revision > 0, `Unexpected download: ${url}`);
    return new Response(presetCode(ctx, { cameraDistance: revision + 3 }));
  };
  const repoClient = createRemoteRepositoryClient({
    fetchWithTimeout: (...args) => ctx.fetchWithTimeout(...args),
    readDatasetResponse: (...args) => ctx.readDatasetResponse(...args),
    releaseDatasetResponse: (...args) => ctx.releaseDatasetResponse(...args),
    jsonCache: ctx.jsonCache,
    indexCache: ctx.remoteRepositoryIndexCache,
    setTimeoutFn: (...args) => ctx.window.setTimeout(...args),
    clearTimeoutFn: (...args) => ctx.window.clearTimeout(...args),
  });
  Object.assign(ctx, {
    buildFigshareIndex: repoClient.buildFigshareIndex,
    buildZenodoIndex: repoClient.buildZenodoIndex,
    fetchFigshareFile: repoClient.fetchFigshareFile,
    fetchRemoteRepositoryResource: repoClient.fetchResource,
    refreshRepositoryLookup: repoClient.refreshLookup,
    repoClient,
  });
  vm.runInContext(definition("fetchDatasetResource"), ctx);
  return { ctx, calls, state, root, apiUrl, apiV2Url };
}

test("Figshare reads the direct API and files without contacting the proxy", async () => {
  const { ctx, calls, root, apiUrl } = repositoryViewLoader("figshare");
  const response = await ctx.fetchDatasetResource(`${root}/metadata.json`);
  assert.equal(response.status, 200);
  assert.deepEqual(calls.map(call => call.url), [apiUrl, "https://files.example/metadata"]);
  assert.equal(calls[0].cache, "no-store");
  assert.equal(calls[0].timeout, 15000);
});

test("Figshare retries a transient direct failure once without using the proxy", async () => {
  for (const failure of ["network", "body", "timeout", "http"]) {
    const { ctx, root, apiUrl } = repositoryViewLoader("figshare", "33438247");
    const fetch = ctx.fetchWithTimeout, calls = [], delays = [];
    ctx.window.setTimeout = (callback, delay) => {
      delays.push(delay);
      return setTimeout(callback, 0);
    };
    ctx.fetchWithTimeout = async (url, options, timeout) => {
      calls.push(url);
      if (calls.length === 1) {
        if (failure === "network") throw new Error(`Network request failed for ${url}: NetworkError`);
        if (failure === "timeout") throw new DOMException("Timed out", "TimeoutError");
        if (failure === "http") return new Response("Unavailable", { status: 503 });
        return { ok: true, json: async () => { throw new TypeError("Body stream failed"); } };
      }
      return fetch(url, options, timeout);
    };
    const results = await Promise.all([
      ctx.fetchRemoteRepositoryResource(`${root}/metadata.json`),
      ctx.fetchRemoteRepositoryResource(`${root}/metadata.json`),
    ]);
    assert.ok(results.every(response => response.status === 200));
    assert.deepEqual(calls, [apiUrl, apiUrl, "https://files.example/metadata", "https://files.example/metadata"]);
    assert.deepEqual(delays, [500], "Concurrent file reads share one delayed retry");
  }
});

test("Figshare cancels during the retry delay without another network request", async () => {
  const { ctx } = repositoryViewLoader("figshare");
  const controller = new AbortController();
  let calls = 0, cleared = false;
  ctx.fetchWithTimeout = async () => { calls++; throw new TypeError("Failed to fetch"); };
  ctx.window.setTimeout = (callback, delay) => {
    assert.equal(delay, 500);
    const timer = setTimeout(callback, delay);
    queueMicrotask(() => controller.abort());
    return timer;
  };
  ctx.window.clearTimeout = timer => { cleared = true; clearTimeout(timer); };
  await assert.rejects(ctx.buildFigshareIndex("33438247", { signal: controller.signal }), { name: "AbortError" });
  assert.equal(calls, 1);
  assert.equal(cleared, true);
});

test("Figshare falls back on API failure and preserves nested folder paths", async () => {
  for (const failure of ["network", "http", "json", "schema", "timeout"]) {
    const { ctx, apiUrl, apiV2Url } = repositoryViewLoader("figshare");
    const calls = [], released = [];
    ctx.releaseDatasetResponse = response => released.push(response.status);
    ctx.fetchWithTimeout = async (url, options) => {
      calls.push(url);
      assert.equal(options.cache, "no-store");
      if (url === apiUrl || url === apiV2Url) {
        if (failure === "network") throw new TypeError("Failed to fetch");
        if (failure === "timeout") throw new DOMException("Direct request timed out", "TimeoutError");
        if (failure === "http") return new Response("Forbidden", { status: 403 });
        if (failure === "json") return new Response("<html>Not JSON</html>");
        return Response.json({ error: "Unexpected response" });
      }
      assert.equal(url, "https://deep-figshare-proxy.ludhovik-research.workers.dev/figshare/articles/33455986");
      return Response.json({
        files: [{ id: 1, name: "metadata.json", download_url: "https://files.example/meta" }],
        folder_structure: { 1: "uploads/mantle" },
      });
    };
    const index = await ctx.buildFigshareIndex("33455986");
    assert.equal(index.get("metadata.json").url, "https://files.example/meta");
    assert.equal(index.get("uploads/mantle/metadata.json").id, 1);
    assert.equal(calls.length, ["network", "timeout"].includes(failure) ? 4 : 3);
    if (failure === "http") assert.deepEqual(released, [403, 403]);
  }
});

test("Figshare reports both failed routes and allows a subsequent direct retry", async () => {
  const { ctx, root, apiUrl, apiV2Url } = repositoryViewLoader("figshare");
  const originalFetch = ctx.fetchWithTimeout;
  ctx.fetchWithTimeout = async url => {
    if (url === apiUrl || url === apiV2Url) return new Response("Unavailable", { status: 503 });
    throw new TypeError("Proxy blocked by network");
  };
  const response = await ctx.fetchRemoteRepositoryResource(`${root}/metadata.json`);
  assert.equal(response.status, 502);
  const message = await response.text();
  assert.match(message, /Direct v3 API .*api\.figshare\.com\/v3\/items.*HTTP 503/);
  assert.match(message, /Direct v2 API fallback .*api\.figshare\.com\/v2\/articles.*HTTP 503/);
  assert.match(message, /Proxy fallback .*workers\.dev.*Proxy blocked by network/);
  assert.equal(ctx.remoteRepositoryIndexCache.has(root), false);
  ctx.fetchWithTimeout = originalFetch;
  assert.equal((await ctx.fetchRemoteRepositoryResource(`${root}/metadata.json`)).status, 200);
});

test("Figshare cancellation does not start the proxy fallback", async () => {
  for (const stage of ["fetch", "body", "external"]) {
    const { ctx } = repositoryViewLoader("figshare");
    const controller = new AbortController();
    let calls = 0;
    ctx.fetchWithTimeout = async () => {
      calls++;
      if (stage === "external") {
        controller.abort(new Error("Dataset changed"));
        throw controller.signal.reason;
      }
      if (stage === "fetch") throw new DOMException("Cancelled", "AbortError");
      return Response.json({ files: [] });
    };
    ctx.readDatasetResponse = async () => { throw new DOMException("Cancelled", "AbortError"); };
    await assert.rejects(ctx.buildFigshareIndex("33455986", { signal: controller.signal }),
      stage === "external" ? /Dataset changed/ : { name: "AbortError" });
    assert.equal(calls, 1);
  }
});

test("repository datasets load at the root or inside folders without losing full paths", async () => {
  for (const provider of ["figshare", "zenodo"]) {
    for (const folder of ["", "data_LEDTF001_reversal/", "uploads/run/data/"]) {
      for (const pathsInNames of [false, true]) {
        const { ctx, root, apiUrl } = repositoryViewLoader(provider);
        const payloads = {
          "metadata.json": { fields: { T: "T.f32" } },
          "coordinates.json": { r: [0.5, 1] },
          "sequence.json": { frames: [{ path: "frames/state03484" }, { path: `${folder}frames/state03826` }] },
          "frames/state03484/metadata.json": { time: 1 },
          "frames/state03826/metadata.json": { time: 2 },
          "frames/state03484/T.f32": [1, 2],
          "frames/state03826/T.f32": [3, 4],
        };
        const paths = Object.keys(payloads), calls = [];
        ctx.fetchWithTimeout = async (url, options) => {
          calls.push(url);
          if (url === apiUrl) {
            if (provider === "figshare") assert.equal(options.cache, "no-store");
            return Response.json(provider === "figshare" ? {
              files: paths.map((path, id) => ({ id, name: pathsInNames ? `./${folder}${path}` : path.split("/").at(-1),
                download_url: `https://files.example/${id}` })),
              folder_structure: Object.fromEntries(paths.map((path, id) => [id,
                `${folder}${path}`.split("/").slice(0, -1).join("\\")])),
            } : {
              files: paths.map((path, id) => ({ key: `${folder}${path}`, links: { content: `https://files.example/${id}` } })),
            });
          }
          const path = paths[Number(url.split("/").at(-1))];
          assert.ok(path, `Unexpected file URL ${url}`);
          return path.endsWith(".f32")
            ? new Response(new Float32Array(payloads[path])) : Response.json(payloads[path]);
        };
        for (const prefix of new Set(["", folder])) {
          for (const path of paths) {
            const response = await ctx.fetchDatasetResource(`${root}/${prefix}${path}`);
            assert.equal(response.status, 200, `${provider}/${prefix}${path}`);
            const value = path.endsWith(".f32") ? [...new Float32Array(await response.arrayBuffer())] : await response.json();
            assert.deepEqual(value, payloads[path]);
          }
        }
        assert.equal(calls.filter(url => url === apiUrl).length, 1, "Share one record index across frames and aliases");
      }
    }
  }
});

test("repository root discovery respects root manifests and independent datasets", () => {
  const { ctx } = repositoryViewLoader("figshare");
  const index = entries => new Map(ctx.stripRepositoryDatasetPrefix(entries));
  const root = index([["metadata.json", "root"], ["other/sequence.json", "nested"]]);
  assert.equal(root.get("metadata.json"), "root");
  assert.equal(root.has("sequence.json"), false);
  const separate = index([["a/metadata.json", "a"], ["b/metadata.json", "b"], ["a/T.f32", "Ta"], ["b/T.f32", "Tb"]]);
  assert.equal(separate.has("metadata.json"), false);
  assert.equal(separate.get("a/T.f32"), "Ta");
  assert.equal(separate.get("b/T.f32"), "Tb");
  const wrapped = index([["README.txt", "readme"], ["a/b/metadata.json", "meta"], ["a/b/T.f32", "T"]]);
  assert.equal(wrapped.get("metadata.json"), "meta");
  assert.equal(wrapped.get("a/b/T.f32"), "T");
  assert.equal(wrapped.get("T.f32"), "T");
  assert.equal(wrapped.get("README.txt"), "readme");
  assert.throws(() => index([["T.f32", "first"], ["T.f32", "second"]]), /conflicting files/);
});

test("reopening a repository refreshes paths and manifests after a folder move", async () => {
  const { ctx, root, apiUrl } = repositoryViewLoader("figshare");
  let folder = "before", requests = 0;
  ctx.fetchWithTimeout = async url => {
    if (url !== apiUrl) return new Response(url);
    requests++;
    return Response.json({ files: [{ id: 1, name: "metadata.json", download_url: `https://files.example/${folder}` }],
      folder_structure: { 1: folder } });
  };
  assert.equal(await (await ctx.fetchDatasetResource(`${root}/metadata.json`)).text(), "https://files.example/before");
  for (const file of ["sequence.json", "metadata.json", "before/coordinates.json"]) ctx.jsonCache.set(`${root}/${file}`, {});
  ctx.jsonCache.set("figshare:99/metadata.json", { unrelated: true });
  ctx.remoteRepositoryIndexCache.set("figshare:99", "unrelated");
  folder = "after";
  ctx.refreshRepositoryLookup(`${root}/after`);
  assert.equal(ctx.jsonCache.size, 1);
  assert.equal(ctx.remoteRepositoryIndexCache.get("figshare:99"), "unrelated");
  assert.equal(await (await ctx.fetchDatasetResource(`${root}/after/metadata.json`)).text(), "https://files.example/after");
  assert.equal(await (await ctx.fetchDatasetResource(`${root}/metadata.json`)).text(), "https://files.example/after");
  assert.equal((await ctx.fetchDatasetResource(`${root}/before/metadata.json`)).status, 404);
  assert.equal(requests, 2);
});

test("reopening a Figshare or Zenodo view discovers replaced file IDs and keeps ordinary reads cached", async () => {
  for (const provider of ["figshare", "zenodo"]) {
    const { ctx, calls, state, root, apiUrl } = repositoryViewLoader(provider);
    const controller = new AbortController();
    const first = await ctx.loadDatasetViewState(root, root, controller.signal);
    assert.equal(first.snapshot.params.cameraDistance, 4);
    state.revision = 2;
    const second = await ctx.loadDatasetViewState(root, root, controller.signal);
    assert.equal(second.snapshot.params.cameraDistance, 5);
    assert.equal(calls.filter(call => call.url === apiUrl).length, 2);
    assert.ok(calls.every(call => call.cache === "no-store" && call.timeout === 5000
      && call.signal === controller.signal));
    // A view refresh updates the shared index without forcing another API
    // request for each subsequent data file or clearing the volume caches.
    const cachedVolume = new Float32Array([1, 2, 3]);
    ctx.dataCache.set(`${root}/Br.f32`, cachedVolume);
    await ctx.fetchDatasetResource(`${root}/metadata.json`);
    await ctx.fetchDatasetResource(`${root}/metadata.json`);
    assert.equal(calls.filter(call => call.url === apiUrl).length, 2);
    assert.equal(ctx.dataCache.get(`${root}/Br.f32`), cachedVolume);
  }
});

test("a saved view added after opening a record is discovered without refreshing the page", async () => {
  for (const provider of ["figshare", "zenodo"]) {
    const { ctx, state, root } = repositoryViewLoader(provider);
    state.hasView = false;
    assert.equal((await ctx.loadDatasetViewState(root)).snapshot, null);
    state.hasView = true;
    assert.equal((await ctx.loadDatasetViewState(root)).snapshot.params.cameraDistance, 4);
  }
});

test("failed old record or file requests cannot discard a newly refreshed repository index", async () => {
  for (const failureStage of ["record", "file"]) {
    const { ctx, calls, state, root, apiUrl } = repositoryViewLoader("figshare");
    const pending = deferred(), started = deferred(), fetch = ctx.fetchWithTimeout;
    let waiting = true;
    ctx.fetchWithTimeout = (url, options, timeout) => {
      if (waiting && url === (failureStage === "record" ? apiUrl : "https://files.example/view-1")) {
        waiting = false;
        started.resolve();
        return pending.promise;
      }
      return fetch(url, options, timeout);
    };
    const oldRead = ctx.fetchRemoteRepositoryResource(`${root}/view.DTV2`);
    await started.promise;
    state.revision = 2;
    assert.equal((await ctx.loadDatasetViewState(root)).snapshot.params.cameraDistance, 5);
    const currentIndex = ctx.remoteRepositoryIndexCache.get(root);
    pending.reject(new Error("Old request failed"));
    assert.equal((await oldRead).status, 502);
    assert.equal(ctx.remoteRepositoryIndexCache.get(root), currentIndex);
    const lookupsBefore = calls.filter(call => call.url === apiUrl).length;
    await ctx.fetchDatasetResource(`${root}/metadata.json`);
    assert.equal(calls.filter(call => call.url === apiUrl).length, lookupsBefore);
  }
});

test("optional view record refreshes propagate timeout and cancellation and can be retried", async () => {
  for (const provider of ["figshare", "zenodo"]) {
    const { ctx, root } = repositoryViewLoader(provider);
    await ctx.fetchDatasetResource(`${root}/metadata.json`);
    const workingIndex = ctx.remoteRepositoryIndexCache.get(root);
    const fetch = ctx.fetchWithTimeout;
    ctx.fetchWithTimeout = async (_url, options, timeout) => {
      assert.equal(timeout, 5000);
      assert.equal(options.cache, "no-store");
      if (options.signal?.aborted) throw options.signal.reason;
      throw new DOMException("Record refresh timed out", "TimeoutError");
    };
    const missed = await ctx.loadDatasetViewState(root);
    assert.equal(missed.snapshot, null);
    assert.match(missed.warnings[0], /Record refresh timed out/);
    assert.equal(ctx.remoteRepositoryIndexCache.get(root), workingIndex);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(ctx.fetchRemoteRepositoryResource(`${root}/view.DTV2`, {
      cache: "no-store", timeoutMs: 5000, signal: controller.signal,
    }), { name: "AbortError" });
    assert.equal(ctx.remoteRepositoryIndexCache.get(root), workingIndex);
    ctx.fetchWithTimeout = fetch;
    assert.equal((await ctx.loadDatasetViewState(root)).snapshot.params.cameraDistance, 4);
  }
});

test("folder-selected files can supply view.DTV2 without requesting write permission", async () => {
  const ctx = viewer(), folder = writableFolder();
  const code = presetCode(ctx, { cameraDistance: 8 });
  folder.state.files.set("view.DTV2", code);
  ctx.fetchRemoteRepositoryResource = async () => null;
  vm.runInContext(definition("fetchDatasetResource"), ctx);
  for (const source of [folder.source, { type: "files", files: new Map([["view.DTV2", new Blob([code])]]) }]) {
    ctx.datasetFolderSources.set("primary", source);
    const loaded = await ctx.loadDatasetViewState("fsdir:primary");
    assert.equal(loaded.snapshot.params.cameraDistance, 8);
  }
  assert.deepEqual(folder.state.requests, []);
});

test("Save writes the current code at the selected dataset root, even during a sequence", async () => {
  const ctx = viewer(), folder = writableFolder();
  ctx.datasetRootPath = "fsdir:primary/run";
  ctx.dataBasePath = "fsdir:primary/run/frames/second";
  ctx.activeDatasetFolderSource = folder.source;
  ctx.params.sequenceFrame = 10;
  ctx.params.cameraDistance = 7;
  ctx.saveBlob = async () => { throw new Error("Download should not be used"); };
  await ctx.saveViewStateCode();
  assert.deepEqual(folder.state.requests, ["readwrite"]);
  assert.deepEqual([...folder.state.files.keys()], ["run/view.DTV2"]);
  const code = ctx.decodeViewState(folder.state.files.get("run/view.DTV2"));
  assert.equal(code.params.cameraDistance, 7);
  assert.equal(code.params.sequenceFrame, undefined);
  assert.equal(code.params.datasetPath, undefined);
  assert.equal(ctx.datasetViewSaveInProgress, false);
});

test("a saved folder view is read afresh when the dataset is reopened", async () => {
  const ctx = viewer(), folder = writableFolder();
  ctx.datasetRootPath = "fsdir:primary";
  ctx.activeDatasetFolderSource = folder.source;
  ctx.params.cameraDistance = 7;
  ctx.params.backgroundColor = "#abc123";
  await ctx.saveViewStateCode();
  ctx.params.cameraDistance = 2;
  datasetLoader(ctx, null);
  ctx.params.datasetPath = "fsdir:primary";
  ctx.datasetFolderSources.set("primary", folder.source);
  ctx.fetchRemoteRepositoryResource = async () => null;
  vm.runInContext(definition("fetchDatasetResource"), ctx);
  assert.equal(await ctx.loadDatasetFromParams(), true);
  assert.equal(ctx.params.cameraDistance, 7);
  assert.equal(ctx.params.backgroundColor, "#abc123");
  assert.equal(ctx.activeDatasetFolderSource, folder.source);
  assert.deepEqual(folder.state.requests, ["readwrite"]);
});

test("remote, read-only, and denied-write sources fall back to the same view.DTV2 filename", async () => {
  for (const [root, folder] of [["figshare:123", null], ["fsdir:primary", { type: "files" }],
    ["fsdir:primary", writableFolder("denied").source]]) {
    const ctx = viewer();
    ctx.datasetRootPath = root;
    ctx.activeDatasetFolderSource = folder;
    const downloads = [];
    ctx.saveBlob = async (blob, filename) => { downloads.push({ code: await blob.text(), filename }); return "downloaded"; };
    await ctx.saveViewStateCode();
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filename, "view.DTV2");
    assert.equal(ctx.decodeViewState(downloads[0].code).scope, "view-only");
  }
});

test("cancelling save does not open another dialog or write a view file", async () => {
  const ctx = viewer(), folder = writableFolder();
  folder.source.handle.requestPermission = async () => { throw new DOMException("cancelled", "AbortError"); };
  ctx.datasetRootPath = "fsdir:primary";
  ctx.activeDatasetFolderSource = folder.source;
  ctx.saveBlob = async () => { throw new Error("No fallback after cancellation"); };
  await ctx.saveViewStateCode();
  assert.equal(folder.state.files.size, 0);
  assert.equal(ctx.datasetViewSaveInProgress, false);
});

test("failed view writes abort the stream and preserve its old contents", async () => {
  const ctx = viewer(), folder = writableFolder();
  folder.state.files.set("view.DTV2", "old view");
  folder.state.failWrite = true;
  await assert.rejects(ctx.writeDatasetViewFile(folder.source, "", new Blob(["new view"])), /disk full/);
  assert.equal(folder.state.files.get("view.DTV2"), "old view");
  assert.equal(folder.state.aborted, true);
});

test("save captures the view and folder before awaiting permission and ignores duplicate clicks", async () => {
  const ctx = viewer(), folder = writableFolder(), permission = deferred();
  folder.source.handle.requestPermission = () => permission.promise;
  ctx.datasetRootPath = "fsdir:primary/first";
  ctx.activeDatasetFolderSource = folder.source;
  ctx.params.cameraDistance = 4;
  const pending = ctx.saveViewStateCode();
  ctx.datasetRootPath = "fsdir:primary/second";
  ctx.activeDatasetFolderSource = writableFolder().source;
  ctx.params.cameraDistance = 9;
  await ctx.saveViewStateCode();
  permission.resolve("granted"); await pending;
  assert.deepEqual([...folder.state.files.keys()], ["first/view.DTV2"]);
  assert.equal(ctx.decodeViewState(folder.state.files.get("first/view.DTV2")).params.cameraDistance, 4);
});

test("Save refuses a half-loaded dataset", async () => {
  const ctx = viewer();
  ctx.datasetLoadInProgress = true;
  ctx.saveBlob = async () => { throw new Error("No save during loading"); };
  await ctx.saveViewStateCode();
  assert.equal(ctx.datasetViewSaveInProgress, false);
});


test("inner-core magnetic region survives view codes and rejects invalid values", () => {
  const ctx = viewer();
  ctx.params.magneticVolumeDomain = "inner-core";
  const snapshot = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  ctx.params.magneticVolumeDomain = "all";
  ctx.applyViewStateParams(snapshot);
  assert.equal(ctx.params.magneticVolumeDomain, "inner-core");
  ctx.applySnapshotParam("magneticVolumeDomain", "unrecognised");
  assert.equal(ctx.params.magneticVolumeDomain, "inner-core");
});

test("isosurface legend follows committed meshes through pending, failed, hidden and recoloured views", async () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  ctx.buildIsosurfaceInBackground = async () => new RealTHREE.SphereGeometry(.5,8,8);
  ctx.params.showIsoNegative = true;
  await ctx.rebuildIsosurfaces();
  let entries = isosurfaceLegendEntries([ctx.isoPositiveMesh,ctx.isoNegativeMesh]);
  assert.equal(entries.length,2);
  assert.equal(entries[0].value,.1);
  assert.equal(entries[1].value,-.1);
  const waiting = deferred();
  ctx.params.isoPositiveValue = .2;
  ctx.buildIsosurfaceInBackground = () => waiting.promise;
  const pending = ctx.rebuildIsosurfaces();
  assert.equal(isosurfaceLegendEntries([ctx.isoPositiveMesh])[0].value,.1);
  waiting.reject(new Error("failed replacement"));
  await assert.rejects(pending,/failed replacement/);
  assert.equal(isosurfaceLegendEntries([ctx.isoPositiveMesh])[0].value,.1);
  ctx.isoPositiveMesh.material.color.set("#123456");
  assert.equal(isosurfaceLegendEntries([ctx.isoPositiveMesh])[0].color,"#123456");
  ctx.isoNegativeMesh.visible = false;
  assert.equal(isosurfaceLegendEntries([ctx.isoPositiveMesh,ctx.isoNegativeMesh]).length,1);
  ctx.detachActiveIsosurfaces();
  assert.equal(isosurfaceLegendEntries([ctx.isoPositiveMesh,ctx.isoNegativeMesh]).length,0);
});

test("actual radial and meridional meshes expose IC magnetism and exclude fluid zero padding", async () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  ctx.metadata = {nr:5,ntheta:3,nphi:4,r_inner:0,r_outer:1,r_icb:.5,has_inner_core:true,
    fields:{Br:"B.f32", C:"C.f32"},field_domains:{Br:{r_min:0,r_max:1},C:{r_min:.5,r_max:1}}};
  ctx.coords.r = [0,.25,.5,.75,1];
  ctx.loadFloat32ForBase = async () => new Float32Array(60).fill(1);
  ctx.colourMap = () => new RealTHREE.Color("red");
  for (const name of ["loadField","idx","radiusAtIndex","thetaAtIndex","phiAtIndex","normalizePhi","angularDistance",
    "nearestRadiusIndex","nearestThetaIndex","nearestPhiIndex","radialSurfaceSampling","radialSurfaceValue",
    "makeMeridionalSliceMesh","makeHorizontalSliceMesh","updateSampledMeshColours","updateMeshColourBuffer"])
    vm.runInContext(definition(name),ctx);
  const magnetic = await ctx.loadField("Br"), fluid = await ctx.loadField("C");
  const firstRadius = mesh => {
    const a=mesh.geometry.attributes.position.array;
    return Math.hypot(a[0],a[1],a[2]);
  };
  assert.equal(firstRadius(ctx.makeMeridionalSliceMesh(magnetic,0,1,0,1,"viridis")),0);
  assert.ok(Math.abs(firstRadius(ctx.makeMeridionalSliceMesh(fluid,0,1,0,1,"viridis"))-.5)<1e-6);
  const fluidSlice=ctx.makeHorizontalSliceMesh(fluid,0,1,0,1,"viridis");
  assert.ok(Math.abs(firstRadius(fluidSlice)-.5)<1e-6);
  assert.equal(ctx.updateSampledMeshColours(fluidSlice,magnetic,"horizontal",0,1,"viridis"),false,
    "a shell-only mesh cannot be reused for a field extending into the core");
  ctx.params.magneticVolumeDomain="inner-core";
  const core=ctx.makeMeridionalSliceMesh(magnetic,0,1,0,1,"viridis");
  const p=core.geometry.attributes.position.array;
  for(let i=0;i<p.length;i+=3) assert.ok(Math.hypot(p[i],p[i+1],p[i+2])<=.500001);
  ctx.params.radialSurfaceRadiusRo=.2;
  assert.ok(Math.abs(ctx.radialSurfaceSampling(magnetic).radius-.2)<1e-10);
  assert.equal(ctx.radialSurfaceSampling(fluid).radius,.5);
  ctx.params.magneticVolumeDomain="fluid";
  assert.equal(ctx.radialSurfaceSampling(magnetic).radius,.5);
});

test("split meridian uses independent fields and radial domains on its two sides", async () => {
  const ctx=viewer();ctx.THREE=RealTHREE;
  ctx.metadata={nr:5,ntheta:3,nphi:4,r_inner:0,r_outer:1,r_icb:.5,has_inner_core:true,
    fields:{Br:"B.f32",C:"C.f32"},field_domains:{Br:{r_min:0,r_max:1},C:{r_min:.5,r_max:1}}};
  ctx.coords.r=[0,.25,.5,.75,1];ctx.colourMap=()=>new RealTHREE.Color("red");
  for(const name of ["idx","radiusAtIndex","thetaAtIndex","phiAtIndex","normalizePhi","angularDistance","nearestPhiIndex",
    "makeMeridionalSliceMesh","makeSplitMeridionalSliceGroup"])
    vm.runInContext(definition(name),ctx);
  const magnetic=new Float32Array(60).fill(1),fluid=new Float32Array(60).fill(2);
  Object.defineProperty(magnetic,"viewerDomain",{value:{r_min:0,r_max:1,magnetic:true}});
  Object.defineProperty(fluid,"viewerDomain",{value:{r_min:.5,r_max:1,magnetic:false}});
  const group=ctx.makeSplitMeridionalSliceGroup(magnetic,fluid,30,{
    right:{opacity:.8,vmin:-1,vmax:1,colormap:"viridis"},
    left:{opacity:.3,vmin:0,vmax:2,colormap:"blue-white-red"},
  });
  assert.equal(group.children.length,2);
  const right=group.children.find(child=>child.userData.meridianSide==="right");
  const left=group.children.find(child=>child.userData.meridianSide==="left");
  const firstRadius=mesh=>Math.hypot(...mesh.geometry.attributes.position.array.slice(0,3));
  assert.equal(firstRadius(right),0);
  assert.ok(Math.abs(firstRadius(left)-.5)<1e-6);
  assert.equal(right.material.opacity,.8);assert.equal(left.material.opacity,.3);
  assert.ok(right.geometry.attributes.position.array[0]>=0);
  assert.ok(left.geometry.attributes.position.array[0]<=0);
});

test("real split meridian meshes join ur at both poles while preserving up basis signs", () => {
  const ctx=viewer();ctx.THREE=RealTHREE;
  ctx.metadata={nr:2,ntheta:4,nphi:16,r_inner:.5,r_outer:1,fields:{ur:'ur.f32',up:'up.f32'}};
  ctx.coords={r:[.5,1],theta:[.1,.4,2.7,3.04],phi:Array.from({length:16},(_,i)=>i*Math.PI/8)};
  const source=name=>({source:'primary',rawName:name,meta:ctx.metadata,coords:ctx.coords,primaryMeta:ctx.metadata});
  const radial=Float32Array.from(ctx.coords.r.flatMap(r=>ctx.coords.theta.flatMap(t=>ctx.coords.phi.map(p=>
    r*(Math.sin(t)*Math.cos(p)+.3*Math.cos(t))))));
  radial.viewerSource=source('ur');
  const tangential=Float32Array.from(ctx.coords.r.flatMap(()=>ctx.coords.theta.flatMap(()=>ctx.coords.phi.map(p=>-.2*Math.cos(p)))));
  tangential.viewerSource=source('up');
  ctx.colourMap=v=>({r:v,g:0,b:0});
  for(const name of ['idx','radiusAtIndex','thetaAtIndex','phiAtIndex','makeMeridionalSliceMesh','updateMeshColourBuffer','updateSampledMeshColours'])
    vm.runInContext(definition(name),ctx);
  const ncol=ctx.metadata.ntheta+2;
  const check=(field,opposite=false)=>{
    const meshes=['right','left'].map(side=>ctx.makeMeridionalSliceMesh(field,0,1,-2,2,'viridis',side));
    for(let ir=0;ir<2;ir++) for(const col of [0,ncol-1]) {
      const vertex=ir*ncol+col;
      const [a,b]=meshes.map(m=>m.geometry.getAttribute('color').getX(vertex));
      assert.ok(Math.abs(a-(opposite?-b:b))<1e-6);
      assert.equal(meshes[0].geometry.getAttribute('position').getX(vertex),0);
      assert.equal(meshes[1].geometry.getAttribute('position').getX(vertex),0);
    }
    return meshes;
  };
  const radialMeshes=check(radial),tangentialMeshes=check(tangential,true);
  const mean=computeLongitudeAverage({field:radial,metadata:ctx.metadata,phi:ctx.coords.phi});
  const averaged=longitudeDisplayField(radial,mean,'mean',16);
  const averagedMeshes=check(averaged);
  const next=Float32Array.from(radial,x=>2*x);next.viewerSource=source('ur');
  assert.equal(ctx.updateSampledMeshColours(radialMeshes[0],next,'meridian',-2,2,'viridis'),true);
  const fresh=ctx.makeMeridionalSliceMesh(next,0,1,-2,2,'viridis','right');
  const cached=radialMeshes[0].geometry.getAttribute('color').array,rebuilt=fresh.geometry.getAttribute('color').array;
  for(let i=0;i<cached.length;i++) assert.ok(Math.abs(cached[i]-rebuilt[i])<1e-6);
  assert.equal(ctx.updateSampledMeshColours(radialMeshes[0],tangential,'meridian',-2,2,'viridis'),false,
    'switching component basis must rebuild its polar stencils');
  for(const mesh of [...radialMeshes,...tangentialMeshes,...averagedMeshes,fresh]) {mesh.geometry.dispose();mesh.material.dispose();}
});

test("real meridional geometry and ranges sample compact means and fluctuations within the field domain", () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  const field = Float32Array.from({ length: 36 }, (_, i) => 6 + 2 * Math.cos(i % 4 * Math.PI / 2));
  field.viewerDomain = { r_min: .7, r_max: 1, magnetic: false };
  const mean = computeLongitudeAverage({ field, metadata: ctx.metadata, phi: ctx.coords.phi });
  const average = longitudeDisplayField(field, mean, "mean", 4);
  const residual = longitudeDisplayField(field, mean, "fluctuation", 4);
  ctx.colourMap = v => ({ r: v, g: 0, b: 0 });
  ctx.applyScale = (_, low, high) => [low, high];
  for (const name of ["idx", "radiusAtIndex", "thetaAtIndex", "phiAtIndex", "normalizePhi", "angularDistance",
    "nearestPhiIndex", "rawMinMaxFromSamples", "meridianRange", "makeMeridionalSliceMesh"])
    vm.runInContext(definition(name), ctx);
  const right = ctx.makeMeridionalSliceMesh(average, 0, 1, -10, 10, "viridis", "right");
  const left = ctx.makeMeridionalSliceMesh(residual, 0, 1, -10, 10, "viridis", "left");
  for (const [mesh, expected] of [[right, 6], [left, -2]]) {
    const colors = mesh.geometry.attributes.color.array;
    const positions = mesh.geometry.attributes.position.array;
    for (let i = 0; i < colors.length; i += 3) {
      assert.equal(colors[i], expected);
      assert.ok(Math.hypot(...positions.slice(i, i + 3)) >= .7 - 1e-7);
    }
    mesh.geometry.dispose(); mesh.material.dispose();
  }
  assert.deepEqual(Array.from(ctx.meridianRange(residual, 0, "meridian")), [-2, 2]);
});

test("isovalue swatches are included in export even when no colourbars are visible", () => {
  const ctx=viewer(); ctx.THREE=RealTHREE;
  ctx.params.legendVisible=true;ctx.params.legendCollapsed=false;
  ctx.getVisibleColourbarSlots=()=>[];
  ctx.isoPositiveMesh=new RealTHREE.Mesh(new RealTHREE.SphereGeometry(.5,8,8),new RealTHREE.MeshBasicMaterial({color:"#abc123"}));
  ctx.isoPositiveMesh.userData.isoLegend={field:"Br",value:.125};
  ctx.drawRoundedRectPath=()=>{};
  ctx.window.innerWidth=1000;
  vm.runInContext(definition("drawExportColourbars"),ctx);
  const labels=[],swatches=[];
  const canvas={save(){},restore(){},fill(){},stroke(){},fillText(label){labels.push(label)},fillRect(){swatches.push(this.fillStyle)}};
  ctx.drawExportColourbars(canvas,1000,700);
  assert.ok(labels.includes("Br = 0.125"));assert.ok(swatches.includes("#abc123"));
  labels.length=0;ctx.params.legendCollapsed=true;
  ctx.drawExportColourbars(canvas,1000,700);
  assert.equal(labels.length,0);
});

test("local Br polarity colours both ends independently and survives view codes", () => {
  const ctx = viewer();ctx.THREE = RealTHREE;
  vm.runInContext(definition("getFieldLineVertexColor"),ctx);
  ctx.params.lineColourMode = "radial-polarity";
  assert.equal(ctx.getFieldLineVertexColor(1,-1,0,2,3).getHex(),0xffd700);
  assert.equal(ctx.getFieldLineVertexColor(1,1,0,2,-3).getHex(),0x246bff);
  for (const missing of [undefined,null,NaN,Infinity,0,"3"])
    assert.equal(ctx.getFieldLineVertexColor(1,1,0,2,missing).getHex(),0xaab0bb);
  const key=ctx.getFieldLineObjectCacheKey();
  const saved=ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  ctx.params.lineColourMode="polarity";
  assert.notEqual(ctx.getFieldLineObjectCacheKey(),key);
  ctx.applyViewStateParams(saved);assert.equal(ctx.params.lineColourMode,"radial-polarity");
});

test("real line and tube geometries receive local Br colours at matching points", () => {
  const ctx=viewer();Object.assign(ctx,{THREE:RealTHREE,Line2,LineGeometry,
    makeLineMaterial:()=>new LineMaterial({vertexColors:true})});
  vm.runInContext(definition("getFieldLineVertexColor")+"\n"+definition("makeFieldLineGroup"),ctx);
  Object.assign(ctx.params,{lineColourMode:"radial-polarity",lineRenderMode:"lines"});
  const line={polarity:1,points:[[1,0,0],[1,0,1],[1,0,2]],strength:[1,1,1],radial_field:[2,-2,0]};
  let group=ctx.makeFieldLineGroup([line],"shell",[line],1);
  let start=group.children[0].geometry.getAttribute("instanceColorStart");
  const yellow=new RealTHREE.Color(0xffd700),blue=new RealTHREE.Color(0x246bff);
  for(const [i,c] of [[0,yellow],[1,blue]])
    assert.ok(Math.abs(start.getX(i)-c.r)<1e-7 && Math.abs(start.getZ(i)-c.b)<1e-7);
  ctx.disposeFieldLineGroupResources(group);
  ctx.params.lineRenderMode="b2-tubes";ctx.params.lineTubeSides=8;
  group=ctx.makeFieldLineGroup([line],"shell",[line],1);
  const colours=group.children[0].geometry.getAttribute("color");
  assert.ok(Math.abs(colours.getX(0)-yellow.r)<1e-7);
  assert.ok(Math.abs(colours.getZ(8)-blue.b)<1e-7);
  ctx.disposeFieldLineGroupResources(group);
});

test("tube worker colour preparation preserves local Br after simplification", async () => {
  const ctx=viewer();ctx.THREE=RealTHREE;
  Object.assign(ctx,{datasetRequestSignal:null,
    runGeometryJob:async(type,payload)=>executeGeometryJob(type,payload),unpackGeometry});
  vm.runInContext(definition("getFieldLineVertexColor")+"\n"+definition("buildTubeGeometriesInBackground"),ctx);
  Object.assign(ctx.params,{lineColourMode:"radial-polarity",lineTubeSides:8,linePositiveColor:"#33aa77",lineNegativeColor:"#cc2288"});
  const line={points:Array.from({length:20},(_,i)=>[1,0,i/20]),strength:Array(20).fill(1),
    radial_field:Array.from({length:20},(_,i)=>i===10?-1:1)};
  const reduced=simplifyMagneticLine(line,{enabled:true,positionTolerance:.01,energyTolerance:.01});
  assert.ok(reduced.points.length<20);
  for(const i of [9,10,11])assert.ok(reduced.points.some(p=>p[2]===i/20));
  assert.deepEqual(reduced.radial_field,reduced.points.map(p=>p[2]===.5?-1:1));
  const geometries=await ctx.buildTubeGeometriesInBackground([line],[reduced],ctx.captureRenderContext(),1);
  const negativeIndex=reduced.radial_field.indexOf(-1),colours=geometries[0].getAttribute("color");
  assert.ok(Math.abs(colours.getZ(negativeIndex*8)-new RealTHREE.Color("#cc2288").b)<1e-7);
  geometries.forEach(g=>g.dispose());
});

test("polarity legend distinguishes local values from CMB starting values", () => {
  const ctx=viewer(), elements=Object.fromEntries(["line-positive-label","line-negative-label","line-polarity-note"].map(k=>[k,{}]));
  const swatches={".yellow":{style:{}},".blue":{style:{}}};
  ctx.lineLegendEl={style:{},querySelector:key=>swatches[key]};ctx.document={getElementById:key=>elements[key]};
  vm.runInContext(definition("setLineLegendMode"),ctx);
  ctx.params.showFieldLines=true;ctx.setLineLegendMode("radial-polarity");
  assert.match(elements["line-positive-label"].textContent,/here/);
  assert.match(elements["line-polarity-note"].textContent,/unavailable/);
  ctx.setLineLegendMode("polarity");assert.match(elements["line-positive-label"].textContent,/start/);
  ctx.setLineLegendMode("strength");assert.equal(ctx.lineLegendEl.style.display,"none");
});

test("local polarity swatches are exported without a strength colourbar", () => {
  const ctx=viewer();Object.assign(ctx.params,{legendVisible:true,legendCollapsed:false,showFieldLines:true,lineColourMode:"radial-polarity"});
  ctx.getVisibleColourbarSlots=()=>[];ctx.drawRoundedRectPath=()=>{};ctx.window.innerWidth=1000;
  vm.runInContext(definition("drawExportColourbars"),ctx);
  const labels=[],swatches=[];
  const canvas={save(){},restore(){},fill(){},stroke(){},fillText(label){labels.push(label)},fillRect(){swatches.push(this.fillStyle)}};
  ctx.drawExportColourbars(canvas,1000,700);
  assert.ok(labels.includes("Br > 0: outward here"));assert.ok(labels.includes("Br < 0: inward here"));
  assert.deepEqual(swatches,["#ffd700","#246bff"]);
  labels.length=0;ctx.params.legendCollapsed=true;ctx.drawExportColourbars(canvas,1000,700);assert.equal(labels.length,0);
});

test("a dipole arc colours its negative CMB endpoint by local Br, independent of point order", () => {
  const ctx=viewer();Object.assign(ctx,{THREE:RealTHREE,Line2,LineGeometry,
    makeLineMaterial:()=>new LineMaterial({vertexColors:true})});
  vm.runInContext(definition("getFieldLineVertexColor")+"\n"+definition("makeFieldLineGroup"),ctx);
  // Dipole field: r = 2 sin²(theta), Br = 2 cos(theta) / r³, CMB radius = 1.
  const theta=Array.from({length:33},(_,i)=>Math.PI/4+i*Math.PI/64);
  const points=theta.map(t=>{const r=2*Math.sin(t)**2;return [r*Math.sin(t),0,r*Math.cos(t)];});
  const radial=theta.map(t=>2*Math.cos(t)/(2*Math.sin(t)**2)**3);
  for(const reverse of [false,true]) for(const render of ["lines","b2-tubes"]) {
    const line={points:reverse?[...points].reverse():points,radial_field:reverse?[...radial].reverse():radial,
      strength:Array(33).fill(1),polarity:1};
    Object.assign(ctx.params,{lineRenderMode:render,lineTubeSides:8,lineColourMode:"radial-polarity",
      linePositiveColor:"#ee8811",lineNegativeColor:"#1133cc"});
    const group=ctx.makeFieldLineGroup([line],"exterior",[line],1),g=group.children[0].geometry;
    for(const endpoint of [0,32]) {
      const expected=new RealTHREE.Color(line.radial_field[endpoint]>0?"#ee8811":"#1133cc");
      const a=render==="lines"?g.getAttribute(endpoint===0?"instanceColorStart":"instanceColorEnd"):g.getAttribute("color");
      const i=render==="lines"?(endpoint===0?0:31):endpoint*8;
      for(const [value,want] of [[a.getX(i),expected.r],[a.getY(i),expected.g],[a.getZ(i),expected.b]])
        assert.ok(Math.abs(value-want)<1e-7);
    }
    ctx.disposeFieldLineGroupResources(group);
  }
  // Starting-footpoint mode deliberately stays positive at the negative return.
  ctx.params.lineColourMode="polarity";
  assert.equal(ctx.getFieldLineVertexColor(1,1,0,2,radial.at(-1)).getHexString(),"ee8811");
});

test("both polarity colours invalidate cached geometry and round-trip with validation", () => {
  const ctx=viewer();ctx.params.lineColourMode="radial-polarity";
  const original=ctx.getFieldLineObjectCacheKey();
  assert.equal(ctx.applySnapshotParam("linePositiveColor","#123456"),true);
  const positive=ctx.getFieldLineObjectCacheKey();assert.notEqual(original,positive);
  assert.equal(ctx.applySnapshotParam("lineNegativeColor","#ABCDEF"),true);
  assert.notEqual(positive,ctx.getFieldLineObjectCacheKey());
  const saved=ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  ctx.params.linePositiveColor="#ffffff";ctx.params.lineNegativeColor="#000000";
  ctx.applyViewStateParams(saved);
  assert.equal(ctx.params.linePositiveColor,"#123456");assert.equal(ctx.params.lineNegativeColor,"#ABCDEF");
  for(const invalid of [null,23,"red","#12","#abcdef00","url(x)","#GG0000"])
    for(const key of ["linePositiveColor","lineNegativeColor"])assert.equal(ctx.applySnapshotParam(key,invalid),false);
  assert.equal(ctx.applySnapshotParam("lineColourMode","invalid"),false);
  assert.equal(ctx.params.linePositiveColor,"#123456");
});

test("custom polarity colours match DOM and export legends in both modes", () => {
  const ctx=viewer();Object.assign(ctx.params,{legendVisible:true,legendCollapsed:false,showFieldLines:true,
    linePositiveColor:"#33aa77",lineNegativeColor:"#cc2288"});
  const elements=Object.fromEntries(["line-positive-label","line-negative-label","line-polarity-note"].map(k=>[k,{}]));
  const swatches={".yellow":{style:{}},".blue":{style:{}}};
  ctx.lineLegendEl={style:{},querySelector:key=>swatches[key]};ctx.document={getElementById:key=>elements[key]};
  ctx.getVisibleColourbarSlots=()=>[];ctx.drawRoundedRectPath=()=>{};ctx.window.innerWidth=1000;
  vm.runInContext(definition("setLineLegendMode")+"\n"+definition("drawExportColourbars"),ctx);
  for(const mode of ["polarity","radial-polarity"]) {
    ctx.params.lineColourMode=mode;ctx.setLineLegendMode(mode);
    assert.equal(swatches[".yellow"].style.background,"#33aa77");assert.equal(swatches[".blue"].style.background,"#cc2288");
    const exported=[];
    const canvas={save(){},restore(){},fill(){},stroke(){},fillText(){},fillRect(){exported.push(this.fillStyle)}};
    ctx.drawExportColourbars(canvas,1000,700);assert.deepEqual(exported,["#33aa77","#cc2288"]);
  }
});


test("mantle boundary labels use Surface and CMB while dynamo labels retain CMB and ICB", () => {
  const ctx = viewer();
  assert.equal(ctx.displayBoundaryName("cmb"), "CMB");
  assert.equal(ctx.displayBoundaryName("icb"), "ICB");
  ctx.metadata.boundary_labels = { outer: "Surface", inner: "CMB" };
  assert.equal(ctx.displayBoundaryName("cmb"), "Surface");
  assert.equal(ctx.displayBoundaryName("icb"), "CMB");
});

test("surface-only CMB dataset loads a surface, selects map defaults, and preloads no volume", async () => {
  const ctx = viewer();
  const { meta } = datasetLoader(ctx, null);
  meta.fields = {};
  meta.surface_only = true;
  meta.surface_fields = { q_CMB: { file: "q_CMB_cmb.f32", surface: "cmb" } };
  const reads = [];
  ctx.loadFloat32ForBase = async (base, file, count) => {
    reads.push({ file, count });
    assert.equal(count, meta.ntheta * meta.nphi);
    return new Float32Array(count).fill(0.1);
  };
  for (const name of ["chooseField", "applyDefaultFields", "getPrimaryCmbFieldNames",
    "getSecondaryCmbFieldNames", "getCmbFieldNames", "getPreloadFieldRequests"])
    vm.runInContext(definition(name), ctx);
  await ctx.loadDatasetFromParams();
  assert.equal(ctx.lastDatasetLoadError, "");
  assert.equal(reads[0].file, "q_CMB_cmb.f32");
  assert.equal(ctx.params.cmbField, "q_CMB");
  assert.equal(ctx.params.mollweideField, "q_CMB");
  assert.equal(ctx.params.showMollweide, true);
  for (const key of ["showICB", "showRadialSurface", "showEquator", "showMeridian", "showIsosurfaces"])
    assert.equal(ctx.params[key], false);
  const requests = ctx.getPreloadFieldRequests(meta);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].filename, "q_CMB_cmb.f32");
  assert.equal(requests[0].expectedLength, meta.ntheta * meta.nphi);
  assert.throws(() => ctx.validateDatasetMetadata({ ...meta, surface_only: false }, "bad"), /no usable/);
});

test("different secondary grid dimensions and radial coordinates load without resampling", async () => {
  const { ctx, selections } = localDatasetViewer();
  selections.push(selectedFolder(ctx, 1), selectedFolder(ctx, 2, { nphi: 7, middleRadius: .8 }));
  assert.equal(await ctx.selectDatasetFolder("primary"), true);
  assert.equal(await ctx.selectDatasetFolder("secondary"), true);
  assert.equal(ctx.metadata.nphi, 4);
  assert.equal(ctx.secondaryDataset.metadata.nphi, 7);
  assert.equal(ctx.secondaryDataset.coords.r[1], .8);
  ctx.params.equatorField = "D2:T";
  await ctx.rebuildAllMeshes();
  assert.equal(ctx.displayed.length, 3 * 3 * 7);
  assert.equal(ctx.displayed[0], 2);
});

function twoGridViewer() {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  ctx.colourMap = value => new RealTHREE.Color(value / 100, 0, 0);
  ctx.metadata = { nr: 3, ntheta: 3, nphi: 4, r_inner: 0, r_outer: 2,
    fields: { T: "T.f32" } };
  ctx.coords = { r: [0, .6, 2], theta: [.1, 1, 3], phi: [0, 1, 3, 5] };
  ctx.secondaryDataset = { basePath: "mantle", metadata: {
    nr: 4, ntheta: 5, nphi: 8, r_inner: 3480 / 6371 * 10, r_outer: 10,
    fields: { T: "T.f32" } }, coords: { r: [3480 / 6371 * 10, 6, 8, 10],
    theta: [.1, .5, 1.5, 2.5, 3], phi: Array.from({length:8},(_,i)=>i*Math.PI/4) } };
  Object.assign(ctx.params, { primaryPhysicalRadius: 3480, secondaryPhysicalRadius: 6371,
    placementUnit: "km", meridianField: "D2:T", phiAvgCount: 1, phiAvg1Field: "D2:T", phiAvg1Mode: "mean" });
  ctx.loadFloat32ForBase = async (base, file, length) => Float32Array.from({length},(_,i)=>i % (base === "mantle" ? 8 : 4));
  ctx.runGeometryJob = async (type, payload) => computeLongitudeAverage(payload);
  ctx.applyScale = (slot, lo, hi) => [lo, hi];
  for (const name of ["loadField", "idx", "radiusAtIndex", "thetaAtIndex", "phiAtIndex", "angularDistance",
    "nearestRadiusIndex", "nearestThetaIndex", "nearestPhiIndex", "radialSurfaceSampling", "radialSurfaceValue",
    "makeMeridionalSliceMesh", "makeSplitMeridionalSliceGroup", "makeHorizontalSliceMesh",
    "makeSurfaceMesh", "makeRadialSurfaceMesh", "makeCmbSurfaceMesh", "loadCmbDisplayField", "cmbValue",
    "updateSampledMeshColours", "updateMeshColourBuffer", "meridianRange", "rawMinMaxFromSamples"])
    vm.runInContext(definition(name), ctx);
  return ctx;
}

test("actual mantle/core meridians preserve native grids and meet at the physical CMB", async () => {
  const ctx = twoGridViewer(), originalMeta = ctx.metadata, originalCoords = ctx.coords;
  const core = await ctx.loadField("T"), mantle = await ctx.loadField("D2:T");
  const meshes = [core, mantle].map(field => ctx.makeMeridionalSliceMesh(field,45,1,0,8,"viridis"));
  const extent = mesh => {
    const p = mesh.geometry.attributes.position.array, radii = [];
    for(let i=0;i<p.length;i+=3) radii.push(Math.hypot(p[i],p[i+1],p[i+2])*mesh.scale.x/2);
    return [Math.min(...radii),Math.max(...radii)];
  };
  const c = extent(meshes[0]), m = extent(meshes[1]);
  assert.ok(Math.abs(c[1] - m[0]) < 1e-6);
  assert.ok(Math.abs(m[1] - 6371/3480) < 1e-6);
  assert.equal(meshes[1].geometry.attributes.position.count,4*(5+2)*2);
  assert.equal(ctx.metadata,originalMeta); assert.equal(ctx.coords,originalCoords);
  assert.deepEqual(Array.from(ctx.meridianRange(mantle,45,"meridian")),[1,5]);
  assert.equal(ctx.updateSampledMeshColours(meshes[0],mantle,"meridian",0,8,"viridis"),false);
  const old = meshes[1].scale.x;
  ctx.params.secondaryPhysicalRadius = 7000;
  assert.equal(ctx.meshMatchesFieldGrid(meshes[1],mantle),false);
  assert.equal(meshes[1].scale.x,old,"editing dimensions must not mutate an already committed mesh");
  for(const mesh of meshes)ctx.disposeObject(mesh);
});

test("secondary phi averages and radial surfaces use secondary dimensions and coordinates", async () => {
  const ctx = twoGridViewer();
  ctx.params.meridianField = "PHI:1";
  const calculation = ctx.phiCalculation(ctx.params.meridianField,ctx.params);
  assert.equal(calculation.name,"D2:T");
  const field = await ctx.loadMeridianDisplayField("meridian",ctx.captureRenderContext());
  assert.equal(field.nphi,8); assert.equal(field.mean.length,20);
  assert.ok(field.mean.every(value=>value===3.5));
  const mesh=ctx.makeMeridionalSliceMesh(field,60,1,0,8,"viridis");
  assert.equal(mesh.geometry.attributes.position.count,56);
  const volume = await ctx.loadField("D2:T");
  ctx.params.radialSurfaceRadiusRo=.7;
  const sample=ctx.radialSurfaceSampling(volume);
  assert.equal(sample.radius,7);assert.equal(sample.i0,1);assert.equal(sample.i1,2);
  const surface=ctx.makeRadialSurfaceMesh(volume,sample,1,0,8,"viridis");
  assert.equal(surface.geometry.attributes.position.count,42);
  assert.ok(Math.abs(surface.scale.x - 6371/3480/5) < 1e-12);
  ctx.disposeObject(mesh);ctx.disposeObject(surface);
});

test("secondary surface maps and worker isosurfaces use the selected source grid", async () => {
  const ctx = twoGridViewer();
  ctx.secondaryDataset.metadata.surface_fields={ q:{surface:"cmb",file:"q.f32"} };
  const field=await ctx.loadCmbDisplayField("D2:q");
  const mesh=ctx.makeCmbSurfaceMesh(field,3,1,0,8,"viridis");
  assert.equal(mesh.geometry.attributes.position.count,42);
  assert.equal(mesh.userData.viewerTopology.radiusIndex,3);
  vm.runInContext(definition("buildIsosurfaceInBackground"),ctx);
  let received;
  ctx.unpackGeometry=()=>new RealTHREE.BufferGeometry();
  ctx.runGeometryJob=async(type,payload)=>{received=payload;return {};};
  const volume=await ctx.loadField("D2:T");
  await ctx.buildIsosurfaceInBackground(ctx.captureRenderContext(),volume,1);
  assert.equal(received.metadata,ctx.secondaryDataset.metadata);
  assert.equal(received.coords,ctx.secondaryDataset.coords);
  assert.equal(received.field.length,160);
  ctx.disposeObject(mesh);
});

test("source provenance survives asynchronous primary frame changes and shared file bytes", async () => {
  const ctx=twoGridViewer(), first=ctx.metadata, waiting=deferred();
  ctx.loadFloat32ForBase=()=>waiting.promise;
  const pending=ctx.loadField("D2:T");
  ctx.metadata={...first,r_outer:5};
  const bytes=new Float32Array(160);
  waiting.resolve(bytes);
  const field=await pending;
  assert.equal(field.viewerSource.primaryMeta,first);
  assert.equal(field.buffer,bytes.buffer);
  const second=ctx.fieldViewForSource(bytes,{...field.viewerSource,source:"primary"});
  assert.notEqual(second,field);assert.equal(second.buffer,field.buffer);
  assert.equal(field.viewerSource.source,"secondary");
});

test("dataset physical radius settings round-trip in view codes", () => {
  const ctx=twoGridViewer();
  ctx.params.secondaryNativeRadius=10.1;
  const snapshot=ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState()));
  ctx.params.secondaryPhysicalRadius=1;ctx.params.secondaryNativeRadius=0;
  ctx.applyViewStateParams(snapshot);
  assert.equal(ctx.params.secondaryPhysicalRadius,6371);
  assert.equal(ctx.params.secondaryNativeRadius,10.1);
  assert.equal(ctx.params.placementUnit,"km");
});

test("radius conversion preserves aspect ratios, handles cell centres, and reports mismatches", () => {
  const core={r_inner:0,r_outer:1}, mantle={r_inner:3480/6371,r_outer:1};
  const settings={primaryPhysicalRadius:3480,secondaryPhysicalRadius:6371,placementUnit:"km"};
  assert.equal(placementSummary(core,mantle,settings).interface,"Sampled boundaries meet");
  assert.match(placementSummary(core,{r_inner:.6,r_outer:1},settings).interface,/Gap/);
  assert.match(placementSummary(core,{r_inner:.5,r_outer:1},settings).interface,/Overlap/);
  const centred={r_inner:5.5,r_outer:9.9};
  const mapped=datasetPlacement(core,centred,{...settings,secondaryNativeRadius:10});
  assert.ok(Math.abs(mapped.secondary.outer-6307.29)<1e-9);
  assert.ok(Math.abs(mapped.secondary.inner/mapped.secondary.outer-centred.r_inner/centred.r_outer)<1e-14);
  assert.equal(placementSummary({r_inner:.5,r_outer:1},{r_inner:5,r_outer:10}).interface,"Same sampled shell/sphere");
  for(const value of [0,-1,Infinity,NaN]) assert.throws(()=>datasetPlacement(core,mantle,{secondaryPhysicalRadius:value}),/positive radius/);
  assert.throws(()=>datasetPlacement(core,mantle,{secondaryNativeRadius:-1}),/reference radius/);
});

function attachColourbar(ctx, slot) {
  if (!ctx.displayNames) vm.runInContext(constant("displayNames") + "\nglobalThis.displayNames = displayNames;",ctx);
  ctx.colourbars ||= {};
  ctx.displaySlots = Object.keys(ctx.colourbars);
  const bar = { title: {}, min: {}, mid: {}, max: {}, gradient: {style:{}}, row: {style:{display:"none"}} };
  ctx.colourbars[slot] = bar;
  ctx.displaySlots = Object.keys(ctx.colourbars);
  for (const name of ["formatNumber", "getColourStops",
    "setColourbarForSlot", "hideColourbarForSlot", "refreshColourbarGradients", "setFieldLineColourbar",
    "getLineColourbarState", "fieldLineQuantityLabel"])
    vm.runInContext(definition(name),ctx);
  return bar;
}

test("radius edits keep the same open GUI and refresh dimensions without rebuilding controls", async () => {
  const ctx=twoGridViewer(), controllers=[], folder={closed:false,scrollTop:73};
  ctx.datasetRadiusSummary={primary:"",secondary:"",interface:""};
  ctx.datasetRadiusControllers=[];
  ctx.addDatasetRadiusHelp=()=>{}; // DOM help is independent of radius geometry updates.
  ctx.debouncedViewerTask=(label,task)=>task;
  folder.add=(object,property)=>{
    const controller={object,property,domElement:{},updates:0,
      name(){return this;},disable(){return this;},onFinishChange(callback){this.finish=callback;return this;},
      updateDisplay(){this.updates++;}};
    controllers.push(controller);return controller;
  };
  const datasetFolder={addFolder:()=>folder};
  ctx.cancelPendingViewerTasks=()=>ctx.invalidateRenderRequests();
  ctx.pauseSequence=()=>{};ctx.disposeHeavyPlaybackCaches=()=>{};
  let renders=0;ctx.rebuildAllMeshes=async()=>{renders++;};ctx.loadFieldLines=async()=>{};
  ctx.buildGui=()=>{throw new Error("Must not replace the user's open panel");};
  for(const name of ["refreshDatasetRadiusSummary","refreshDatasetPlacement","addDatasetRadiusControls"])
    vm.runInContext(definition(name),ctx);
  ctx.addDatasetRadiusControls(datasetFolder);
  const control=controllers.find(c=>c.property==="secondaryPhysicalRadius");
  ctx.params.secondaryPhysicalRadius=7000;
  await control.finish();
  assert.equal(folder.closed,false);assert.equal(folder.scrollTop,73);
  assert.equal(controllers.find(c=>c.property==="secondaryPhysicalRadius"),control);
  assert.match(ctx.datasetRadiusSummary.secondary,/7000/);
  assert.match(ctx.datasetRadiusSummary.interface,/Gap/);
  assert.equal(renders,1);
  assert.ok(ctx.datasetRadiusControllers.every(c=>c.updates===2));
});

test("failed field replacement retains both old geometry and its colourbar", async () => {
  const ctx=viewer(),bar=attachColourbar(ctx,"equator");
  ctx.loadField=async name=>({name});
  ctx.horizontalSliceRange=field=>field.name==="Br"?[-8,12]:[2,5];
  ctx.params.equatorField="T";
  await ctx.rebuildEquator();
  const old=ctx.equatorMesh,legend=JSON.stringify(bar);
  ctx.params.equatorField="Br";ctx.params.equatorColormap="viridis";
  ctx.makeHorizontalSliceMesh=()=>{throw new Error("geometry failure");};
  await assert.rejects(ctx.rebuildEquator(),/geometry failure/);
  assert.equal(ctx.equatorMesh,old);assert.equal(old.geometry.disposed,false);
  assert.equal(JSON.stringify(bar),legend);
});

test("slow superseded reads cannot change the committed field legend or export palette", async () => {
  const ctx=viewer(),bar=attachColourbar(ctx,"equator"),slow=deferred();
  ctx.loadField=name=>name==="Br"?slow.promise:Promise.resolve({name});
  ctx.horizontalSliceRange=field=>field.name==="T"?[2,5]:[20,30];
  ctx.params.equatorField="T";await ctx.rebuildEquator();
  ctx.params.equatorField="Br";const pending=ctx.rebuildEquator();
  assert.equal(bar.title.textContent,"Equator 1: T");
  ctx.params.equatorField="C";ctx.params.equatorColormap="viridis";await ctx.rebuildEquator();
  const legend=JSON.stringify(bar);
  slow.resolve({name:"Br"});await pending;
  assert.equal(JSON.stringify(bar),legend);assert.equal(bar.title.textContent,"Equator 1: C");
  assert.equal(bar.min.textContent,"20.000");assert.equal(bar.max.textContent,"30.000");
  ctx.params.equatorColormap="blue-white-red";
  ctx.refreshColourbarGradients();assert.equal(JSON.stringify(bar),legend);
  ctx.getVisibleColourbarSlots=()=>["equator"];
  ctx.drawRoundedRectPath=()=>{};ctx.window.innerWidth=1000;
  let exported;
  ctx.drawColourbarGradient=(canvas,x,y,w,h,scheme,stops)=>{exported=stops;};
  vm.runInContext(definition("drawExportColourbars"),ctx);
  const canvas={save(){},restore(){},fill(){},stroke(){},fillText(){},fillRect(){}};
  ctx.drawExportColourbars(canvas,1000,700);
  assert.equal(exported,bar.committedStops);
  assert.deepEqual(Array.from(exported[0][1]),Array.from(colourStops.viridis[0][1]));
});

test("linked meridian colourbars stay hidden and failed split geometry retains both legends", async () => {
  for(const slot of ["meridian","meridian2"]) {
    const ctx=meridianViewer(),right=attachColourbar(ctx,slot),left=attachColourbar(ctx,`${slot}Left`);
    const rebuild=slot==="meridian"?"rebuildMeridian":"rebuildMeridian2";
    await ctx[rebuild]();
    assert.equal(left.row.style.display,"none");
    ctx.params[`${slot}Field`]="Br";await ctx[rebuild]();
    assert.equal(left.row.style.display,"none");assert.match(right.title.textContent,/Br$/);
    ctx.params[`${slot}IndependentSides`]=true;
    ctx.params[`${slot}LeftField`]="C";await ctx[rebuild]();
    assert.equal(left.row.style.display,"block");assert.match(left.title.textContent,/C$/);
    const saved=[JSON.stringify(right),JSON.stringify(left)],mesh=ctx[`${slot}Mesh`];
    ctx.params[`${slot}Field`]="ur";
    ctx.makeSplitMeridionalSliceGroup=()=>{throw new Error("split failure");};
    await assert.rejects(ctx[rebuild](),/split failure/);
    assert.equal(ctx[`${slot}Mesh`],mesh);
    assert.deepEqual([JSON.stringify(right),JSON.stringify(left)],saved);
  }
});

test("palette RGB values are converted from sRGB for vertex colours", () => {
  const ctx=viewer();ctx.THREE=RealTHREE;
  ctx.getColourStops=()=>[[0,[128,64,32]],[1,[128,64,32]]];
  vm.runInContext(definition("colourMap"),ctx);
  const actual=ctx.colourMap(.5,0,1),expected=new RealTHREE.Color("rgb(128,64,32)");
  for(const component of ["r","g","b"]) assert.ok(Math.abs(actual[component]-expected[component])<1e-12);
});

test("new views default to minmax on all scalar displays while explicit saved scales survive", () => {
  const ctx=viewer();
  const slots=["cmb","icb","radial","earth","equator","equator2","meridian","meridianLeft","meridian2","meridian2Left","mollweide","line"];
  for(const slot of slots)assert.equal(ctx.params[`${slot}Scale`],"minmax");
  ctx.applyViewStateParams({params:{cmbScale:"symmetric",meridianScale:"manual"}});
  assert.equal(ctx.params.cmbScale,"symmetric");assert.equal(ctx.params.meridianScale,"manual");
});

test("independent strides change only the requested region and retain grouped return segments", () => {
  const ctx = viewer(), fixture = pairedLineFixture();
  fixture.shell.push({ line_id: "seed-0:return", line_group_id: "seed-0" });
  const denseOuter = ctx.selectFieldLinesByStride(fixture, { shell: 3, exterior: 1 });
  assert.equal(denseOuter.shell.length, 5);
  assert.equal(denseOuter.exterior.length, 7);
  const sparseOuter = ctx.selectFieldLinesByStride(fixture, { shell: 3, exterior: 2 });
  assert.deepEqual(Array.from(sparseOuter.shell), Array.from(denseOuter.shell));
  assert.deepEqual(Array.from(sparseOuter.exterior), fixture.exterior.filter((_, i) => i % 2 === 0));
  assert.ok(denseOuter.shell.some(line => line.line_id === "seed-0:return"));
});

test("independent density settings are used in loads and distinguish cached geometry", async () => {
  const ctx = viewer(), fixture = pairedLineFixture();
  ctx.metadata.field_lines = { shell: "shell.json", exterior: "exterior.json" };
  Object.assign(ctx.params, { showFieldLines: true, fieldLineDisplay: "both",
    lineSeparateStrides: true, lineShellStride: 3, lineExteriorStride: 1 });
  ctx.fetchDatasetResource = async url => new Response(JSON.stringify(url.endsWith("shell.json") ? fixture.shell : fixture.exterior));
  await ctx.loadFieldLines();
  const original = { ...ctx.fieldLineGroups };
  assert.equal(original.shell.userData.lines.length, 4);
  assert.equal(original.exterior.userData.lines.length, 7);
  ctx.params.lineExteriorStride = 2;
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.shell.userData.lines.length, 4);
  assert.equal(ctx.fieldLineGroups.exterior.userData.lines.length, 4);
  ctx.params.lineExteriorStride = 1;
  await ctx.loadFieldLines();
  assert.equal(ctx.fieldLineGroups.exterior, original.exterior);
});

test("surface and density controls round-trip in saved views with invalid values rejected", () => {
  const ctx = viewer();
  const values = { lineSeparateStrides: true, lineShellStride: 7, lineExteriorStride: 2,
    cmbSectorS3: false, earthSectorN1: false, earthCutLongitude: 310,
    earthCutWidth: 90, earthCutHemisphere: "north", earthUnderside: "custom",
    earthUndersideColor: "#123456", earthUndersideLighting: false,
    sliceGapFillerColor: "#654321", sliceGapFillerLighting: false };
  for (const [key, value] of Object.entries(values)) assert.equal(ctx.applySnapshotParam(key, value), true, key);
  const restored = ctx.decodeViewState(ctx.encodeViewState(ctx.collectViewState(false)));
  for (const [key, value] of Object.entries(values)) assert.equal(restored.params[key], value, key);
  for (const [key, value] of [["lineShellStride", 0], ["lineExteriorStride", 2.2],
    ["earthCutWidth", 361], ["earthSurfaceCut", "invalid"], ["cmbUndersideColor", "invalid"]])
    assert.equal(ctx.applySnapshotParam(key, value), false, key);
});

test("legacy complete views restore shared density and whole surfaces; partial updates preserve selections", () => {
  const ctx = viewer();
  Object.assign(ctx.params, { lineSeparateStrides: true, lineShellStride: 8, lineExteriorStride: 2,
    cmbSectorS3: false, earthSectorN1: false, earthUnderside: "custom" });
  ctx.applyViewStateParams({ backgroundColor: "#123456" });
  assert.equal(ctx.params.cmbSectorS3, false);
  const oldView = { version: 2, cameraLengthUnit: "r_outer", scalarNamingVersion: 2,
    params: { lineStride: 5, earthTextureBody: "earth" } };
  ctx.applyViewStateParams(oldView);
  assert.equal(ctx.params.lineStride, 5);
  assert.equal(ctx.params.lineSeparateStrides, false);
  assert.equal(ctx.params.cmbSectorS3, true);
  assert.equal(ctx.params.earthSectorN1, true);
  assert.equal(ctx.params.earthUnderside, "original");
});

test('offset equatorial mesh, range and cached recolouring all interpolate the same field', () => {
  const ctx=viewer(); ctx.THREE=RealTHREE;
  ctx.metadata={nr:4,ntheta:4,nphi:4,r_inner:.35,r_outer:1,fields:{T:'T.f32'}};
  ctx.coords={r:[.35,.41,.7,1],theta:[.1,.8,1.7,3],phi:[0,Math.PI/2,Math.PI,3*Math.PI/2]};
  ctx.colourMap=v=>({r:v,g:0,b:0});ctx.applyScale=(_,a,b)=>[a,b];
  for(const name of ['radiusAtIndex','thetaAtIndex','phiAtIndex','horizontalSliceRawRange','horizontalSliceRange',
    'makeHorizontalSliceMesh','updateMeshColourBuffer','updateSampledMeshColours']) vm.runInContext(definition(name),ctx);
  const field=Float32Array.from(ctx.coords.r.flatMap(r=>ctx.coords.theta.flatMap(t=>ctx.coords.phi.map(()=>2*r+3*t))));
  const z=.2, mesh=ctx.makeHorizontalSliceMesh(field,z,1,0,10,'viridis');
  const positions=mesh.geometry.attributes.position, scalar=mesh.geometry.attributes.sliceSample;
  const expected=[];
  for(let i=0;i<positions.count;i++) {
    const rr=Math.hypot(positions.getX(i),positions.getY(i),z);
    const value=2*rr+3*Math.acos(z/rr); expected.push(value);
    assert.ok(Math.abs(10*scalar.getX(i)-value)<1e-6);
  }
  const range=ctx.horizontalSliceRange(field,z,'equator2');
  assert.ok(Math.abs(range[0]-Math.min(...expected))<1e-6);
  assert.ok(Math.abs(range[1]-Math.max(...expected))<1e-6);
  const next=Float32Array.from(field,v=>2*v+1);
  assert.equal(ctx.updateSampledMeshColours(mesh,next,'horizontal',0,20,'viridis'),true);
  for(let i=0;i<positions.count;i++) assert.ok(Math.abs(20*scalar.getX(i)-(2*expected[i]+1))<3e-6);
});

test('CMB linked clipping tracks meridian changes and survives saved views without affecting planet sectors', () => {
  const ctx=viewer();ctx.params.cmbFollowMeridians=true;ctx.params.showMeridian=true;
  const before=ctx.renderSignature('cmb'), earth=ctx.renderSignature('earth');
  ctx.params.meridianPhiDeg=61;
  assert.notEqual(ctx.renderSignature('cmb'),before);
  assert.equal(ctx.renderSignature('earth'),earth);
  const saved=ctx.collectViewState(false);
  ctx.params.cmbFollowMeridians=false;ctx.applyViewStateParams(saved);
  assert.equal(ctx.params.cmbFollowMeridians,true);
  delete saved.params.cmbFollowMeridians;
  ctx.applyViewStateParams(saved);
  assert.equal(ctx.params.cmbFollowMeridians,false,'older views default to independent sectors');
});

test("CORS-blocked Figshare downloads use the indexed file ID for each nested resource", async () => {
  const { ctx, root, apiUrl } = repositoryViewLoader("figshare");
  const names = ["metadata.json", "view.DTV2", "frames/0/T.f32"];
  const calls = [], controller = new AbortController();
  ctx.fetchWithTimeout = async (url, options) => {
    calls.push(url);
    assert.equal(options.signal, controller.signal);
    if (url === apiUrl) return Response.json({
      files: names.map((name, i) => ({ name, id: 7000+i, download_url: "https://files.example/direct-"+i })),
      folder_structure: Object.fromEntries(names.map((_, i) => [7000+i, "uploads/data"])),
    });
    if (url.startsWith("https://files.example/")) throw new TypeError("Failed to fetch");
    return new Response(Uint8Array.of(255, 0));
  };
  for (const [i, name] of names.entries()) {
    const response = await ctx.fetchDatasetResource(root+"/"+name, {signal: controller.signal});
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.of(255, 0));
    assert.equal(calls.at(-1), "https://deep-figshare-proxy.ludhovik-research.workers.dev/figshare/files/"+(7000+i));
  }
  assert.equal(calls.length, 5, "After the first CORS fallback, subsequent files go directly to the Worker proxy");
});

test("Figshare file cancellation never starts a fallback, and two failed routes are identified", async () => {
  const { ctx } = repositoryViewLoader("figshare");
  const file = {url:"https://files.example/direct", id:123};
  let calls = 0;
  ctx.fetchWithTimeout = async () => { calls++; throw new DOMException("Cancelled","AbortError"); };
  await assert.rejects(ctx.fetchFigshareFile(file, {}), {name:"AbortError"});
  assert.equal(calls, 1);
  ctx.fetchWithTimeout = async url => {
    if (url === file.url) throw new TypeError("Failed to fetch");
    return new Response(null, { status: 503 });
  };
  await assert.rejects(ctx.fetchFigshareFile(file, {}), /Direct file .*Failed to fetch; file proxy .*files\/123.*HTTP 503/);
});

test("Vite WSL Windows path resolver converts single backslashes cleanly", () => {
  if (process.platform === "win32") return;
  assert.throws(
    () => resolveLocalFilesystemPath("C:\\Users\\alice\\Desktop\\public\\metadata.json"),
    /enter \/mnt\/c\/Users\/alice\/Desktop\/public\/metadata\.json instead/
  );
});

test("spherical isosurface has coherent outward normals, skips NaN tetrahedra, and respects between-meridians side", () => {
  const nr = 5, nt = 6, np = 8;
  const r = [0.2, 0.4, 0.6, 0.8, 1.0];
  const theta = Array.from({ length: nt }, (_, i) => ((i + 0.5) * Math.PI) / nt);
  const phi = Array.from({ length: np }, (_, i) => (i * 2 * Math.PI) / np);
  const coords = { r, theta, phi };
  const metadata = { nr, ntheta: nt, nphi: np };

  // Sphere f = 1 - r at iso = 0.3 -> outward normals must point strictly along +r.
  const sphereField = new Float32Array(nr * nt * np);
  for (let ir = 0; ir < nr; ir++) {
    for (let it = 0; it < nt; it++) {
      for (let ip = 0; ip < np; ip++) sphereField[(ir * nt + it) * np + ip] = 1 - r[ir];
    }
  }
  const full = buildSphericalIsosurface({ field: sphereField, metadata, coords, isoValue: 0.3, requestedResolution: 12 });
  const pos = full.getAttribute("position");
  const norm = full.getAttribute("normal");
  const idx = full.index;
  assert.ok(pos.count > 0 && idx && idx.count > 0);
  assert.ok(pos.count < idx.count, "Shared vertices must be welded for smooth vertex normals");
  let inward = 0;
  let maxAbsZ = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    maxAbsZ = Math.max(maxAbsZ, Math.abs(z));
    const dot = x * norm.getX(i) + y * norm.getY(i) + z * norm.getZ(i);
    if (dot <= 0) inward++;
  }
  assert.equal(inward, 0, "All sphere isosurface vertex normals must point outward");
  assert.ok(maxAbsZ > 0.69, `Gauss-Legendre polar caps should close the sphere near |z|=0.7 (got ${maxAbsZ})`);

  // NaN inner core adjacent to constant 1.0 shell must produce zero spurious triangles at iso = 0.5.
  const nanField = new Float32Array(nr * nt * np).fill(1.0);
  for (let ir = 0; ir < 2; ir++) {
    for (let it = 0; it < nt; it++) {
      for (let ip = 0; ip < np; ip++) nanField[(ir * nt + it) * np + ip] = NaN;
    }
  }
  const nanGeom = buildSphericalIsosurface({ field: nanField, metadata, coords, isoValue: 0.5, requestedResolution: 12 });
  assert.equal(nanGeom.getAttribute("position").count, 0);

  // between-meridians-behind must flip kept region when side switches between positive and negative.
  const baseClip = { enabled: true, mode: "between-meridians-behind", hasTwoPlanes: true, phiA: 0, phiB: Math.PI / 2 };
  const posSide = buildSphericalIsosurface({ field: sphereField, metadata, coords, isoValue: 0.3, requestedResolution: 12, clipOptions: { ...baseClip, side: "positive" } });
  const negSide = buildSphericalIsosurface({ field: sphereField, metadata, coords, isoValue: 0.3, requestedResolution: 12, clipOptions: { ...baseClip, side: "negative" } });
  assert.ok(posSide.index.count > 0);
  assert.ok(negSide.index.count > 0);
  assert.notEqual(posSide.index.count, negSide.index.count);
  assert.equal(posSide.index.count + negSide.index.count, idx.count);
});

test("getActiveIsoClipOptions stays active when isoClipWithMeridian is enabled even if cmbClipMode is none", () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  vm.runInContext(definition("getActiveIsoClipOptions"), ctx);
  Object.assign(ctx.params, {
    isoClipWithMeridian: true,
    showMeridian: true,
    showMeridian2: false,
    cmbClipMode: "none",
    meridianPhiDeg: 45,
    cmbRearSide: "positive",
  });
  const clip = ctx.getActiveIsoClipOptions();
  assert.equal(clip.enabled, true);
  assert.equal(clip.mode, "rear-half");
  assert.ok(Math.abs(clip.phi0 - Math.PI / 4) < 1e-12);
});

test("shell and exterior field lines share one combined strength range matching the colourbar", async () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  ctx.Line2 = Line2;
  ctx.LineGeometry = LineGeometry;
  ctx.LineMaterial = LineMaterial;
  ctx.renderer = { getSize: () => new RealTHREE.Vector2(800, 600) };
  ctx.metadata.field_lines = { mode: "both", shell: "shell.json", exterior: "ext.json" };
  ctx.params.fieldLineDisplay = "both";
  ctx.params.lineRenderMode = "lines";
  ctx.params.lineColourMode = "strength";
  ctx.params.lineScale = "minmax";
  ctx.params.lineValueTransform = "linear";
  ctx.params.lineStride = 1;
  ctx.params.lineSeparateStrides = false;
  ctx.getColourStops = () => [[0, [0, 0, 255]], [1, [255, 0, 0]]];
  ctx.loadLinesForMode = async mode => mode === "shell"
    ? [{ points: [[0, 0, 0.5], [0, 0, 0.9]], strength: [10, 100], polarity: 1 }]
    : [{ points: [[0, 0, 1.0], [0, 0, 1.5]], strength: [1, 10], polarity: 1 }];
  for (const name of ["strengthRangeFromLines", "getFieldLineRange", "transformFieldLineStrength", "getFieldLineVertexColor",
    "makeLineMaterial", "colourMap", "makeFieldLineGroup"]) {
    vm.runInContext(definition(name), ctx);
  }
  const entry = await ctx.buildFieldLineObjectCacheEntry();
  assert.deepEqual(Array.from(entry.strengthRange), [1, 100]);
  assert.deepEqual(Array.from(entry.groups.shell.userData.strengthRange), [1, 100]);
  assert.deepEqual(Array.from(entry.groups.exterior.userData.strengthRange), [1, 100]);
  // Strength 10 is vertex 0 of shell and vertex 1 of exterior -> must receive identical RGB colour.
  const shellStart = entry.groups.shell.children[0].geometry.getAttribute("instanceColorStart");
  const extEnd = entry.groups.exterior.children[0].geometry.getAttribute("instanceColorEnd");
  assert.ok(Math.abs(shellStart.getX(0) - extEnd.getX(0)) < 1e-6);
  assert.ok(Math.abs(shellStart.getY(0) - extEnd.getY(0)) < 1e-6);
  assert.ok(Math.abs(shellStart.getZ(0) - extEnd.getZ(0)) < 1e-6);
});

test("radialSurfaceSampling stays inside field domain with NaN core and colourMap guards NaN", () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  ctx.metadata = { nr: 4, ntheta: 2, nphi: 2, r_inner: 0, r_outer: 1, r_icb: 0.5, has_inner_core: true,
    fields: { T: "T.f32" }, field_domains: { T: { r_min: 0.5, r_max: 1 } } };
  ctx.coords = { r: [0, 0.25, 0.5, 1.0], theta: [0.5, 2.5], phi: [0, Math.PI] };
  for (const name of ["idx", "radiusAtIndex", "radialSurfaceSampling", "radialSurfaceValue",
    "colourMap", "getColourStops"]) {
    vm.runInContext(definition(name), ctx);
  }
  const field = new Float32Array(16).fill(42);
  field.fill(NaN, 0, 8); // NaN inside solid inner core (ir=0, ir=1)
  Object.defineProperty(field, "viewerDomain", { value: { r_min: 0.5, r_max: 1, magnetic: false } });
  ctx.params.radialSurfaceRadiusRo = 0.1; // Below fluid inner boundary -> clamps to r=0.5 (ir=2)
  const sample = ctx.radialSurfaceSampling(field);
  assert.equal(sample.i0, 2);
  assert.equal(ctx.radialSurfaceValue(field, sample, 0, 0), 42);
  const nanColor = ctx.colourMap(NaN, -1, 1, "blue-white-red");
  assert.equal(nanColor.getHex(), 0x808080);
});

test("Mollweide map respects magneticVolumeDomain when sampling magnetic fields", async () => {
  const { ctx, maps } = mapViewer();
  ctx.metadata = { nr: 4, ntheta: 3, nphi: 4, r_inner: 0, r_outer: 1, r_icb: 0.5, has_inner_core: true,
    fields: { Br: "Br.f32" }, field_domains: { Br: { r_min: 0, r_max: 1 } } };
  ctx.coords = { r: [0, 0.25, 0.5, 1.0], theta: [0.4, 1.5, 2.7], phi: [0, 1.5, 3.0, 4.5] };
  ctx.loadField = async () => {
    const arr = new Float32Array(4 * 3 * 4);
    for (let ir = 0; ir < 4; ir++) arr.fill(ir + 1, ir * 12, (ir + 1) * 12);
    Object.defineProperty(arr, "viewerDomain", { value: { r_min: 0, r_max: 1, magnetic: true } });
    return arr;
  };
  ctx.params.mollweideField = "Br";
  ctx.params.mollweideRadius = 0.25;
  ctx.params.magneticVolumeDomain = "fluid";
  await ctx.rebuildMollweide();
  assert.match(maps[0].title, /r\/ro = 0\.5 \(clamped to field domain\)/);
  assert.equal(maps[0].values[0], 3);
  ctx.params.magneticVolumeDomain = "inner-core";
  await ctx.rebuildMollweide();
  assert.match(maps[1].title, /r\/ro = 0\.25/);
  assert.equal(maps[1].values[0], 2);
});

test("applyVideoCameraAtFraction keeps camera.up unit-length and orthogonal at both poles", () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  ctx.camera = new RealTHREE.PerspectiveCamera(45, 1.5, 0.01, 100);
  ctx.videoState = {
    mode: "custom",
    target: new RealTHREE.Vector3(0, 0, 0),
    radius: 3,
    startAngle: 0.4,
    polarAngle: 0,
    customSegments: [],
    customTotalDegrees: 0,
  };
  vm.runInContext(definition("cameraPositionFromRawSpherical") + "\n" + definition("applyVideoCameraAtFraction"), ctx);
  for (const polar of [0, Math.PI / 4, Math.PI / 2, Math.PI, 1.25 * Math.PI]) {
    ctx.getVideoCameraAnglesAtFraction = () => ({ azimuth: 0.4, polar });
    ctx.applyVideoCameraAtFraction(0.5);
    const dir = ctx.camera.position.clone().sub(ctx.videoState.target).normalize();
    assert.ok(Math.abs(ctx.camera.up.length() - 1) < 1e-12);
    assert.ok(Math.abs(dir.dot(ctx.camera.up)) < 1e-12, `up must be orthogonal at polar=${polar}`);
    assert.ok(ctx.camera.matrixWorld.elements.every(Number.isFinite));
  }
});

test("slice and gap filler materials enable polygonOffset to prevent coplanar CMB z-fighting", () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  ctx.metadata = { nr: 3, ntheta: 3, nphi: 4, r_inner: 0.35, r_outer: 1, fields: { T: "T.f32" } };
  ctx.coords = { r: [0.35, 0.7, 1.0], theta: [0.4, 1.5, 2.7], phi: [0, 1.5, 3.0, 4.5] };
  ctx.colourMap = () => new RealTHREE.Color(1, 0, 0);
  ctx.getColourStops = () => [[0, [0, 0, 255]], [1, [255, 0, 0]]];
  for (const name of ["idx", "radiusAtIndex", "thetaAtIndex", "phiAtIndex", "makeGapFillerMaterial",
    "makeHorizontalSliceMesh", "makeMeridionalSliceMesh"]) {
    vm.runInContext(definition(name), ctx);
  }
  const field = new Float32Array(3 * 3 * 4).fill(0.5);
  const eq = ctx.makeHorizontalSliceMesh(field, 0, 1, 0, 1, "blue-white-red");
  const mer = ctx.makeMeridionalSliceMesh(field, 0, 1, 0, 1, "blue-white-red", "right");
  const gap = ctx.makeGapFillerMaterial(1);
  assert.equal(eq.material.polygonOffset, true);
  assert.equal(mer.material.polygonOffset, true);
  assert.equal(gap.polygonOffset, true);
});

test("rebuildMeridian reuses split meridian geometry on frame updates when phiDeg is unchanged", async () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  ctx.metadata = { nr: 3, ntheta: 3, nphi: 4, r_inner: 0.35, r_outer: 1, fields: { T: "T.f32" } };
  ctx.coords = { r: [0.35, 0.7, 1.0], theta: [0.4, 1.5, 2.7], phi: [0, 1.5, 3.0, 4.5] };
  ctx.colourMap = () => new RealTHREE.Color(1, 0, 0);
  ctx.getColourStops = () => [[0, [0, 0, 255]], [1, [255, 0, 0]]];
  ctx.meridianRange = () => [0, 1];
  let value = 0.25;
  ctx.loadField = async name => {
    const arr = new Float32Array(3 * 3 * 4).fill(value);
    return ctx.fieldViewForSource(arr, ctx.resolveFieldSource(name));
  };
  for (const name of ["idx", "radiusAtIndex", "thetaAtIndex", "phiAtIndex",
    "makeMeridionalSliceMesh", "makeSplitMeridionalSliceGroup",
    "updateMeshColourBuffer", "updateSampledMeshColours", "rebuildMeridian"]) {
    vm.runInContext(definition(name), ctx);
  }
  ctx.params.showMeridian = true;
  ctx.params.meridianField = "T";
  ctx.params.meridianPhiDeg = 30;
  await ctx.rebuildMeridian({ reuseGeometry: false });
  const originalGroup = ctx.meridianMesh;
  assert.ok(originalGroup);
  value = 0.75;
  await ctx.rebuildMeridian({ reuseGeometry: true });
  assert.equal(ctx.meridianMesh, originalGroup, "split meridian mesh group should be reused without rebuilding geometry");
});

test("Gauss-Legendre spherical surfaces close both polar caps with outward winding, clip consistently, and update pole colours", async () => {
  const ctx = twoGridViewer();
  for (const name of ["makeEarthFieldSurfaceMesh", "updateSurfaceMeshColours",
    "updateRadialSurfaceMeshColours", "updateCmbMeshColours", "updateEarthFieldMeshColours",
    "normalizePhi", "shouldKeepSurfaceCellForClip"]) {
    vm.runInContext(definition(name), ctx);
  }
  ctx.configureSurfaceUnderside = () => {};
  ctx.colourMap = v => new RealTHREE.Color(v / 10, 0, 0);

  const volume = await ctx.loadField("T"); // 3x3x4 Gauss grid: theta=[0.1, 1, 3]
  const surf = ctx.makeSurfaceMesh(volume, 2, 1, 0, 10, "viridis");
  assert.equal(surf.userData.viewerTopology.hasNorthCap, true);
  assert.equal(surf.userData.viewerTopology.hasSouthCap, true);
  assert.equal(surf.geometry.attributes.position.count, 3 * 4 + 2);
  // Check outward triangle normals for all faces (dot(normal, centroid) > 0).
  const pos = surf.geometry.attributes.position;
  const idxArr = surf.geometry.index.array;
  const v0 = new RealTHREE.Vector3(), v1 = new RealTHREE.Vector3(), v2 = new RealTHREE.Vector3();
  const e1 = new RealTHREE.Vector3(), e2 = new RealTHREE.Vector3(), n = new RealTHREE.Vector3(), c = new RealTHREE.Vector3();
  for (let i = 0; i < idxArr.length; i += 3) {
    v0.fromBufferAttribute(pos, idxArr[i]);
    v1.fromBufferAttribute(pos, idxArr[i + 1]);
    v2.fromBufferAttribute(pos, idxArr[i + 2]);
    e1.subVectors(v1, v0); e2.subVectors(v2, v0); n.crossVectors(e1, e2);
    c.copy(v0).add(v1).add(v2);
    assert.ok(n.dot(c) > 0, `triangle ${i / 3} must face outward`);
  }
  // Pole colour updates track the ring average.
  volume.fill(6);
  assert.equal(ctx.updateSurfaceMeshColours(surf, volume, 2, 0, 10, "viridis"), true);
  assert.ok(Math.abs(surf.geometry.attributes.color.getX(surf.userData.viewerTopology.northPoleIndex) - 0.6) < 1e-6);
  assert.ok(Math.abs(surf.geometry.attributes.color.getX(surf.userData.viewerTopology.southPoleIndex) - 0.6) < 1e-6);

  // CMB polar caps respect northern/southern clipping masks.
  const cmbField = ctx.fieldViewForSource(new Float32Array(3 * 3 * 4).fill(2), ctx.resolveFieldSource("T"));
  const clipped = ctx.makeCmbSurfaceMesh(
    { kind: "volume", data: cmbField, meta: ctx.metadata, coords: ctx.coords },
    2, 1, 0, 10, "viridis",
    { enabled: true, mode: "surface-sectors", longitude: 0, northMask: [false, false, false, false], southMask: [true, true, true, true] }
  );
  const clippedIdx = Array.from(clipped.geometry.index.array);
  assert.equal(clippedIdx.includes(clipped.userData.viewerTopology.northPoleIndex), false);
  assert.equal(clippedIdx.includes(clipped.userData.viewerTopology.southPoleIndex), true);

  // Earth magnetic surface caps poles and updates colours in place.
  const earthObj = { data: new Float32Array(3 * 4).fill(4), meta: ctx.metadata, coords: ctx.coords };
  const earthMesh = ctx.makeEarthFieldSurfaceMesh(earthObj, 2.5, 1, 0, 10, "viridis");
  assert.equal(earthMesh.geometry.attributes.position.count, 3 * 4 + 2);
  earthObj.data.fill(8);
  assert.equal(ctx.updateEarthFieldMeshColours(earthMesh, earthObj, 2.5, 0, 10, "viridis"), true);
  assert.ok(Math.abs(earthMesh.geometry.attributes.color.getX(earthMesh.userData.viewerTopology.northPoleIndex) - 0.8) < 1e-6);

  // Grids that already include theta = 0 and pi do not add duplicate pole vertices.
  ctx.coords.theta = [0, Math.PI / 2, Math.PI];
  const exactPoles = ctx.makeSurfaceMesh(volume, 2, 1, 0, 10, "viridis");
  assert.equal(exactPoles.userData.viewerTopology.hasNorthCap, false);
  assert.equal(exactPoles.userData.viewerTopology.hasSouthCap, false);
  assert.equal(exactPoles.geometry.attributes.position.count, 3 * 4);
});

test("loadFrameByIndex forwards skipEarthUpdate only for static textures, not magnetic Earth surfaces", async () => {
  const ctx = viewer();
  const seen = [];
  Object.assign(ctx, {
    sequenceIndex: { frames: [{ path: "frames/one" }, { path: "frames/two" }] },
    sequenceFrameBasePath: frame => frame.path,
    loadMetadataForBase: async () => structuredClone(ctx.metadata),
    loadCoordinatesForBase: async () => structuredClone(ctx.coords),
    refreshSequenceControllers() {}, setDeferredSequenceObjectVisibility() {},
    rebuildAllMeshes: async options => { seen.push(options.skipEarthUpdate); },
  });
  ctx.params.showFieldLines = false;
  ctx.params.earthDisplayMode = "texture";
  assert.equal(await ctx.loadFrameByIndex(1, { playback: true, skipEarthUpdate: true }), true);
  ctx.params.earthDisplayMode = "magnetic";
  assert.equal(await ctx.loadFrameByIndex(0, { playback: true, skipEarthUpdate: true }), true);
  assert.deepEqual(seen, [true, false]);
});

test("validateDatasetCoordinates accepts float32-rounded radial endpoints and still rejects real mismatches", () => {
  const ctx = viewer();
  const f32Coords = structuredClone(ctx.coords);
  f32Coords.r = f32Coords.r.map(v => Math.fround(v));
  assert.doesNotThrow(() => ctx.validateDatasetCoordinates(f32Coords, ctx.metadata, "f32"));
  const bad = structuredClone(ctx.coords);
  bad.r[0] = ctx.metadata.r_inner + 1e-4;
  assert.throws(() => ctx.validateDatasetCoordinates(bad, ctx.metadata, "bad"));
});

test("horizontal equatorial slices sample on native Chebyshev radial nodes instead of uniform spacing", () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  // Clustered Chebyshev-like radial nodes near inner and outer boundaries.
  const r = [0.35, 0.365, 0.45, 0.675, 0.90, 0.985, 1.0];
  ctx.metadata = { nr: r.length, ntheta: 3, nphi: 4, r_inner: 0.35, r_outer: 1.0, fields: { T: "T.f32" } };
  ctx.coords = { r, theta: [0.2, Math.PI / 2, Math.PI - 0.2], phi: [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2] };
  ctx.colourMap = () => ({ r: 0.5, g: 0.5, b: 0.5 });
  for (const name of ["radiusAtIndex", "thetaAtIndex", "phiAtIndex", "horizontalSliceRawRange", "makeHorizontalSliceMesh"]) {
    vm.runInContext(definition(name), ctx);
  }
  const field = Float32Array.from(r.flatMap(rv => Array(12).fill(rv)));
  const mesh = ctx.makeHorizontalSliceMesh(field, 0, 1, 0, 1, "viridis");
  const pos = mesh.geometry.attributes.position;
  const radii = [];
  for (let ir = 0; ir < r.length; ir++) {
    const idx0 = ir * 4;
    radii.push(Math.hypot(pos.getX(idx0), pos.getY(idx0)));
  }
  assert.equal(pos.count, r.length * 4);
  for (let i = 0; i < r.length; i++) {
    assert.ok(Math.abs(radii[i] - r[i]) < 1e-6, `ring ${i}: ${radii[i]} != ${r[i]}`);
  }
});

test("spherical surfaces attach per-pixel shader LUTs that compose with custom underside shaders and refresh on recolour", () => {
  const ctx = viewer();
  ctx.THREE = RealTHREE;
  const nt = 3, np = 4, nr = 2;
  ctx.metadata = { nr, ntheta: nt, nphi: np, r_inner: 0.35, r_outer: 1.0, fields: { Br: "Br.f32" } };
  ctx.coords = { r: [0.35, 1.0], theta: [0.2, Math.PI / 2, Math.PI - 0.2], phi: [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2] };
  ctx.colourMap = v => ({ r: Number.isFinite(v) ? v : 0, g: 0, b: 0 });
  ctx.shouldKeepSurfaceCellForClip = () => true;
  ctx.cmbValue = (obj, ri, it, ip) => obj.data[(ri * nt + it) * np + ip];
  ctx.radialSurfaceValue = (field, s, it, ip) => field[(s.i0 * nt + it) * np + ip];
  ctx.params.cmbUnderside = "custom";
  ctx.params.cmbUndersideColor = "#224466";
  ctx.params.cmbUndersideLighting = false;
  for (const name of [
    "idx", "radiusAtIndex", "thetaAtIndex", "phiAtIndex", "applyOpacityAndDepth",
    "configureSurfaceUnderside", "makeSurfaceMesh", "makeRadialSurfaceMesh",
    "makeCmbSurfaceMesh", "makeEarthFieldSurfaceMesh", "updateMeshColourBuffer", "updateCmbMeshColours",
  ]) {
    vm.runInContext(definition(name), ctx);
  }
  const vol = Float32Array.from({ length: nr * nt * np }, (_, i) => i / 20);
  const cmb = ctx.makeCmbSurfaceMesh({ data: vol }, 1, 1, 0, 2, "viridis");
  assert.ok(cmb.geometry.getAttribute("sliceSample"), "CMB mesh should expose sliceSample attribute");
  const shader = { uniforms: {}, vertexShader: RealTHREE.ShaderLib.phong.vertexShader, fragmentShader: RealTHREE.ShaderLib.phong.fragmentShader };
  cmb.material.onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /diffuseColor\.rgb = sliceColour\(vSliceSample\.x\);[\s\S]*if \(!gl_FrontFacing\) diffuseColor\.rgb = undersideColour;/);
  assert.ok(cmb.material.customProgramCacheKey().startsWith("surface-custom-underside-v1|slice-scalar-v1:"));
  const updated = ctx.updateCmbMeshColours(cmb, { data: vol.map(v => v * 2) }, 1, 0, 2, "viridis");
  assert.equal(updated, true);
  assert.ok(Math.abs(cmb.geometry.getAttribute("sliceSample").getX(0) - vol[nt * np]) < 1e-6);

  const icb = ctx.makeSurfaceMesh(vol, 0, 1, 0, 2, "viridis");
  const radial = ctx.makeRadialSurfaceMesh(vol, { i0: 0, i1: 1, weight: 0, radius: 0.35 }, 1, 0, 2, "viridis");
  const earth = ctx.makeEarthFieldSurfaceMesh({ data: vol.slice(0, nt * np) }, 1.8, 1, 0, 2, "viridis");
  assert.ok(icb.geometry.getAttribute("sliceSample"));
  assert.ok(radial.geometry.getAttribute("sliceSample"));
  assert.ok(earth.geometry.getAttribute("sliceSample"));
});

test("versioned Figshare DOIs and URLs route to /versions/V and HTTP 403/429/5xx file downloads fall back to proxy", async () => {
  const { ctx } = repositoryViewLoader("figshare");
  assert.equal(ctx.normaliseExternalDatasetReference("https://doi.org/10.6084/m9.figshare.34718712.v2"), "figshare:34718712.v2");
  assert.equal(ctx.normaliseExternalDatasetReference("https://figshare.com/articles/dataset/Core_Run/34718712/3"), "figshare:34718712.v3");
  assert.equal(ctx.normaliseExternalDatasetReference("https://api.figshare.com/v2/articles/34718712/versions/4"), "figshare:34718712.v4");
  assert.equal(ctx.normaliseExternalDatasetReference("https://api.figshare.com/v3/items/34718712/versions/5"), "figshare:34718712.v5");
  assert.equal(ctx.normaliseExternalDatasetReference("https://figshare.com/items/34718712/6"), "figshare:34718712.v6");
  assert.equal(ctx.normaliseExternalDatasetReference("https://figshare.com/articles/dataset/Core_Run/34718712"), "figshare:34718712");

  const apiCalls = [];
  ctx.fetchWithTimeout = async (url) => {
    apiCalls.push(url);
    return Response.json({ files: [{ id: 9001, name: "metadata.json", download_url: "https://files.example/9001" }] });
  };
  const index = await ctx.buildFigshareIndex("34718712.v2");
  assert.equal(apiCalls[0], "https://api.figshare.com/v3/items/34718712/versions/2");
  assert.equal(index.get("metadata.json").id, 9001);

  for (const status of [403, 429, 503]) {
    const seen = [];
    ctx.fetchWithTimeout = async (url) => {
      seen.push(url);
      if (url === "https://files.example/9001") return new Response("blocked", { status });
      return new Response("ok", { status: 200 });
    };
    const res = await ctx.fetchFigshareFile({ url: "https://files.example/9001", id: 9001 }, {});
    assert.equal(res.status, 200);
    assert.equal(seen.length, 2);
    assert.equal(seen[1], "https://deep-figshare-proxy.ludhovik-research.workers.dev/figshare/files/9001");
  }
  // 404 is returned directly without wasting a proxy request.
  const seen404 = [];
  ctx.fetchWithTimeout = async (url) => { seen404.push(url); return new Response("missing", { status: 404 }); };
  const res404 = await ctx.fetchFigshareFile({ url: "https://files.example/9001", id: 9001 }, {});
  assert.equal(res404.status, 404);
  assert.equal(seen404.length, 1);
});

test("setColourbarForSlot, field-line labels, and Mollweide titles resolve physical units across phi-averages and surfaces", async () => {
  const ctx = viewer();
  const cmbBar = attachColourbar(ctx, "cmb");
  const merBar = attachColourbar(ctx, "meridian");
  vm.runInContext(definition("fieldLineQuantityLabel"), ctx);
  ctx.metadata.field_units = { Br: "mT", T: "K" };
  ctx.metadata.surface_fields = { Br_CMB_lmax13: { file: "br.f32", surface: "cmb", unit: "µT" } };

  ctx.setColourbarForSlot("cmb", "Br", -1, 1);
  assert.equal(cmbBar.title.textContent, "CMB: Br [mT]");
  ctx.setColourbarForSlot("cmb", "Br_CMB_lmax13", -1, 1);
  assert.equal(cmbBar.title.textContent, "CMB: Br_CMB_lmax13 [µT]");
  ctx.setColourbarForSlot("meridian", "⟨T⟩φ", 0, 1, "T_phiavg");
  assert.equal(merBar.title.textContent, "Meridian 1 right (+s): ⟨T⟩φ [K]");
  ctx.setColourbarForSlot("meridian", "⟨Br⟩φ", -1, 1);
  assert.equal(merBar.title.textContent, "Meridian 1 right (+s): ⟨Br⟩φ [mT]");
  ctx.setColourbarForSlot("cmb", "C", 0, 1);
  assert.equal(cmbBar.title.textContent, "CMB: C");

  ctx.params.lineValueTransform = "linear";
  assert.equal(ctx.fieldLineQuantityLabel(), "Field lines: |B| [mT]");
  ctx.params.lineValueTransform = "log10";
  assert.equal(ctx.fieldLineQuantityLabel(), "Field lines: log10(|B| [mT])");

  const { ctx: mctx, maps } = mapViewer();
  mctx.metadata.field_units = { T: "K" };
  mctx.params.mollweideField = "T";
  await mctx.rebuildMollweide();
  assert.match(maps[0].title, /^T \[K\] · r\/ro =/);
});

test("drawExportAxesOverlay renders crisp high-res axes with X/Y/Z labels and light/dark contrast, and realtime animate composites overlays", () => {
  const ctx = viewer();
  const calls = [];
  const resizeLog = [];
  let axesWidth = 120;
  let axesHeight = 120;
  let axesPR = 1;
  const axesCam = new RealTHREE.PerspectiveCamera(50, 1, 0.01, 10);
  axesCam.position.set(0, -2.4, 1.0);
  axesCam.up.set(0, 0, 1);
  axesCam.lookAt(0, 0, 0);
  Object.assign(ctx, {
    THREE: RealTHREE,
    window: { innerWidth: 1200, innerHeight: 800, setTimeout, clearTimeout },
    axesCamera: axesCam,
    axesRenderer: {
      domElement: { get width() { return axesWidth * axesPR; }, get height() { return axesHeight * axesPR; } },
      getSize(v) { return v.set(axesWidth, axesHeight); },
      getPixelRatio() { return axesPR; },
      setPixelRatio(pr) { axesPR = pr; },
      setSize(w, h) { axesWidth = w; axesHeight = h; resizeLog.push([w, h]); },
    },
    updateAxesOverlay() { calls.push("updateAxesOverlay"); },
    drawRoundedRectPath() { calls.push("roundedRect"); },
  });
  for (const name of ["resolveExportBackground", "exportIncludesOverlays", "drawExportAxesOverlay"]) {
    vm.runInContext(definition(name), ctx);
  }

  ctx.params.showAxes = true;
  ctx.params.backgroundColor = "#ffffff";
  const drawnText = [];
  const fillStyles = [];
  const fakeCtx = {
    save() {},
    restore() {},
    set fillStyle(v) { fillStyles.push(v); },
    set strokeStyle(_) {},
    set lineWidth(_) {},
    set font(_) {},
    set textAlign(_) {},
    set textBaseline(_) {},
    fill() {},
    stroke() {},
    drawImage() { calls.push(`drawImage:${axesWidth}`); },
    fillText(label, lx, ly) { drawnText.push({ label, lx, ly }); },
  };
  ctx.drawExportAxesOverlay(fakeCtx, 2400, 1600, "#ffffff", { highResAxes: true });
  assert.deepEqual(resizeLog, [[240, 240], [120, 120]], "high-res export temporarily upscales axesRenderer and restores it");
  assert.equal(axesWidth, 120);
  assert.ok(fillStyles.includes("rgba(255,255,255,0.78)"), "light background uses light pill contrast");
  assert.deepEqual(drawnText.map(t => t.label), ["X", "Y", "Z"]);

  ctx.params.showAxes = false;
  ctx.params.legendVisible = true;
  ctx.params.legendCollapsed = false;
  assert.equal(ctx.exportIncludesOverlays(), true);
  ctx.params.legendCollapsed = true;
  assert.equal(ctx.exportIncludesOverlays(), false);
});

test("export-encoders produce valid ZIP, PDF, WebM, and data-URL blobs and guard edge cases", async () => {
  const rawBlob = dataUrlToBlob("data:text/plain;base64,SGVsbG8=");
  assert.equal(rawBlob.type, "text/plain");
  assert.equal(await rawBlob.text(), "Hello");

  const zipBlob = makeStoredZip([{ name: "frame_00001.txt", bytes: new TextEncoder().encode("abc") }]);
  assert.equal(zipBlob.type, "application/zip");
  const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
  const zipView = new DataView(zipBytes.buffer);
  assert.equal(zipView.getUint32(0, true), 0x04034b50); // Local file header signature
  assert.equal(zipView.getUint32(zipBytes.length - 22, true), 0x06054b50); // End of central directory

  const pdfBlob = makeSimplePdfFromJpegDataUrl("data:image/jpeg;base64,/9j/2w==", 0, NaN);
  assert.equal(pdfBlob.type, "application/pdf");
  const pdfText = await pdfBlob.text();
  assert.ok(pdfText.startsWith("%PDF-1.4\n"));
  assert.match(pdfText, /\/Width 1 \/Height 1/);
  assert.ok(pdfText.endsWith("%%EOF"));
  assert.throws(() => makeSimplePdfFromJpegDataUrl("", 100, 100), /empty/);

  const webmBlob = makeWebMVideoBlob([
    { timestamp: 0, duration: 33333, type: "key", data: Uint8Array.of(1, 2, 3, 4) },
    { timestamp: 33333, duration: 33333, type: "delta", data: Uint8Array.of(5, 6, 7) },
  ], 640, 480, 30);
  assert.equal(webmBlob.type, "video/webm");
  const webmBytes = new Uint8Array(await webmBlob.arrayBuffer());
  assert.deepEqual([...webmBytes.slice(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]); // EBML header magic
  assert.ok(new TextDecoder().decode(webmBytes).includes("V_VP8"));
});

test("on-demand animate never queues duplicate requestAnimationFrame callbacks and sleeps once camera settles", () => {
  const ctx = viewer();
  let nextId = 1;
  const queued = [];
  let maxQueued = 0;
  let renders = 0;
  let remainingMoves = 12;
  Object.assign(ctx, {
    videoState: { active: false, offline: false },
    controlsInteracting: false,
    renderLoopRafId: null,
    renderLoopRunning: false,
    renderDirty: false,
    wasCameraMoving: false,
    prevAnimCamPos: new RealTHREE.Vector3(),
    prevAnimCamUp: new RealTHREE.Vector3(),
    prevAnimTarget: new RealTHREE.Vector3(),
    camera: { position: new RealTHREE.Vector3(0, -3, 1), up: new RealTHREE.Vector3(0, 0, 1) },
    controls: {
      target: new RealTHREE.Vector3(0, 0, 0),
      update() {
        if (remainingMoves > 0) {
          remainingMoves--;
          ctx.camera.position.x += 0.05;
          // TrackballControls emits "change" synchronously inside update(), which calls requestRender().
          ctx.requestRender();
        }
      },
    },
    renderScene() { renders++; },
    updateAxesOverlay() {},
    syncCameraParamsToGuiIfIdle() {},
    requestAnimationFrame(fn) {
      queued.push(fn);
      maxQueued = Math.max(maxQueued, queued.length);
      return nextId++;
    },
  });
  for (const name of ["scheduleRenderFrame", "requestRender", "animate"]) {
    vm.runInContext(definition(name), ctx);
  }
  ctx.requestRender();
  assert.equal(queued.length, 1);
  let ticks = 0;
  while (queued.length > 0 && ticks < 50) {
    const batch = queued.splice(0, queued.length);
    for (const fn of batch) fn(ticks * 16);
    ticks++;
  }
  assert.equal(maxQueued, 1, "At most one animation frame may ever be queued at a time");
  assert.equal(renders, 12, "Each moving frame renders exactly once");
  assert.equal(queued.length, 0, "Render loop must stop once camera motion settles");
});

test("simulationTime defaults to top-center, data probe stays transient, and secondary URL queries parse", () => {
  const ctx = viewer();
  assert.equal(ctx.params.simulationTimePosition, "top-center");
  assert.equal(ctx.params.showDataProbe, false);
  ctx.params.showDataProbe = true;
  const saved = ctx.collectViewState();
  assert.equal(saved.params.showDataProbe, undefined, "showDataProbe is a live inspection toggle, not persisted view state");

  vm.runInContext(definition("getSecondaryDatasetPathFromQuery"), ctx);
  ctx.window.location = { search: "?dataset=figshare:34718586&secondary=figshare:34718742" };
  assert.equal(ctx.getSecondaryDatasetPathFromQuery(), "figshare:34718742");
  ctx.window.location = { search: "?dataset=figshare:34718586&d2=10.5518/34718712" };
  assert.equal(ctx.getSecondaryDatasetPathFromQuery(), "10.5518/34718712");
  ctx.window.location = { search: "?dataset=figshare:34718586" };
  assert.equal(ctx.getSecondaryDatasetPathFromQuery(), null);
});

test("tagMeshProbeInfo samples cmb_surface, earth_surface, and CMB volume fields cleanly without NaN", () => {
  const ctx = viewer();
  vm.runInContext(constant("displayNames") + "\nglobalThis.displayNames = displayNames;", ctx);
  ctx.metadata = { nr: 3, ntheta: 3, nphi: 4, r_inner: 0.35, r_outer: 1.0, has_inner_core: true };
  ctx.coords = { r: null, theta: null, phi: null };
  vm.runInContext(definition("tagMeshProbeInfo"), ctx);

  const cmbSurface = new Float32Array(3 * 4).fill(2.75);
  const cmbMeshObj = { userData: {} };
  ctx.tagMeshProbeInfo(cmbMeshObj, {
    slot: "cmb",
    fieldLabel: "cmb_Br_trunc",
    sourceFieldName: "cmb_Br_trunc",
    fieldObject: {
      kind: "cmb_surface",
      name: "cmb_Br_trunc",
      data: cmbSurface,
      nphi: 4,
      viewerSource: { source: "primary", rawName: "cmb_Br_trunc", meta: ctx.metadata, coords: ctx.coords },
    },
    fixedRadius: 1.0,
  });
  assert.equal(cmbMeshObj.userData.probeInfo.surfaceData, cmbSurface);
  assert.equal(cmbMeshObj.userData.probeInfo.field, null);
  const cmbSample = sampleFieldAtPoint({ x: 1.0, y: 0, z: 0 }, cmbMeshObj.userData.probeInfo);
  assert.ok(Math.abs(cmbSample.value - 2.75) < 1e-6);

  const earthSurface = new Float32Array(3 * 4).fill(-0.45);
  const earthMeshObj = { userData: {} };
  ctx.tagMeshProbeInfo(earthMeshObj, {
    slot: "earth",
    fieldLabel: "earth_Br",
    sourceFieldName: "earth_Br",
    fieldObject: {
      kind: "earth_surface",
      name: "earth_Br",
      data: earthSurface,
      nphi: 4,
      viewerSource: { source: "primary", rawName: "earth_Br", meta: ctx.metadata, coords: ctx.coords },
    },
    fixedRadius: 1.83,
  });
  const earthSample = sampleFieldAtPoint({ x: 1.83, y: 0, z: 0 }, earthMeshObj.userData.probeInfo);
  assert.ok(Math.abs(earthSample.value - (-0.45)) < 1e-6);
  assert.ok(Math.abs(earthSample.rNorm - 1.83) < 1e-6);

  const vol = new Float32Array(3 * 3 * 4);
  vol.fill(9.5, 2 * 3 * 4, 3 * 3 * 4);
  const cmbVolMesh = { userData: {} };
  ctx.tagMeshProbeInfo(cmbVolMesh, {
    slot: "cmb",
    fieldLabel: "Br",
    sourceFieldName: "Br",
    fieldObject: {
      kind: "volume",
      name: "Br",
      data: vol,
      viewerSource: { source: "primary", rawName: "Br", meta: ctx.metadata, coords: ctx.coords },
    },
    fixedRadius: 1.0,
    fixedRadialIndex: 2,
  });
  const volSample = sampleFieldAtPoint({ x: 1.0, y: 0, z: 0 }, cmbVolMesh.userData.probeInfo);
  assert.ok(Math.abs(volSample.value - 9.5) < 1e-6);
});

test("phi-average calculator outputs are available, validated, and refreshed across all volume views", () => {
  const ctx = viewer();
  ctx.metadata.surface_fields = { Br_CMB_lmax13: { surface: "cmb", file: "Br_CMB_lmax13.f32" } };
  ctx.getCmbFieldNames = () => [...ctx.getVolumeFieldNames(), "Br_CMB_lmax13"];
  ctx.params.phiAvgCount = 3;
  ctx.params.phiAvg1Field = "T";
  ctx.params.phiAvg1Mode = "mean";
  ctx.params.phiAvg2Field = "Br";
  ctx.params.phiAvg2Mode = "fluctuation";
  ctx.params.phiAvg3Field = "ur";
  ctx.params.phiAvg3Mode = "fluctuation";

  assert.equal(ctx.getVolumeFieldOptions()["φ1: ⟨T⟩φ"], "PHI:1");
  assert.equal(ctx.getCmbFieldOptions()["φ2: Br − ⟨Br⟩φ"], "PHI:2");
  assert.equal(ctx.getCmbFieldOptions()["Br_CMB_lmax13"], "Br_CMB_lmax13");
  assert.equal(ctx.getMollweideFieldOptions()["φ3: ur − ⟨ur⟩φ"], "PHI:3");
  assert.equal(ctx.getMollweideFieldOptions()["Br_CMB_lmax13"], "Br_CMB_lmax13");
  assert.equal(ctx.getVolumeFieldNames().includes("PHI:1"), false, "stored volume list stays separate from PHI slots");

  const updated = {};
  let mapRadiusSynced = 0;
  for (const kind of ["volume", "cmb", "mollweide"]) {
    ctx.phiAwareFieldControllers.push({
      kind,
      controller: { options(opts) { updated[kind] = opts; return this; }, updateDisplay() {} },
      onRefresh: kind === "mollweide" ? () => { mapRadiusSynced++; } : undefined,
    });
  }

  Object.assign(ctx.params, {
    cmbField: "PHI:2",
    icbField: "PHI:1",
    radialField: "PHI:3",
    equatorField: "PHI:2",
    equator2Field: "PHI:3",
    isoField: "PHI:3",
    mollweideField: "PHI:3",
  });

  // Lowering phiAvgCount from 3 to 1 falls back PHI:2 and PHI:3 on every view to their source field
  ctx.params.phiAvgCount = 1;
  ctx.refreshPhiAverageSelections();
  assert.equal(ctx.params.icbField, "PHI:1");
  assert.equal(ctx.params.cmbField, "Br");
  assert.equal(ctx.params.equatorField, "Br");
  assert.equal(ctx.params.radialField, "ur");
  assert.equal(ctx.params.equator2Field, "ur");
  assert.equal(ctx.params.isoField, "ur");
  assert.equal(ctx.params.mollweideField, "ur");
  assert.equal(updated.cmb["φ1: ⟨T⟩φ"], "PHI:1");
  assert.equal(updated.cmb["φ2: Br − ⟨Br⟩φ"], undefined);
  assert.equal(updated.mollweide["φ1: ⟨T⟩φ"], "PHI:1");
  assert.equal(mapRadiusSynced, 1);

  // Full DTV2 round-trip preserves PHI:1..4 on non-meridian views and rejects invalid targets
  const encoded = viewer();
  encoded.applyViewStateParams({
    version: 2,
    cameraLengthUnit: "r_outer",
    params: {
      cmbField: "PHI:1",
      icbField: "PHI:2",
      radialField: "PHI:3",
      equatorField: "PHI:4",
      equator2Field: "PHI:2",
      isoField: "PHI:3",
      mollweideField: "PHI:4",
      phiAvgCount: 4,
      phiAvg1Field: "Br", phiAvg1Mode: "mean",
      phiAvg2Field: "T", phiAvg2Mode: "fluctuation",
      phiAvg3Field: "ur", phiAvg3Mode: "fluctuation",
      phiAvg4Field: "C", phiAvg4Mode: "mean",
    },
  });
  const decoded = viewer();
  decoded.applyViewStateParams(encoded.decodeViewState(encoded.encodeViewState(encoded.collectViewState())));
  assert.equal(decoded.params.cmbField, "PHI:1");
  assert.equal(decoded.params.icbField, "PHI:2");
  assert.equal(decoded.params.radialField, "PHI:3");
  assert.equal(decoded.params.equatorField, "PHI:4");
  assert.equal(decoded.params.equator2Field, "PHI:2");
  assert.equal(decoded.params.isoField, "PHI:3");
  assert.equal(decoded.params.mollweideField, "PHI:4");
  assert.equal(decoded.applySnapshotParam("earthField", "PHI:1"), false);
  assert.equal(decoded.applySnapshotParam("phiAvg1Field", "PHI:2"), false);
});

test("phi-average calculator renders across Equator, CMB, Isosurfaces, Mollweide, probe, units, and preload", async () => {
  const ctx = viewer();
  vm.runInContext(constant("displayNames") + "\nglobalThis.displayNames = displayNames;", ctx);
  for (const name of ["idx", "loadCmbDisplayField", "cmbValue", "getPreloadFieldRequests", "tagMeshProbeInfo"]) {
    vm.runInContext(definition(name), ctx);
  }
  ctx.metadata.field_units = { T: "K", Br: "mT" };
  ctx.runGeometryJob = async (type, payload) => executeGeometryJob(type, payload);
  const thermal = Float32Array.from({ length: 36 }, (_, i) => 6 + 2 * Math.cos((i % 4) * Math.PI / 2));
  const magnetic = Float32Array.from({ length: 36 }, (_, i) => 10 + 4 * Math.sin((i % 4) * Math.PI / 2));
  ctx.loadField = async (name) => (name === "Br" ? magnetic : thermal);
  const barCalls = [];
  ctx.setColourbarForSlot = (slot, title, vmin, vmax, source) => {
    barCalls.push({ slot, title, source, unit: ctx.resolveFieldUnit(title, source) });
  };

  ctx.params.phiAvgCount = 2;
  ctx.params.phiAvg1Field = "T";
  ctx.params.phiAvg1Mode = "fluctuation";
  ctx.params.phiAvg2Field = "Br";
  ctx.params.phiAvg2Mode = "mean";

  // 1. Equatorial slice renders fluctuation f - <f>_phi with label and physical units
  ctx.params.showEquator = true;
  ctx.params.equatorField = "PHI:1";
  await ctx.rebuildEquator();
  const eqField = ctx.equatorMesh.geometry.field;
  assert.equal(volumeDisplayValue(eqField, 0), 2);
  assert.equal(volumeDisplayValue(eqField, 2), -2);
  assert.equal(barCalls.at(-1).title, "φ1: T − ⟨T⟩φ");
  assert.equal(barCalls.at(-1).unit, "K");
  assert.equal(ctx.resolveFieldUnit("φ1: T − ⟨T⟩φ"), "K");

  // 2. CMB display loader + cmbValue + data probe sample PHI:2 directly on the virtual volume
  ctx.params.showCMB = true;
  ctx.params.cmbField = "PHI:2";
  const cmbObj = await ctx.loadCmbDisplayField("PHI:2", ctx.captureRenderContext());
  assert.equal(cmbObj.kind, "volume");
  assert.equal(ctx.cmbValue(cmbObj, 2, 1, 1), 10);
  const cmbMeshObj = { userData: {} };
  ctx.tagMeshProbeInfo(cmbMeshObj, {
    slot: "cmb",
    fieldLabel: ctx.getDisplayFieldLabel("PHI:2"),
    sourceFieldName: "PHI:2",
    fieldObject: cmbObj,
    fixedRadius: 1.0,
    fixedRadialIndex: 2,
  });
  const probed = sampleFieldAtPoint({ x: 1.0, y: 0, z: 0 }, cmbMeshObj.userData.probeInfo);
  assert.ok(Math.abs(probed.value - 10) < 1e-6);

  // 3. Isosurfaces accept PHI:1, label legend cleanly, and invalidate cache on mode change
  ctx.params.showIsosurfaces = true;
  ctx.params.showIsoPositive = true;
  ctx.params.isoPositiveValue = 1.0;
  ctx.params.isoField = "PHI:1";
  const isoKeyFluct = ctx.getIsosurfaceObjectCacheKey();
  await ctx.rebuildIsosurfaces();
  assert.equal(ctx.isoPositiveMesh.userData.isoLegend.field, "φ1: T − ⟨T⟩φ");
  assert.equal(volumeDisplayValue(ctx.isoPositiveMesh.geometry.field, 0), 2);
  ctx.params.phiAvg1Mode = "mean";
  const isoKeyMean = ctx.getIsosurfaceObjectCacheKey();
  assert.notEqual(isoKeyMean, isoKeyFluct);
  await ctx.rebuildIsosurfaces();
  assert.equal(ctx.isoPositiveMesh.userData.isoLegend.field, "φ1: ⟨T⟩φ");
  assert.equal(volumeDisplayValue(ctx.isoPositiveMesh.geometry.field, 0), 6);

  // 4. Mollweide map samples PHI:1 directly on the virtual volume with readable title and units
  const maps = [];
  ctx.getColourStops = () => [];
  ctx.interpolateStops = () => [0, 0, 0];
  ctx.mollweideOverlay = {
    prepare: options => ({ width: 32, height: 16, options }),
    show: canvas => maps.push(canvas.options),
    clear() {},
    render() {},
  };
  ctx.params.showMollweide = true;
  ctx.params.mollweideField = "PHI:1";
  ctx.params.mollweideRadius = 0.7;
  await ctx.rebuildMollweide();
  assert.match(maps.at(-1).title, /^φ1: ⟨T⟩φ \[K\] · r\/ro = 0\.7/);
  assert.ok(Array.from(maps.at(-1).values).every(v => Math.abs(v - 6) < 1e-6));
  ctx.params.phiAvg1Mode = "fluctuation";
  await ctx.rebuildMollweide();
  assert.match(maps.at(-1).title, /^φ1: T − ⟨T⟩φ \[K\] · r\/ro = 0\.7/);
  assert.ok(Math.abs(maps.at(-1).values[0] - 2) < 1e-6);
  assert.ok(Math.abs(maps.at(-1).values[2] - (-2)) < 1e-6);

  // 5. Sequence preload resolves PHI:1..4 on CMB, Equator, Isosurfaces, and Mollweide
  const reqs = ctx.getPreloadFieldRequests(ctx.metadata);
  const files = Array.from(reqs, r => r.filename).sort();
  assert.deepEqual(files, ["Br.f32", "T.f32"]);
});

test("failed phi-average definition in saved view never substitutes previous source onto dependent PHI:i layers", () => {
  const ctx = viewer();
  // Destination has ur, Br, C (NO T) and pre-existing phiAvg1 = mean(Br).
  ctx.metadata.fields = { ur: "ur.f32", Br: "Br.f32", C: "C.f32" };
  ctx.getCmbFieldNames = () => ["Br", "C", "ur"];
  ctx.params.phiAvgCount = 1;
  ctx.params.phiAvg1Field = "Br";
  ctx.params.phiAvg1Mode = "mean";
  ctx.params.cmbField = "Br";
  ctx.params.meridianField = "C";
  ctx.params.meridianLeftField = "C";

  // Restore a view requesting phiAvg1 = fluctuation(T) and CMB / Meridian = PHI:1.
  const skipped = ctx.applyViewStateParams({
    version: 2,
    scope: "view-only",
    params: {
      phiAvgCount: 1,
      phiAvg1Field: "T",
      phiAvg1Mode: "fluctuation",
      cmbField: "PHI:1",
      meridianField: "PHI:1",
    },
  });

  assert.ok(skipped.includes("T"), "unavailable phiAvg1 source T is reported skipped");
  assert.ok(skipped.includes("PHI:1"), "dependent PHI:1 selection is reported skipped");
  assert.equal(ctx.params.phiAvg1Field, "Br", "existing phiAvg1 source is preserved");
  assert.equal(ctx.params.phiAvg1Mode, "mean", "existing phiAvg1 mode is not mutated when source fails");
  assert.equal(ctx.params.cmbField, "Br", "CMB must not silently bind PHI:1 to mean(Br)");
  assert.equal(ctx.params.meridianField, "C", "Meridian must not silently bind PHI:1 to mean(Br)");
  assert.equal(ctx.params.meridianLeftField, "C", "Mirrored left meridian must not silently bind PHI:1");
});

test("spectrum analyzer rejects invalid radial bounds (incl. rMax=0), prevents delayed-read cache poisoning, and preserves fields across sequence frames", async () => {
  const { createSpectrumState, isLowesApplicable } = await import("../src/spectrum-overlay.js");
  const ctx = viewer();
  ctx.isLowesApplicable = isLowesApplicable;
  ctx.spectrumState = createSpectrumState();
  ctx.spectrumCache = new Map();
  ctx.spectrumRequestVersion = 0;
  const overlayUpdates = [];
  ctx.spectrumOverlay = {
    setVisible() {},
    update(payload) { overlayUpdates.push(payload); },
    clear() {},
  };
  for (const name of [
    "parseVectorEnergyField", "getSpectrumFieldOptions", "snapshotSpectrumRequest",
    "computeSingleFieldSpectrum", "rebuildSpectrum",
  ]) {
    vm.runInContext(definition(name), ctx);
  }
  ctx.runGeometryJob = async (type, payload) => executeGeometryJob(type, payload);

  // 4 radial shells on [0.35, 1.0]: r = [0.35, 0.5, 0.75, 0.9, 1.0] -> 5x4x4
  const r = [0.35, 0.5, 0.75, 0.9, 1.0];
  const theta = [0.4, 1.1, 2.041592653589793, 2.741592653589793];
  const phi = [0, Math.PI / 2, Math.PI, 1.5 * Math.PI];
  ctx.metadata = {
    nr: r.length, ntheta: theta.length, nphi: phi.length,
    r_inner: 0.35, r_outer: 1.0,
    fields: { Br: "Br.f32", T: "T.f32", C: "C.f32", ur: "ur.f32", ut: "ut.f32", up: "up.f32" },
    field_domains: { T: { r_min: 0.35, r_max: 1.0 }, ur: { r_min: 0.35, r_max: 1.0 }, ut: { r_min: 0.35, r_max: 1.0 }, up: { r_min: 0.35, r_max: 1.0 } },
  };
  ctx.coords = { r: Float32Array.from(r), theta: Float32Array.from(theta), phi: Float32Array.from(phi) };
  // Shell value equals r (constant on each shell -> spatialMeanSq === r^2!) so we can verify exact shell radius.
  const makeRadiusVolume = (scale = 1) => Float32Array.from(r.flatMap(rv => Array(16).fill(rv * scale)));
  const volT = makeRadiusVolume(1);
  const volC = makeRadiusVolume(2);
  const volBr = makeRadiusVolume(3);
  let releaseDelayedRead = null;
  let delayNextRead = false;
  ctx.loadField = async (name) => {
    if (delayNextRead) {
      delayNextRead = false;
      await new Promise(resolve => { releaseDelayedRead = resolve; });
    }
    if (name === "T") return volT;
    if (name === "C") return volC;
    return volBr;
  };

  // 1. Invalid radial range [0.10, 0.20] and [0, 0] on [0.35, 1.0] must fail, NOT fall back to [0.35, 1.0]
  ctx.spectrumState.show = true;
  ctx.spectrumState.scope = "volume";
  ctx.spectrumState.field = "T";
  ctx.spectrumState.rMinRo = 0.10;
  ctx.spectrumState.rMaxRo = 0.20;
  await assert.rejects(
    () => ctx.computeSingleFieldSpectrum("T", ctx.captureRenderContext()),
    /No radial shells/
  );
  ctx.spectrumState.rMinRo = 0;
  ctx.spectrumState.rMaxRo = 0;
  await assert.rejects(
    () => ctx.computeSingleFieldSpectrum("T", ctx.captureRenderContext()),
    /No radial shells/,
    "numeric rMaxRo=0 must not be coerced to 1"
  );
  await assert.rejects(
    () => ctx.computeSingleFieldSpectrum("VEC:KE", ctx.captureRenderContext()),
    /No radial shells/,
    "vector KE volume range must also reject empty intersection"
  );

  // 2. Delayed volume read during surface radius change 0.5 -> 0.9 must NOT poison the 0.5 cache entry
  ctx.spectrumCache.clear();
  ctx.spectrumState.scope = "surface";
  ctx.spectrumState.field = "T";
  ctx.spectrumState.radiusRo = 0.5;
  delayNextRead = true;
  const p05 = ctx.computeSingleFieldSpectrum("T", ctx.captureRenderContext());
  // Wait a microtask so loadField enters the deferred promise, then move slider to 0.9
  await Promise.resolve();
  ctx.spectrumState.radiusRo = 0.9;
  releaseDelayedRead();
  const first05 = await p05;
  assert.ok(Math.abs(first05.result.spatialMeanSq - 0.25) < 1e-5, `initial 0.5 request must sample r=0.5, got ${first05.result.spatialMeanSq}`);
  // Now request 0.9 and then return to 0.5 (cache hit)
  const at09 = await ctx.computeSingleFieldSpectrum("T", ctx.captureRenderContext());
  assert.ok(Math.abs(at09.result.spatialMeanSq - 0.81) < 1e-5);
  ctx.spectrumState.radiusRo = 0.5;
  const cached05 = await ctx.computeSingleFieldSpectrum("T", ctx.captureRenderContext());
  assert.ok(Math.abs(cached05.result.spatialMeanSq - 0.25) < 1e-5, "cached 0.5 entry must still be r=0.5, not poisoned by 0.9");

  // 3. Sequence frame preflight rejects frame missing visible spectrum fields, and rebuildSpectrum preserves selections
  ctx.spectrumState.show = true;
  ctx.spectrumState.field = "C";
  ctx.spectrumState.compareField = "T";
  ctx.spectrumState.scope = "surface";
  ctx.spectrumState.radiusRo = 0.5;
  const fullMeta = ctx.metadata;
  const brOnlyMeta = { ...fullMeta, fields: { Br: "Br.f32" } };
  ctx.metadata = brOnlyMeta;
  assert.throws(
    () => ctx.assertVisibleFrameFields(2),
    /Spectrum: C.*Spectrum compare: T/,
    "frame preflight checks visible spectrum primary and compare fields"
  );
  await ctx.rebuildSpectrum();
  assert.equal(ctx.spectrumState.field, "C", "rebuildSpectrum must not overwrite primary field");
  assert.equal(ctx.spectrumState.compareField, "T", "rebuildSpectrum must not clear compare field");
  assert.match(overlayUpdates.at(-1).errorMessage, /unavailable/i);

  // Returning to compatible frame renders C vs T automatically with original selections intact
  ctx.metadata = fullMeta;
  await ctx.rebuildSpectrum();
  assert.equal(overlayUpdates.at(-1).label1, "C");
  assert.equal(overlayUpdates.at(-1).label2, "T");
  assert.ok(Math.abs(overlayUpdates.at(-1).primary.spatialMeanSq - 1.0) < 1e-5);
  assert.ok(Math.abs(overlayUpdates.at(-1).secondary.spatialMeanSq - 0.25) < 1e-5);

  // 4. Vector disjoint component domains throw instead of substituting first component
  const disjointMeta = {
    ...fullMeta,
    field_domains: {
      ...fullMeta.field_domains,
      ur: { r_min: 0.35, r_max: 0.5 },
      ut: { r_min: 0.75, r_max: 1.0 },
      up: { r_min: 0.75, r_max: 1.0 },
    },
  };
  ctx.metadata = disjointMeta;
  ctx.spectrumCache.clear();
  ctx.spectrumState.scope = "volume";
  ctx.spectrumState.rMinRo = 0.0;
  ctx.spectrumState.rMaxRo = 1.0;
  await assert.rejects(
    () => ctx.computeSingleFieldSpectrum("VEC:KE", ctx.captureRenderContext()),
    /no overlapping radial domain/i,
    "disjoint vector component radial domains must fail cleanly"
  );

  // 5. Delayed vector KE read (u_phi = r sin theta) during radius change 0.5 -> 0.9 -> 0.5 never poisons cache
  ctx.metadata = fullMeta;
  ctx.spectrumCache.clear();
  const { gaussLegendreNodesWeights } = await import("../src/spherical-spectrum.js");
  const glTheta = Array.from(gaussLegendreNodesWeights(4).nodes, Math.acos);
  ctx.coords = { r: Float32Array.from(r), theta: Float32Array.from(glTheta), phi: Float32Array.from(phi) };
  const zeroVol = new Float32Array(r.length * 4 * 4);
  const upVol = new Float32Array(r.length * 4 * 4);
  for (let ir = 0; ir < r.length; ir++) {
    for (let it = 0; it < 4; it++) {
      const val = r[ir] * Math.sin(glTheta[it]);
      for (let ip = 0; ip < 4; ip++) upVol[(ir * 4 + it) * 4 + ip] = val;
    }
  }
  let releaseVecRead = null;
  let delayUpRead = false;
  ctx.loadField = async (name) => {
    if (name === "up" && delayUpRead) {
      delayUpRead = false;
      await new Promise(resolve => { releaseVecRead = resolve; });
    }
    if (name === "ur" || name === "ut") return zeroVol;
    if (name === "up") return upVol;
    if (name === "T") return volT;
    if (name === "C") return volC;
    return volBr;
  };
  ctx.spectrumState.scope = "surface";
  ctx.spectrumState.field = "VEC:KE";
  ctx.spectrumState.compareField = "";
  ctx.spectrumState.radiusRo = 0.5;
  delayUpRead = true;
  const vecP05 = ctx.computeSingleFieldSpectrum("VEC:KE", ctx.captureRenderContext());
  await Promise.resolve();
  ctx.spectrumState.radiusRo = 0.9;
  releaseVecRead();
  const vecFirst05 = await vecP05;
  assert.ok(Math.abs(vecFirst05.result.spatialMeanSq - (0.25 / 3)) < 1e-5, `expected 0.5^2/3, got ${vecFirst05.result.spatialMeanSq}`);
  const vecAt09 = await ctx.computeSingleFieldSpectrum("VEC:KE", ctx.captureRenderContext());
  assert.ok(Math.abs(vecAt09.result.spatialMeanSq - (0.81 / 3)) < 1e-5, `expected 0.9^2/3, got ${vecAt09.result.spatialMeanSq}`);
  ctx.spectrumState.radiusRo = 0.5;
  const vecCached05 = await ctx.computeSingleFieldSpectrum("VEC:KE", ctx.captureRenderContext());
  assert.ok(Math.abs(vecCached05.result.spatialMeanSq - (0.25 / 3)) < 1e-5, "cached vector 0.5 must stay 0.5^2/3, not 0.9^2/3");

  // 6. Velocity-only sequence frame preserves VEC:ME selection instead of substituting VEC:KE
  ctx.spectrumState.field = "VEC:ME";
  ctx.spectrumState.compareField = "";
  ctx.metadata = { ...fullMeta, fields: { ur: "ur.f32", ut: "ut.f32", up: "up.f32" } };
  await ctx.rebuildSpectrum();
  assert.equal(ctx.spectrumState.field, "VEC:ME", "VEC:ME must never be silently replaced by VEC:KE");
  assert.match(overlayUpdates.at(-1).errorMessage, /unavailable/i);

  // 7. Boundary-only velocity field with float32-rounded r_outer=1.3 selects ONLY the outer boundary shell (1 shell, never all 5)
  const r13 = Float32Array.from([0.45, 0.65, 0.85, 1.05, 1.3]);
  const bndMeta = {
    nr: r13.length, ntheta: 4, nphi: 4, r_inner: 0.45, r_outer: 1.3,
    fields: { ur: "ur.f32", ut: "ut.f32", up: "up.f32" },
    field_domains: {
      ur: { r_min: 1.3, r_max: 1.3 },
      ut: { r_min: 1.3, r_max: 1.3 },
      up: { r_min: 1.3, r_max: 1.3 },
    },
  };
  const bndUp = new Float32Array(r13.length * 4 * 4);
  for (let ir = 0; ir < r13.length; ir++) {
    for (let it = 0; it < 4; it++) {
      const val = ir === 4 ? Math.sin(glTheta[it]) : 100.0;
      for (let ip = 0; ip < 4; ip++) bndUp[(ir * 4 + it) * 4 + ip] = val;
    }
  }
  ctx.metadata = bndMeta;
  ctx.coords = { r: r13, theta: Float32Array.from(glTheta), phi: Float32Array.from(phi) };
  ctx.loadField = async (name) => (name === "up" ? bndUp : zeroVol);
  ctx.spectrumCache.clear();
  ctx.spectrumState.scope = "volume";
  ctx.spectrumState.field = "VEC:KE";
  ctx.spectrumState.rMinRo = 0.0;
  ctx.spectrumState.rMaxRo = 1.0;
  const bndEntry = await ctx.computeSingleFieldSpectrum("VEC:KE", ctx.captureRenderContext());
  assert.equal(bndEntry.result.shellCount, 1, "boundary-only float32 r_outer=1.3 must select only 1 shell, not all 5");
  assert.ok(Math.abs(bndEntry.result.spatialMeanSq - (1 / 3)) < 1e-5, `expected outer shell KE 1/3, got ${bndEntry.result.spatialMeanSq}`);

  // Truly out-of-range domain must fail cleanly instead of broadening to full grid
  ctx.metadata = {
    ...bndMeta,
    field_domains: { ur: { r_min: 1.5, r_max: 2.0 }, ut: { r_min: 1.5, r_max: 2.0 }, up: { r_min: 1.5, r_max: 2.0 } },
  };
  ctx.spectrumCache.clear();
  await assert.rejects(
    () => ctx.computeSingleFieldSpectrum("VEC:KE", ctx.captureRenderContext()),
    /no valid radial shells/i
  );

  // 8. Outer-boundary domain {r_min: 1, r_max: 1} with closely spaced interior neighbor 0.9999995232
  //    must select ONLY shell index 3 (r = 1), never average in shell 2.
  const rTight = Float32Array.from([0.35, 0.7, 0.9999995232, 1.0]);
  const tightMeta = {
    nr: rTight.length, ntheta: 4, nphi: 4, r_inner: 0.35, r_outer: 1.0,
    fields: { T: "T.f32", ur: "ur.f32", ut: "ut.f32", up: "up.f32" },
    field_domains: {
      T: { r_min: 1, r_max: 1 },
      ur: { r_min: 1, r_max: 1 },
      ut: { r_min: 1, r_max: 1 },
      up: { r_min: 1, r_max: 1 },
    },
  };
  const tightBoundaryOne = new Float32Array(rTight.length * 4 * 4);
  tightBoundaryOne.fill(1, 3 * 16, 4 * 16); // 1 on r=1 shell only, 0 on all interior shells
  const tightZero = new Float32Array(rTight.length * 4 * 4);
  ctx.metadata = tightMeta;
  ctx.coords = { r: rTight, theta: Float32Array.from(glTheta), phi: Float32Array.from(phi) };
  ctx.loadField = async (name) => (name === "T" || name === "ur" ? tightBoundaryOne : tightZero);
  ctx.spectrumCache.clear();
  ctx.spectrumState.scope = "volume";
  ctx.spectrumState.rMinRo = 0.0;
  ctx.spectrumState.rMaxRo = 1.0;

  const tightScalar = await ctx.computeSingleFieldSpectrum("T", ctx.captureRenderContext());
  assert.equal(tightScalar.result.shellCount, 1, "scalar boundary-only field must select only r=1, not neighbor 0.9999995232");
  assert.equal(tightScalar.result.radii[0], 1);
  assert.ok(Math.abs(tightScalar.result.spatialMeanSq - 1.0) < 1e-12,
    `expected exact boundary mean square 1.0, got ${tightScalar.result.spatialMeanSq}`);

  const tightVec = await ctx.computeSingleFieldSpectrum("VEC:KE", ctx.captureRenderContext());
  assert.equal(tightVec.result.shellCount, 1, "vector boundary-only field must select only r=1");
  assert.ok(Math.abs(tightVec.result.spatialMeanSq - 0.5) < 1e-12,
    `expected exact boundary raw KE 0.5, got ${tightVec.result.spatialMeanSq}`);
});

test("radial analyzer enforces radial domains, prevents delayed-read cache poisoning, preserves fields across sequence frames, and manages 3-D guide rays", async () => {
  const THREE = await import("three");
  const { computeRadialProfile, computeVectorRadialProfile } = await import("../src/radial-profile.js");
  const { createRadialState, PROFILE_COLORS } = await import("../src/radial-overlay.js");
  const { gaussLegendreNodesWeights } = await import("../src/spherical-spectrum.js");

  const r = Float32Array.from([0.35, 0.55, 0.75, 0.90, 1.00]);
  const { nodes } = gaussLegendreNodesWeights(8);
  const theta = Float32Array.from(nodes, mu => Math.acos(mu));
  const phi = Float32Array.from({ length: 12 }, (_, j) => (2 * Math.PI * j) / 12);
  const volSize = r.length * theta.length * phi.length;

  // T(r, theta, phi) = r * cos(theta); up = r * sin(theta)
  const tVol = new Float32Array(volSize);
  const upVol = new Float32Array(volSize);
  const zeroVol = new Float32Array(volSize);
  for (let ir = 0; ir < r.length; ir++) {
    for (let it = 0; it < theta.length; it++) {
      const ct = Math.cos(theta[it]);
      const st = Math.sin(theta[it]);
      for (let ip = 0; ip < phi.length; ip++) {
        const idx = (ir * theta.length + it) * phi.length + ip;
        tVol[idx] = r[ir] * ct;
        upVol[idx] = r[ir] * st;
      }
    }
  }

  const ctx = viewer();
  let latestOverlay = null;
  let visible = false;
  let renderRequested = 0;
  const datasetGroup = new THREE.Group();
  const baseMeta = {
    nr: r.length, ntheta: theta.length, nphi: phi.length, r_inner: 0.35, r_outer: 1.0, r_icb: 0.35,
    fields: { Br: "Br.f32", T: "T.f32", C: "C.f32", ur: "ur.f32", ut: "ut.f32", up: "up.f32" },
    field_domains: { T: { r_min: 0.35, r_max: 1.0 }, C: { r_min: 0.35, r_max: 1.0 } },
  };
  ctx.THREE = THREE;
  ctx.computeRadialProfile = computeRadialProfile;
  ctx.computeVectorRadialProfile = computeVectorRadialProfile;
  ctx.PROFILE_COLORS = PROFILE_COLORS;
  ctx.metadata = baseMeta;
  ctx.coords = { r, theta, phi };
  ctx.datasetGroup = datasetGroup;
  ctx.radialRaysGroup = null;
  ctx.radialState = createRadialState();
  ctx.radialCache = new Map();
  ctx.radialRequestVersion = 0;
  ctx.radialOverlay = {
    setVisible(v) { visible = v; },
    update(p) { latestOverlay = p; },
    clear() { latestOverlay = null; },
  };
  ctx.requestRender = () => { renderRequested++; };
  ctx.resolveFieldUnit = (label, name) => (name === "T" ? "K" : name === "ur" ? "m/s" : "");
  ctx.params.showCMB = false;
  ctx.params.showICB = false;
  ctx.params.showRadialSurface = false;
  ctx.params.showEquator = false;
  ctx.params.showEquator2 = false;
  ctx.params.showMeridian = false;
  ctx.params.showMeridian2 = false;
  ctx.params.showIsosurfaces = false;
  ctx.params.showMollweide = false;
  ctx.params.showEarthSurface = false;
  for (const name of [
    "parseVectorEnergyField", "getRadialFieldOptions", "snapshotRadialRequest",
    "computeSingleRadialProfile", "disposeRadialGuideRays", "updateRadialGuideRays",
    "rebuildRadialProfiles", "datasetLengthScale",
  ]) {
    vm.runInContext(definition(name), ctx);
  }
  ctx.loadField = async (name) => {
    if (name === "T" || name === "C") return tVol;
    if (name === "up") return upVol;
    return zeroVol;
  };

  // 1. Empty radial intervals (including rMax = 0) are rejected cleanly
  ctx.radialState.show = true;
  ctx.radialState.syncField = true;
  ctx.radialState.p1Field = "T";
  ctx.radialState.rMinRo = 0.10;
  ctx.radialState.rMaxRo = 0.20;
  let req = ctx.snapshotRadialRequest();
  await assert.rejects(
    () => ctx.computeSingleRadialProfile(req.slots[0], ctx.captureRenderContext(), req.rLoFrac, req.rHiFrac),
    /No radial shells/,
  );
  ctx.radialState.rMinRo = 0;
  ctx.radialState.rMaxRo = 0;
  req = ctx.snapshotRadialRequest();
  await assert.rejects(
    () => ctx.computeSingleRadialProfile(req.slots[0], ctx.captureRenderContext(), req.rLoFrac, req.rHiFrac),
    /No radial shells/,
  );

  // 2. Disjoint vector component domains are rejected cleanly
  ctx.metadata = {
    ...baseMeta,
    field_domains: { ur: { r_min: 0.35, r_max: 0.55 }, ut: { r_min: 0.75, r_max: 1.0 }, up: { r_min: 0.75, r_max: 1.0 } },
  };
  ctx.radialState.rMinRo = 0;
  ctx.radialState.rMaxRo = 1;
  ctx.radialState.p1Field = "VEC:KE";
  req = ctx.snapshotRadialRequest();
  await assert.rejects(
    () => ctx.computeSingleRadialProfile(req.slots[0], ctx.captureRenderContext(), req.rLoFrac, req.rHiFrac),
    /no overlapping radial domain/i,
  );
  ctx.metadata = baseMeta;

  // 3. Delayed read with mid-flight angle mutation does NOT poison radialCache
  let releaseFirst;
  const firstReadGate = new Promise(resolve => { releaseFirst = resolve; });
  let reads = 0;
  ctx.loadField = async () => {
    reads++;
    if (reads === 1) await firstReadGate;
    return tVol;
  };
  ctx.radialCache.clear();
  ctx.radialState.p1Field = "T";
  ctx.radialState.p1Mode = "point";
  ctx.radialState.p1Theta = 90;
  ctx.radialState.p1Phi = 0;
  const req90 = ctx.snapshotRadialRequest();
  const pending90 = ctx.computeSingleRadialProfile(req90.slots[0], ctx.captureRenderContext(), req90.rLoFrac, req90.rHiFrac);
  // Mutate live state before first read resolves
  ctx.radialState.p1Theta = 0;
  const req0 = ctx.snapshotRadialRequest();
  const res0 = await ctx.computeSingleRadialProfile(req0.slots[0], ctx.captureRenderContext(), req0.rLoFrac, req0.rHiFrac);
  releaseFirst();
  const res90 = await pending90;
  // Query (90, 0) again from cache
  ctx.radialState.p1Theta = 90;
  const req90Again = ctx.snapshotRadialRequest();
  const cached90 = await ctx.computeSingleRadialProfile(req90Again.slots[0], ctx.captureRenderContext(), req90Again.rLoFrac, req90Again.rHiFrac);
  assert.ok(Math.abs(res0.result.values[4] - 1.0) < 1e-6, "theta=0 at r=1 gives T = +1");
  assert.ok(Math.abs(res90.result.values[4]) < 1e-6, "theta=90 at r=1 gives T = 0");
  assert.ok(Math.abs(cached90.result.values[4]) < 1e-6, "cached theta=90 must not be poisoned by theta=0");

  // 4. Rebuild plots 3 profiles (syncField off: T, VEC:KE, T phi-mean) and adds 3-D guide rays without probeInfo
  ctx.loadField = async (name) => (name === "up" ? upVol : name === "T" || name === "C" ? tVol : zeroVol);
  ctx.radialCache.clear();
  ctx.radialState.show = true;
  ctx.radialState.showRays = true;
  ctx.radialState.syncField = false;
  ctx.radialState.p1Enabled = true; ctx.radialState.p1Field = "T"; ctx.radialState.p1Mode = "point"; ctx.radialState.p1Theta = 0; ctx.radialState.p1Phi = 0;
  ctx.radialState.p2Enabled = true; ctx.radialState.p2Field = "VEC:KE"; ctx.radialState.p2Mode = "spherical-mean";
  ctx.radialState.p3Enabled = true; ctx.radialState.p3Field = "T"; ctx.radialState.p3Mode = "phi-mean"; ctx.radialState.p3Theta = 45;
  await ctx.rebuildRadialProfiles();
  assert.equal(visible, true);
  assert.equal(latestOverlay?.entries?.length, 3);
  assert.equal(latestOverlay.entries[0].displayUnit, "K");
  assert.equal(latestOverlay.entries[1].displayUnit, "(m/s)²");
  assert.equal(datasetGroup.children.length, 1, "3-D guide rays group attached to datasetGroup");
  assert.equal(datasetGroup.children[0].userData.isRadialProfileRaysGroup, true);
  let hasProbeInfo = false;
  datasetGroup.children[0].traverse(o => { if (o.userData?.probeInfo) hasProbeInfo = true; });
  assert.equal(hasProbeInfo, false, "guide rays must not carry probeInfo");
  assert.ok(renderRequested > 0);

  // Turning showRays off disposes guide rays cleanly
  ctx.radialState.showRays = false;
  await ctx.rebuildRadialProfiles();
  assert.equal(datasetGroup.children.length, 0, "disabling showRays removes 3-D guide rays group");

  // 5. Sequence frame preflight rejects frames missing enabled radial fields, and rebuildRadialProfiles preserves selections
  ctx.radialState.syncField = false;
  ctx.radialState.p1Field = "C";
  ctx.radialState.p2Field = "T";
  ctx.radialState.p3Field = "VEC:KE";
  ctx.metadata = { ...baseMeta, fields: { Br: "Br.f32" } };
  assert.throws(
    () => ctx.assertVisibleFrameFields(2),
    /Radial profile 1: C.*Radial profile 2: T.*Radial profile 3: VEC:KE/,
  );
  await ctx.rebuildRadialProfiles();
  assert.equal(ctx.radialState.p1Field, "C", "rebuildRadialProfiles must not overwrite p1Field");
  assert.equal(ctx.radialState.p2Field, "T", "rebuildRadialProfiles must not overwrite p2Field");
  assert.equal(ctx.radialState.p3Field, "VEC:KE", "rebuildRadialProfiles must not overwrite p3Field");
  assert.match(latestOverlay?.errorMessage || "", /unavailable/i);
});

test("radial guide rays apply secondary dataset placement, attach drag handles without probeInfo, and project Shift+drag rays cleanly", async () => {
  const THREE = await import("three");
  const { createRadialState, PROFILE_COLORS } = await import("../src/radial-overlay.js");
  const { computeRadialProfile } = await import("../src/radial-profile.js");
  const coreMeta = { nr: 3, ntheta: 5, nphi: 8, r_inner: 0.5, r_outer: 1.53, fields: { Br: "Br.f32" } };
  const mantleMeta = { nr: 3, ntheta: 5, nphi: 8, r_inner: 1.2, r_outer: 2.2, fields: { T: "T.f32" } };
  const coreCoords = {
    r: [0.5, 1.0, 1.53],
    theta: [0, Math.PI / 4, Math.PI / 2, 3 * Math.PI / 4, Math.PI],
    phi: Array.from({ length: 8 }, (_, j) => (2 * Math.PI * j) / 8),
  };
  const mantleCoords = {
    r: [1.2, 1.7, 2.2],
    theta: coreCoords.theta,
    phi: coreCoords.phi,
  };
  const datasetGroup = new THREE.Group();
  const ctx = viewer();
  Object.assign(ctx, {
    THREE,
    metadata: coreMeta,
    coords: coreCoords,
    datasetGroup,
    radialState: createRadialState(),
    radialRaysGroup: null,
    PROFILE_COLORS,
    secondaryDataset: { metadata: mantleMeta, coords: mantleCoords, basePath: "/mantle" },
    requestRender: () => {},
  });
  // Core native 1.53 = 3480 km; mantle native 1.2 = 3480 km (so native 2.2 = 6380 km).
  // secondaryScale = (3480/1.2) / (3480/1.53) = 1.53 / 1.2 = 1.275.
  ctx.params.primaryNativeRadius = 1.53;
  ctx.params.primaryPhysicalRadius = 3480;
  ctx.params.secondaryNativeRadius = 1.2;
  ctx.params.secondaryPhysicalRadius = 3480;
  for (const name of ["datasetLengthScale", "disposeRadialGuideRays", "projectRayToSphericalAngles", "updateRadialGuideRays"]) {
    vm.runInContext(definition(name), ctx);
  }

  const ones = new Float32Array(3 * 5 * 8).fill(1);
  const mantlePoint = computeRadialProfile({ field: ones, metadata: mantleMeta, coords: mantleCoords, mode: "point", thetaDeg: 90, phiDeg: 0 });
  const mantleRing = computeRadialProfile({ field: ones, metadata: mantleMeta, coords: mantleCoords, mode: "phi-mean", thetaDeg: 90 });

  ctx.radialState.show = true;
  ctx.updateRadialGuideRays([
    { slotIndex: 0, color: "#2563eb", source: "secondary", meta: mantleMeta, primaryMeta: coreMeta, result: mantlePoint },
    { slotIndex: 1, color: "#dc2626", source: "secondary", meta: mantleMeta, primaryMeta: coreMeta, result: mantleRing },
  ], true);

  datasetGroup.updateMatrixWorld(true);
  const raysGroup = datasetGroup.children[0];
  assert.equal(raysGroup.userData.isRadialProfileRaysGroup, true);

  const kmPerDatasetUnit = 3480 / 1.53;
  const line = raysGroup.children[0].children.find(o => o.isLine);
  const posAttr = line.geometry.getAttribute("position");
  const p0 = new THREE.Vector3(posAttr.getX(0), posAttr.getY(0), posAttr.getZ(0)).applyMatrix4(line.matrixWorld);
  const p1 = new THREE.Vector3(posAttr.getX(1), posAttr.getY(1), posAttr.getZ(1)).applyMatrix4(line.matrixWorld);
  assert.ok(Math.abs(p0.length() * kmPerDatasetUnit - 3480) < 1e-3, `mantle ray inner endpoint = ${p0.length() * kmPerDatasetUnit} km, expected 3480`);
  assert.ok(Math.abs(p1.length() * kmPerDatasetUnit - 6380) < 1e-3, `mantle ray outer endpoint = ${p1.length() * kmPerDatasetUnit} km, expected 6380`);

  // phi-mean rings also land at 3480 km and 6380 km
  const rings = raysGroup.children[1].children.filter(o => o.isLineLoop);
  assert.equal(rings.length, 2);
  const ringKm = rings.map(ring => {
    const a = ring.geometry.getAttribute("position");
    return new THREE.Vector3(a.getX(0), a.getY(0), a.getZ(0)).applyMatrix4(ring.matrixWorld).length() * kmPerDatasetUnit;
  }).sort((a, b) => a - b);
  assert.ok(Math.abs(ringKm[0] - 3480) < 1e-3, `inner ring = ${ringKm[0]} km`);
  assert.ok(Math.abs(ringKm[1] - 6380) < 1e-3, `outer ring = ${ringKm[1]} km`);

  // Outer tip + hit sphere carry radialDragHandle without probeInfo
  const handles = [];
  let hasProbeInfo = false;
  raysGroup.traverse(o => {
    if (o.userData?.radialDragHandle) handles.push(o.userData.radialDragHandle);
    if (o.userData?.probeInfo) hasProbeInfo = true;
  });
  assert.equal(handles.length, 2, "outerTip and invisible hit sphere both carry radialDragHandle");
  assert.equal(handles[0].slotNumber, 1);
  assert.ok(Math.abs(handles[0].rNative * handles[0].placementScale * kmPerDatasetUnit - 6380) < 1e-3);
  assert.equal(hasProbeInfo, false);

  // projectRayToSphericalAngles: front hemisphere, far hemisphere, poles, and limb projection
  const front = ctx.projectRayToSphericalAngles({ x: 3, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, 1.0, 42, false);
  assert.deepEqual({ ...front }, { thetaDeg: 90, phiDeg: 0 });
  const far = ctx.projectRayToSphericalAngles({ x: 3, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, 1.0, 42, true);
  assert.deepEqual({ ...far }, { thetaDeg: 90, phiDeg: 180 });
  const north = ctx.projectRayToSphericalAngles({ x: 0, y: 0, z: 3 }, { x: 0, y: 0, z: -1 }, 1.0, 77, false);
  assert.deepEqual({ ...north }, { thetaDeg: 0, phiDeg: 77 });
  const limb = ctx.projectRayToSphericalAngles({ x: 3, y: 2, z: 0 }, { x: -1, y: 0, z: 0 }, 1.0, 0, false);
  assert.deepEqual({ ...limb }, { thetaDeg: 90, phiDeg: 90 });
});

test("comparison view codes transfer Mollweide, spectrum, and radial profiles cleanly, enforce preflight/failed-phi guards, and link radial profiles independently of fields", async () => {
  const { createSpectrumState } = await import("../src/spectrum-overlay.js");
  const { createRadialState } = await import("../src/radial-overlay.js");
  const { portableView, mergeNamedView, validateView } = await import("../src/view-workspace.js");
  const metaFull = {
    nr: 4, ntheta: 5, nphi: 8, r_inner: 0.35, r_outer: 1.0,
    fields: { Br: "Br.f32", Bt: "Bt.f32", Bp: "Bp.f32", ur: "ur.f32", ut: "ut.f32", up: "up.f32", T: "T.f32", C: "C.f32" },
    surface_fields: { Br_CMB_lmax13: { file: "Br_cmb.f32", surface: "CMB" } },
  };
  const coords = {
    r: [0.35, 0.55, 0.78, 1.0],
    theta: [0, Math.PI / 4, Math.PI / 2, 3 * Math.PI / 4, Math.PI],
    phi: Array.from({ length: 8 }, (_, j) => (2 * Math.PI * j) / 8),
  };

  function makePane(meta) {
    let specVisible = false, radVisible = false, specRebuilds = 0, radRebuilds = 0, mollRebuilds = 0, raysDisposed = 0, guiSynced = 0;
    const c = viewer();
    Object.assign(c.params, {
      showCMB: false, showICB: false, showRadialSurface: false, showEquator: false, showEquator2: false,
      showMeridian: false, showMeridian2: false, showIsosurfaces: false, showEarthSurface: false, showMollweide: false,
    });
    Object.assign(c, {
      metadata: meta,
      coords,
      spectrumState: createSpectrumState(),
      radialState: createRadialState(),
      createSpectrumState,
      createRadialState,
      spectrumOverlay: { setVisible(v) { specVisible = Boolean(v); } },
      radialOverlay: { setVisible(v) { radVisible = Boolean(v); } },
      syncRadialGuiControllers: () => { guiSynced++; },
      endRadialTipDrag: () => {},
      disposeRadialGuideRays: () => { raysDisposed++; },
      rebuildSpectrum: () => { specRebuilds++; specVisible = true; },
      rebuildRadialProfiles: () => { radRebuilds++; radVisible = true; },
      rebuildMollweide: async () => { mollRebuilds++; },
      rebuildCMB: async () => {}, rebuildICB: async () => {}, rebuildRadialSurface: async () => {},
      rebuildEquator: async () => {}, rebuildEquator2: async () => {},
      rebuildMeridian: async () => {}, rebuildMeridian2: async () => {},
      updateEarthSurface: async () => {}, rebuildGapFillers: async () => {}, rebuildIsosurfaces: async () => {},
      updateVisibility: () => {}, setStatusSummary: () => {},
      applyDefaultFields: () => {}, syncCameraParamsFromCamera: () => {},
      syncLinkedMeridianSide: () => {}, refreshPhiAverageSelections: () => {},
      getEarthFieldNames: () => ["Br_Earth_lmax13"], getAvailableFieldLineModes: () => ["both"],
      SURFACE_TEXTURES: { earth: {} }, PANEL_POSITIONS: new Set(["top-left", "bottom-left"]),
      TIME_BOX_POSITIONS: ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right", "custom"],
    });
    for (const name of [
      "parseVectorEnergyField", "getSpectrumFieldOptions", "getRadialFieldOptions",
      "getCmbFieldOptions", "getMollweideFieldOptions", "validFieldForState",
      "applySnapshotParam", "applySnapshotPanelLayout", "applySnapshotSpectrum", "applySnapshotRadial",
      "captureLinkedRadialState", "applyLinkedRadialState",
      "applyDefaultDatasetView", "collectViewState", "encodeViewState", "decodeViewState",
      "applyViewStateParams", "assertVisibleFrameFields", "rebuildAllMeshes",
    ]) {
      vm.runInContext(definition(name), c);
    }
    vm.runInContext(`const LINKED_RADIAL_KEYS = ["show","showRays","sphericalEstimator","rMinRo","rMaxRo","orientation","scale","normalize","autoX","xMin","xMax","autoY","yMin","yMax","p1Enabled","p1Mode","p1Theta","p1Phi","p2Enabled","p2Mode","p2Theta","p2Phi","p3Enabled","p3Mode","p3Theta","p3Phi"];`, c);
    return {
      ctx: c,
      state: () => ({ specVisible, radVisible, specRebuilds, radRebuilds, mollRebuilds, raysDisposed, guiSynced }),
    };
  }

  // Pane A configures Mollweide, Spectrum, and Radial Profile -> View code A -> B
  const paneA = makePane(metaFull);
  const paneB = makePane(metaFull);
  Object.assign(paneA.ctx.params, {
    showMollweide: true, mollweideField: "Br_CMB_lmax13", mollweideRadius: 0.72,
    mollweideLongitude: 45, mollweideScale: "manual", mollweideMin: -2.5, mollweideMax: 2.5,
    mollweideColormap: "viridis", mollweideGraticule: false, mollweidePosition: "custom",
    mollweideX: 0.25, mollweideY: 0.7, mollweideWidth: 0.44,
  });
  Object.assign(paneA.ctx.spectrumState, {
    show: true, field: "VEC:ME", compareField: "T", scope: "volume",
    rMinRo: 0.35, rMaxRo: 0.95, plotMode: "both", normalization: "fraction", scale: "semilog-y", maxDegree: 12,
  });
  Object.assign(paneA.ctx.radialState, {
    show: true, showRays: true, syncField: false, sphericalEstimator: "sampled",
    rMinRo: 0.4, rMaxRo: 0.9, orientation: "r-y", scale: "log-abs", normalize: "max-abs",
    autoX: false, xMin: 0.01, xMax: 1.0, autoY: false, yMin: 0.4, yMax: 0.9,
    p1Enabled: true, p1Field: "VEC:ME", p1Mode: "point", p1Theta: 37.5, p1Phi: 142.3,
    p2Enabled: true, p2Field: "T", p2Mode: "phi-mean", p2Theta: 120,
    p3Enabled: false, p3Field: "C",
  });

  const codeAtoB = paneA.ctx.encodeViewState(portableView(paneA.ctx.collectViewState(false), true));
  const decodedA = validateView(paneB.ctx.decodeViewState(codeAtoB));
  const mergedB = mergeNamedView(paneB.ctx.collectViewState(false), decodedA, true);
  // Preflight passes on compatible Pane B
  paneB.ctx.assertVisibleFrameFields(1, { spectrum: mergedB.spectrum, radial: mergedB.radial });
  const skipped = paneB.ctx.applyViewStateParams(mergedB);
  assert.deepEqual(Array.from(skipped), []);
  await paneB.ctx.rebuildAllMeshes();

  assert.equal(paneB.ctx.params.showMollweide, true);
  assert.equal(paneB.ctx.params.mollweideField, "Br_CMB_lmax13");
  assert.equal(paneB.ctx.params.mollweideLongitude, 45);
  assert.equal(paneB.ctx.params.mollweidePosition, "custom");
  assert.equal(paneB.ctx.spectrumState.show, true);
  assert.equal(paneB.ctx.spectrumState.field, "VEC:ME");
  assert.equal(paneB.ctx.spectrumState.compareField, "T");
  assert.equal(paneB.ctx.spectrumState.plotMode, "both");
  assert.equal(paneB.ctx.radialState.show, true);
  assert.equal(paneB.ctx.radialState.p1Field, "VEC:ME");
  assert.equal(paneB.ctx.radialState.p2Field, "T");
  assert.equal(paneB.ctx.radialState.p1Theta, 37.5);
  assert.equal(paneB.ctx.radialState.p1Phi, 142.3);
  assert.equal(paneB.ctx.radialState.autoX, false);
  assert.equal(paneB.ctx.radialState.xMin, 0.01);
  assert.equal(paneB.state().mollRebuilds, 1);
  assert.equal(paneB.state().specRebuilds, 1);
  assert.equal(paneB.state().radRebuilds, 1);

  // Reverse transfer (B turns all 3 OFF -> View code B -> A hides Mollweide, Spectrum, and Radial + disposes rays)
  paneB.ctx.params.showMollweide = false;
  paneB.ctx.spectrumState.show = false;
  paneB.ctx.radialState.show = false;
  const codeBtoA = paneB.ctx.encodeViewState(portableView(paneB.ctx.collectViewState(false), true));
  const mergedA = mergeNamedView(paneA.ctx.collectViewState(false), validateView(paneA.ctx.decodeViewState(codeBtoA)), true);
  paneA.ctx.applyViewStateParams(mergedA);
  await paneA.ctx.rebuildAllMeshes();
  assert.equal(paneA.ctx.params.showMollweide, false);
  assert.equal(paneA.ctx.spectrumState.show, false);
  assert.equal(paneA.ctx.radialState.show, false);
  assert.equal(paneA.state().mollRebuilds, 1, "rebuildAllMeshes always calls rebuildMollweide to clear when hidden");
  assert.equal(paneA.state().specVisible, false);
  assert.equal(paneA.state().radVisible, false);
  assert.equal(paneA.state().raysDisposed, 1);

  // Preflight rejects transfer when destination is missing visible spectrum or radial field
  const paneLimited = makePane({ nr: 4, ntheta: 5, nphi: 8, r_inner: 0.35, r_outer: 1.0, fields: { Br: "Br.f32" } });
  assert.throws(
    () => paneLimited.ctx.assertVisibleFrameFields(1, { spectrum: decodedA.spectrum, radial: decodedA.radial }),
    /Spectrum: VEC:ME.*Spectrum compare: T.*Radial profile 1: VEC:ME.*Radial profile 2: T/,
  );

  // Failed PHI:1 slot in view code never substitutes previous PHI:1 source onto spectrum or radial slots
  paneLimited.ctx.params.phiAvgCount = 1;
  paneLimited.ctx.params.phiAvg1Field = "Br";
  paneLimited.ctx.spectrumState.field = "Br";
  paneLimited.ctx.radialState.p1Field = "Br";
  const failedSkipped = paneLimited.ctx.applyViewStateParams({
    version: 2,
    params: { phiAvgCount: 1, phiAvg1Field: "T", phiAvg1Mode: "mean" },
    spectrum: { show: true, field: "PHI:1" },
    radial: { show: true, p1Enabled: true, p1Field: "PHI:1" },
  });
  assert.ok(failedSkipped.includes("PHI:1"));
  assert.equal(paneLimited.ctx.spectrumState.field, "Br", "spectrum must not adopt stale PHI:1");
  assert.equal(paneLimited.ctx.radialState.p1Field, "Br", "radial profile must not adopt stale PHI:1");

  // Linked radial profile sync moves (theta, phi), mode, range, and axes while preserving each pane's fields
  paneA.ctx.radialState.show = true;
  paneA.ctx.radialState.p1Field = "Br";
  paneA.ctx.radialState.p1Theta = 52.4;
  paneA.ctx.radialState.p1Phi = 211.7;
  paneA.ctx.radialState.autoY = false;
  paneA.ctx.radialState.yMin = -3;
  paneA.ctx.radialState.yMax = 3;
  paneB.ctx.radialState.p1Field = "T";
  const linkedPayload = paneA.ctx.captureLinkedRadialState();
  assert.equal(Object.hasOwn(linkedPayload, "p1Field"), false, "linked radial payload must not carry field names");
  paneB.ctx.applyLinkedRadialState(linkedPayload);
  assert.equal(paneB.ctx.radialState.show, true);
  assert.equal(paneB.ctx.radialState.p1Theta, 52.4);
  assert.equal(paneB.ctx.radialState.p1Phi, 211.7);
  assert.equal(paneB.ctx.radialState.autoY, false);
  assert.equal(paneB.ctx.radialState.yMin, -3);
  assert.equal(paneB.ctx.radialState.yMax, 3);
  assert.equal(paneB.ctx.radialState.p1Field, "T", "linked radial sync must preserve destination field");
  assert.equal(paneB.state().guiSynced, 1);
});

test("view codes save and restore exact cameraPose, Mollweide, Spectrum, and Radial panel layouts, and View state sits right after Views & comparison", async () => {
  const meta = {
    nr: 4, ntheta: 5, nphi: 8, r_inner: 0.35, r_outer: 1.0, scalar_naming_version: 2,
    fields: { Br: "Br.f32", Bt: "Bt.f32", Bp: "Bp.f32", T: "T.f32" },
    surface_fields: { Br_CMB_lmax13: { file: "Br_cmb.f32", surface: "CMB" } },
  };
  const { createSpectrumState } = await import("../src/spectrum-overlay.js");
  const { createRadialState } = await import("../src/radial-overlay.js");

  function makeViewerEnv() {
    const specState = createSpectrumState();
    const radState = createRadialState();
    let specLiveLayout = { panelLayoutVersion: 2, panelCustomPos: false, panelX: 0, panelY: 0, panelWidth: 0, panelPlotHeight: 0, panelCollapsed: false };
    let radLiveLayout = { panelLayoutVersion: 2, panelCustomPos: false, panelX: 0, panelY: 0, panelWidth: 0, panelPlotHeight: 0, panelCollapsed: false };
    const appliedSpecLayouts = [];
    const appliedRadLayouts = [];
    const restoredPoses = [];
    let paramCameraCalls = 0;
    let currentPose = { position: [0, -3.5, 1.2], target: [0, 0, 0], up: [0, 0, 1], fov: 45 };

    const c = viewer();
    Object.assign(c, {
      metadata: meta,
      secondaryDataset: null,
      camera: {},
      controls: {},
      validCameraPose,
      captureCameraPose: () => structuredClone(currentPose),
      restoreCameraPose: pose => {
        if (!validCameraPose(pose)) throw new Error("Invalid camera pose.");
        currentPose = structuredClone(pose);
        restoredPoses.push(structuredClone(pose));
      },
      applyCameraViewFromParams: () => { paramCameraCalls += 1; },
      spectrumState: specState,
      radialState: radState,
      createSpectrumState,
      createRadialState,
      spectrumOverlay: {
        getLayout: () => ({ ...specLiveLayout }),
        setLayout: next => {
          specLiveLayout = {
            panelLayoutVersion: next.panelLayoutVersion ?? (next.panelCustomPos ? 1 : 2),
            panelCustomPos: Boolean(next.panelCustomPos),
            panelX: next.panelX ?? 0,
            panelY: next.panelY ?? 0,
            panelWidth: next.panelWidth ?? 0,
            panelPlotHeight: next.panelPlotHeight ?? 0,
            panelCollapsed: Boolean(next.panelCollapsed),
          };
          appliedSpecLayouts.push({ ...specLiveLayout });
        },
        setVisible: () => {},
      },
      radialOverlay: {
        getLayout: () => ({ ...radLiveLayout }),
        setLayout: next => {
          radLiveLayout = {
            panelLayoutVersion: next.panelLayoutVersion ?? (next.panelCustomPos ? 1 : 2),
            panelCustomPos: Boolean(next.panelCustomPos),
            panelX: next.panelX ?? 0,
            panelY: next.panelY ?? 0,
            panelWidth: next.panelWidth ?? 0,
            panelPlotHeight: next.panelPlotHeight ?? 0,
            panelCollapsed: Boolean(next.panelCollapsed),
          };
          appliedRadLayouts.push({ ...radLiveLayout });
        },
        setVisible: () => {},
      },
      applyDefaultFields: () => {},
      syncCameraParamsFromCamera: () => {},
      syncLinkedMeridianSide: () => {},
      refreshPhiAverageSelections: () => {},
      getEarthFieldNames: () => [],
      getAvailableFieldLineModes: () => [],
      SURFACE_TEXTURES: { earth: {} },
      PANEL_POSITIONS: new Set(["top-left", "bottom-left"]),
      TIME_BOX_POSITIONS: ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right", "custom"],
      pauseSequence: () => {},
      cancelPendingViewerTasks: () => {},
      captureRenderContext: () => ({ id: 1 }),
      renderContextIsCurrent: () => true,
      updateDisplayScale: () => {},
      updateLighting: () => {},
      updateBackgroundColor: () => {},
      applyTitleLayout: () => {},
      applyLegendLayout: () => {},
      applyExportPanelLayout: () => {},
      buildGui: () => {},
      rebuildAllMeshes: async () => {},
      loadFieldLines: async () => {},
      updateEarthSurface: async () => {},
      updateFieldLineVisuals: () => {},
      updateOpacities: () => {},
      updateVisibility: () => {},
      setStatus: () => {},
      syncRadialGuiControllers: () => {},
      rebuildRadialProfiles: async () => {},
      endRadialTipDrag: () => {},
      disposeRadialGuideRays: () => {},
    });
    for (const name of [
      "parseVectorEnergyField", "getSpectrumFieldOptions", "getRadialFieldOptions",
      "getCmbFieldOptions", "getMollweideFieldOptions", "validFieldForState",
      "applySnapshotParam", "applySnapshotPanelLayout", "applySnapshotSpectrum", "applySnapshotRadial",
      "captureLinkedRadialState", "applyLinkedRadialState",
      "applyDefaultDatasetView", "collectViewState", "encodeViewState", "decodeViewState",
      "applyViewStateParams", "refreshViewPresentation", "applyViewState",
    ]) {
      vm.runInContext(definition(name), c);
    }
    vm.runInContext(`const LINKED_RADIAL_KEYS = ["show","showRays","sphericalEstimator","rMinRo","rMaxRo","orientation","scale","normalize","autoX","xMin","xMax","autoY","yMin","yMax","p1Enabled","p1Mode","p1Theta","p1Phi","p2Enabled","p2Mode","p2Theta","p2Phi","p3Enabled","p3Mode","p3Theta","p3Phi"];`, c);
    return {
      ctx: c,
      setPose: p => { currentPose = structuredClone(p); },
      setSpecLiveLayout: l => { specLiveLayout = { ...l }; },
      setRadLiveLayout: l => { radLiveLayout = { ...l }; },
      info: () => ({ currentPose, restoredPoses, paramCameraCalls, appliedSpecLayouts, appliedRadLayouts }),
    };
  }

  const src = makeViewerEnv();
  const dst = makeViewerEnv();
  const rolledPose = { position: [1.4, -2.6, 2.1], target: [0.1, -0.2, 0.05], up: [0.6, 0.8, 0], fov: 38 };
  src.setPose(rolledPose);
  Object.assign(src.ctx.params, {
    showMollweide: true, mollweideField: "Br_CMB_lmax13", mollweideLongitude: -60,
    mollweidePosition: "custom", mollweideX: 0.12, mollweideY: 0.84, mollweideWidth: 0.42,
  });
  Object.assign(src.ctx.spectrumState, { show: true, field: "VEC:ME", plotMode: "both" });
  src.setSpecLiveLayout({ panelLayoutVersion: 2, panelCustomPos: true, panelX: 0.18, panelY: 0.62, panelWidth: 640, panelPlotHeight: 410, panelCollapsed: true });
  Object.assign(src.ctx.radialState, { show: true, p1Enabled: true, p1Field: "T", p1Theta: 65, p1Phi: 120 });
  src.setRadLiveLayout({ panelLayoutVersion: 2, panelCustomPos: true, panelX: 0.77, panelY: 0.15, panelWidth: 590, panelPlotHeight: 360, panelCollapsed: false });

  const viewCode = src.ctx.encodeViewState(src.ctx.collectViewState());
  const decoded = validateView(dst.ctx.decodeViewState(viewCode));
  assert.deepEqual(structuredClone(decoded.cameraPose), rolledPose);
  await dst.ctx.applyViewState(decoded);

  // Exact rolled viewpoint restored via restoreCameraPose (not overwritten by applyCameraViewFromParams)
  assert.deepEqual(structuredClone(dst.info().currentPose), rolledPose);
  assert.equal(dst.info().restoredPoses.length, 1);
  assert.equal(dst.info().paramCameraCalls, 0);

  // Mollweide custom position and width restored
  assert.equal(dst.ctx.params.showMollweide, true);
  assert.equal(dst.ctx.params.mollweidePosition, "custom");
  assert.equal(dst.ctx.params.mollweideX, 0.12);
  assert.equal(dst.ctx.params.mollweideY, 0.84);
  assert.equal(dst.ctx.params.mollweideWidth, 0.42);

  // Spectrum and Radial live DOM layouts captured in view code and applied via setLayout
  assert.equal(dst.ctx.spectrumState.panelLayoutVersion, 2);
  assert.equal(dst.ctx.spectrumState.panelCustomPos, true);
  assert.equal(dst.ctx.spectrumState.panelX, 0.18);
  assert.equal(dst.ctx.spectrumState.panelY, 0.62);
  assert.equal(dst.ctx.spectrumState.panelWidth, 640);
  assert.equal(dst.ctx.spectrumState.panelPlotHeight, 410);
  assert.equal(dst.ctx.spectrumState.panelCollapsed, true);
  assert.deepEqual(dst.info().appliedSpecLayouts.at(-1), {
    panelLayoutVersion: 2, panelCustomPos: true, panelX: 0.18, panelY: 0.62, panelWidth: 640, panelPlotHeight: 410, panelCollapsed: true,
  });
  assert.equal(dst.ctx.radialState.panelLayoutVersion, 2);
  assert.equal(dst.ctx.radialState.panelCustomPos, true);
  assert.equal(dst.ctx.radialState.panelX, 0.77);
  assert.equal(dst.ctx.radialState.panelY, 0.15);
  assert.equal(dst.ctx.radialState.panelWidth, 590);
  assert.equal(dst.ctx.radialState.panelPlotHeight, 360);
  assert.equal(dst.ctx.radialState.panelCollapsed, false);
  assert.deepEqual(dst.info().appliedRadLayouts.at(-1), {
    panelLayoutVersion: 2, panelCustomPos: true, panelX: 0.77, panelY: 0.15, panelWidth: 590, panelPlotHeight: 360, panelCollapsed: false,
  });

  // Pre-f022ef0 view code (omits panelLayoutVersion) restores with panelLayoutVersion: 1 even after a v2 view
  const legacyCode = src.ctx.encodeViewState({
    version: 2,
    params: { showCMB: true },
    spectrum: { show: true, field: "T", panelCustomPos: true, panelX: 0.5, panelY: 0.755102, panelWidth: 540, panelPlotHeight: 320, panelCollapsed: false },
    radial: { show: true, p1Enabled: true, p1Field: "T", panelCustomPos: true, panelX: 0.5, panelY: 0.755102, panelWidth: 540, panelPlotHeight: 320, panelCollapsed: false },
  });
  await dst.ctx.applyViewState(validateView(dst.ctx.decodeViewState(legacyCode)));
  assert.equal(dst.ctx.spectrumState.panelLayoutVersion, 1);
  assert.equal(dst.ctx.radialState.panelLayoutVersion, 1);
  assert.equal(dst.info().appliedSpecLayouts.at(-1).panelLayoutVersion, 1);
  assert.equal(dst.info().appliedRadLayouts.at(-1).panelLayoutVersion, 1);

  // Restore back to v2 view before checking linked radial sync
  await dst.ctx.applyViewState(decoded);

  // Live linked radial sync must not overwrite destination panel position/size
  src.ctx.radialState.p1Theta = 95;
  dst.ctx.applyLinkedRadialState(src.ctx.captureLinkedRadialState());
  assert.equal(dst.ctx.radialState.p1Theta, 95);
  assert.equal(dst.ctx.radialState.panelX, 0.77);
  assert.equal(dst.ctx.radialState.panelWidth, 590);

  // Invalid cameraPose safely falls back to applyCameraViewFromParams without throwing
  await dst.ctx.applyViewState({ ...decoded, cameraPose: { ...rolledPose, fov: 0 } });
  assert.equal(dst.info().paramCameraCalls, 2);

  // Partial parameter patch leaves analyzer states and layouts intact
  dst.ctx.applyViewStateParams({ backgroundColor: "#112233" });
  assert.equal(dst.ctx.spectrumState.show, true);
  assert.equal(dst.ctx.radialState.panelX, 0.77);

  // Pre-layout full view code resets panelCustomPos back to default corner instead of leaking old drag position
  dst.ctx.applyViewStateParams({
    version: 2,
    params: { showCMB: true },
    spectrum: { show: true, field: "T" },
    radial: { show: true, p1Enabled: true, p1Field: "T" },
  });
  assert.equal(dst.ctx.spectrumState.panelCustomPos, false);
  assert.equal(dst.ctx.spectrumState.panelLayoutVersion, 2);
  assert.equal(dst.ctx.radialState.panelCustomPos, false);
  assert.equal(dst.ctx.radialState.panelLayoutVersion, 2);

  // Older full view code without spectrum/radial blocks cleanly resets them to default hidden state
  dst.ctx.applyViewStateParams({ version: 2, params: { showCMB: true } });
  assert.equal(dst.ctx.spectrumState.show, false);
  assert.equal(dst.ctx.radialState.show, false);

  // Controls GUI folder ordering: "View state" is placed immediately after "Views & comparison" and before "Dataset"
  const buildGuiSrc = definition("buildGui");
  const idxViews = buildGuiSrc.indexOf('gui.addFolder("Views & comparison")');
  const idxState = buildGuiSrc.indexOf('gui.addFolder("View state")');
  const idxDataset = buildGuiSrc.indexOf('gui.addFolder("Dataset")');
  assert.ok(idxViews > 0 && idxState > idxViews && idxDataset > idxState,
    `Expected View state right after Views & comparison and before Dataset (got views=${idxViews}, state=${idxState}, dataset=${idxDataset})`);
});

test("b05120e audit findings 1, 3 & 5: manual axis toggle keeps full precision, same-path primary/secondary caches isolate role/label/placement, and FOV slider preserves roll", async () => {
  const THREE = await import("three");
  const { createRadialState, PROFILE_COLORS } = await import("../src/radial-overlay.js");
  const { computeRadialProfile, computeVectorRadialProfile } = await import("../src/radial-profile.js");
  const { fieldRadialDomain } = await import("../src/volume-domain.js");

  // 1) Same bundle path in primary (outer=3480 km) and secondary (outer=6380 km) must not cross-contaminate radialCache or spectrumCache
  const sharedMeta = {
    nr: 3, ntheta: 5, nphi: 8, r_inner: 0.5, r_outer: 1.0,
    fields: { ur: "ur.f32", ut: "ut.f32", up: "up.f32", Br: "Br.f32" },
  };
  const sharedCoords = {
    r: [0.5, 0.75, 1.0],
    theta: [0, Math.PI / 4, Math.PI / 2, 3 * Math.PI / 4, Math.PI],
    phi: Array.from({ length: 8 }, (_, j) => (2 * Math.PI * j) / 8),
  };
  const ones = new Float32Array(3 * 5 * 8).fill(1);
  const datasetGroup = new THREE.Group();
  const ctx = viewer();
  Object.assign(ctx, {
    THREE,
    metadata: sharedMeta,
    coords: sharedCoords,
    dataBasePath: "/shared",
    secondaryDataset: { metadata: sharedMeta, coords: sharedCoords, basePath: "/shared" },
    datasetGroup,
    radialState: createRadialState(),
    radialCache: new Map(),
    spectrumCache: new Map(),
    radialRaysGroup: null,
    PROFILE_COLORS,
    computeRadialProfile,
    computeVectorRadialProfile,
    fieldRadialDomain,
    requestRender: () => {},
    withCapturedRenderContext: (_ctx, fn) => fn(),
    resolveFieldUnit: () => "",
    loadDisplayField: async () => ones,
    runGeometryJob: async () => ({ lmax: 2, degreePower: [1, 0, 0], orderPower: [1, 0, 0], shellCount: 1, radii: [1.0] }),
    sampleRadialSurface: () => ({ surface: ones.subarray(0, 40), radius: 1.0, clamped: false }),
    isLowesApplicable: () => false,
    roundedCacheNumber: v => Math.round(Number(v) * 1e6) / 1e6,
    phiCalculation: () => null,
    getActivePhiAverageOptions: () => ({}),
    getPhiAverageOptionEntries: () => [],
  });
  ctx.params.secondaryDatasetLabel = "Mantle";
  ctx.params.primaryNativeRadius = 1.0;
  ctx.params.primaryPhysicalRadius = 3480;
  ctx.params.secondaryNativeRadius = 1.0;
  ctx.params.secondaryPhysicalRadius = 6380;
  for (const name of [
    "datasetLengthScale", "parseVectorEnergyField", "computeSingleRadialProfile",
    "computeSingleFieldSpectrum", "disposeRadialGuideRays", "updateRadialGuideRays",
  ]) {
    vm.runInContext(definition(name), ctx);
  }
  const renderCtx = { params: ctx.params, metadata: sharedMeta, secondaryDataset: ctx.secondaryDataset };

  // Compute primary KE first, then secondary KE (same basePath!)
  const pKe = await ctx.computeSingleRadialProfile(
    { slotIndex: 0, slotNumber: 1, field: "VEC:KE", mode: "point", thetaDeg: 90, phiDeg: 0, estimator: "auto", color: "#2563eb" },
    renderCtx, 0, 1,
  );
  const sKe = await ctx.computeSingleRadialProfile(
    { slotIndex: 1, slotNumber: 2, field: "Mantle:VEC:KE", mode: "point", thetaDeg: 90, phiDeg: 0, estimator: "auto", color: "#dc2626" },
    renderCtx, 0, 1,
  );
  assert.equal(pKe.source, "primary");
  assert.equal(sKe.source, "secondary");
  assert.match(sKe.label, /^Mantle:/);
  assert.ok(!/^Mantle:/.test(pKe.label));

  // Verify guide rays place primary at 3480 km and secondary at 6380 km
  ctx.radialState.show = true;
  ctx.updateRadialGuideRays([pKe, sKe], true);
  datasetGroup.updateMatrixWorld(true);
  const kmPerUnit = 3480 / 1.0;
  const lines = [];
  datasetGroup.children[0].traverse(o => { if (o.isLine) lines.push(o); });
  assert.equal(lines.length, 2);
  const outerKm = lines.map(line => {
    const a = line.geometry.getAttribute("position");
    return new THREE.Vector3(a.getX(1), a.getY(1), a.getZ(1)).applyMatrix4(line.matrixWorld).length() * kmPerUnit;
  });
  assert.ok(Math.abs(outerKm[0] - 3480) < 1e-3, `primary ray outer=${outerKm[0]} km`);
  assert.ok(Math.abs(outerKm[1] - 6380) < 1e-3, `secondary ray outer=${outerKm[1]} km (must not reuse primary placement)`);

  // Renaming secondaryDatasetLabel refreshes label even on cache hit, and scalar radial + spectrum caches stay isolated too
  ctx.params.secondaryDatasetLabel = "OuterShell";
  const sKeRenamed = await ctx.computeSingleRadialProfile(
    { slotIndex: 1, slotNumber: 2, field: "OuterShell:VEC:KE", mode: "point", thetaDeg: 90, phiDeg: 0, estimator: "auto", color: "#dc2626" },
    renderCtx, 0, 1,
  );
  assert.equal(sKeRenamed.source, "secondary");
  assert.match(sKeRenamed.label, /^OuterShell:/);

  const pBr = await ctx.computeSingleRadialProfile(
    { slotIndex: 0, slotNumber: 1, field: "Br", mode: "point", thetaDeg: 90, phiDeg: 0, estimator: "auto", color: "#2563eb" },
    renderCtx, 0, 1,
  );
  const sBr = await ctx.computeSingleRadialProfile(
    { slotIndex: 1, slotNumber: 2, field: "OuterShell:Br", mode: "point", thetaDeg: 90, phiDeg: 0, estimator: "auto", color: "#dc2626" },
    renderCtx, 0, 1,
  );
  assert.equal(pBr.source, "primary");
  assert.equal(sBr.source, "secondary");
  assert.match(sBr.label, /^OuterShell:/);

  const specReq = { scope: "surface", radiusRo: 1.0, rLoFrac: 0, rHiFrac: 1, lmax: 0 };
  const pSpec = await ctx.computeSingleFieldSpectrum("VEC:KE", renderCtx, specReq);
  const sSpec = await ctx.computeSingleFieldSpectrum("OuterShell:VEC:KE", renderCtx, specReq);
  assert.match(sSpec.label, /^OuterShell:/);
  assert.ok(!/^OuterShell:/.test(pSpec.label));

  // 2) Finding 1 GUI seed: disabling Auto Y / Auto X stores full-precision auto bounds without toPrecision(4) collapse
  const guiControllers = new Map();
  const makeFakeGui = () => ({
    controllers: [],
    add(obj, prop) {
      let changeFn = null;
      const ctrl = {
        object: obj, property: prop, domElement: { title: "" },
        name(label) { guiControllers.set(label, ctrl); return ctrl; },
        onChange(fn) { changeFn = fn; return ctrl; },
        onFinishChange() { return ctrl; },
        options() { return ctrl; },
        updateDisplay() { return ctrl; },
        disable() { return ctrl; },
        triggerChange() { changeFn?.(); },
      };
      this.controllers.push(ctrl);
      return ctrl;
    },
    addFolder() { return makeFakeGui(); },
  });
  const guiCtx = viewer();
  Object.assign(guiCtx, {
    metadata: sharedMeta,
    radialState: createRadialState(),
    radialOverlay: {
      getLastAutoBounds: () => ({ xMin: 0.999987998, xMax: 1.000212035, yMin: 0.999987998, yMax: 1.000212035 }),
      setVisible: () => {},
    },
    PROFILE_COLORS,
    PROFILE_SLOT_NAMES: ["Blue", "Red", "Green"],
    chooseField: (preferred, available) => preferred.find(n => available.includes(n)) || available[0],
    debouncedViewerTask: (_name, fn) => fn,
    closeGuiFolder: () => {},
    enhanceChoice: () => {},
    rebuildRadialProfiles: () => {},
    disposeRadialGuideRays: () => {},
    endRadialTipDrag: () => {},
    phiAwareFieldControllers: [],
    radialShowController: null,
    radialSlotAngleControllers: null,
    syncRadialGuiControllers: null,
    getActivePhiAverageOptions: () => ({}),
    getPhiAverageOptionEntries: () => [],
  });
  for (const name of ["parseVectorEnergyField", "getRadialFieldOptions", "buildRadialControls"]) {
    vm.runInContext(definition(name), guiCtx);
  }
  guiCtx.buildRadialControls(makeFakeGui());
  guiCtx.radialState.autoY = false;
  guiControllers.get("Auto Y axis").triggerChange();
  assert.equal(guiCtx.radialState.yMin, 0.999987998);
  assert.equal(guiCtx.radialState.yMax, 1.000212035);
  assert.ok(guiCtx.radialState.yMax > guiCtx.radialState.yMin);
  guiCtx.radialState.autoX = false;
  guiControllers.get("Auto X axis").triggerChange();
  assert.equal(guiCtx.radialState.xMin, 0.999987998);
  assert.equal(guiCtx.radialState.xMax, 1.000212035);
  assert.ok(guiCtx.radialState.xMax > guiCtx.radialState.xMin);

  // 3) Finding 5 POV slider helper: applyCameraFovFromParams preserves rolled camera.up
  const fovCtx = vm.createContext({
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    params: { cameraFovDeg: 55 },
    camera: {
      fov: 45,
      position: new THREE.Vector3(0, -3, 0),
      up: new THREE.Vector3(1, 0, 0),
      projUpdated: 0,
      updateProjectionMatrix() { this.projUpdated++; },
    },
    updateCameraClipping: () => {},
    requestRender: () => {},
  });
  vm.runInContext(definition("applyCameraFovFromParams"), fovCtx);
  fovCtx.applyCameraFovFromParams();
  assert.equal(fovCtx.camera.fov, 55);
  assert.deepEqual(fovCtx.camera.up.toArray(), [1, 0, 0], "FOV slider must preserve rolled camera.up");
  assert.deepEqual(fovCtx.camera.position.toArray(), [0, -3, 0]);
  assert.equal(fovCtx.camera.projUpdated, 1);
});

test("5295d20 audit finding 2: manual radial axis controls use adaptive span/magnitude steps for ArrowUp on 1e-14 and [1, 1.0002]", async t => {
  const domWin = new HappyDomWindow();
  const prevWin = globalThis.window, prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame, prevCaf = globalThis.cancelAnimationFrame;
  Object.assign(globalThis, {
    window: domWin,
    document: domWin.document,
    requestAnimationFrame: domWin.requestAnimationFrame.bind(domWin),
    cancelAnimationFrame: domWin.cancelAnimationFrame.bind(domWin),
  });
  const gui = new RealGUI({ title: "Controls" });
  t.after(async () => {
    gui.destroy();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCaf;
    await domWin.happyDOM.close();
  });

  const { createRadialState } = await import("../src/radial-overlay.js");
  let autoBounds = { xMin: 0.35, xMax: 1.0, yMin: 0, yMax: 1e-14 };
  const guiCtx = viewer();
  Object.assign(guiCtx, {
    metadata: { fields: { T: "T.f32" } },
    radialState: createRadialState(),
    radialOverlay: {
      getLastAutoBounds: () => autoBounds,
      setVisible: () => {},
    },
    PROFILE_COLORS: ["#2563eb", "#dc2626", "#059669"],
    PROFILE_SLOT_NAMES: ["Blue", "Red", "Green"],
    chooseField: (preferred, available) => preferred.find(n => available.includes(n)) || available[0],
    debouncedViewerTask: (_name, fn) => fn,
    closeGuiFolder: () => {},
    enhanceChoice: () => {},
    rebuildRadialProfiles: () => {},
    disposeRadialGuideRays: () => {},
    endRadialTipDrag: () => {},
    phiAwareFieldControllers: [],
    radialShowController: null,
    radialSlotAngleControllers: null,
    syncRadialGuiControllers: null,
    syncRadialAxisSteps: null,
    getActivePhiAverageOptions: () => ({}),
    getPhiAverageOptionEntries: () => [],
  });
  for (const name of ["parseVectorEnergyField", "getRadialFieldOptions", "buildRadialControls"]) {
    vm.runInContext(definition(name), guiCtx);
  }
  guiCtx.buildRadialControls(gui);
  enhanceNumericControls(gui);

  const byName = label => gui.controllersRecursive().find(c => c._name === label);
  const autoYCtrl = byName("Auto Y axis");
  const yMinCtrl = byName("Y min");
  const yMaxCtrl = byName("Y max");
  assert.ok(autoYCtrl && yMinCtrl && yMaxCtrl);

  // 1) Disable Auto Y on [0, 1e-14], press ArrowUp on Y max -> adaptive step (~5e-16), NOT 0.1
  autoYCtrl.setValue(false);
  assert.equal(guiCtx.radialState.yMin, 0);
  assert.equal(guiCtx.radialState.yMax, 1e-14);
  yMaxCtrl.$input.focus();
  yMaxCtrl.$input.dispatchEvent(new domWin.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
  assert.ok(guiCtx.radialState.yMax > 1e-14 && guiCtx.radialState.yMax < 2e-14,
    `ArrowUp on 1e-14 must stay on 1e-14 scale (got ${guiCtx.radialState.yMax})`);
  assert.ok(Math.abs(guiCtx.radialState.yMax - 1.05e-14) < 1e-26, `expected 1.05e-14, got ${guiCtx.radialState.yMax}`);

  // 2) Typing 2e-14 directly still works without snapping to an old step
  yMaxCtrl.$input.value = "2e-14";
  yMaxCtrl.$input.dispatchEvent(new domWin.Event("input", { bubbles: true }));
  assert.equal(guiCtx.radialState.yMax, 2e-14);
  yMaxCtrl.$input.dispatchEvent(new domWin.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
  assert.ok(Math.abs(guiCtx.radialState.yMax - 2.1e-14) < 1e-26, `expected 2.1e-14 after ArrowUp on 2e-14, got ${guiCtx.radialState.yMax}`);

  // 3) Narrow offset [1, 1.0002] steps by 1e-5 so ArrowUp gives 1.00021 (not 1.1)
  autoBounds = { xMin: 0.35, xMax: 1.0, yMin: 1, yMax: 1.0002 };
  autoYCtrl.setValue(true);
  autoYCtrl.setValue(false);
  assert.equal(guiCtx.radialState.yMin, 1);
  assert.equal(guiCtx.radialState.yMax, 1.0002);
  yMaxCtrl.$input.focus();
  yMaxCtrl.$input.dispatchEvent(new domWin.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
  assert.ok(Math.abs(guiCtx.radialState.yMax - 1.00021) < 1e-12, `expected 1.00021, got ${guiCtx.radialState.yMax}`);
});

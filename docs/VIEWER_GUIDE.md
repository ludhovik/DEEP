# DEEPscope Interactive Viewer Guide

This manual documents every interactive control, command, rendering feature, overlay, and export option in the DEEPscope web viewer (`https://ludhovik.github.io/DEEP/` or local Vite dev/preview).

For installation, data loading (local, Figshare, Zenodo), converter setup, and the output bundle contract, see [README.md](../README.md). For phone/tablet controls, see [MOBILE_VIEW.md](../MOBILE_VIEW.md).

---

## Table of contents

- [1. Controls, numeric sliders & keyboard shortcuts](#1-controls-numeric-sliders--keyboard-shortcuts)
- [2. Rendering engine & scientific display accuracy](#2-rendering-engine--scientific-display-accuracy)
- [3. Surfaces, slices, sectors & planetary maps](#3-surfaces-slices-sectors--planetary-maps)
- [4. Custom appearance, legends & status notices](#4-custom-appearance-legends--status-notices)
- [5. Isosurfaces & magnetic field lines](#5-isosurfaces--magnetic-field-lines)
- [6. Two datasets: different grids or mantle + core](#6-two-datasets-different-grids-or-mantle--core)
- [7. Local view commands](#7-local-view-commands)
- [8. Named views, undo/redo & side-by-side comparison](#8-named-views-undoredo--side-by-side-comparison)
- [9. Portable view-state codes & `view.DTV2`](#9-portable-view-state-codes--viewdtv2)
- [10. Sequences & cache management](#10-sequences--cache-management)
- [11. Mollweide map overlay & simulation time box](#11-mollweide-map-overlay--simulation-time-box)
- [12. Image & video export](#12-image--video-export)

---

## 1. Controls, numeric sliders & keyboard shortcuts

The desktop viewer arranges its panels around the 3-D viewport:

- **DEEPscope title box** (top-left): dataset summary, progress, warning indicator (`⚠`), and mouse hints. Drag its header to move, drag its lower-right corner to resize, or click `−`/`+` to collapse.
- **Legends** (left-centre): active colourbars (with physical units when present in metadata), isosurface legend, and field-line polarity legend. Movable, resizable, and collapsible.
- **Point of view** (bottom-left, collapsed by default): exact camera distance, azimuth, elevation, target coordinates, FOV, touch-gesture selector, and **Reset / fit view**. When expanded, values update live as you orbit with the mouse (pausing while you type inside a field).
- **Controls** (top-right): **Undo / Redo** buttons, **Reset camera view**, **Views & comparison**, **Dataset**, **Visible layers** overview, per-layer folders (with advanced options tucked in collapsed **Advanced** subfolders), **φ-average calculator**, **Mollweide map**, **Sequence playback**, **Appearance and legends**, **Lighting**, **View state**, and **Export**.
- **Quick export** (bottom-right): one-click PNG, PDF, WebM video, and **Copy link** buttons. Layered above the Controls drawer so it remains reachable.
- **View commands** (bottom-centre): collapsible local command interpreter with autocomplete and searchable **All settings** catalogue.
- **3-D orientation axes** (top-right corner when enabled).
- **Interactive 3-D data probe**: hold **Shift** and hover over any visible spherical surface (`CMB`, `ICB`, `Radial`, magnetic `Earth`) or slice (`Equator 1/2`, `Meridian 1/2`) — or toggle **Controls → Other visualisation → Data probe (Shift+hover)** to keep it always active — to inspect exact spherical coordinates $(r/r_o, \theta, \text{lat}, \phi)$ and the interpolated scalar value (with units). Click (or **Shift+click**) to pin the reading to the title status box.

### Numeric controls

- Type a value and press **Enter** (or click away) to apply; focus stays out of the 3-D shortcuts while typing.
- Use the **−** / **+** buttons beside sliders for single steps, or hold **Shift** while clicking (or pressing Arrow keys) for 10× steps.
- With a slider focused, **Home** / **End** jump to minimum / maximum. Mouse-wheel scrolling over the Controls drawer scrolls the panel without accidentally changing unfocused numeric fields.

### Mouse, touch & keyboard controls

| Input | Action |
| --- | --- |
| Left drag | Rotate / trackball orbit |
| Mouse wheel | Zoom |
| Right drag | Pan |
| Double-click | Recentre camera on the sphere origin |
| `Shift` + hover (or **Data probe** toggle) | Inspect live $(r/r_o, \theta, \text{lat}, \phi)$ and interpolated field value under cursor |
| `Shift` + click (or click when Data probe on) | Pin the probed coordinate and value to the title status box |
| `←` / `→` / `↑` / `↓` | Rotate camera in 5° steps |
| `i` / `o` | Zoom in / out |
| `+`, `=`, Numpad `+` | Next sequence frame |
| `-`, `_`, Numpad `-` | Previous sequence frame |
| `Ctrl+Z` / `Cmd+Z` | Undo view change (when focus is outside inputs) |
| `Ctrl+Shift+Z` / `Cmd+Shift+Z` / `Ctrl+Y` | Redo view change |

On touch devices, see [MOBILE_VIEW.md](../MOBILE_VIEW.md) for pinch-zoom vs. two-finger pan and the mobile drawer bar.

---

## 2. Rendering engine & scientific display accuracy

DEEPscope renders directly from your converted spherical grids without resampling one dataset onto another:

- **On-demand rendering:** The WebGL loop renders frames only during active camera motion/damping, GUI changes, keyboard/overlay interactions, async loads, or video recording, dropping to ~0% GPU/CPU when idle.
- **WebGL context recovery:** If the browser reclaims the GPU context (`webglcontextlost`), the viewer reports the state and automatically rebuilds textures, overlays, meshes, and field lines when the context returns (`webglcontextrestored`).
- **Per-pixel scalar colour-map shaders:** Both planar slices (equatorial and meridional) and spherical surfaces (CMB, ICB, radial sphere, and magnetic Earth surface) interpolate scalar values across triangles and evaluate the colour-map LUT **per pixel** in the fragment shader, eliminating diagonal RGB interpolation bands on coarse meshes and cleanly discarding `NaN` regions. Custom surface underside shaders compose cleanly with the per-pixel LUT.
- **Gauss-Legendre polar cap closure:** Grids whose first/last colatitude nodes stop short of $\theta = 0$ and $\theta = \pi$ automatically receive north and south polar cap fans (using the azimuthal finite mean of the nearest latitude ring) on spherical surfaces, isosurfaces, and Mollweide maps.
- **Native radial sampling on equatorial slices:** Equatorial and offset horizontal slices (`Equatorial slice 1/2`) place concentric sample rings at the dataset's native radial nodes (e.g. Chebyshev nodes clustered near ICB/CMB) rather than uniform spacing, preserving boundary-layer resolution.
- **Smooth indexed isosurfaces:** Marching-tetrahedra isosurfaces weld shared vertices into an indexed `BufferGeometry` (`Uint16`/`Uint32`) with area-weighted smooth vertex normals and polar-cap closure.
- **Physical units on colourbars & maps:** When `metadata.json` provides `field_units`, `units`, or `surface_fields.<name>.unit`, colourbar titles (including meridian $\phi$-averages and magnetic field-line strength) and Mollweide overlay titles automatically display `[unit]` both on screen and in exports.

---

## 3. Surfaces, slices, sectors & planetary maps

### Field displays & colourbars

Every CMB, ICB, radial sphere, equatorial slice, meridional slice, and magnetic Earth surface provides:

- a searchable **Field** selector (including secondary dataset fields and φ-average outputs);
- **Scale mode**: `minmax` (default), `symmetric`, or `manual` (with explicit Min/Max bounds);
- a searchable **Colour map** selector with gradient swatches (including perceptually uniform Crameri palettes, `viridis`, `plasma`, `inferno`, `blue-white-red`, `red-white-blue`, `gray`, and `custom-two-colour`);
- **Opacity** (inside **Advanced** for spherical surfaces).

Colourbars update atomically with successfully rendered meshes; a pending or failed replacement keeps the previous mesh and legend intact.

### Meridional slices & φ-average calculator

- **Linked vs. independent halves:** Each meridional plane (`Meridian 1`, `Meridian 2`) defaults to showing the same field, scale, palette, and opacity on both halves. Enable **Independent sides** to control **Right (+s, longitude φ)** and **Left (−s, longitude φ + 180°)** separately, each with its own colourbar.
- **Polar-axis regularity:** Along the rotation axis ($\theta = 0, \pi$), regular scalar, radial, and axial fields (`ur`, `Br`, `uz`, `Bz`, `T`, `C`, `Comp`, `T_anomaly`, `C_anomaly`, `Tnom0`, `Cnom0`, `Compnom0`, `Uabs`, `Babs`, `EMFr`, `EMFz`, `EMFabs`, `Ir`, `Iz`, `Iabs`, `vort_r`, `vort_z`, `vort_abs`, `helicity`, `N2`, `P`, `Phase`, `grad_rT`, `grad_rC`, `grad_zT`, `grad_zC`, `advT`, `advC`, `eta`, `log10_eta`, `q_CMB`, `q_CMB_anomaly` and their `_phiavg`/`_nom0`/`_m0` variants) share a single polar value estimated by extrapolating the longitude means of the nearest two latitude rings linearly in $\cos\theta$ (or averaging explicit polar nodes). Tangential vector components (`ut`, `up`, `Bt`, `Bp`, etc.) retain their local spherical basis and can reverse sign across the axis.
- **φ-average calculator:** Open **Controls → φ-average calculator** and set **Number of outputs** (`0–4`). For each slot, select a **Source field** and **Calculate → φ average** ($\langle f \rangle_\phi$) or **Fluctuation** ($f - \langle f \rangle_\phi$). Outputs appear in every volume-capable **Field** selector — **CMB surface**, **ICB surface**, **Radial spherical surface**, **Equatorial slices 1 & 2**, **Meridional slices 1 & 2**, **Isosurfaces**, and **Mollweide map** (e.g. `φ1: ⟨T⟩φ`, `φ2: ur − ⟨ur⟩φ`) — and work with colourbars/units, the 3-D data probe, local View commands, sequence preloading, and `view.DTV2` view codes. Reductions run in the background geometry worker with compensated `float64` accumulation and periodic trapezoidal weights on nonuniform longitude grids, using existing `.f32` volumes without reconversion or extra 3-D volume copies.

### Surface cuts, eight-sector masks & undersides

Both **CMB surface** (or the dataset's outer-boundary label) and **Sun / planet / moon surface** provide:

- **Surface sectors (checked = shown)** (collapsed by default inside the surface folder): eight independent octant checkboxes (4 northern, 4 southern, each 90° wide) plus **Sector rotation (deg)**, independent of meridional/equatorial slices. All 8 checked draws a closed sphere; all 8 unchecked hides the mesh.
- **CMB meridian cut** (in **CMB surface**): enable **Cut along meridians** and pick **Meridian cut mode** (`Half sphere` or `Between two meridians`) and **Meridian cut side** (`Positive side` or `Negative side`) to follow the active meridian plane(s) without affecting the planet image or isosurfaces.
- **Underside appearance** (inside the surface's **Advanced** subfolder): choose **Original appearance**, **Hidden** (culls back faces), or **Custom colour** with **Underside colour** and **Light underside**. Editing **Underside colour** or **Light underside** automatically switches mode to **Custom colour**. Only inward-facing fragments are affected; the exterior field/image is preserved.
- **Slice gap fillers** (inside **Advanced**): optional colour/lit filler panels bridging the radial gap between the simulation outer boundary and an outer planetary image. Automatically disabled when a secondary dataset provides a real mantle.

### Bundled Sun, planet & moon reference maps

Open **Controls → Sun / planet / moon surface**, enable **Show**, choose **Display → Surface image**, and pick **Image body**:
- Sun, Mercury, Venus (radar surface), Earth (NASA Blue Marble), Moon, Mars, Jupiter, Saturn, Ganymede, Enceladus, Earth — Rodinia (1 Ga tectonic blocks), Early Earth — lava-world analogue (NASA artwork), Super-Earth — Proxima b (NASA artwork), or Asteroid — Bennu (NASA/OSIRIS-REx).
- Adjust **Texture longitude**, **Image radius / outer**, and **Opacity** (in **Advanced**). For Earth, north is $+z$ and **Texture longitude = 0** puts Greenwich on $+x$ and $90^\circ\text{E}$ on $+y$.
- Images are bundled with the app (same-origin, never fetched through Figshare/Zenodo/Cloudflare) and loaded on demand. Source attributions update live on screen; full credits and licences live in [public/assets/surfaces/CREDITS.txt](../public/assets/surfaces/CREDITS.txt) and [public/assets/README_EARTH_TEXTURE.txt](../public/assets/README_EARTH_TEXTURE.txt).
- When a dataset contains a stored extrapolated magnetic surface (e.g. `Br_Earth_lmax13`), switch **Display → Magnetic B_r** to plot it at its metadata radius.

---

## 4. Custom appearance, legends & status notices

Open **Controls → Appearance and legends** to configure:

- canvas **Background colour** (carried into PNG, PDF, and offline WebM exports);
- the low and high endpoints of `custom-two-colour` (shared across any layer using that palette);
- visibility, collapse state, position, width, and height (`0` = automatic) for the **DEEPscope** title box, **Legends**, and **Quick export**.

Title-box warnings/errors display a **⚠** badge even when the box is collapsed; click it to inspect and **Dismiss warning** to clear. Unrelated progress never hides an active error, and retrying a failed action clears its scope notice on success.

---

## 5. Isosurfaces & magnetic field lines

### Isosurfaces

- Supports one positive (`>= 0`) and one negative (`< 0`) level of a volume field, independent colours, opacity, marching resolution (`8–96`), optional meridional clipping (**Clip with meridian**, **Clip side → Rear / Front**), and two transparency modes:
  - **Stable (dithered)**: depth-aware alpha hashing so overlapping transparent sheets never pop or disappear during rotation.
  - **Smooth (may reorder)**: conventional alpha blending for grain-free non-overlapping surfaces.
- Geometry is built asynchronously in a Web Worker (`src/geometry-worker.js`) with spatial vertex welding for smooth normals and Gauss polar-cap closure, and cached independently of colour/opacity/transparency mode.
- **Isosurface legend** appears automatically in the **Legends** panel (and in PNG/PDF/offline WebM exports) whenever an opaque/translucent non-empty isosurface is visible.

### Magnetic field lines & B² tubes

When a dataset includes `B_lines*.json`, **Controls → Magnetic field lines** displays internal shell lines, exterior potential/poloidal arcs, or **Both**:

- **Colour by:**
  - `Field strength |B|` (with linear or log scale, palette, and automatic/manual range shared across shell and exterior lines);
  - `Local Br (along line)` (uses per-vertex `radial_field` to colour outward $B_r > 0$ vs. inward $B_r < 0$ sections dynamically along each line, grey where zero/unavailable);
  - `Starting CMB Br (whole line)` (colours each line by its CMB seed polarity).
  - Customize `Br > 0 colour` and `Br < 0 colour` directly in the folder.
- **Strides:** By default **Shared stride** selects matched internal + exterior + return-branch line groups together via `line_group_id`. Enable **Separate strides** to set **Internal stride** and **Exterior stride** independently.
- **Render as → B² tubes** (inside **Advanced**): renders each trajectory as a 3-D tube whose diameter follows Aubert, Aurnou & Wicht (2008, §2.2):

$$d(s) = \operatorname{clip}\!\left[d_{\mathrm{ref}}\left(\frac{|\mathbf{B}(\mathbf{x}(s))|}{B_{\mathrm{ref}}}\right)^2,\; d_{\min},\; d_{\max}\right]$$

  - Diameters (`Ref diameter / ro`, `Minimum / ro`, `Maximum / ro`) are fractions of $r_o$; `Ref |B| (0 = auto)` uses the full displayed domain maximum before stride thinning (set a positive value for fixed-scale comparisons).
  - **Tube simplification** (on by default) thins vertices along each polyline within **Shape error / ro** (default `0.0005`) and **B² error (%)** (default `1%`) while preserving endpoints, pairing IDs, local extrema, and gaps. Optional **Auto fit budget** adapts tolerances up to **Auto max shape / ro** (`0.005`) and **Auto max B² error %** (`5%`) to fit the geometry budget without dropping lines.
  - **Tube memory** (inside **Advanced**): defaults to a **192 MiB** pre-allocation geometry estimate; enable **Custom limit** (`32–2048 MiB`) for dense publication meshes (session-only; not stored in `DTV2`).
  - **Inner-core domain selector:** When a dataset contains conducting inner-core magnetic data, **Magnetic volume region** switches volume displays (slices, radial sphere, isosurfaces, Mollweide) between **Whole core (inner + fluid)**, **Fluid shell only**, and **Inner core only** without reconverting.

---

## 6. Two datasets: different grids or mantle + core

Load your primary dataset first, then open **Controls → Dataset → Select secondary folder** (or enter **Secondary path / URL** and click **Load secondary path**). You can also open a dual-dataset remote scene directly with `?dataset=<primary>&secondary=<secondary>` (alias `?d2=`) and copy that URL via **Copy link**.

- Each dataset keeps its own native `(nr, ntheta, nphi)` grid and coordinate arrays; neither is resampled onto the other.
- Secondary fields appear prefixed with the secondary label (e.g. `D2:T_anomaly`) in surfaces, slices, isosurfaces, φ-average, and Mollweide selectors.
- Open **Dataset → Dataset radii** (and its built-in **? Earth core + mantle example** help panel) to scale physical radii cleanly via:

$$r_{\text{phys}} = r_{\text{native}} \times \frac{r_{\text{phys,ref}}}{r_{\text{native,ref}}}$$

| Setting | Primary: Earth core | Secondary: Earth mantle |
| --- | --- | --- |
| Common unit (label) | `km` | `km` |
| Native reference (`0` = `metadata.r_outer`) | Native CMB radius | Native outer wall radius (for cell-centred StagYY, use last value of `metadata.json → source_grid.boundary_radii`) |
| Physical reference | `3480` | `6371` |

- Inspect **Primary/Secondary sampled radii** and **Boundary check** (hover for full text) to verify that boundaries align without unintended gaps or overlaps.
- To build a composite cross-section, assign a core field to **Meridian 1** and a mantle field to **Meridian 2** at the same longitude (or **Equator 1** + **Equator 2** at $z = 0$), and zoom out. Decorative slice-gap fillers are automatically disabled while a secondary dataset is loaded.
- Depth sliders (`r/ro`, Equator 2 `z/ro`) are relative to the displayed field's own outer radius; camera distance and planet-image radius remain in primary $r_o$ units. Magnetic field lines and sequence playback always follow the primary dataset.

---

## 7. Local view commands

Open **View commands** at the bottom of the viewer after loading a dataset. It is a **100% local JavaScript interpreter** (no external AI, no API key, no data sent anywhere) with live autocomplete (`↑`/`↓`, `Tab`, `Enter`, `Escape`) and a searchable **All settings** builder generated from the active controls.

### Examples

```text
Show meridional ur, equatorial Br, CMB Br, and open one northern octant
Show meridional 2 temperature from dataset 2
Change the meridional field to T_nom0
Show Br at radius 0.7 with -1 and +1 using viridis
Set radial colourbar to blue-white-red
Show Mollweide Br
Set camera azimuth to 45
Show isosurface of ur at -100
Remove field lines; show isosurface of ur at +100 and -100 in blue and red
Open northern octant between 0 and 90 degrees
Set all colour scales to minmax
Hide field lines and show time
Close sphere
Reset view
Undo
```

### Key rules

- **Shortcuts:** Supports CMB, ICB, radial surface (`at radius X` in $r/r_o$), meridional/equatorial cuts 1 & 2, Mollweide map, isosurfaces (at most one negative + one nonnegative level of the same field; colours match the written order), `axes`, `time`, and `field lines`. Append `from dataset 2` for secondary fields.
- **Colour scales:** `minmax`, `symmetric`, `with MIN and MAX`, `using PALETTE`, `set <layer> colourbar to PALETTE`, `set <layer> range to MIN and MAX`.
- **General setting syntax:** `set "Folder / Control name" to value` (quote names containing commas, mixed case, or `and`).
- **Octant opening:** Opens one 90° northern or southern sector of the outer surface (camera-facing quadrant if no angles given) and aligns meridional planes to its edges; **Close sphere** removes surface clipping without hiding slices.
- **Safety:** Unknown instructions or missing fields reject the entire command before modifying the scene. The command box is never included in exports.

---

## 8. Named views, undo/redo & side-by-side comparison

- **Undo / Redo** (top of **Controls**, up to 50 states, `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Ctrl+Y`): tracks camera (including roll), fields, slices, palettes, limits, overlays, and resets without changing loaded datasets or sequence frames.
- **Reset view** (command or button): restores the initial view applied when the primary dataset opened (its `view.DTV2` if valid, otherwise defaults) while keeping loaded datasets and sequence frame.
- **Controls → Views & comparison**:
  - **Save new view**, **Update selected**, **Rename**, **Delete**, **Export views**, **Import views**: manages named browser-local presets (JSON backup for transfer; no data volumes or paths stored). Toggle **Restore field selections** off to apply an appearance preset to a different dataset with different field names.
  - **Copy share link** (also available in **Quick export**): copies a shareable viewer URL with `?dataset=...` (and `&secondary=...` when a remote secondary dataset is loaded; local browser-selected folders are never embedded).
  - **Side-by-side comparison**: opens `compare.html` in a new tab with Pane **A** populated from the current viewer and an independent dataset chooser for Pane **B**. You can also open or share pre-populated comparisons directly via `compare.html?a=<datasetA>&b=<datasetB>` (aliases `left`/`right`, plus optional `layout=rows`, `link=0`, `frames=1`, `colours=1`), or click **Copy link** in the comparison toolbar. Independent linking checkboxes:
    - **Cameras** (on initially): matches normalized camera pose/roll/FOV in each primary dataset's $r_o$ units.
    - **Frame index** (off initially): matches zero-based sequence frame index (does not equate physical times).
    - **Colour settings** (off initially): matches palettes, range modes, manual limits, and custom colours while keeping field selections independent.
  - **View code A → B / B → A**: transfers a `DTV2` setup without replacing datasets, frame, or radius mapping.

---

## 9. Portable view-state codes & `view.DTV2`

Open **Controls → View state** to copy, inspect, apply, or save compact `DTV2:` codes.

- **What is saved:** field selections, visibility, palettes, custom endpoints, ranges, opacities, slices, sector masks, clipping, isosurfaces, field-line/tube/simplification settings, planet map, lighting, camera pose & FOV, background, panel positions/sizes, Mollweide/time boxes, radius alignment, and export settings.
- **What is excluded:** dataset paths/URLs, secondary dataset identity, sequence frame index, cache limits, tube memory limits, and the live **Data probe** toggle. Older `DTV1:` codes remain readable (embedded paths ignored).
- **Default dataset view (`view.DTV2`):** Place a plain UTF-8 file named exactly `view.DTV2` next to `metadata.json` (or next to `sequence.json` for a sequence). DEEPscope applies it automatically whenever that primary dataset opens — locally, over HTTP, or from Figshare/Zenodo.
  - Clicking **Save view.DTV2** writes directly into a browser-selected local folder (when File System Access write permission is granted) or downloads a file to place/upload beside `metadata.json`.
  - Remote `view.DTV2` reads bypass cache and refresh the Figshare/Zenodo record index so newly published view files take effect immediately. Converters preserve an existing `view.DTV2` at the output root.

---

## 10. Sequences & cache management

A sequence root contains `sequence.json` and `frames/<frame_dir>/metadata.json`.

- **Controls → Sequence playback** sets frame index, first/last range, FPS, **Preload N frames**, **Preload selected range**, cache memory budget, and **Clear cache**.
- Enable **Defer isosurfaces** / **Defer field lines** during playback to keep interactive FPS high on large sequences.
- Frame changes preserve field selections (including independent meridian halves, φ-averages, Mollweide maps, and secondary fields). Use **manual** colour limits for a fixed scale across time; `minmax` adapts per frame.
- Loading is transactional: coordinates (`r`, `theta`, `phi`) and binary lengths are validated against metadata before replacing the active scene.

---

## 11. Mollweide map overlay & simulation time box

### Mollweide map (`Controls → Mollweide map`)

- Enable **Show map and export** to display a global equal-area [Mollweide projection](https://proj.org/en/stable/operations/projections/moll.html) (north up, longitude increasing right) for any volume field (at **Volume radius r/ro**, respecting `magneticVolumeDomain` and clamping to the field's radial domain) or stored surface field.
- **Polar-cap interpolation:** On Gauss-Legendre grids without polar nodes, colatitudes beyond the outermost rings smoothly blend toward the azimuthal ring mean at $\theta = 0$ and $\theta = \pi$.
- **Physical graticules & labels:** When **Graticule** is on, meridians follow fixed physical longitudes ($0^\circ, 30^\circ, \dots, 330^\circ$, with $0^\circ$ emphasized) and display longitude labels every $60^\circ$ along the equator plus latitude labels ($\pm 30^\circ, \pm 60^\circ\text{N/S}$).
- Drag the box to move, drag its lower-right handle to resize proportionally, or use arrow / `Shift+arrow` keys when focused. Preloading a sequence prepares and caches Mollweide images under the shared LRU cache budget.

### Simulation time box (`Controls → Sequence playback → Simulation time box`)

- Enabled by default at **top-centre** (clear of the bottom-left **Point of view** panel); displays `metadata.json → time` (or `sequence.json`) in native simulation units (or `metadata.time_units` when supplied), or `t = unknown` when absent — never fabricating zero or a frame index.
- Movable and resizable just like the Mollweide box; included in all image and video exports when visible.

---

## 12. Image & video export

Available via **Quick export** or **Controls → Export**:

| Export mode | Background | Colourbar / Iso / Polarity legends | 3-D Axes triad | Mollweide & Sim Time boxes | Notes |
| --- | --- | --- | --- | --- | --- |
| **PNG** | Selected canvas colour | Yes (if visible & expanded) | Yes, labelled `X/Y/Z` (if `Show axes` on) | Yes (if visible) | Configurable `Export width px`; high-res axes triad |
| **PDF** | Selected canvas colour | Yes (if visible & expanded) | Yes, labelled `X/Y/Z` (if `Show axes` on) | Yes (if visible) | Single-page JPEG-in-PDF via lazy `export-encoders.js` |
| **PNG sequence** | Selected canvas colour | Yes (if visible & expanded) | Yes, labelled `X/Y/Z` (if `Show axes` on) | Yes (if visible) | Writes to chosen folder or uncompressed `.zip` fallback |
| **Hidden-tab WebM (offline WebCodecs)** | Selected canvas colour | Yes (if visible & expanded) | Yes, labelled `X/Y/Z` (if `Show axes` on) | Yes (if visible) | Deterministic VP8 frame-by-frame encoding; immune to tab throttling |
| **Live WebM (MediaRecorder)** | Selected canvas colour | Yes (if visible & expanded) | Yes, labelled `X/Y/Z` (if `Show axes` on) | Yes (if visible) | Real-time capture with overlay compositing when legends or axes are visible |

### Video motion modes

Choose **Fixed current view**, **360° azimuth**, **Combined azimuth/elevation**, or **Custom staged motion** using degree increments for azimuth (`p`) and polar angle (`t`), for example:

```text
-180p,45t;180p
```

Comma-separated motions run simultaneously within a stage; semicolon-separated stages run sequentially. Camera up-vector / roll is preserved cleanly across polar passages.

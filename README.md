# DEEPscope — Spherical 3-D Viewer for Deep Planetary Interiors

DEEPscope is a browser-based Three.js viewer for three-dimensional spherical-dynamo, mantle-convection, and CMB boundary-condition simulations. It ships with Python converters for **nine** simulation and dataset formats:

- **Core / geodynamo (6):** [Leeds Dynamo Code](LEEDS_CONVERTER.md), [XSHELLS](XSHELLS_CONVERTER.md), [MagIC](MAGIC_CONVERTER.md), [Calypso](CALYPSO_CONVERTER.md), [QuICC / EPMDynamoCode](QUICC_CONVERTER.md), and [Rayleigh](RAYLEIGH_CONVERTER.md).
- **Mantle convection & boundary maps (3):** [ASPECT](ASPECT_CONVERTER.md), [StagYY](STAGYY_CONVERTER.md), and [Dannberg et al. (2024) CMB heat flux](DANNBERG_HEAT_FLUX.md).

Open the hosted viewer directly at **[ludhovik.github.io/DEEP](https://ludhovik.github.io/DEEP/)**, or run it locally with Vite. Local datasets are read directly in your browser and are never uploaded.

---

## Documentation map

See **[docs/README.md](docs/README.md)** for the full master index, or jump straight to a guide:

| Area | Guide |
| --- | --- |
| **Interactive 3-D viewer manual** (controls, commands, `DTV2`, comparison, two-dataset mantle+core, export) | [docs/VIEWER_GUIDE.md](docs/VIEWER_GUIDE.md) |
| **Mobile / tablet layout & touch gestures** | [MOBILE_VIEW.md](MOBILE_VIEW.md) |
| **Core / dynamo converters** | [Leeds](LEEDS_CONVERTER.md) · [XSHELLS](XSHELLS_CONVERTER.md) · [MagIC](MAGIC_CONVERTER.md) · [Calypso](CALYPSO_CONVERTER.md) · [QuICC/EPM](QUICC_CONVERTER.md) · [Rayleigh](RAYLEIGH_CONVERTER.md) |
| **Mantle & CMB converters** | [ASPECT](ASPECT_CONVERTER.md) · [StagYY](STAGYY_CONVERTER.md) · [Dannberg CMB heat flux](DANNBERG_HEAT_FLUX.md) |
| **Shared physics** (vorticity `curl(u)` & local vs. CMB field-line polarity) | [VORTICITY_POLARITY.md](VORTICITY_POLARITY.md) |
| **Worked public examples** (download, extraction & conversion recipes) | [EXAMPLES_DOWNLOAD_AND_CONVERSION.md](EXAMPLES_DOWNLOAD_AND_CONVERSION.md) |
| **Hosting & shareable dataset links** | [GITHUB_PAGES.md](GITHUB_PAGES.md) |
| **Testing, CI & release history** | [BUILD_VALIDATION.md](BUILD_VALIDATION.md) · [CONVERTER_CHANGELOG.md](CONVERTER_CHANGELOG.md) |

---

## Quick start

### Use the hosted viewer

1. Open [https://ludhovik.github.io/DEEP/](https://ludhovik.github.io/DEEP/).
2. Click **Open local dataset folder**, **Open bundled demonstration**, or paste a public Figshare, Zenodo, or CORS-enabled HTTP dataset URL.
3. Open **Controls** in the upper-right corner (or **View commands** at the bottom) to configure surfaces, slices, isosurfaces, field lines, and exports.

Selecting a local folder grants read-only access to that folder inside the browser; simulation files stay on your computer.

### Run locally

Requirements:

- **Node.js 22.12+** and **npm** (for the web viewer and JS test suite);
- **Python 3.10+** (only needed to run converters or Python converter tests).

```bash
git clone https://github.com/ludhovik/DEEP.git
cd DEEP
npm ci --no-audit --no-fund
npm run dev
```

Open the local URL printed by Vite (`http://127.0.0.1:5173` by default). To test a production build:

```bash
npm run build
npm run preview
```

`npm ci` installs the exact dependency versions locked in `package-lock.json`.

---

## Loading data

- **Local folder:** Open a converted single-frame directory containing `metadata.json`, or a sequence root containing `sequence.json` and `frames/`. Replace the active dataset anytime via **Controls → Dataset → Select primary folder** (or load a second dataset on an independent grid via **Select secondary folder**). During local Vite `dev`/`preview`, you may also enter an absolute filesystem path in **Primary path / URL** (Windows paths such as `C:\...` are automatically mapped to `/mnt/<drive>/...` under WSL).
- **Figshare:** Paste any public article URL, API URL, DOI (including versioned DOIs such as `https://doi.org/10.6084/m9.figshare.ARTICLE_ID.v2`), or shorthand `figshare:ARTICLE_ID` (append `/subfolder/path` when an article holds multiple datasets). Files must be uploaded individually rather than inside a single `.zip` archive; single nested wrapper folders are detected automatically. DEEPscope queries `api.figshare.com` directly first and falls back to its CORS proxy automatically on CORS, network, HTTP `403`/`429`, or `5xx` errors.
- **Zenodo:** Paste a record URL (`https://zenodo.org/records/RECORD_ID`), API URL, DOI (`https://doi.org/10.5281/zenodo.RECORD_ID`), or `zenodo:RECORD_ID[/subfolder/path]`. Upload converted files individually while preserving `frames/<id>/...` paths for sequences.
- **Other public HTTP storage:** Works with any static/object host that serves raw files with CORS `GET` headers and preserves directory structure. Ordinary Google Drive, Dropbox, and OneDrive folder-sharing web pages do not expose CORS-readable raw file trees.
- **Direct & comparison links:** Append `?dataset=<url-or-shorthand>` (plus optional `&secondary=<url-or-shorthand>` for dual-dataset views), or open `compare.html?a=<datasetA>&b=<datasetB>` for pre-loaded side-by-side comparison. The **Copy link** button generates shareable URLs automatically. See [GITHUB_PAGES.md](GITHUB_PAGES.md).
- **Progress, cancellation & Web Worker:** Heavy operations (isosurface marching, $B^2$ tube simplification/meshing) run off the main thread in `src/geometry-worker.js` and can be cancelled without losing the previously rendered scene.

---

## Viewer highlights

Full documentation of every panel, shader, command, and export setting lives in **[docs/VIEWER_GUIDE.md](docs/VIEWER_GUIDE.md)** (and touch/mobile layouts in **[MOBILE_VIEW.md](MOBILE_VIEW.md)**). Highlights include:

- **Scientific spherical rendering:** Per-pixel spherical LUT shaders with Gauss polar caps and Chebyshev/non-uniform equatorial & meridional interpolation, smooth vertex-welded polar-capped isosurfaces, physical units on colourbars, on-demand WebGL rendering with automatic context-loss recovery, and zero-padding exclusion for solid inner cores.
- **Multi-layer 3-D displays & data probe:** CMB and ICB spherical surfaces, an arbitrary-radius spherical slice, two equatorial and two meridional slices (with independent halves), an on-the-fly **φ-average & fluctuation calculator** available across all volume views (CMB, ICB, radial sphere, equatorial & meridional slices, isosurfaces, and Mollweide maps), eight-sector independent surface cutouts, positive/negative isosurfaces with swatch legends, resolved conducting inner-core magnetic slices/isosurfaces, internal & exterior magnetic field lines and energy-scaled $B^2$ tubes, 14 bundled Sun/planet/moon reference textures, and an interactive **3-D data probe** (`Shift`+hover or **Controls → Other visualisation → Data probe**) reporting exact $(r/r_o, \theta, \text{lat}, \phi)$ and interpolated field values with units.
- **Two-dataset composites & comparison:** Overlay two datasets on completely different grids (e.g. an Earth core + mantle composite with explicit physical radii in km), or open shareable **Side-by-side comparison** (`compare.html?a=...&b=...`) with independent camera, frame-index, and colour-scale linking.
- **Workflow tools:** Local JavaScript **View commands** interpreter with autocomplete and searchable **All settings** catalogue, **Undo/Redo** (up to 50 states), browser-saved **Named views**, portable `DTV2:` view codes and automatic `view.DTV2` defaults, time-sequence playback with bounded LRU caching, draggable **Mollweide map** and **Simulation time** overlays, and **PNG**, **PDF**, **WebM**, and **PNG-sequence** exports.

### Mouse & keyboard quick reference

| Action | Input |
| --- | --- |
| Orbit / rotate freely | Left-drag (drag near viewport edge to roll) |
| Roll around view axis | `Shift` + left-drag |
| Pan | Right-drag (or middle-drag) |
| Zoom | Mouse wheel / pinch |
| Re-centre on point | Double-click (or two-finger double-tap on touch) |
| 3-D data probe (readout / pin) | `Shift` + hover (`Shift` + click to pin) |
| Undo / Redo | `Ctrl`/`Cmd`+`Z` · `Ctrl`/`Cmd`+`Shift`+`Z` or `Ctrl`+`Y` |
| Camera roll / fit | `Q` / `E` (roll), `R` (reset/fit view) |

---

## Converter setup

Create an isolated Python virtual environment and install only the requirements needed for the converter(s) you use:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
```

| Code / Format | Converter script (`npm run ...`) | Requirements file | Native input | Sequences | Guide |
| --- | --- | --- | --- | --- | --- |
| **Leeds Dynamo Code** | `tools/convert_leeds_to_viewer.py` (`convert-leeds`) | `requirements-converters.txt` (+ `shtns`) | NetCDF3/4 `state*.cdf.dat` | Yes | [LEEDS_CONVERTER.md](LEEDS_CONVERTER.md) |
| **XSHELLS** | `tools/convert_xshells_to_viewer.py` (`convert-xshells`) | `requirements-xshells.txt` (+ `shtns`) | `fieldU/B/T/C.<tag>` (`PolTor`/`ScalarSH`) | Single snapshot | [XSHELLS_CONVERTER.md](XSHELLS_CONVERTER.md) |
| **MagIC** | `tools/convert_magic_to_viewer.py` (`convert-magic`) | `requirements-magic.txt` (+ MagIC Python) | `G_<N>.TAG`, `G_a<N>.TAG`, `G_ave.TAG` | Yes | [MAGIC_CONVERTER.md](MAGIC_CONVERTER.md) |
| **Calypso** | `tools/convert_calypso_to_viewer.py` (`convert-calypso`) | `requirements-calypso.txt` | Merged `*.fst` / `*.fsb` / `.gz` + controls | Yes | [CALYPSO_CONVERTER.md](CALYPSO_CONVERTER.md) |
| **QuICC / EPMDynamoCode** | `tools/convert_quicc_to_viewer.py` (`convert-quicc`) | `requirements-quicc.txt` | HDF5 `WLFl`/`WLFm` & `SLFl`/`SLFm` states | Yes | [QUICC_CONVERTER.md](QUICC_CONVERTER.md) |
| **Rayleigh** | `tools/convert_rayleigh_to_viewer.py` (`convert-rayleigh`) | `requirements-rayleigh.txt` | `Spherical_3D` & v2 single/multi-domain checkpoints | Yes | [RAYLEIGH_CONVERTER.md](RAYLEIGH_CONVERTER.md) |
| **ASPECT** | `tools/convert_aspect_to_viewer.py` (`convert-aspect`) | `requirements-aspect.txt` | 3-D spherical `.vtu` / `.pvtu` / `.pvd` | Yes (`--all-frames`) | [ASPECT_CONVERTER.md](ASPECT_CONVERTER.md) |
| **StagYY** | `tools/convert_stagyy_to_viewer.py` (`convert-stagyy`) | `requirements-stagyy.txt` | Legacy binary Yin–Yang mantle files | Yes (multi `--input`) | [STAGYY_CONVERTER.md](STAGYY_CONVERTER.md) |
| **Dannberg CMB heat flux** | `tools/convert_dannberg_to_viewer.py` (`convert-dannberg`) | `requirements-dannberg.txt` | `.nc` CMB heat-flux spherical-harmonic maps | Yes (`--all-frames`) | [DANNBERG_HEAT_FLUX.md](DANNBERG_HEAT_FLUX.md) |

Install the corresponding requirements file, for example:

```bash
python -m pip install -r requirements-rayleigh.txt
```

Run any converter with `--help` for its complete, authoritative CLI flag list.

---

## Common converted-data contract

All nine converters emit the same viewer bundle format.

### Single-frame bundle

```text
viewer_data/
├── metadata.json                # schema, dimensions, field map, radii, units, provenance
├── coordinates.json             # explicit r, theta, phi arrays (optional for uniform grids)
├── profiles.json                # optional 1-D radial diagnostic profiles
├── Br_volume.f32                # raw little-endian float32 volumes
├── T_volume.f32                 # canonical temperature / entropy / codensity
├── C_volume.f32                 # canonical composition (when present)
├── cmb_Br_surface.f32           # optional 2-D surface maps (ntheta × nphi)
├── B_lines.json                 # optional internal magnetic field lines
├── B_lines_exterior.json        # optional exterior potential field lines
├── conversion_manifest.json     # checksums & provenance for incremental updates
└── view.DTV2                    # optional default view code (preserved across reconversions)
```

### Sequence bundle

```text
viewer_sequence/
├── sequence.json                # ordered frame list, simulation times, provenance
├── view.DTV2                    # optional shared default view for the sequence
└── frames/
    ├── state00001/
    │   ├── metadata.json
    │   └── ...
    └── state00002/
        ├── metadata.json
        └── ...
```

### Binary layout & scalar naming v2

- **Binary layout:** Every volume `.f32` file is raw little-endian IEEE 754 `float32` in C-order `(radius, theta, phi)` with exact byte length `4 × nr × ntheta × nphi` (`4 × ntheta × nphi` for 2-D surfaces). Radii run in strictly increasing order (`r_inner → r_outer`), colatitude `theta` runs north-to-south (`0 → π`), and longitude `phi` runs uniformly on `[0, 2π)` without a duplicate `2π` endpoint.
- **Canonical naming (v2):** Temperature, entropy, or codensity is always `T`; composition is always `C`. Unsuffixed diagnostics retain the axisymmetric `m = 0` mode; `*_phiavg` is the longitude mean; `*_nom0` removes `m = 0` (e.g. `N2` vs. `N2_nom0`). Older `DTV2` view codes targeting legacy names are migrated automatically by the viewer.
- **Standard output families (written only when the source provides the required quantities):**
  - **Velocity & vorticity (6 dynamo codes):** `ur`, `ut`, `up`, `uabs`, `ur/ut/up_phiavg`, `ur/ut/up_nom0`, `hel`, `vort_r`, `vort_theta`, `vort_phi`, `vort_s`, `vort_z`, `vort_abs`.
  - **Magnetic (when magnetic fields exist):** `Br`, `Bt`, `Bp`, `Babs`, `Br/Bt/Bp_phiavg`, `Br/Bt/Bp_nom0`, `cmb_Br`, `cmb_Br_trunc`, `earth_Br` (surface maps), plus `B_lines.json` / `B_lines_exterior.json` (with per-vertex `strength` and local `radial_field`).
  - **Thermal / compositional scalars & gradients:** `T`, `T_phiavg`, `T_nom0`, `grad_rT`, `grad_tT`, `grad_pT`, `grad_sT`, `grad_zT`, `grad_r/t/p/s/zT_nom0`, analogous `C` family when composition exists, plus `N2` and `N2_nom0` when parameters/conventions are known.
  - **Mean derivatives & scalar advection:** `dthetaT_phiavg`, `dthetaC_phiavg`, `dzup_phiavg`, `advT = u · ∇T`, `advC = u · ∇C` (positive advection sign; native physical grids before output downsampling).
  - **Optional dynamo diagnostics:** `--emf` adds 7 fields (`EMFr`, `EMFt`, `EMFp`, `EMFabs`, `EMFr_fluct`, `EMFt_fluct`, `EMFp_fluct`); `--induction` adds 5 fields (`Ir`, `It`, `Ip`, `Iz`, `Iabs`).
  - **Mantle / boundary codes:** Export native mantle fields (`T`, `T_anomaly`, `T_phiavg`, `T_nom0`, `ur`, `ut`, `up`, `uabs`, viscosity, pressure, composition, gradients, advection, or CMB heat flux) with physical units and boundary metadata (`Surface` / `CMB`).

---

## Shared converter options

The six core/dynamo converters share a consistent CLI surface (and ASPECT, StagYY, and Dannberg adopt the matching subset for their domains):

- **Selective field export (`--output FIELD [FIELD ...]`):** Case-sensitive list of volume fields to export. On the six dynamo converters, `--output` prunes unused transforms, diagnostics, surface maps, and field lines; on ASPECT and StagYY, it filters written volume files after sampling. Omit `--output` for the normal full export.
- **Angular spectral truncation (`--spectral-lmax L`):** Available on all six dynamo converters (default `0` = retain all source degrees). Filters angular harmonic content **while preserving the original reconstruction angular grid** — cutoff alone does not shrink `.f32` file sizes. Reduce exported file sizes independently with `--downsample-r N`, `--downsample-theta N`, and `--downsample-phi N` (filtered Gaussian colatitude + Fourier longitude downsampling that preserves endpoints and CMB/ICB).
- **Dimensionless parameters & `--no-parameter-prompt`:** Read strictly from native simulation metadata, never guessed from directory names. Override via `--Ek`/`--E`, `--Pr`, `--Sc`, `--RaT`/`--Ra`, `--RaC`/`--Ra_comp`, `--Pm`. Interactive terminals prompt for missing values unless `--no-parameter-prompt` is passed (automatically disabled in non-interactive batch runs). Passing `--RaC 0` explicitly selects a thermal-only conversion and omits composition outputs while keeping thermal `N2`.
- **Incremental conversion & caching (`--incremental`, `--cache-dir DIR`, `--force`):**
  - On the six dynamo converters, `--incremental` stores a lossless stage cache (default `.deepscope-cache/` at the Git root, outside `public/`) so adding diagnostics (`--emf`, `--induction`, new `--output` fields, or field lines) reuses matching cached transforms and skips unchanged bundles.
  - On ASPECT, StagYY, and Dannberg, `--incremental` skips unchanged bundles/frames via `conversion_manifest.json` (`--force` recomputes).
- **Conducting inner-core magnetic fields & `--inner-core-only`:** Leeds, XSHELLS, MagIC, and Calypso automatically include resolved inner-core magnetic data when present in the source file without extrapolating unmeasured central regions or zero-padding fluid fields into the core. Append `--inner-core-only` to an existing Leeds/XSHELLS/MagIC command to add inner-core magnetic samples without redoing outer-core transforms. For Leeds files with uninitialized separate `icBP`/`icBT` records, pass `--skip-inner-core-data` (do not use `--no-inner-core`, which selects full-sphere geometry).
- **Magnetic field lines:** Shared Cartesian RK4 tracer with `--field-line-mode shell|exterior|both`, `--skip-field-lines`, `--line-seeds N`, `--line-max-steps N`, `--line-step-size H`, `--external-rmax R` (absolute radius in input units; default `2.5 × r_cmb`), `--external-nr N`, and `--external-closed-only` / `--no-external-closed-only`. In `both` mode, closed exterior arcs automatically seed paired returning internal branches sharing `line_group_id`. Progress is printed every ~5 s.
- **Atomic staging & data safety:** Every converter stages into a temporary directory, rejects `NaN`, `±Inf`, and `float32` overflow, validates the full bundle before replacing `--out`, preserves `view.DTV2` and unrelated user files, and retains the preceding output under `.deepscope-backups/` (or a sibling `.deepscope-backup-*` directory) until you choose to remove it. Always target a dedicated output subdirectory rather than `.` or the repository root.

---

## Converter quick commands

Each code has its own complete manual with installation notes, format constraints, equations, and full CLI tables:

### Leeds Dynamo Code → [LEEDS_CONVERTER.md](LEEDS_CONVERTER.md)

```bash
python3 tools/convert_leeds_to_viewer.py \
  --state /path/to/state00001.cdf.dat \
  --out public/data_leeds
```

Supports classic NetCDF3 & NetCDF4/HDF5 states, shell / regular full-sphere / conducting-inner-core geometries, sequences (`--folder --sequence-first/last/step`), `--skip-inner-core-data`, and `--inner-core-only`.

### XSHELLS → [XSHELLS_CONVERTER.md](XSHELLS_CONVERTER.md)

```bash
python3 tools/convert_xshells_to_viewer.py \
  --folder /path/to/xshells_run --tag run_tag \
  --out public/data_xshells
```

Auto-discovers `fieldU/B/T/C.<tag>` (or accepts explicit `--velocity/--magnetic/--temperature/--composition`), supports conducting inner cores and custom `--nlat/--nphi` SHTns grids; single-snapshot interface.

### MagIC converter

See **[MAGIC_CONVERTER.md](MAGIC_CONVERTER.md)** for `MagicGraph` setup, Version 9 shell-only compatibility reading, `G_a<N>.TAG` archived filenames, `minc` unfolding, and verified Zenodo examples.

```bash
python3 tools/convert_magic_to_viewer.py \
  --graph /path/to/G_17.run_tag \
  --magic-python-dir ../magic/python \
  --out public/data_magic
```

### Calypso → [CALYPSO_CONVERTER.md](CALYPSO_CONVERTER.md)

```bash
python3 tools/convert_calypso_to_viewer.py \
  --folder /path/to/dynamobench_case_1 \
  --out public/data_calypso \
  --incremental --emf --induction --field-line-mode both
```

Pure Python/NumPy/SciPy reader (no Calypso or SHTns required) for merged ASCII/binary/gzipped restarts (`*.fst`, `*.fsb`, `.gz`), spherical shells, and `half_Chebyshev` full spheres.

### QuICC / EPMDynamoCode → [QUICC_CONVERTER.md](QUICC_CONVERTER.md)

```bash
python3 tools/convert_quicc_to_viewer.py \
  --state /path/to/state0000.hdf5 \
  --out public/data_quicc \
  --incremental --emf --induction --field-line-mode both
```

Pure Python/NumPy/SciPy/h5py reader for legacy EPM and modern QuICC full-sphere Worland (`WLFl`/`WLFm`) and spherical-shell Chebyshev (`SLFl`/`SLFm`) HDF5 states; specify `--n2-convention` when requesting `N2`.

### Rayleigh → [RAYLEIGH_CONVERTER.md](RAYLEIGH_CONVERTER.md)

```bash
python3 tools/convert_rayleigh_to_viewer.py \
  --checkpoint /path/to/run/Checkpoints/00040000 \
  --out public/data_rayleigh \
  --incremental
```

Pure Python/NumPy/SciPy reader supporting `Spherical_3D` outputs (`--snapshot`) and single- or multi-domain version-2 Chebyshev checkpoints (`--checkpoint`) without installing Rayleigh.

### ASPECT mantle convection → [ASPECT_CONVERTER.md](ASPECT_CONVERTER.md)

```bash
python3 tools/convert_aspect_to_viewer.py \
  --input /path/to/solution-00000.pvtu \
  --out public/data_aspect
```

Samples 3-D spherical-shell `.vtu`/`.pvtu` snapshots or `solution.pvd` sequences (`--all-frames`) onto spherical viewer grids, preserving physical radii, simulation time, and `Surface` / `CMB` boundary labels.

### StagYY 3-D mantle convection → [STAGYY_CONVERTER.md](STAGYY_CONVERTER.md)

```bash
python3 tools/convert_stagyy_to_viewer.py \
  --input /path/to/run_t00001 \
  --out public/data_stagyy
```

Converts legacy binary Yin–Yang mantle volumes (both patches, redundant corners excluded in v1.1+) with temperature, viscosity, pressure, velocity, anomalies, mean derivatives, and advection. Pass multiple `--input` snapshots for a sequence.

### Dannberg et al. (2024) CMB heat flux → [DANNBERG_HEAT_FLUX.md](DANNBERG_HEAT_FLUX.md)

```bash
python3 tools/convert_dannberg_to_viewer.py \
  --input /path/to/cmb_heat_flux.nc \
  --out public/data_dannberg
```

Synthesizes NetCDF spherical-harmonic CMB heat-flux maps into surface-only DEEPscope bundles (single timestep or `--all-frames` sequence) ready to pair with a core or mantle volume.

---

## Worked examples

See **[EXAMPLES_DOWNLOAD_AND_CONVERSION.md](EXAMPLES_DOWNLOAD_AND_CONVERSION.md)** for complete, reproducible download, extraction, conversion, and verification commands across **11** published open datasets (Rayleigh, MagIC, Calypso, QuICC/EPM, StagYY, ASPECT, and Dannberg et al. 2024).

---

## Validation & CI

GitHub Actions (`.github/workflows/ci.yml`) runs three jobs on every push and pull request:

1. **Viewer JS tests (341 tests across 24 files):**
   ```bash
   npm run test-viewer
   ```
2. **Converter Python tests (219 tests across 19 files):**
   ```bash
   npm run test-converters
   # or:
   ./run_converter_tests.sh
   ```
3. **Production bundle & checksums:**
   ```bash
   node --check src/main.js
   npm run build
   sha256sum -c --quiet SHA256SUMS
   ```

The viewer test suite uses test doubles for WebGL and networking; always do a quick browser check after major rendering changes. See [BUILD_VALIDATION.md](BUILD_VALIDATION.md) and [CONVERTER_CHANGELOG.md](CONVERTER_CHANGELOG.md) for detailed validation history and per-converter versions.

---

## GitHub Pages deployment

`.github/workflows/deploy-pages.yml` builds `dist/` and deploys to GitHub Pages automatically on push to `main` (or manual workflow dispatch):

1. Open **Settings → Pages** and select **Build and deployment → GitHub Actions**.
2. Push to `main` (or trigger the workflow in **Actions**).
3. Optionally protect `main` under **Settings → Rules → Rulesets** (require pull requests, passing CI checks, and no force pushes).

See **[GITHUB_PAGES.md](GITHUB_PAGES.md)** for privacy guarantees, shareable dataset links, and optional Figshare CORS proxy setup.

---

## Troubleshooting

- **Remote dataset does not load:** Verify the record is public, `metadata.json` or `sequence.json` is uploaded as an individual file (not zipped), filenames match case-sensitively, every `.f32` file size equals `4 × nr × ntheta × nphi` bytes, and custom HTTP hosts send CORS headers. Avoid cloud-drive web sharing links.
- **Sequence playback feels slow:** Lower preload count or cache limit, enable deferred isosurfaces/field lines during playback, downsample at conversion time (`--downsample-theta 2 --downsample-phi 2`), or pause playback before rebuilding isosurfaces/tubes.
- **Hosted page still shows an older build:** Confirm the latest `Deploy DEEPscope to GitHub Pages` run succeeded in GitHub Actions, then hard-refresh (`Ctrl`/`Cmd`+`Shift`+`R`).
- **MagIC cannot import `MagicGraph`:** Pass `--magic-python-dir /path/to/magic/python` (or set `MAGIC_HOME`). See [MAGIC_CONVERTER.md](MAGIC_CONVERTER.md).
- **`shtns` or `matplotlib` missing during Leeds/XSHELLS conversion or tests:** Activate your converter virtual environment and install `requirements-converters.txt` / `requirements-xshells.txt` plus `shtns`.

---

## Project layout

```text
DEEP/
├── .github/workflows/
│   ├── ci.yml                               # Viewer tests, converter tests & Vite build
│   └── deploy-pages.yml                     # GitHub Pages deployment
├── cloudflare/
│   └── figshare-proxy.js                    # Optional CORS/redirect fallback Worker for Figshare
├── docs/
│   ├── README.md                            # Master documentation index
│   ├── VIEWER_GUIDE.md                      # Complete interactive 3-D viewer manual
│   └── validation/                          # Validation figures
├── public/
│   ├── assets/                              # Bundled Sun, planet & moon textures + credits
│   └── data/                                # Bundled demonstration dataset
├── src/                                     # Modular ES/Three.js viewer (colourmaps, data-probe, dataset-sources, export-pipeline, worker, comparison UI)
├── tools/
│   ├── convert_leeds_to_viewer.py           # Leeds Dynamo Code converter
│   ├── convert_xshells_to_viewer.py         # XSHELLS converter
│   ├── convert_magic_to_viewer.py           # MagIC converter
│   ├── convert_calypso_to_viewer.py         # Calypso converter
│   ├── convert_quicc_to_viewer.py           # QuICC / EPMDynamoCode converter
│   ├── convert_rayleigh_to_viewer.py        # Rayleigh converter
│   ├── convert_aspect_to_viewer.py          # ASPECT mantle converter
│   ├── convert_stagyy_to_viewer.py          # StagYY Yin–Yang mantle converter
│   ├── convert_dannberg_to_viewer.py        # Dannberg et al. (2024) CMB heat-flux converter
│   ├── make_demo_data.py                    # Bundled demonstration generator
│   └── ...                                  # Shared readers, caching, staging, diagnostics
├── tests/                                   # 24 JS viewer test files (341 tests) & 19 Python files (219 tests)
├── index.html                               # Main viewer entry point
├── compare.html                             # Side-by-side comparison entry point
├── modules.py                               # Leeds/XSHELLS spectral helper module
├── requirements-*.txt                       # Per-converter Python dependency specs
├── run_converter_tests.sh                   # Convenience wrapper for Python unittest discovery
├── package.json / vite.config.js            # Node/Vite 8 build & local filesystem middleware
├── SHA256SUMS                               # Tracked integrity checksums
└── *_CONVERTER.md / *.md                    # Dedicated converter, example, mobile & validation guides
```

---

## License

See [`LICENSE`](LICENSE).

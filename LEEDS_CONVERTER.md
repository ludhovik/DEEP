# Leeds Dynamo Code Converter Guide

`tools/convert_leeds_to_viewer.py` converts **Leeds Dynamo Code** spherical-harmonic statefiles (`state*.cdf.dat`) into DEEPscope viewer bundles (single snapshots or time sequences).

For shared viewer features and the common output layout, see [README.md](README.md) and [docs/VIEWER_GUIDE.md](docs/VIEWER_GUIDE.md).

---

## 1. Installation

The Leeds converter uses `modules.py` and requires `shtns` alongside standard scientific Python packages:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install numpy scipy h5py matplotlib
# Optional (recommended for NetCDF4 attribute inspection; h5py/scipy fallbacks exist):
pip install netCDF4
# Install shtns in the same environment (see https://nschaeff.bitbucket.io/shtns/).
```

Alternatively, `pip install -r requirements-converters.txt` installs the combined Leeds + XSHELLS Python requirements (note that `pyxshells` in that file is needed only for XSHELLS, not Leeds).

---

## 2. Supported Inputs

- **Classic NetCDF3** or **NetCDF4 / HDF5** Leeds statefiles (`state*.cdf.dat`):
  - Velocity poloidal/toroidal harmonics: `uP`, `uT`
  - Magnetic poloidal/toroidal harmonics: `BP`, `BT` (optional for non-magnetic runs)
  - Thermal/codensity harmonics: `C` (mapped to canonical `T` in DEEPscope)
  - Optional composition harmonics: `Comp` (mapped to canonical `C`; omitted cleanly if absent or `--RaC 0`)
  - Radial coordinates `r` and optional separate conducting inner-core arrays (`icr`, `icBP`, `icBT`)
  - Full-sphere radial representations: both `conventional_r_coefficient` and `regular_r_power_g_x` (with `radial_power_offset`)
- **Native parameter attributes:** Reads global NetCDF attributes (`E`, `Pr`, `Sc`, `Ra`, `Ra_comp`, `Pm`, `Ro`, `q`, `riro`) directly from the statefile — never from folder-name tokens. Missing values prompt interactively in a terminal unless supplied by CLI flags or disabled with `--no-parameter-prompt` (auto-disabled in non-interactive shells).

---

## 3. Quick Examples

### Single statefile (shell or full sphere)

```bash
python3 tools/convert_leeds_to_viewer.py \
  --state /path/to/state00001.cdf.dat \
  --out public/data_leeds
```

Or via npm:

```bash
npm run convert-leeds -- --state /path/to/state00001.cdf.dat --out public/data_leeds
```

### Time sequence

```bash
python3 tools/convert_leeds_to_viewer.py \
  --folder /path/to/run_dir \
  --sequence-first 1 --sequence-last 20 --sequence-step 1 \
  --out public/data_leeds_seq
```

*(Missing state numbers inside the range are skipped cleanly in Leeds sequences.)*

### Selected fields only (fast preview / smaller bundle)

```bash
python3 tools/convert_leeds_to_viewer.py \
  --state /path/to/state00001.cdf.dat \
  --output ur Br T vort_z advT \
  --out public/data_leeds_subset
```

### Add inner-core magnetic data to an existing conversion

```bash
python3 tools/convert_leeds_to_viewer.py \
  --state /path/to/state00001.cdf.dat \
  --out public/data_leeds \
  --inner-core-only
```

---

## 4. Geometry & Inner-Core Modes

`--geometry` accepts:
- `auto` (default): inspects radial grid, `icr`/`icBP`/`icBT`, and inner-core velocity profile to select `shell`, `full-sphere` (`full_fluid_sphere`), or `conducting-inner-core`.
- `full-sphere` (alias `--no-inner-core`, `--full-sphere`): fluid sphere down to $r = 0$.
- `shell`: fluid spherical shell $r_i \le r \le r_o$.
- `conducting-inner-core` (alias `--conducting-inner-core`): fluid shell plus conducting solid inner core ($0 \le r \le r_{\text{ICB}}$).

Additional inner-core flags:
- `--skip-inner-core-data`: ignore inner-core magnetic data (`icr`/`icBP`/`icBT`) and export the fluid shell only.
- `--fluid-inner-radius R`: override the detected ICB radius.
- `--flow-zero-rel-tol TOL` (default `1e-10`) and `--flow-zero-abs-tol TOL` (default `0.0`): relative/absolute velocity tolerances for detecting a solid inner core on a full-radius grid.
- `--min-inner-core-points N` (default `2`), `--min-inner-core-radius-fraction F` (default `0.02`), `--inner-core-validation-buffer-points N` (default `3`), `--center-tolerance TOL` (default `1e-12`).

---

## 5. CLI Reference

Run `python3 tools/convert_leeds_to_viewer.py --help` for full help.

| Flag | Default | Purpose |
| --- | --- | --- |
| `--state` / `--file PATH` | — | Convert a single statefile (mutually exclusive with `--folder`). |
| `--folder DIR` | — | Convert a sequence of statefiles matching `--pattern`. |
| `--pattern GLOB` | `state*.cdf.dat` | Filename pattern used with `--folder`. |
| `--out DIR` | `public/data` | Output bundle directory (staged atomically before publication). |
| `--modules-dir DIR` | repo root | Directory containing `modules.py`. |
| `--output FIELD [FIELD ...]` | all | Export only the requested fields (skips unused transforms and diagnostics). |
| `--spectral-lmax L` | `0` (all) | Truncate angular harmonics to $\ell, m \le L$ while keeping the native angular grid. |
| `--downsample-r/theta/phi K` | `1` | Spatial stride in $r$, $\theta$, or $\phi$ (applied after diagnostics). |
| `--no-gradients` | off | Skip spatial scalar gradients (`grad_*`) and scalar advection/mean-derivative diagnostics (`N2` is still computed in full mode when parameters are finite). |
| `--emf` / `--induction` | off | Export 7 EMF fields (`EMFr/t/p`, `EMFabs`, `EMFr/t/p_fluct`) and/or 5 induction fields (`Ir/t/p/z`, `Iabs`). |
| `--Ek` / `--Pr` / `--Sc` / `--RaT` / `--RaC` / `--Pm` | from file | Override dimensionless parameters (aliases: `--E`, `--PrT`/`--Pr_T`, `--PrC`/`--Pr_C`, `--Ra`/`--Ra_T`, `--Ra_C`/`--Ra_comp`, `--PrMag`). |
| `--no-parameter-prompt` | off | Never prompt interactively for missing dimensionless parameters. |
| `--alpha-map VAL` | `-1` | Chebyshev mapping parameter passed to `modules.py`. |
| `--magnetic-tol VAL` | `1e-300` | Threshold for classifying a run as magnetic. |
| `--cmb-br-ltrunc L` | full | Optional harmonic cutoff for stored CMB $B_r$ surface. |
| `--earth-br-ltrunc L` | `13` | Harmonic cutoff for potential-field Earth-surface $B_r$ extrapolation. |
| `--earth-radius-scale S` | `6371/3480` | Extrapolated Earth surface radius ratio $r_{\text{Earth}} / r_{\text{CMB}}$. |
| `--no-earth-br` | off | Skip Earth-surface $B_r$ extrapolation. |
| `--skip-field-lines` | off | Skip all magnetic field-line tracing. |
| `--field-line-mode MODE` | `shell` | `shell`, `exterior`, or `both` (paired exterior + return branches). |
| `--external-rmax R` | `2.5 * r_cmb` | Outer potential-field tracing radius (in native length units). |
| `--external-nr N` | `96` | Radial samples for exterior potential-field interpolation grid. |
| `--external-closed-only` / `--no-external-closed-only` | closed only | Keep only exterior arcs returning to the CMB, or keep incomplete traces too. |
| `--external-btheta-sign` | `auto` | `auto`, `plus`, or `minus` compatibility option. |
| `--line-seeds N` / `--line-seed-theta N` / `--line-seed-phi N` | `9 × 18` | Seed grid counts for magnetic field-line tracing. |
| `--line-max-steps N` / `--line-step-size H` | `1000` / auto | RK4 step budget and optional fixed step size. |
| `--sequence-first/last/step` | all / `1` | Sequence frame range and stride. |
| `--sequence-subdir NAME` / `--sequence-clear` | `frames` / off | Subdirectory for sequence frames and optional cleanup before writing. |
| `--incremental` / `--cache-dir DIR` / `--force` | off | Reuse cached transforms/diagnostics across reruns or force full recomputation. |
| `--inner-core-only` | off | Append conducting inner-core magnetic fields to an existing bundle. |

*(Note: Leeds does not have `--no-m0-fields` or `--external-lmax`; use `--output` to exclude `_phiavg`/`_nom0` fields when desired.)*

---

## 6. Output Fields & Notes

- **Velocity (19 volumes):** `ur`, `ut`, `up`, `us`, `uz`, `Uabs`, `{ur,ut,up}_{phiavg,nom0}`, `helicity`, `vort_{r,theta,phi,s,z,abs}`.
- **Magnetic (10 volumes, if magnetic):** `Br`, `Bt`, `Bp`, `Babs`, `{Br,Bt,Bp}_{phiavg,nom0}`.
- **Thermal / Composition:** `T`, `T_nom0`, `T_phiavg`, and (when `Comp` is present and `--RaC` is not `0`) `C`, `C_nom0`, `C_phiavg`.
- **Gradients & scalar diagnostics (unless `--no-gradients`):** `grad_{r,theta,phi,s,z}T`, `grad_{r,theta,phi,s,z}T_nom0`, (if `C` present) `grad_{r,theta,phi,s,z}C`, `grad_{r,theta,phi,s,z}C_nom0`, `dthetaT_phiavg`, `dthetaC_phiavg`, `dzup_phiavg`, `advT`, `advC`.
  - Uses periodic central differences in $\phi$, 3-point Lagrange stencils on nonuniform Gauss $\theta$, and regular 3-D Cartesian $\ell = 1$ gradients at $r = 0$ on full-sphere grids.
- **Buoyancy:** `N2`, `N2_nom0` (computed in `float64` when dimensionless parameters are finite).
- **Optional:** `--emf` writes **7** fields (`EMFr`, `EMFt`, `EMFp`, `EMFabs`, `EMFr_fluct`, `EMFt_fluct`, `EMFp_fluct`); `--induction` writes **5** fields (`Ir`, `It`, `Ip`, `Iz`, `Iabs`).
- **Surfaces, lines & JSON:** `Br_CMB_lmax<L>_cmb.f32`, `Br_Earth_lmax<L>_earth.f32`, `B_lines*.json` (with per-point `strength` and `radial_field`), `coordinates.json`, `profiles.json`, `metadata.json`, `conversion_manifest.json`, and `sequence.json` (for sequences).

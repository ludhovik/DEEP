# XSHELLS Converter Guide

`tools/convert_xshells_to_viewer.py` converts **XSHELLS** spectral snapshots (`PolTor` and `ScalarSH` files) into DEEPscope viewer bundles.

For shared viewer features and the common output layout, see [README.md](README.md) and [docs/VIEWER_GUIDE.md](docs/VIEWER_GUIDE.md).

---

## 1. Installation

`convert_xshells_to_viewer.py` reads native XSHELLS files via `pyxshells` and shares `modules.py` (`curl_spat`), so `shtns`, `pyxshells`, `h5py`, `matplotlib`, `numpy`, and `scipy` must be installed in the same Python environment:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-xshells.txt
# Install shtns in the same environment (required by pyxshells and modules.py).
```

---

## 2. Supported Inputs

- **XSHELLS `PolTor` files:** velocity (`fieldU.*`) and magnetic (`fieldB.*`).
- **XSHELLS `ScalarSH` files:** temperature (`fieldT.*`) and composition (`fieldC.*`).
- Discover automatically inside `--folder` using `--tag` and prefix options (`--velocity-prefix`, `--magnetic-prefix`, `--temperature-prefix`, `--composition-prefix`), or pass explicit file paths with `--velocity`, `--magnetic`, `--temperature`, and `--composition`.
- **Single snapshot:** `convert_xshells_to_viewer.py` converts one snapshot per invocation (it does not provide `--sequence-*` flags).
- **Native parameters:** Reads dimensionless numbers from XSHELLS file headers when present (never from folder names); missing parameters prompt interactively unless supplied on the command line or disabled with `--no-parameter-prompt`.

---

## 3. Quick Examples

### Discover files in a folder by tag

```bash
python3 tools/convert_xshells_to_viewer.py \
  --folder /path/to/xshells_run \
  --tag 0001.runname \
  --out public/data_xshells
```

Or via npm:

```bash
npm run convert-xshells -- --folder /path/to/xshells_run --tag 0001.runname --out public/data_xshells
```

### Explicit file paths with paired field lines and EMF/induction

```bash
python3 tools/convert_xshells_to_viewer.py \
  --velocity /path/to/fieldU.0001.run \
  --magnetic /path/to/fieldB.0001.run \
  --temperature /path/to/fieldT.0001.run \
  --field-line-mode both \
  --emf --induction \
  --out public/data_xshells
```

### Selected fields only

```bash
python3 tools/convert_xshells_to_viewer.py \
  --folder /path/to/xshells_run --tag 0001.runname \
  --output ur Br T vort_z \
  --out public/data_xshells_subset
```

---

## 4. CLI Reference

Run `python3 tools/convert_xshells_to_viewer.py --help` for full help.

| Flag | Default | Purpose |
| --- | --- | --- |
| `--folder DIR` / `--tag TAG` | — | Auto-discover `field{U,B,T,C}.<tag>` inside `DIR`. |
| `--velocity` / `--magnetic` / `--temperature` / `--composition PATH` | — | Explicit input file paths (override `--folder`/`--tag`). |
| `--velocity-prefix` / `--magnetic-prefix` / `--temperature-prefix` / `--composition-prefix` | `fieldU` / `fieldB` / `fieldT` / `fieldC` | Custom filename prefixes used with `--folder` + `--tag`. |
| `--out DIR` | `public/data_xshells` | Output bundle directory (staged atomically before publication). |
| `--output FIELD [FIELD ...]` | all | Export only the requested fields (skips unused transforms and diagnostics). |
| `--spectral-lmax L` | `0` (all) | Truncate angular harmonics to $\ell, m \le L$ while keeping the synthesis angular grid. |
| `--nlat N` / `--nphi N` | from `shtns` | Override synthesis angular grid dimensions (must be supplied as a pair). |
| `--downsample-r/theta/phi K` | `1` | Spatial stride in $r$, $\theta$, or $\phi$ (applied after diagnostics). |
| `--geometry MODE` | `auto` | `auto`, `full-sphere`, `shell`, or `conducting-inner-core`. |
| `--fluid-inner-radius R` | auto | Override detected ICB radius. |
| `--no-gradients` | off | Skip scalar gradients (`grad_*`), `N2`/`N2_nom0`, and advection/mean-derivative diagnostics. |
| `--no-m0-fields` | off | Omit `*_phiavg`, `*_nom0`, `grad_*_nom0`, `N2_nom0`, and mean derivatives. |
| `--emf` / `--induction` | off | Export 7 EMF fields (`EMFr/t/p`, `EMFabs`, `EMFr/t/p_fluct`) and/or 5 induction fields (`Ir/t/p/z`, `Iabs`). |
| `--Ek` / `--Pr` / `--Sc` / `--RaT` / `--RaC` / `--Pm` | from headers | Override dimensionless parameters (aliases: `--E`, `--PrT`/`--Pr_T`, `--PrC`/`--Pr_C`, `--Ra`/`--Ra_T`, `--Ra_C`/`--Ra_comp`, `--PrMag`). |
| `--no-parameter-prompt` | off | Never prompt interactively for missing dimensionless parameters. |
| `--cmb-br-ltrunc L` / `--earth-br-ltrunc L` (`13`) / `--earth-radius-scale S` (`6371/3480`) / `--no-earth-br` | — | CMB and extrapolated Earth-surface $B_r$ controls. |
| `--skip-field-lines` / `--field-line-mode MODE` (`shell`) | — | Field-line tracing (`shell`, `exterior`, `both`). |
| `--external-rmax R` / `--external-nr N` (`96`) / `--external-closed-only` / `--no-external-closed-only` / `--external-btheta-sign` | — | Exterior potential-field tracing controls. |
| `--line-seeds N` / `--line-seed-theta N` (`9`) / `--line-seed-phi N` (`18`) / `--line-max-steps N` (`1000`) / `--line-step-size H` | — | Field-line seed grid and RK4 stepping controls. |
| `--incremental` / `--cache-dir DIR` / `--force` | off | Reuse cached transforms/diagnostics across reruns or force full recomputation. |
| `--inner-core-only` | off | Append conducting inner-core magnetic fields to an existing bundle. |

---

## 5. Output Fields & Notes

- **Velocity (19 volumes, if `fieldU` present):** `ur`, `ut`, `up`, `us`, `uz`, `Uabs`, `{ur,ut,up}_{phiavg,nom0}`, `helicity`, `vort_{r,theta,phi,s,z,abs}`.
- **Magnetic (10 volumes, if `fieldB` present):** `Br`, `Bt`, `Bp`, `Babs`, `{Br,Bt,Bp}_{phiavg,nom0}`.
- **Scalars:** `T`, `T_nom0`, `T_phiavg` (if `fieldT` present) and `C`, `C_nom0`, `C_phiavg` (if `fieldC` present and `--RaC` is not `0`).
- **Gradients, diagnostics & buoyancy (unless `--no-gradients`):** `grad_{r,theta,phi,s,z}{T,C}`, `grad_{r,theta,phi,s,z}{T,C}_nom0`, `dtheta{T,C}_phiavg`, `dzup_phiavg`, `advT`, `advC`, and `N2`, `N2_nom0` (when parameters are finite).
- **Optional:** `--emf` writes **7** fields (`EMFr`, `EMFt`, `EMFp`, `EMFabs`, `EMFr_fluct`, `EMFt_fluct`, `EMFp_fluct`); `--induction` writes **5** fields (`Ir`, `It`, `Ip`, `Iz`, `Iabs`).
- **Surfaces, lines & JSON:** `Br_CMB_lmax<L>_cmb.f32`, `Br_Earth_lmax<L>_earth.f32`, `B_lines*.json` (with per-point `strength` and `radial_field`), `coordinates.json`, `profiles.json`, `metadata.json`, and `conversion_manifest.json`.
- **Conducting inner core:** When `fieldB` spans $0 \le r \le r_{\text{CMB}}$ while `fieldU` spans $r_{\text{ICB}} \le r \le r_{\text{CMB}}$, XSHELLS automatically detects `conducting-inner-core` geometry, stores full-core magnetic fields, and keeps fluid-only velocity/scalar domains separate in `metadata.json → field_domains`.

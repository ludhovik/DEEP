# Worked Examples: Download & Conversion Guide

This guide provides reproducible **Linux / WSL / macOS (Bash)** commands to download, verify, extract, and convert published open simulation datasets into DEEPscope bundles. Run all commands from the root of your `DEEP` checkout (the directory containing `tools/` and `requirements-*.txt`).

For converter installation details across all nine supported codes, see [README.md → Converter setup](README.md#converter-setup) and [docs/README.md](docs/README.md).

## Overview of published examples (11)

| # | Example | Code | Published source | Download | Default output folder |
| ---: | --- | --- | --- | --- | --- |
| 1 | Hydrodynamic benchmark (`00040000`) | Rayleigh | [Rayleigh Sample Outputs, Zenodo 13376792](https://zenodo.org/records/13376792) | `benchmark_outputs.zip` (9.02 MB) | `data_rayleigh_benchmark` |
| 2 | Solar tachocline MHD (`50200000`) | Rayleigh | [Matilsky et al., Zenodo 7117669](https://zenodo.org/records/7117669) | `MHD_Case.zip` (1.25 GB) | `data_rayleigh_tachocline` |
| 3 | Hemispherical dynamo (`pm2ra10e7`) | MagIC | [Wu, Zenodo 8036223](https://zenodo.org/records/8036223) | `pub_data.zip` (3.64 GB; shared with #4) | `data_magic_Wu24_2` |
| 4 | Hemispherical dynamo (`pm2ra200e7`) | MagIC | [Wu, Zenodo 8036223](https://zenodo.org/records/8036223) | Same ZIP as #3 | `data_magic_Wu24` |
| 5 | Ganymede ocean (`Flow_Rm1p77_Weber22_deep_T0`) | MagIC | [Cabanes, Gastine & Fournier, Zenodo 16612142](https://zenodo.org/records/16612142) | `MI_Gany.tgz` (19.10 GB; nested `.tgz`) | `data_magic_Weber22` |
| 6 | Jupiter dynamo (`G_a60.*`, Duarte18) | MagIC | [MagIC Jupiter, Edmond, DOI 10.17617/3.1Q](https://doi.org/10.17617/3.1Q) | Direct binary download from Edmond | `data_magic_Duarte18` |
| 7 | Mantle initial condition (`_t00035`) | StagYY | [Langemeyer, Lowman & Tackley (2021), CC0](STAGYY_CONVERTER.md#verified-dataset) | ~153 MB via `download_stagyy_example.py` | `data_stagyy_Langemeyer21` |
| 8 | Tectonic mantle (`PJB6_YS1`, 10 frames) | StagYY | [Mallard et al. (2016), Zenodo 20728077](https://doi.org/10.5281/zenodo.20728077) | `PJB6_YS1.tar.gz` (1.34 GB) | `data_stagyy_Mallard16` |
| 9 | World Builder 3-D plume (initial condition) | ASPECT | [ASPECT GitHub `3d_sphere_plume.vtu`](ASPECT_CONVERTER.md#small-tested-example-a-3-d-mantle-plume-initial-condition) | Single `.vtu` file | `data_aspect_plume` |
| 10 | 3-D spherical-shell convection benchmark | ASPECT | [Euen et al. (2023), DOI 10.7294/22803335](https://doi.org/10.7294/22803335) | `3Dsphericalshell_paper_ASPECT.tar.gz` (7.50 GB) | `data_aspect_A1` |
| 11 | Plate-driven CMB heat-flux history | Dannberg (2024) | [Dannberg et al. (2024), Zenodo 10642097](https://doi.org/10.5281/zenodo.10642097) | `data_package.zip` (3.54 GB) | `data_aspect_dannberg_present` |

*(For verified Calypso and QuICC/EPM dynamo benchmark examples, see [CALYPSO_CONVERTER.md](CALYPSO_CONVERTER.md) and [QUICC_CONVERTER.md](QUICC_CONVERTER.md). File sizes above are decimal bytes rounded for display.)*

---

## 1. Common setup (Examples 1–6: Rayleigh & MagIC)

Set portable workspace variables once in your shell session (override `DEEP_PUBLIC` to write bundles anywhere outside the repository if you prefer):

```bash
DEEP_ROOT="$PWD"
DEEP_PUBLIC="${DEEP_PUBLIC:-$DEEP_ROOT/public}"
DEEP_INPUT="${DEEP_INPUT:-$HOME/Downloads/deepscope_inputs}"
DEEP_CACHE="${DEEP_CACHE:-$HOME/.cache/deepscope}"
MAGIC_ROOT="$DEEP_ROOT/../magic"
MAGIC_PYTHON="$MAGIC_ROOT/python"

mkdir -p "$DEEP_PUBLIC" "$DEEP_INPUT" "$DEEP_CACHE"

python3 -m pip install -r requirements-rayleigh.txt -r requirements-magic.txt

if [ ! -d "$MAGIC_PYTHON/magic" ]; then
    git clone https://github.com/magic-sph/magic.git "$MAGIC_ROOT"
fi
```

- MagIC conversion uses MagIC's pure-Python `MagicGraph` reader (no compiled Fortran solver build is required).
- Rayleigh conversion uses the pure-Python reader bundled in `DEEP`.
- For Examples 7–11, install the converter-specific requirements file (`requirements-stagyy.txt`, `requirements-aspect.txt`, or `requirements-dannberg.txt`) as shown in each converter's guide.

Verify Rayleigh multi-domain checkpoint support:

```bash
python3 tools/convert_rayleigh_to_viewer.py --help
```

The help output includes `--radial-interface-tolerance`, used below for the three-domain solar tachocline checkpoint (default tolerance remains strict for single-domain datasets).

---

## 2. Rayleigh hydrodynamic benchmark

Source: [Rayleigh Sample Outputs (Zenodo 13376792)](https://zenodo.org/records/13376792). Contains velocity, temperature, and pressure (no magnetic field).

Download, verify checksum, and extract:

```bash
curl -fL --retry 5 --continue-at - \
  "https://zenodo.org/api/records/13376792/files/benchmark_outputs.zip/content" \
  -o "$DEEP_INPUT/rayleigh-benchmark_outputs.zip"

(
  cd "$DEEP_INPUT" &&
  printf '%s\n' \
    '2cd4096d4aeee2a95ee7ccc888fc571f  rayleigh-benchmark_outputs.zip' \
    | md5sum -c - &&
  unzip -n rayleigh-benchmark_outputs.zip
)
```

Convert checkpoint `00040000`:

```bash
python3 tools/convert_rayleigh_to_viewer.py \
  --checkpoint "$DEEP_INPUT/benchmark_outputs/Checkpoints/00040000" \
  --out "$DEEP_PUBLIC/data_rayleigh_benchmark" \
  --incremental \
  --cache-dir "$DEEP_CACHE" \
  --skip-field-lines \
  --no-earth-br
```

Expected output: **36 volume fields** on a `48 × 64 × 128` grid (velocity, vorticity, helicity, `T`, `P`, spherical & cylindrical `T` gradients, and scalar diagnostics `dthetaT_phiavg`, `dzup_phiavg`, `advT`). No angular truncation or downsampling is needed for this small dataset.

---

## 3. Rayleigh solar tachocline MHD

Source: [Confinement of the Solar Tachocline by Dynamo Action in the Radiative Interior (Zenodo 7117669)](https://zenodo.org/records/7117669).

Download, verify checksum, and extract:

```bash
mkdir -p "$DEEP_INPUT/rayleigh-tachocline"

curl -fL --retry 5 --continue-at - \
  "https://zenodo.org/api/records/7117669/files/MHD_Case.zip/content" \
  -o "$DEEP_INPUT/rayleigh-tachocline/MHD_Case.zip"

(
  cd "$DEEP_INPUT/rayleigh-tachocline" &&
  printf '%s\n' \
    '806e37071a904460848191d4e4b4dbb5  MHD_Case.zip' \
    | md5sum -c - &&
  unzip -n MHD_Case.zip
)

RAYLEIGH_MHD_CASE="$DEEP_INPUT/rayleigh-tachocline/Case_M"
```

Convert checkpoint `50200000`:

```bash
python3 tools/convert_rayleigh_to_viewer.py \
  --checkpoint "$RAYLEIGH_MHD_CASE/Checkpoints/50200000" \
  --out "$DEEP_PUBLIC/data_rayleigh_tachocline" \
  --incremental \
  --cache-dir "$DEEP_CACHE" \
  --spectral-lmax 128 \
  --radial-interface-tolerance 0.01 \
  --emf --induction \
  --field-line-mode shell \
  --line-seeds 360 \
  --line-max-steps 4000 \
  --no-earth-br
```

Notes:
- Keep `W`, `Z`, `A`, `C`, `T`, `P`, `grid_etc`, `equation_coefficients`, and `main_input` together in the checkpoint folder. Reference density is read from `equation_coefficients` (do not pass `--constant-density`). Native `C` is a magnetic potential, not composition.
- The three radial domains are reconstructed independently. At degree 128, the largest discontinuity across domain interfaces is **0.743% of max `|Bp|`**; `--radial-interface-tolerance 0.01` accepts differences up to 1% and averages duplicated interface rows for visualization (`rayleigh.radial_domains` in `metadata.json` records the measured differences). Gradients and curls right at the interface depend on this averaging.
- Expected output: **58 volume fields** and **364 internal field lines** (the requested 360 seeds snap to a regular `13 × 28` grid). Note that `--spectral-lmax 128` filters angular harmonics from degree 255 to 128 while **retaining the native angular grid** (`190 × 384 × 768`); add `--downsample-theta 3 --downsample-phi 3` (or `2`) if you want smaller exported `.f32` files.

---

## 4. MagIC hemispherical dynamo waves (Wu, Zenodo 8036223)

Source: [Yifan Wu's hemispherical dynamo-wave dataset (Zenodo 8036223)](https://zenodo.org/records/8036223).

Download the shared archive once and selectively extract only the two graphic files and their matching logs (~448 MB extracted):

```bash
curl -fL --retry 5 --continue-at - \
  "https://zenodo.org/api/records/8036223/files/pub_data.zip/content" \
  -o "$DEEP_INPUT/Wu_pub_data.zip"

(
  cd "$DEEP_INPUT" &&
  printf '%s\n' \
    '1ab9a4fe60d4eb247c2c7d40eeaf95b2  Wu_pub_data.zip' \
    | md5sum -c - &&
  unzip -n Wu_pub_data.zip \
    'pub_data_Wu2023/cases/ek3e-5_pm2ra10e7/G_19.pm2ra10e7' \
    'pub_data_Wu2023/cases/ek3e-5_pm2ra10e7/log.pm2ra10e7' \
    'pub_data_Wu2023/cases/ek3e-5_pm2ra200e7/G_19.pm2ra200e7' \
    'pub_data_Wu2023/cases/ek3e-5_pm2ra200e7/log.pm2ra200e7'
)
```

### Case A: `pm2ra10e7`

```bash
python3 tools/convert_magic_to_viewer.py \
  --graph "$DEEP_INPUT/pub_data_Wu2023/cases/ek3e-5_pm2ra10e7/G_19.pm2ra10e7" \
  --magic-python-dir "$MAGIC_PYTHON" \
  --out "$DEEP_PUBLIC/data_magic_Wu24_2" \
  --incremental \
  --cache-dir "$DEEP_CACHE" \
  --spectral-lmax 128 \
  --emf --induction \
  --cmb-br-ltrunc 13 \
  --field-line-mode both \
  --line-seeds 360 \
  --external-rmax 40 \
  --external-nr 192 \
  --line-max-steps 4000
```

### Case B: `pm2ra200e7`

```bash
python3 tools/convert_magic_to_viewer.py \
  --graph "$DEEP_INPUT/pub_data_Wu2023/cases/ek3e-5_pm2ra200e7/G_19.pm2ra200e7" \
  --magic-python-dir "$MAGIC_PYTHON" \
  --out "$DEEP_PUBLIC/data_magic_Wu24" \
  --incremental \
  --cache-dir "$DEEP_CACHE" \
  --spectral-lmax 128 \
  --emf --induction \
  --cmb-br-ltrunc 13 \
  --field-line-mode both \
  --line-seeds 360 \
  --external-rmax 40 \
  --external-nr 192 \
  --line-max-steps 4000
```

Exterior radii (`--external-rmax 40`) are in the simulation's length units. Earth-scaled surface maps (`earth_Br`) represent an Earth-radius display assumption for these generic spherical-shell dynamos; pass `--no-earth-br` if not desired.

---

## 5. MagIC Ganymede motional induction (`Weber22_deep_T0`)

Source: [Cabanes, Gastine & Fournier, Data and software for: Motional induction in Ganymede's ocean (Zenodo 16612142)](https://zenodo.org/records/16612142) (see [arXiv:2603.06305](https://arxiv.org/html/2603.06305v1); "Weber22" names the imposed magnetic-field model).

Download the **19.10 GB** archive and verify its MD5 checksum:

```bash
mkdir -p "$DEEP_INPUT/ganymede"

curl -fL --retry 5 --continue-at - \
  "https://zenodo.org/api/records/16612142/files/MI_Gany.tgz/content" \
  -o "$DEEP_INPUT/MI_Gany.tgz"

(
  cd "$DEEP_INPUT" &&
  printf '%s\n' \
    'ffc0d3a7fceded5e4a5db3dd3e7d617b  MI_Gany.tgz' \
    | md5sum -c -
)
```

`MI_Gany.tgz` contains a nested gzip-compressed tarball (`data/E1e5Ra2e9.tgz`, 3.91 GB). Extract the `Weber22_deep_T0` directory (selective `tar` extraction still scans the full archive):

```bash
tar -xzf "$DEEP_INPUT/MI_Gany.tgz" \
  -C "$DEEP_INPUT/ganymede" \
  data/E1e5Ra2e9.tgz

tar -xzf "$DEEP_INPUT/ganymede/data/E1e5Ra2e9.tgz" \
  -C "$DEEP_INPUT/ganymede/data" \
  E1e5Ra2e9/Weber22_deep_T0

GANYMEDE_CASE="$DEEP_INPUT/ganymede/data/E1e5Ra2e9/Weber22_deep_T0"
```

Convert snapshot `G_7`:

```bash
python3 tools/convert_magic_to_viewer.py \
  --graph "$GANYMEDE_CASE/G_7.Flow_Rm1p77_Weber22_deep_T0" \
  --magic-python-dir "$MAGIC_PYTHON" \
  --out "$DEEP_PUBLIC/data_magic_Weber22" \
  --incremental \
  --cache-dir "$DEEP_CACHE" \
  --spectral-lmax 128 \
  --emf --induction \
  --field-line-mode shell \
  --no-earth-br
```

Notes:
- This converts the total magnetic field stored in the snapshot. It does **not** subtract the motionless-ocean background field (which the paper uses to isolate the ocean's induced signal), and `--induction` exports `curl(u × B)` rather than the full time derivative.
- Shell-only field lines and `--no-earth-br` are appropriate because the simulation combines imposed internal and external magnetic sources.

---

## 6. MagIC Jupiter snapshot (`Duarte18`, Edmond DOI `10.17617/3.1Q`)

Source: [MagIC Jupiter collection on Edmond (DOI 10.17617/3.1Q)](https://doi.org/10.17617/3.1Q) (used in Wicht et al. Jupiter analyses; DataCite metadata at [api.datacite.org/dois/10.17617/3.1q](https://api.datacite.org/dois/10.17617/3.1q)).

Because Edmond's web interface does not expose a static unauthenticated `curl` URL for individual files, download the file in a browser:

1. Open [https://doi.org/10.17617/3.1Q](https://doi.org/10.17617/3.1Q) in your browser.
2. Download the individual binary file `G_a60.vcondInteriorModelRa6e7a13sig02rat090Pm2Pr01ag` (no decompression needed; if you use "Download ZIP", unpack it first).
3. Save it into `$DEEP_INPUT/duarte18/`.

Convert directly (DEEPscope accepts `G_a60.*` names natively — no rename or symlink is required; see [MAGIC_CONVERTER.md](MAGIC_CONVERTER.md)):

```bash
mkdir -p "$DEEP_INPUT/duarte18"
DUARTE_TAG="vcondInteriorModelRa6e7a13sig02rat090Pm2Pr01ag"
DUARTE_GRAPH="$DEEP_INPUT/duarte18/G_a60.$DUARTE_TAG"

python3 tools/convert_magic_to_viewer.py \
  --graph "$DUARTE_GRAPH" \
  --magic-python-dir "$MAGIC_PYTHON" \
  --out "$DEEP_PUBLIC/data_magic_Duarte18" \
  --incremental \
  --cache-dir "$DEEP_CACHE" \
  --spectral-lmax 128 \
  --emf --induction \
  --field-line-mode shell \
  --no-earth-br
```

If this Version 9 archive omits inner-core records after the fluid shell, DEEPscope's built-in compatibility reader validates the complete fluid shell and exports it without inventing missing inner-core data (`inner_core.available = false` in `metadata.json`).

---

## 7. Mantle convection & CMB heat-flux examples (Examples 7–11)

Each mantle/boundary converter guide contains full, checksum-verified download and conversion commands:

### StagYY 3-D mantle convection → [STAGYY_CONVERTER.md](STAGYY_CONVERTER.md)

- **Langemeyer, Lowman & Tackley (2021)** (CC0): genuine `128 × 384 × 64 × 2`-patch mantle initial-condition snapshot (`_t00035`, `_eta00035`, `_vp00035`; ~153 MB). Download with `python3 tools/download_stagyy_example.py --out <dir>` (verifies MD5 checksums, no unzip) and convert with `tools/convert_stagyy_to_viewer.py` (27 volume fields at `64 × 128 × 256` by default, ~227 MB).
- **Mallard et al. (2016) `PJB6_YS1`** ([Zenodo 20728077](https://doi.org/10.5281/zenodo.20728077), CC BY 4.0): ten full 3-D Yin–Yang snapshots (`1.34 GB` archive, MD5 verified) convertible as single frames or a 10-frame sequence. Converter v1.1+ excludes redundant Yin–Yang corners (reconvert older outputs with `--force`).

### ASPECT mantle convection → [ASPECT_CONVERTER.md](ASPECT_CONVERTER.md)

- **World Builder 3-D plume** (LGPL-2.1, pinned commit in the official ASPECT repository): small, directly downloadable `.vtu` initial-condition mesh for quick end-to-end testing.
- **Euen et al. (2023) 3-D spherical-shell convection benchmark** ([DOI 10.7294/22803335](https://doi.org/10.7294/22803335), CC0 1.0): `3Dsphericalshell_paper_ASPECT.tar.gz` (7.50 GB, MD5 verified in the public file index; inspect extracted `.pvd`/`.pvtu` volume paths with `--inspect` before converting).

### Dannberg et al. (2024) CMB heat-flux history → [DANNBERG_HEAT_FLUX.md](DANNBERG_HEAT_FLUX.md)

- **Dannberg et al. (2024)** ([Zenodo 10642097](https://doi.org/10.5281/zenodo.10642097), CC BY 4.0): plate-driven global mantle models providing spherical-harmonic CMB heat-flux maps (`q_CMB`, `q_CMB_anomaly`) over 1000–0 Ma. See [DANNBERG_HEAT_FLUX.md](DANNBERG_HEAT_FLUX.md) for selective extraction of `heat_flux/sph_thermochemical.tar.gz` (and the other 5 models) plus single-frame and `--all-frames` sequence conversion commands. No mantle volume is inferred from these surface maps.

---

## 8. Validate and open converted bundles

Open any converted `data_*` directory (the folder containing `metadata.json` or `sequence.json`, not the raw archive or checkpoint directory) using DEEPscope's **Select primary folder** button.

Rerunning any command with identical inputs and options uses `--incremental` to skip validated unchanged outputs while keeping cached intermediates under `$DEEP_CACHE` (outside published folders).

Validate converted bundles from the `DEEP` repository root:

```bash
python3 - "$DEEP_PUBLIC" <<'PY'
import json
import sys
from pathlib import Path
from tools.viewer_bundle import validate_bundle

root = Path(sys.argv[1])
names = [
    "data_rayleigh_benchmark",
    "data_rayleigh_tachocline",
    "data_magic_Wu24_2",
    "data_magic_Wu24",
    "data_magic_Weber22",
    "data_magic_Duarte18",
]
for name in names:
    folder = root / name
    if not folder.exists():
        print(name, "SKIPPED (not present)")
        continue
    validate_bundle(folder)
    metadata = json.loads((folder / "metadata.json").read_text(encoding="utf-8"))
    print(name, "OK", len(metadata["fields"]), "fields")
PY
```

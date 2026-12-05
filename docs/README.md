# DEEPscope Documentation Index

Welcome to the DEEPscope documentation hub. Use this index to jump directly to viewer instructions, installation, converter manuals, worked examples, deployment, or validation records.

---

## 1. Getting Started & Viewer Guides

| Document | Contents |
| --- | --- |
| [README.md](../README.md) | Overview, quick start, local installation, loading data (local, Figshare, Zenodo, URL), converter setup table, common output format, validation/CI, troubleshooting, and project layout. |
| [docs/VIEWER_GUIDE.md](VIEWER_GUIDE.md) | Complete interactive 3-D viewer manual: controls, keyboard/mouse shortcuts, local view commands, named views, undo/redo, portable `DTV2` view codes, side-by-side comparison, surfaces & slices, isosurfaces, magnetic field lines & $B^2$ tubes, two-dataset mantle+core placement, sequences, Mollweide maps, and PNG/PDF/WebM export. |
| [MOBILE_VIEW.md](../MOBILE_VIEW.md) | Responsive phone/tablet layout, bottom tab bar, touch gestures, and manual `Auto / Desktop / Mobile` layout switcher. |
| [GITHUB_PAGES.md](../GITHUB_PAGES.md) | Hosting on GitHub Pages, `?dataset=` deep links, Figshare/Zenodo publishing, Cloudflare Worker proxy setup & edge caching, and GitHub Actions CI. |

---

## 2. Converter Guides (All 9 Supported Codes)

All converters write the same viewer data contract described in [README.md → Common converted-data contract](../README.md#common-converted-data-contract) and support incremental runs (`--incremental`, `--cache-dir`, `--force`).

### Core / Geodynamo Converters (6)

| Code | Guide | Script | Requirements | Sequences | `--output` |
| --- | --- | --- | --- | --- | --- |
| **Leeds Dynamo Code** | [LEEDS_CONVERTER.md](../LEEDS_CONVERTER.md) | `tools/convert_leeds_to_viewer.py` | `requirements-converters.txt` (+ `shtns`) | Yes | Yes (pruned) |
| **XSHELLS** | [XSHELLS_CONVERTER.md](../XSHELLS_CONVERTER.md) | `tools/convert_xshells_to_viewer.py` | `requirements-xshells.txt` (+ `shtns`) | Single snapshot | Yes (pruned) |
| **MagIC** | [MAGIC_CONVERTER.md](../MAGIC_CONVERTER.md) | `tools/convert_magic_to_viewer.py` | `requirements-magic.txt` (+ MagIC Python) | Yes | Yes (pruned) |
| **Calypso** | [CALYPSO_CONVERTER.md](../CALYPSO_CONVERTER.md) | `tools/convert_calypso_to_viewer.py` | `requirements-calypso.txt` | Yes | Yes (pruned) |
| **QuICC / EPMDynamoCode** | [QUICC_CONVERTER.md](../QUICC_CONVERTER.md) | `tools/convert_quicc_to_viewer.py` | `requirements-quicc.txt` | Yes | Yes (pruned) |
| **Rayleigh** | [RAYLEIGH_CONVERTER.md](../RAYLEIGH_CONVERTER.md) | `tools/convert_rayleigh_to_viewer.py` | `requirements-rayleigh.txt` | Yes | Yes (pruned) |

### Mantle Convection & CMB Boundary Converters (3)

| Code | Guide | Script | Requirements | Sequences | `--output` |
| --- | --- | --- | --- | --- | --- |
| **ASPECT** | [ASPECT_CONVERTER.md](../ASPECT_CONVERTER.md) | `tools/convert_aspect_to_viewer.py` | `requirements-aspect.txt` | Yes (`--all-frames`) | Yes (write filter) |
| **StagYY** | [STAGYY_CONVERTER.md](../STAGYY_CONVERTER.md) | `tools/convert_stagyy_to_viewer.py` | `requirements-stagyy.txt` | Yes (multi `--input`) | Yes (write filter) |
| **Dannberg et al. (2024) CMB heat flux** | [DANNBERG_HEAT_FLUX.md](../DANNBERG_HEAT_FLUX.md) | `tools/convert_dannberg_to_viewer.py` | `requirements-dannberg.txt` | Yes (`--all-frames`) | Surface-only |

### Shared Physics & Field Conventions

| Document | Contents |
| --- | --- |
| [VORTICITY_POLARITY.md](../VORTICITY_POLARITY.md) | Vorticity components (`vort_*`), spherical curl implementation, local vs. CMB-seed magnetic field-line polarity (`radial_field`), and validation checks. |
| [public/assets/README_EARTH_TEXTURE.txt](../public/assets/README_EARTH_TEXTURE.txt) | Bundled Earth texture projection, Greenwich orientation, replacement resolution, and credits. |
| [public/assets/surfaces/CREDITS.txt](../public/assets/surfaces/CREDITS.txt) | Sources, licences, and notes for all bundled planetary/stellar surface maps. |

---

## 3. Worked Examples

| Document | Contents |
| --- | --- |
| [EXAMPLES_DOWNLOAD_AND_CONVERSION.md](../EXAMPLES_DOWNLOAD_AND_CONVERSION.md) | Step-by-step download, conversion, and bundle-validation recipes for published open datasets across Rayleigh, MagIC, StagYY, ASPECT, and Dannberg et al. (2024). |

---

## 4. Validation, Changelogs & Historical Notes

| Document | Status & Scope |
| --- | --- |
| [BUILD_VALIDATION.md](../BUILD_VALIDATION.md) | Current test/CI summary (319 viewer tests, 219 converter tests, GitHub Actions CI) plus chronological build & verification log. |
| [CONVERTER_CHANGELOG.md](../CONVERTER_CHANGELOG.md) | Converter package changelog, per-converter version numbers, and feature history. |
| [CONVERTER_VALIDATION.md](../CONVERTER_VALIDATION.md) | Historical converter validation log (v3.0–v3.5); see `BUILD_VALIDATION.md` for current test counts. |
| [LEEDS_XSHELLS_OUTPUT_PARITY_NOTES.md](../LEEDS_XSHELLS_OUTPUT_PARITY_NOTES.md) | Historical v3.0 Leeds/XSHELLS parity notes (corrected); see `LEEDS_CONVERTER.md` and `XSHELLS_CONVERTER.md` for current behaviour. |
| [OUTPUT_FIELD_COMPARISON.txt](../OUTPUT_FIELD_COMPARISON.txt) | Plain-text summary companion to `LEEDS_XSHELLS_OUTPUT_PARITY_NOTES.md`. |
| [V2_RELEASE_NOTES.md](../V2_RELEASE_NOTES.md) | Historical v2.0 release notes (Leeds full-sphere radial-power handling). |
| [V3_RELEASE_NOTES.md](../V3_RELEASE_NOTES.md) | Historical v3.0 release notes (Leeds/XSHELLS converter parity). |
| [WEB_RELEASE_NOTES.md](../WEB_RELEASE_NOTES.md) | Historical viewer web release notes. |

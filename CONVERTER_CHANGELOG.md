# Changelog

## Current converter versions

Each converter records its own `converter_version` in `metadata.json`:

| Converter | Script | `converter_version` |
| --- | --- | --- |
| Leeds Dynamo Code | `tools/convert_leeds_to_viewer.py` | `3.6.0` |
| XSHELLS | `tools/convert_xshells_to_viewer.py` | `3.6.0` |
| MagIC | `tools/convert_magic_to_viewer.py` | `3.6.0` |
| Calypso | `tools/convert_calypso_to_viewer.py` | `3.7.2` |
| QuICC / EPMDynamoCode | `tools/convert_quicc_to_viewer.py` | `1.1.0` |
| Rayleigh | `tools/convert_rayleigh_to_viewer.py` | `1.1.0` |
| StagYY | `tools/convert_stagyy_to_viewer.py` | `1.1.0` |
| ASPECT | `tools/convert_aspect_to_viewer.py` | `1.0.0` |
| Dannberg et al. (2024) CMB heat flux | `tools/convert_dannberg_to_viewer.py` | `1.0.0` |

## Recent additions (post-3.8.0)

- **New converters:** Added pure-Python/VTK/StagPy converters for **QuICC / EPMDynamoCode** (`WLFl`/`WLFm` full sphere & `SLFl`/`SLFm` shell), **Rayleigh** (`Spherical_3D` & single-/multi-domain v2 Chebyshev checkpoints), **ASPECT** (3-D spherical `.vtu`/`.pvtu`/`.pvd`), **StagYY** (legacy binary Yin–Yang mantle volumes, v1.1 redundant-corner removal), and **Dannberg et al. (2024)** CMB heat-flux spherical-harmonic maps.
- **Vorticity & local field-line polarity:** Added 6 relative-vorticity fields (`vort_r/theta/phi/s/z/abs`) across all 6 dynamo converters and per-vertex `radial_field` polarity sampling along traced field lines (`VORTICITY_POLARITY.md`).
- **Cylindrical gradients, mean derivatives & scalar advection:** Added `grad_s*`, `grad_z*` (and `_nom0`), `dthetaT/C_phiavg`, `dzup_phiavg`, `advT`, and `advC` across the 6 dynamo converters (and mantle equivalents in ASPECT/StagYY), plus Cartesian `r=0` gradient handling on full spheres.
- **Selective export & native parameters:** Added `--output FIELD [FIELD ...]` across all 8 volume converters, native metadata parameter reading with `--no-parameter-prompt`, and Leeds `--skip-inner-core-data`.
- **MagIC compatibility & CI:** Added direct `G_a<N>.TAG` support, Version 9 fluid-shell compatibility reader (when IC records are absent), SciPy 1.14+ `interp2d` import guard in `modules.py`, and GitHub Actions CI running all 219 converter tests (`npm run test-converters`).

## Separate spectral cutoff and sampling

- Keep the no-cutoff reconstruction grid when applying `--spectral-lmax` in
  Leeds, XSHELLS, MagIC, Calypso, QuICC and both Rayleigh input paths.
- Use the existing `--downsample-r`, `--downsample-theta` and
  `--downsample-phi` options for output-grid reduction. No new input option.
- Record synthesis/output grid dimensions separately. Cutoff-only exports now
  have the same volume byte count as no-cutoff exports. Reconvert to obtain
  the new grid; changing a viewer setting cannot restore the lost samples.
- Preserve QuICC radial sampling as well as its angular sampling during cutoff.

## 3.8.0

- Add an explicit thermal-only policy for `--RaC 0`: avoid composition
  synthesis where possible, omit all composition volumes/gradients/profiles,
  retain thermal N2, and reject contradictory selected-output requests.
- Make incremental thermal-only reconversion remove old managed composition
  binaries without removing the saved dataset view.
- Standardize viewer scalars across every converter: `T` is
  temperature/codensity and `C` is composition.
- Make unsuffixed derived fields the complete `m=0`-included quantity and use
  `_nom0` exclusively for the non-axisymmetric part, including gradients and
  `N2`.
- Give every volume a filename identical to its metadata field name. Normal
  incremental reconversion removes obsolete managed volumes and preserves the
  dataset `view.DTV2`; legacy view fields migrate when opened with a new bundle.

## 3.7.2

- Support Calypso full-sphere half-Chebyshev grids and their separate centre
  node, including the native explicit-grid ICB=0 convention.
- Read merged binary `.fsb` and native block-compressed `.fsb.gz` restarts,
  validating both byte orders, MPI node/byte stacks, block sizes and CRCs.
- Distinguish restart filename indices from solver timestep numbers in
  discovery, sequence selection and metadata.
- Validate the supplied 48-rank full-sphere restart, with analytic binary
  fixtures for centre reconstruction, diagnostics and incremental reuse.

## 3.7.1

- Speed up the shared Leeds, XSHELLS, MagIC and Calypso line tracer by preparing
  longitude spacing once per operation and sharing interpolation weights
  across Br/Bt/Bp. Retain the reference interpolation and RK4 arithmetic.
- Report stage, seed and integration-step progress every five seconds, with
  elapsed times and explicit messages for cache saving and publication checks.
- Serialize large line files in one encoding pass, preserving JSON values and
  strict validation before publication.
- Preserve return-connection labels in the combined line file on cache hits,
  keeping it consistent with the separately exported exterior records.
- Test exact coordinate/strength equivalence, seam/boundary handling, grid
  replacement, progress and Ctrl+C recovery with existing calculation caches.

## 3.7.0

- Add a Calypso merged ASCII/gzip spectral restart converter using NumPy/SciPy.
  Restore native MPI ordering, Schmidt harmonics, P/T/P-prime vector fields,
  folded longitude symmetry, centre samples and stored core magnetic domains.
- Share MagIC's output controls and physical-field pipeline: diagnostics,
  spectral cutoff, downsampling, maps, paired field lines and incremental reuse.
- Derive Calypso N2 from native equation coefficients; retain modified Rayleigh
  numbers under their own names. Validate source/control agreement and reject
  unsupported layouts before publishing output.
- Add shell benchmark and independent physical-snapshot validation, plus
  analytic full-sphere/core, cache reuse, sequence and rollback tests.
- Full-sphere production-file validation awaits a supplied native example.

## 3.6.0

- Detect separate Leeds `icr`/`icBP`/`icBT` data, including padded NetCDF arrays
  and marked regular coefficients, and extend magnetic volumes below the ICB.
- Add `--inner-core-only` to all three converters. Verify source/output hashes
  and reuse existing outer-core samples, field lines, profiles and saved views;
  no calculation cache is needed for this additive update. Sequences retain
  their per-frame views and refresh the first-frame copy at the root.
- Record magnetic and fluid radial support for all three source formats.
  MagIC rejects incomplete core vectors and core radii outside its ICB.
- Keep shared ICB samples from the outer core and preserve native core radii;
  no potential continuation is substituted for unavailable inner-core data.

## 3.5.0

- Add opt-in `--incremental` conversion to Leeds, XSHELLS and MagIC. Verify
  source, option, code, backend and output fingerprints before skipping a
  complete unchanged bundle.
- Cache selected native transforms/readers, gradients, diagnostics, surface
  synthesis and field-line calculations losslessly at their working precision.
  Changed conversions reuse matching calculations; viewer `.f32` files are
  never substituted for native data. Corrupt entries are recomputed.
- Store disposable caches outside published data, with `--cache-dir` for
  placement and `--incremental --force` for a full refresh. An existing bundle
  without a cache needs one initial calculation pass.
- Reuse unchanged Leeds and MagIC sequence frames while preserving root and
  frame views, validated staging and previous-output backups.
- Preserve tracing status counts and internal/exterior pairing metadata on
  cache hits. Normalize XSHELLS transform array layout so fresh and cached
  calculations give identical exported values.

## 3.4.2

- Remove the duplicate `C_nom0` and `Comp_nom0` fields and physical output
  files from all three converters; retain `Cnom0` and `Compnom0`.
- Remove the duplicate menu choices when loading older primary or secondary
  datasets, including aliases-only bundles. Translate old saved-view field
  selections to the canonical names without changing scientific values.

## 3.4.0

- Support `--spectral-lmax` in Leeds, XSHELLS and MagIC. Default 0 retains all
  source degrees; the Leeds default changes from 128 to 0.
- Reduce the angular synthesis grid with the retained degree. Preserve scalar
  means, radial samples and XSHELLS boundary/ghost coefficients. MagIC projects
  physical graphic samples using scalar and vector spherical harmonics.
- Resolve bundled `modules.py` for direct XSHELLS script invocation. Read and
  validate native angular layouts before sharing transforms; copy retained
  coefficients directly without pyxshells 2.8's NumPy 2-incompatible copy helper.
- In `both` mode, trace an additional internal branch from each closed exterior
  arc's return footpoint, using the actual simulation B in the same direction.
  Report boundary mismatches instead of fabricating connections.
- Group each original internal line, exterior arc and return branch for viewer
  stride selection. Existing bundles require reconversion for return branches.
- Add harmonic, coefficient-remapping, dipole-connection and synthetic export
  tests; record effective cutoffs and return-connection counts in metadata.

## 3.3.1

- Cluster exterior radial samples near the CMB and choose automatic tracing
  steps from the CMB radius and retained degree, across all three converters.
- Grow automatic steps farther from the CMB so long arcs remain practical.
- Refine short returning arcs instead of rejecting them for insufficient height.
- Tolerate roundoff at interpolation boundaries and preserve paired CMB seeds
  exactly, with termination and skipped-seed counts in export metadata.
- Add large-domain dipole, mixed-degree convergence and synthetic MagIC export
  regressions. Clarify absolute-radius units and the default `2.5*r_cmb` limit.

## 3.2.0

- Fixed the exterior SHTns spheroidal sign analytically to
  `S_lm = -Q_lm/(l+1)` for current-free potential continuation.
- Removed appearance-based automatic sign selection; `auto` now means the
  documented analytic minus sign.
- Launch exterior integration exactly on the CMB instead of adding a radial
  offset segment.
- In `--field-line-mode both`, pair exterior seeds with the actual traced CMB
  intersections of internal lines and record shared line identifiers.
- Define polarity as the sign of `Br` at the starting CMB footpoint: positive is
  outward and negative is inward.
- Add analytic axial-dipole tests for all three continuations, the RK4 field-line
  invariant, exact CMB endpoints, polarity, and internal/exterior seed pairing.

## 3.0.0

- Aligned Leeds and XSHELLS canonical viewer fields and metadata contract.
- Added optional `--emf` and `--induction` output to both converters.
- Corrected the EMF radial component to `u_theta B_phi - u_phi B_theta`.
- Both converters now use the requested vector `modules.curl_spat` implementation.
- Added common `EMFabs`, `Iabs`, `us`, `uz`, helicity, m=0-removed fields, and phi averages.
- Standardized scalar gradients as physical spherical components.
- Separated Leeds full-radius transform geometry from physical fluid geometry.
- Added automatic Leeds detection of a shell with a conducting inner core when velocity is zero in an inner interval and magnetic field is present there.
- Added spatial validation and a three-point ICB stencil buffer.
- Preserved magnetic fields inside conducting inner cores while masking fluid-only outputs there.
- Restricted shell field-line tracing to the fluid domain.
- Added XSHELLS verification that B is nonzero below the fluid ICB.
- Preserved XSHELLS CMB/Earth fields and shell/exterior field-line functionality.
- Added regression and smoke-test documentation.

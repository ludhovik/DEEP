# Leeds / XSHELLS converter parity notes

> **Note:** This document originated with converter v3.0.0 to track Leeds / XSHELLS output parity and has been corrected to match current CLI options and exported field names. For complete, current instructions see [LEEDS_CONVERTER.md](LEEDS_CONVERTER.md) and [XSHELLS_CONVERTER.md](XSHELLS_CONVERTER.md).

Both the Leeds and XSHELLS converters agree at the viewer-output level for shared diagnostics.

## Shared base volume fields

Both converters write these canonical field names when the corresponding input data are present:

- velocity & vorticity: `ur`, `ut`, `up`, `us`, `uz`, `Uabs`, `helicity`, `vort_r`, `vort_theta`, `vort_phi`, `vort_s`, `vort_z`, `vort_abs`
- velocity `m=0` helpers (unless `--no-m0-fields` is used): `ur_phiavg`, `ut_phiavg`, `up_phiavg`, `ur_nom0`, `ut_nom0`, `up_nom0`
- magnetic: `Br`, `Bt`, `Bp`, `Babs`
- magnetic `m=0` helpers (unless `--no-m0-fields` is used): `Br_phiavg`, `Bt_phiavg`, `Bp_phiavg`, `Br_nom0`, `Bt_nom0`, `Bp_nom0`
- optional EMF with `--emf` (7 fields): `EMFr`, `EMFt`, `EMFp`, `EMFabs`, `EMFr_fluct`, `EMFt_fluct`, `EMFp_fluct`
- optional induction with `--induction` (5 fields): `Ir`, `It`, `Ip`, `Iz`, `Iabs`
- buoyancy: full `N2` and non-axisymmetric `N2_nom0` when scalar fields and parameters are sufficient
- spherical and cylindrical scalar gradients (`grad_r/theta/phi/s/z` and `*_nom0`), mean derivatives (`dthetaT_phiavg`, `dthetaC_phiavg`, `dzup_phiavg`), and scalar advection (`advT`, `advC`) unless `--no-gradients` is used
- CMB and Earth-surface `Br` products when magnetic field and truncation options are enabled

Scalar mapping:

- Leeds native `C` (codensity) and XSHELLS `fieldT` (temperature) are written as canonical `T`.
- Composition (`Comp` in Leeds, `fieldC` in XSHELLS) is written as canonical `C` in both converters.

## Optional diagnostics

`--emf` and `--induction` are disabled by default in both converters.

`--induction` computes `u × B` internally because `curl(u × B)` needs it, but EMF files are written only if `--emf` is also requested.

## Leeds `r=0` geometry classification

The Leeds converter does not classify a state as a full fluid sphere from `r[0] = 0` alone.

When the radial grid includes zero, the converter checks whether velocity coefficients are zero over a leading radial block while magnetic coefficients are finite there. In that case it classifies the state as:

```text
spherical_shell_conducting_inner_core
```

rather than:

```text
full_fluid_sphere
```

Velocity and scalar fields are transformed only on the fluid shell and embedded as zero in the conducting inner core (excluded from viewer interpolation via field domain metadata). The magnetic field is retained inside the conducting inner core.

Relevant options:

```bash
--geometry auto|full-sphere|shell|conducting-inner-core
--full-sphere                  # force full-fluid-sphere mode (alias: --no-inner-core)
--conducting-inner-core        # force shell + conducting inner core mode
--fluid-inner-radius RICB      # manually set the fluid ICB radius if auto-detection is ambiguous
--flow-zero-rel-tol TOL        # relative zero-flow detection tolerance (default 1e-10)
--flow-zero-abs-tol TOL        # absolute zero-flow detection tolerance (default 0.0)
```

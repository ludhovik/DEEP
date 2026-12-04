#!/usr/bin/env python3
"""
Convert a Leeds spherical-dynamo spectral state file into the binary files read by
this local Three.js viewer.

This script expects `modules.py` to provide the spherical-shell routines:

    load_state
    PolTor_to_spat
    SH_to_spat
    SH_to_spat_nom0
    gradient_spat

For Leeds full-sphere states, the bundled v2 module also provides:

    PolTor_to_spat_fullsphere
    SH_to_spat_fullsphere
    SH_to_spat_nom0_fullsphere

It writes:

    public/data/metadata.json
    public/data/<field>_volume.f32
    public/data/B_lines.json                optional magnetic field lines
    public/data/profiles.json               1-D radial profiles, including N2

The browser assumes all 3-D fields are flattened in C order as:

    field[ir, itheta, iphi]

where theta is colatitude and phi is longitude.
"""

from __future__ import annotations

try:
    from output_selection import OutputSelection, COMPOSITION, add_output_argument, cylindrical_gradient
except ImportError:
    from tools.output_selection import OutputSelection, COMPOSITION, add_output_argument, cylindrical_gradient

import argparse
import glob
import importlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

try:
    from conversion_cache import add_incremental_arguments, cached_calculation, run_conversion
except ImportError:
    from tools.conversion_cache import add_incremental_arguments, cached_calculation, run_conversion

try:
    from converter_parameters import resolve_parameters, read_netcdf_attributes, PARAMETER_SPECS
except ImportError:
    from tools.converter_parameters import resolve_parameters, read_netcdf_attributes, PARAMETER_SPECS

import numpy as np

try:
    from scalar_diagnostics import default_diagnostic_names, iter_scalar_diagnostics, scalar_diagnostic_metadata
except ImportError:
    from tools.scalar_diagnostics import default_diagnostic_names, iter_scalar_diagnostics, scalar_diagnostic_metadata

try:
    from field_line_progress import TraceProgress
except ImportError:
    from tools.field_line_progress import TraceProgress

try:
    from spectral_truncation import nonnegative_lmax
except ImportError:
    from tools.spectral_truncation import nonnegative_lmax

try:
    from viewer_bundle import ViewerSampling, bundle_path, write_f32, write_field_lines
except ImportError:
    from tools.viewer_bundle import ViewerSampling, bundle_path, write_f32, write_field_lines


EARTH_RADIUS_KM = 6371.0
CMB_RADIUS_KM = 3480.0
DEFAULT_EARTH_RADIUS_SCALE = EARTH_RADIUS_KM / CMB_RADIUS_KM
DEFAULT_EARTH_BR_LMAX = 13
CONVERTER_PACKAGE_VERSION = "3.6.0"


# -----------------------------------------------------------------------------
# Path / parsing helpers
# -----------------------------------------------------------------------------


def resolve_parameter_values(path: str, args: argparse.Namespace, prompt_missing: bool = True) -> dict[str, float]:
    return resolve_parameters(read_netcdf_attributes(path), args, str(path), prompt_missing)


def append_parameter_overrides(cmd: list[str], args: argparse.Namespace) -> None:
    """Forward explicitly resolved parameter values to subprocess conversion."""
    for name in PARAMETER_SPECS:
        value = getattr(args, name, None)
        if value is not None and np.isfinite(value):
            cmd += [f"--{name}", str(value)]


def parse_state_number(path: str) -> int:
    match = re.search(r"state(\d+)\.cdf\.dat", Path(path).name)
    return int(match.group(1)) if match else -1


def latest_state_file(folder: str, pattern: str = "state*.cdf.dat") -> str:
    files = glob.glob(os.path.join(folder, pattern))
    if not files:
        raise FileNotFoundError(f"No files matching {pattern!r} in {folder!r}")
    return max(files, key=parse_state_number)



def list_state_files(folder: str, pattern: str = "state*.cdf.dat") -> list[str]:
    files = glob.glob(os.path.join(folder, pattern))
    if not files:
        raise FileNotFoundError(f"No files matching {pattern!r} in {folder!r}")
    return sorted(files, key=parse_state_number)


def choose_regular_seed_grid(total_seeds: int) -> tuple[int, int]:
    """Choose an approximately regular theta/phi seed grid for about total_seeds points."""
    total = max(1, int(total_seeds))
    # For a spherical lon/lat grid, roughly twice as many longitudes as colatitudes
    # gives a visually regular sampling. For 360 this gives 13 x 28 ~= 364.
    ntheta = max(2, int(round(math.sqrt(total / 2.0))))
    nphi = max(4, int(math.ceil(total / ntheta)))
    return ntheta, nphi


def add_modules_dir(modules_dir: str | None) -> None:
    """Make the user's modules.py importable."""
    if modules_dir:
        sys.path.insert(0, str(Path(modules_dir).expanduser().resolve()))

    # Also try the current directory and the script directory.
    sys.path.insert(0, str(Path.cwd()))
    sys.path.insert(0, str(Path(__file__).resolve().parent))


# -----------------------------------------------------------------------------
# Array helpers
# -----------------------------------------------------------------------------


def as_scalar_int(x: Any, name: str) -> int:
    try:
        return int(np.asarray(x).item())
    except Exception as exc:
        raise ValueError(f"Could not convert {name}={x!r} to int") from exc


def as_r_theta_phi(arr: np.ndarray, nr: int, ntheta: int | None = None, nphi: int | None = None) -> np.ndarray:
    """
    Return a C-contiguous array shaped as (nr, ntheta, nphi).

    The transform functions used by the user's plotting workflow normally return
    this order already. This helper only catches a few common accidental orders.
    """
    arr = np.asarray(arr)

    if arr.ndim != 3:
        raise ValueError(f"Expected a 3-D array, got shape {arr.shape}")

    if arr.shape[0] == nr:
        out = arr
    elif arr.shape[-1] == nr:
        # Common Fortran-ish output: (theta, phi, r) or (phi, theta, r).
        # We can only safely move r to the front; theta/phi are inferred below.
        out = np.moveaxis(arr, -1, 0)
    else:
        raise ValueError(
            f"Cannot identify radial dimension nr={nr} in array shape {arr.shape}. "
            "Please transpose explicitly in convert_leeds_to_viewer.py."
        )

    if ntheta is not None and nphi is not None and out.shape != (nr, ntheta, nphi):
        raise ValueError(
            f"Expected shape {(nr, ntheta, nphi)}, got {out.shape}. "
            "The theta/phi order may need transposing."
        )

    return np.ascontiguousarray(out, dtype=np.float64)


def full_sphere_center_mask(r: np.ndarray, tolerance: float) -> np.ndarray:
    """Return the radial mask corresponding to the coordinate-singular centre."""
    rr = np.asarray(r, dtype=np.float64)
    scale = max(1.0, float(np.nanmax(np.abs(rr))))
    return np.abs(rr) <= float(tolerance) * scale


def spectral_radial_absmax(*coefficients: np.ndarray | None) -> np.ndarray:
    """Return the maximum spectral amplitude at each radial grid point."""
    profiles: list[np.ndarray] = []
    nr: int | None = None
    for coeff in coefficients:
        if coeff is None:
            continue
        arr = np.asarray(coeff)
        if arr.ndim < 1:
            continue
        if nr is None:
            nr = int(arr.shape[-1])
        elif int(arr.shape[-1]) != nr:
            raise ValueError(
                "Spectral fields used for geometry detection have different radial sizes."
            )
        axes = tuple(range(arr.ndim - 1))
        profiles.append(np.nanmax(np.abs(arr), axis=axes))

    if nr is None:
        return np.zeros(0, dtype=np.float64)
    if not profiles:
        return np.zeros(nr, dtype=np.float64)
    return np.maximum.reduce([np.asarray(p, dtype=np.float64) for p in profiles])


def first_sustained_active_index(
    profile: np.ndarray,
    threshold: float,
    minimum_run: int = 2,
) -> int | None:
    """Find the first radius followed by a sustained non-zero radial region."""
    values = np.asarray(profile, dtype=np.float64)
    active = np.isfinite(values) & (values > float(threshold))
    run = max(1, int(minimum_run))
    if values.size < run:
        return int(np.flatnonzero(active)[0]) if np.any(active) else None
    for index in range(0, values.size - run + 1):
        if np.all(active[index:index + run]):
            return int(index)
    hits = np.flatnonzero(active)
    return int(hits[0]) if hits.size else None


def infer_leeds_geometry(
    r: np.ndarray,
    uP: np.ndarray | None,
    uT: np.ndarray | None,
    BP: np.ndarray | None,
    BT: np.ndarray | None,
    *,
    center_tolerance: float,
    magnetic_tolerance: float,
    flow_zero_relative_tolerance: float,
    flow_zero_absolute_tolerance: float,
    minimum_inner_core_points: int,
    minimum_inner_core_radius_fraction: float,
    requested_geometry: str = "auto",
    fluid_inner_radius: float | None = None,
) -> dict[str, Any]:
    """Separate radial transform geometry from the physical fluid domain.

    A Leeds state can include ``r=0`` either because the fluid occupies a full
    sphere or because the magnetic field is continued through a conducting solid
    inner core.  The regular full-radius transform is selected from the radial
    grid, while the physical fluid geometry is inferred independently from a
    leading zero-velocity interval and magnetic field inside that interval.
    """
    rr = np.asarray(r, dtype=np.float64)
    if rr.ndim != 1 or rr.size < 2:
        raise ValueError("The Leeds radial grid must be one-dimensional with at least two points.")
    if not np.all(np.diff(rr) > 0.0):
        raise ValueError("The Leeds radial grid must increase strictly.")

    if requested_geometry not in {"auto", "full-sphere", "shell", "conducting-inner-core"}:
        raise ValueError(f"Unsupported geometry mode {requested_geometry!r}.")

    center_mask = full_sphere_center_mask(rr, center_tolerance)
    grid_includes_center = bool(np.any(center_mask))
    transform_fullsphere = grid_includes_center

    velocity_profile = spectral_radial_absmax(uP, uT)
    magnetic_profile = spectral_radial_absmax(BP, BT)
    velocity_scale = float(np.nanmax(velocity_profile)) if velocity_profile.size else 0.0
    magnetic_scale = float(np.nanmax(magnetic_profile)) if magnetic_profile.size else 0.0
    flow_threshold = max(
        float(flow_zero_absolute_tolerance),
        float(flow_zero_relative_tolerance) * max(velocity_scale, 0.0),
    )
    magnetic_present = bool(magnetic_scale > float(magnetic_tolerance))

    if requested_geometry == "full-sphere" and not grid_includes_center:
        raise ValueError(
            "--geometry full-sphere was requested, but the radial grid does not include r=0."
        )

    explicit_boundary = fluid_inner_radius is not None
    if explicit_boundary:
        target = float(fluid_inner_radius)
        if target < rr[0] - 1.0e-12 or target > rr[-1] + 1.0e-12:
            raise ValueError(
                f"--fluid-inner-radius={target} lies outside [{rr[0]}, {rr[-1]}]."
            )
        fluid_inner_index = int(np.argmin(np.abs(rr - target)))
        inferred_from = "explicit_fluid_inner_radius"
        first_active_index = None
    elif not grid_includes_center:
        # A shell-only radial grid starts directly at the ICB.
        fluid_inner_index = 0
        first_active_index = 0
        inferred_from = "radial_grid_starts_at_fluid_inner_boundary"
    else:
        first_active_index = first_sustained_active_index(
            velocity_profile,
            flow_threshold,
            minimum_run=2,
        )
        leading_zero_count = int(first_active_index) if first_active_index is not None else rr.size

        # For a no-slip ICB the boundary point itself has zero velocity.  Place
        # the fluid boundary at the last leading zero point, rather than at the
        # first non-zero point outside it.
        candidate_index = max(0, int(first_active_index) - 1) if first_active_index is not None else 0
        candidate_radius_fraction = float(rr[candidate_index] / rr[-1]) if rr[-1] != 0.0 else 0.0
        resolved_inner_region = bool(
            first_active_index is not None
            and leading_zero_count >= max(2, int(minimum_inner_core_points))
            and candidate_index > 0
            and candidate_radius_fraction >= float(minimum_inner_core_radius_fraction)
        )
        if resolved_inner_region:
            fluid_inner_index = candidate_index
            inferred_from = "leading_zero_velocity_region"
        else:
            fluid_inner_index = 0
            inferred_from = (
                "velocity_zero_everywhere_geometry_unresolved"
                if first_active_index is None
                else "no_resolved_zero_velocity_inner_region"
            )

    if not grid_includes_center:
        physical_geometry = "spherical_shell"
        has_inner_core = True
        r_icb = float(rr[0])
    elif requested_geometry == "full-sphere":
        physical_geometry = "full_fluid_sphere"
        fluid_inner_index = 0
        has_inner_core = False
        r_icb = float(rr[0])
        inferred_from = "forced_full_sphere"
    elif requested_geometry in {"shell", "conducting-inner-core"}:
        if fluid_inner_index <= 0:
            raise ValueError(
                f"--geometry {requested_geometry} requires a detectable zero-flow inner region "
                "or an explicit --fluid-inner-radius."
            )
        physical_geometry = "spherical_shell"
        has_inner_core = True
        r_icb = float(rr[fluid_inner_index])
        inferred_from = f"forced_{requested_geometry.replace('-', '_')}"
    elif fluid_inner_index > 0:
        physical_geometry = "spherical_shell"
        has_inner_core = True
        r_icb = float(rr[fluid_inner_index])
    else:
        physical_geometry = "full_fluid_sphere"
        has_inner_core = False
        r_icb = float(rr[0])

    inner_stop = max(0, int(fluid_inner_index))
    magnetic_inside = bool(
        grid_includes_center
        and has_inner_core
        and magnetic_present
        and inner_stop > 0
        and magnetic_profile.size == rr.size
        and float(np.nanmax(magnetic_profile[:inner_stop])) > float(magnetic_tolerance)
    )
    has_conducting_inner_core = bool(
        grid_includes_center
        and has_inner_core
        and magnetic_inside
        and requested_geometry != "shell"
    )

    if requested_geometry == "conducting-inner-core" and not magnetic_inside:
        raise ValueError(
            "--geometry conducting-inner-core was requested, but no magnetic field was "
            "detected inside the inferred inner-core interval."
        )
    if requested_geometry == "conducting-inner-core" or has_conducting_inner_core:
        physical_geometry = "spherical_shell_conducting_inner_core"
        has_conducting_inner_core = True

    return {
        "grid_includes_center": grid_includes_center,
        "transform_fullsphere": transform_fullsphere,
        "transform_geometry": "regular_full_radius" if transform_fullsphere else "shell_radial_grid",
        "physical_geometry": physical_geometry,
        "full_sphere": bool(physical_geometry == "full_fluid_sphere"),
        "has_inner_core": bool(has_inner_core),
        "has_conducting_inner_core": bool(has_conducting_inner_core),
        "fluid_inner_index": int(fluid_inner_index),
        "r_icb": float(r_icb),
        "classification_method": inferred_from,
        "velocity_radial_absmax": velocity_profile,
        "magnetic_radial_absmax": magnetic_profile,
        "velocity_absmax": velocity_scale,
        "magnetic_absmax": magnetic_scale,
        "flow_zero_threshold": float(flow_threshold),
        "magnetic_inside_inner_core": magnetic_inside,
        "first_sustained_active_velocity_index": (
            None if first_active_index is None else int(first_active_index)
        ),
        "minimum_inner_core_radius_fraction": float(minimum_inner_core_radius_fraction),
    }


def zero_inside_fluid_boundary(arr: np.ndarray, fluid_inner_index: int) -> np.ndarray:
    """Return a copy with the solid inner-core interval set to zero."""
    out = np.ascontiguousarray(np.asarray(arr, dtype=np.float64).copy())
    if int(fluid_inner_index) > 0:
        out[: int(fluid_inner_index), ...] = 0.0
    return out


def embed_fluid_radial_field(
    arr_fluid: np.ndarray,
    nr_total: int,
    fluid_inner_index: int,
) -> np.ndarray:
    """Embed a fluid-shell field onto a full-radius master grid with zero in the solid."""
    values = np.asarray(arr_fluid, dtype=np.float64)
    expected = int(nr_total) - int(fluid_inner_index)
    if values.shape[0] != expected:
        raise ValueError(
            f"Fluid radial field has {values.shape[0]} levels; expected {expected}."
        )
    out = np.zeros((int(nr_total),) + values.shape[1:], dtype=np.float64)
    out[int(fluid_inner_index):] = values
    return np.ascontiguousarray(out)


REGULAR_RADIAL_REPRESENTATION = "regular_r_power_g_x"
CONVENTIONAL_RADIAL_REPRESENTATION = "conventional_r_coefficient"


def _decode_netcdf_attribute(value: Any, default: Any = None) -> Any:
    if value is None:
        return default
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    arr = np.asarray(value)
    if arr.size == 0:
        return default
    item = arr.reshape(-1)[0]
    if isinstance(item, bytes):
        return item.decode("utf-8", errors="replace")
    if isinstance(item, np.generic):
        return item.item()
    return item


def read_state_radial_representations(path: str) -> dict[str, dict[str, Any]]:
    """Read Leeds radial-representation attributes without depending on modules.py.

    Stage-5/6 full-sphere states store regular coefficients G_lm(x), not the
    conventional f_lm(r). Older states either carry
    ``conventional_r_coefficient`` or no attribute at all.
    """
    names = ("uP", "uT", "BP", "BT", "C", "Comp")
    result = {
        name: {
            "representation": None,
            "power_offset": 0,
            "attribute_present": False,
        }
        for name in names
    }

    try:
        import h5py  # type: ignore

        with h5py.File(path, "r") as handle:
            for name in names:
                if name not in handle:
                    continue
                var = handle[name]
                raw_rep = var.attrs.get("radial_representation")
                raw_offset = var.attrs.get("radial_power_offset", 0)
                rep = _decode_netcdf_attribute(raw_rep, None)
                result[name] = {
                    "representation": None if rep is None else str(rep).strip(),
                    "power_offset": int(_decode_netcdf_attribute(raw_offset, 0)),
                    "attribute_present": raw_rep is not None,
                }
            return result
    except Exception:
        pass

    try:
        from scipy import io as scipy_io  # type: ignore

        handle = scipy_io.netcdf_file(path, "r", mmap=False)
        try:
            for name in names:
                if name not in handle.variables:
                    continue
                var = handle.variables[name]
                raw_rep = getattr(var, "radial_representation", None)
                raw_offset = getattr(var, "radial_power_offset", 0)
                rep = _decode_netcdf_attribute(raw_rep, None)
                result[name] = {
                    "representation": None if rep is None else str(rep).strip(),
                    "power_offset": int(_decode_netcdf_attribute(raw_offset, 0)),
                    "attribute_present": raw_rep is not None,
                }
        finally:
            handle.close()
    except Exception as exc:
        print(f"WARNING: could not inspect radial-representation attributes: {exc}")

    return result


def fullsphere_storage_info(
    radial_meta: dict[str, Any],
    field_name: str,
) -> tuple[bool, int, str]:
    """Interpret one field's Leeds full-sphere radial storage metadata."""
    representation = radial_meta.get("representation")
    offset = int(radial_meta.get("power_offset", 0))
    if representation == REGULAR_RADIAL_REPRESENTATION:
        return True, offset, "stored_regular"
    if representation in (None, "", CONVENTIONAL_RADIAL_REPRESENTATION):
        return False, offset, "legacy_conventional_projected_by_modules"
    raise ValueError(
        f"{field_name}: unsupported radial_representation={representation!r}."
    )


def enforce_fullsphere_cartesian_center_limit(
    ur: np.ndarray,
    ut: np.ndarray,
    up: np.ndarray,
    theta: np.ndarray,
    phi: np.ndarray,
    center_mask: np.ndarray,
    name: str,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, float]]:
    """Enforce the single Cartesian vector represented by the l=1 centre limit.

    At r=0 the spherical basis varies with angle, but a regular vector has one
    Cartesian value. Leeds' direct regular QST reconstruction supplies finite
    l=1 spherical components. We average their Cartesian representation and
    project that one vector back onto every angular basis at the centre.
    """
    vr = np.ascontiguousarray(np.asarray(ur, dtype=np.float64).copy())
    vt = np.ascontiguousarray(np.asarray(ut, dtype=np.float64).copy())
    vp = np.ascontiguousarray(np.asarray(up, dtype=np.float64).copy())
    th = np.asarray(theta, dtype=np.float64)[:, None]
    ph = np.asarray(phi, dtype=np.float64)[None, :]
    st, ct = np.sin(th), np.cos(th)
    sp, cp = np.sin(ph), np.cos(ph)

    diagnostics = {"cartesian_center_magnitude": 0.0, "cartesian_center_relative_spread": 0.0}
    for ir in np.flatnonzero(center_mask):
        rr = vr[int(ir)]
        tt = vt[int(ir)]
        pp = vp[int(ir)]
        ux = rr * st * cp + tt * ct * cp - pp * sp
        uy = rr * st * sp + tt * ct * sp + pp * cp
        uz = rr * ct - tt * st
        finite = np.isfinite(ux) & np.isfinite(uy) & np.isfinite(uz)
        if not np.any(finite):
            raise ValueError(f"{name} has no finite Cartesian centre values.")
        center_vector = np.array(
            [np.mean(ux[finite]), np.mean(uy[finite]), np.mean(uz[finite])],
            dtype=np.float64,
        )
        sample_norm = np.sqrt(ux * ux + uy * uy + uz * uz)
        sample_scale = float(np.nanmax(sample_norm[finite]))
        global_scale = float(
            np.nanmax(np.sqrt(vr * vr + vt * vt + vp * vp))
        )
        if sample_scale <= 1.0e-12 * max(global_scale, 1.0):
            center_vector[:] = 0.0
            sample_scale = 0.0
        magnitude = float(np.linalg.norm(center_vector))
        spread = np.sqrt(
            (ux - center_vector[0]) ** 2
            + (uy - center_vector[1]) ** 2
            + (uz - center_vector[2]) ** 2
        )
        relative_spread = (
            0.0
            if sample_scale == 0.0
            else float(np.nanmax(spread[finite]) / max(sample_scale, 1.0e-30))
        )
        diagnostics = {
            "cartesian_center_magnitude": magnitude,
            "cartesian_center_relative_spread": relative_spread,
        }
        if relative_spread > 1.0e-6:
            print(
                f"WARNING: {name} centre Cartesian spread is {relative_spread:.3e}; "
                "replacing it by the angular mean regular limit."
            )

        vx, vy, vz = center_vector
        vr[int(ir)] = vx * st * cp + vy * st * sp + vz * ct
        vt[int(ir)] = vx * ct * cp + vy * ct * sp - vz * st
        vp[int(ir)] = -vx * sp + vy * cp

    for component_name, arr in (("r", vr), ("theta", vt), ("phi", vp)):
        if not np.all(np.isfinite(arr)):
            count = int(np.sum(~np.isfinite(arr)))
            raise ValueError(f"{name}_{component_name} contains {count} non-finite values.")
    return vr, vt, vp, diagnostics


def regularize_scalar_center(arr: np.ndarray, center_mask: np.ndarray, name: str) -> np.ndarray:
    """Enforce angular regularity of a scalar at the origin."""
    out = np.ascontiguousarray(np.asarray(arr, dtype=np.float64).copy())
    for ir in np.flatnonzero(center_mask):
        layer = out[int(ir)]
        finite = np.isfinite(layer)
        if not np.any(finite):
            raise ValueError(f"{name} has no finite values at the full-sphere centre.")
        centre_value = float(np.mean(layer[finite]))
        out[int(ir), :, :] = centre_value

    nonfinite = ~np.isfinite(out)
    if np.any(nonfinite):
        count = int(np.sum(nonfinite))
        raise ValueError(f"{name} contains {count} non-finite values after centre regularization.")
    return out


def regularize_scalar_gradient_center(
    grad_r: np.ndarray,
    grad_theta: np.ndarray,
    grad_phi: np.ndarray,
    center_mask: np.ndarray,
    theta: np.ndarray | None = None,
    phi: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Make scalar-gradient diagnostics finite and regular at r=0.

    A smooth scalar has a single Cartesian gradient vector g0 at r=0, whose
    directional radial derivative is d f / dr = g0 . e_r(theta, phi).  When
    angular coordinates are supplied, fit g0 in least squares from the finite
    radial derivatives and project it back onto (e_r, e_theta, e_phi).
    """
    gr = np.ascontiguousarray(np.asarray(grad_r, dtype=np.float64).copy())
    gt = np.ascontiguousarray(np.asarray(grad_theta, dtype=np.float64).copy())
    gp = np.ascontiguousarray(np.asarray(grad_phi, dtype=np.float64).copy())
    center_indices = np.flatnonzero(center_mask)
    if center_indices.size == 0:
        return gr, gt, gp
    if theta is not None and phi is not None:
        th, ph = np.meshgrid(np.asarray(theta, dtype=np.float64), np.asarray(phi, dtype=np.float64), indexing="ij")
        st, ct = np.sin(th), np.cos(th)
        sp, cp = np.sin(ph), np.cos(ph)
        er = np.stack((st * cp, st * sp, ct), axis=-1)
        et = np.stack((ct * cp, ct * sp, -st), axis=-1)
        ep = np.stack((-sp, cp, np.zeros_like(ph)), axis=-1)
        for ir in center_indices:
            idx = int(ir)
            finite = np.isfinite(gr[idx])
            if np.any(finite):
                cart_grad = np.linalg.lstsq(er[finite], gr[idx][finite], rcond=None)[0]
            else:
                cart_grad = np.zeros(3, dtype=np.float64)
            gr[idx] = er @ cart_grad
            gt[idx] = et @ cart_grad
            gp[idx] = ep @ cart_grad
        return gr, gt, gp
    for ir in center_indices:
        finite = np.isfinite(gr[int(ir)])
        radial_value = float(np.mean(gr[int(ir)][finite])) if np.any(finite) else 0.0
        gr[int(ir), :, :] = radial_value
        gt[int(ir), :, :] = 0.0
        gp[int(ir), :, :] = 0.0
    return gr, gt, gp


def phi_average_volume(arr: np.ndarray, name: str = "field") -> np.ndarray:
    """
    Phi-average a 3-D field and broadcast it back to full (r,theta,phi) shape.

    This intentionally ignores non-finite values and extreme floating-point
    outliers on each longitude ring. A single corrupted value in phi should not
    contaminate the whole m=0 diagnostic.
    """
    arr = np.asarray(arr, dtype=np.float64)
    finite = np.isfinite(arr)

    if not np.any(finite):
        print(f"WARNING: {name}_phiavg has no finite input values; writing NaNs.")
        mean2d = np.full(arr.shape[:2] + (1,), np.nan, dtype=np.float64)
        return np.broadcast_to(mean2d, arr.shape).copy()

    # Global sanity limit removes obvious uninitialised/sentinel values while
    # keeping the real dynamic range. This is deliberately permissive.
    abs_good = np.abs(arr[finite])
    global_med = float(np.nanmedian(abs_good))
    global_p99 = float(np.nanpercentile(abs_good, 99.9))
    global_limit = min(max(1.0e8 * max(global_med, 1.0e-300), 100.0 * global_p99), 1.0e20)

    good = finite & (np.abs(arr) <= global_limit)
    counts = np.sum(good, axis=2, keepdims=True)
    sums = np.sum(np.where(good, arr, 0.0), axis=2, keepdims=True)

    with np.errstate(invalid="ignore", divide="ignore"):
        mean2d = sums / counts

    mean2d[counts == 0] = np.nan

    rejected = int(arr.size - np.sum(good))
    if rejected > 0:
        print(
            f"WARNING: {name}_phiavg ignored {rejected} non-finite/extreme values "
            f"(limit={global_limit:.3e})."
        )

    return np.broadcast_to(mean2d, arr.shape).copy()


def json_number(x: Any) -> float | None:
    """Return a JSON-safe finite float, or None for NaN/inf/missing."""
    try:
        y = float(x)
    except Exception:
        return None
    return y if math.isfinite(y) else None


def format_param(x: Any, fmt: str, missing: str = "NA") -> str:
    y = json_number(x)
    return missing if y is None else format(y, fmt)


def truncate_lsd_coefficients(
    coeffs_lsd: np.ndarray | None,
    lmax_in: int,
    mmax_in: int,
    lmax_out: int,
    mmax_out: int,
    user_modules: Any,
    preserve_layout: bool = False,
) -> np.ndarray | None:
    """
    Return LSD coefficients truncated to l <= lmax_out and m <= mmax_out.

    preserve_layout zeros rejected modes in the original layout, so transforms
    using the original lmax/mmax keep their no-cutoff synthesis grid.

    The Leeds modules.py helper lsd_to_shtns assumes the LSD coefficient ordering
    matches the SHTns (l,m) list for the chosen lmax/mmax. Therefore, reducing
    lmax must build a smaller LSD array rather than simply passing a smaller
    lmax to PolTor_to_spat/SH_to_spat.
    """
    if coeffs_lsd is None:
        return None

    if lmax_out >= lmax_in and mmax_out >= mmax_in:
        return coeffs_lsd

    if not hasattr(user_modules, "shtns"):
        raise RuntimeError("modules.py must expose shtns for --spectral-lmax truncation.")

    arr = np.asarray(coeffs_lsd)
    if arr.ndim < 2 or arr.shape[0] != 2:
        raise ValueError(f"Expected LSD coefficients shaped like (2, nlm, ...), got {arr.shape}")

    shtns = user_modules.shtns
    sh_in = shtns.sht(int(lmax_in), int(mmax_in), 1, shtns.sht_schmidt | shtns.SHT_NO_CS_PHASE)
    if arr.shape[1] != len(sh_in.l):
        raise ValueError("LSD coefficient count does not match the source (l,m) layout.")
    if preserve_layout:
        out = np.array(arr, copy=True, order="C")
        rejected = (np.asarray(sh_in.l) > lmax_out) | (np.asarray(sh_in.m) > mmax_out)
        out[:, rejected, ...] = 0
        return out
    sh_out = shtns.sht(int(lmax_out), int(mmax_out), 1, shtns.sht_schmidt | shtns.SHT_NO_CS_PHASE)

    in_map = {(int(l), int(m)): i for i, (l, m) in enumerate(zip(sh_in.l, sh_in.m))}
    out = np.zeros((2, len(sh_out.l)) + tuple(arr.shape[2:]), dtype=arr.dtype)

    missing = 0
    for j, (l, m) in enumerate(zip(sh_out.l, sh_out.m)):
        src = in_map.get((int(l), int(m)))
        if src is None:
            missing += 1
            continue
        out[:, j, ...] = arr[:, src, ...]

    if missing:
        print(f"WARNING: spectral truncation could not map {missing} (l,m) coefficients.")

    return np.ascontiguousarray(out)


def apply_spectral_lmax_to_state(
    uP: np.ndarray,
    uT: np.ndarray,
    BP: np.ndarray | None,
    BT: np.ndarray | None,
    C: np.ndarray,
    Comp: np.ndarray | None,
    lmax: int,
    mmax: int,
    spectral_lmax: int | None,
    user_modules: Any,
) -> tuple[np.ndarray, np.ndarray, np.ndarray | None, np.ndarray | None, np.ndarray, np.ndarray | None, int, int, dict[str, Any]]:
    """
    Apply an angular spectral cutoff before transforming to physical space.

    Returned limits describe the transform layout; effective retained limits
    are recorded separately in metadata. Always keep the original layout.
    """
    grid_meta = {"grid_mode": "native", "lmax_transform": int(lmax), "mmax_transform": int(mmax)}
    if spectral_lmax is None or int(spectral_lmax) <= 0:
        return uP, uT, BP, BT, C, Comp, int(lmax), int(mmax), {
            **grid_meta,
            "enabled": False,
            "requested_lmax": None if spectral_lmax is None else int(spectral_lmax),
            "lmax_original": int(lmax),
            "mmax_original": int(mmax),
            "lmax_effective": int(lmax),
            "mmax_effective": int(mmax),
        }

    l_eff = min(int(spectral_lmax), int(lmax))
    m_eff = min(int(mmax), l_eff)

    if l_eff == int(lmax) and m_eff == int(mmax):
        return uP, uT, BP, BT, C, Comp, int(lmax), int(mmax), {
            **grid_meta,
            "enabled": False,
            "requested_lmax": int(spectral_lmax),
            "lmax_original": int(lmax),
            "mmax_original": int(mmax),
            "lmax_effective": int(lmax),
            "mmax_effective": int(mmax),
        }

    l_transform, m_transform = int(lmax), int(mmax)
    print(
        f"Applying angular spectral truncation before spatial transform: "
        f"lmax {int(lmax)} -> {l_eff}, mmax {int(mmax)} -> {m_eff}; "
        "original synthesis grid retained"
    )

    return (
        truncate_lsd_coefficients(uP, lmax, mmax, l_eff, m_eff, user_modules, preserve_layout=True),
        truncate_lsd_coefficients(uT, lmax, mmax, l_eff, m_eff, user_modules, preserve_layout=True),
        truncate_lsd_coefficients(BP, lmax, mmax, l_eff, m_eff, user_modules, preserve_layout=True),
        truncate_lsd_coefficients(BT, lmax, mmax, l_eff, m_eff, user_modules, preserve_layout=True),
        truncate_lsd_coefficients(C, lmax, mmax, l_eff, m_eff, user_modules, preserve_layout=True),
        truncate_lsd_coefficients(Comp, lmax, mmax, l_eff, m_eff, user_modules, preserve_layout=True),
        l_transform,
        m_transform,
        {
            "grid_mode": "native",
            "lmax_transform": l_transform,
            "mmax_transform": m_transform,
            "enabled": True,
            "requested_lmax": int(spectral_lmax),
            "lmax_original": int(lmax),
            "mmax_original": int(mmax),
            "lmax_effective": int(l_eff),
            "mmax_effective": int(m_eff),
            "method": "LSD rejected (l,m) coefficients zeroed in original layout before physical-space synthesis",
        },
    )


def remove_m0_phi(arr: np.ndarray) -> np.ndarray:
    """Remove the azimuthal m=0 component, i.e. subtract the phi-mean."""
    return arr - np.mean(arr, axis=2, keepdims=True)


def gradient_phi_periodic(arr: np.ndarray, phi: np.ndarray) -> np.ndarray:
    """Periodic central-difference derivative along phi for arr[r,theta,phi]."""
    phi = np.asarray(phi, dtype=np.float64)
    if phi.size < 2:
        return np.zeros_like(arr, dtype=np.float64)
    dphi = float(np.mean(np.diff(phi)))
    return (np.roll(arr, -1, axis=2) - np.roll(arr, 1, axis=2)) / (2.0 * dphi)


@cached_calculation
def gradient_scalar_3d(
    field: np.ndarray,
    r: np.ndarray,
    theta: np.ndarray,
    phi: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return physical spherical gradient components.

    The returned components are ``d/dr``, ``(1/r)d/dtheta`` and
    ``(1/(r sin(theta)))d/dphi``.  This is the same convention used by
    ``modules.gradient_spat`` and by the XSHELLS converter.
    """
    values = np.asarray(field, dtype=np.float64)
    rr = np.asarray(r, dtype=np.float64)
    th = np.asarray(theta, dtype=np.float64)
    ph = np.asarray(phi, dtype=np.float64)
    edge_r = 2 if rr.size >= 3 else 1
    edge_t = 2 if th.size >= 3 else 1
    d_dr = np.gradient(values, rr, axis=0, edge_order=edge_r)
    d_dtheta = np.gradient(values, th, axis=1, edge_order=edge_t)
    d_dphi = gradient_phi_periodic(values, ph)

    r3 = rr[:, None, None]
    sin3 = np.sin(th)[None, :, None]
    safe_r = np.where(np.abs(r3) > 1.0e-14, r3, np.inf)
    safe_rsin = np.where(np.abs(r3 * sin3) > 1.0e-14, r3 * sin3, np.inf)
    grad_theta = d_dtheta / safe_r
    grad_phi = d_dphi / safe_rsin
    grad_theta[~np.isfinite(grad_theta)] = 0.0
    grad_phi[~np.isfinite(grad_phi)] = 0.0
    center_scale = max(1.0, float(np.nanmax(np.abs(rr)))) if rr.size else 1.0
    center_mask = np.abs(rr) <= 1.0e-12 * center_scale
    if np.any(center_mask):
        return regularize_scalar_gradient_center(d_dr, grad_theta, grad_phi, center_mask, th, ph)
    return (
        np.ascontiguousarray(d_dr),
        np.ascontiguousarray(grad_theta),
        np.ascontiguousarray(grad_phi),
    )


@cached_calculation
def compute_helicity(Ur: np.ndarray, Ut: np.ndarray, Up: np.ndarray, r: np.ndarray, theta: np.ndarray, phi: np.ndarray) -> np.ndarray:
    """Compute kinetic helicity u·(curl u), with a finite full-sphere centre."""
    rr = np.asarray(r, dtype=np.float64)
    r3 = rr[:, None, None]
    center_mask = np.abs(rr) <= max(1.0, float(np.nanmax(np.abs(rr)))) * 1.0e-14
    r_safe = np.where(center_mask, 1.0, rr)[:, None, None]

    theta1 = np.asarray(theta, dtype=np.float64)[None, :, None]
    sin_theta = np.sin(theta1)
    sin_scale = max(1.0, float(np.max(np.abs(sin_theta))))
    sin_safe = np.where(np.abs(sin_theta) > 1.0e-12 * sin_scale, sin_theta, np.nan)

    dtheta_up_sin = np.gradient(Up * sin_theta, np.asarray(theta, dtype=np.float64), axis=1, edge_order=2)
    dphi_ut = gradient_phi_periodic(Ut, phi)
    dphi_ur = gradient_phi_periodic(Ur, phi)

    dr_rup = np.gradient(r3 * Up, rr, axis=0, edge_order=2)
    dr_rut = np.gradient(r3 * Ut, rr, axis=0, edge_order=2)
    dtheta_ur = np.gradient(Ur, np.asarray(theta, dtype=np.float64), axis=1, edge_order=2)

    with np.errstate(invalid="ignore", divide="ignore", over="ignore"):
        omega_r = (dtheta_up_sin - dphi_ut) / (r_safe * sin_safe)
        omega_theta = ((dphi_ur / sin_safe) - dr_rup) / r_safe
        omega_phi = (dr_rut - dtheta_ur) / r_safe
        helicity = Ur * omega_r + Ut * omega_theta + Up * omega_phi

    if helicity.shape[1] > 1:
        if np.any(~np.isfinite(helicity[:, 0, :])):
            helicity[:, 0, :] = np.where(np.isfinite(helicity[:, 0, :]), helicity[:, 0, :], helicity[:, 1, :])
        if np.any(~np.isfinite(helicity[:, -1, :])):
            helicity[:, -1, :] = np.where(np.isfinite(helicity[:, -1, :]), helicity[:, -1, :], helicity[:, -2, :])

    if np.any(center_mask):
        helicity[center_mask, :, :] = 0.0
    if not np.all(np.isfinite(helicity)):
        count = int(np.sum(~np.isfinite(helicity)))
        raise ValueError(f"Helicity contains {count} non-finite values after centre regularization.")
    return np.ascontiguousarray(helicity, dtype=np.float64)



@cached_calculation
def compute_emf(
    Ur: np.ndarray,
    Ut: np.ndarray,
    Up: np.ndarray,
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return the motional EMF A = u x B in spherical components."""
    components = {
        "Ur": Ur, "Ut": Ut, "Up": Up,
        "Br": Br, "Bt": Bt, "Bp": Bp,
    }
    if any(value is None for value in components.values()):
        missing = [name for name, value in components.items() if value is None]
        raise ValueError(
            "Cannot compute EMF because these physical-space components are missing: "
            + ", ".join(missing)
        )

    arrays = {name: np.asarray(value, dtype=np.float64) for name, value in components.items()}
    shape = arrays["Ur"].shape
    if any(value.shape != shape for value in arrays.values()):
        shapes = ", ".join(f"{name}={value.shape}" for name, value in arrays.items())
        raise ValueError(f"EMF component shapes are inconsistent: {shapes}")

    Er = arrays["Ut"] * arrays["Bp"] - arrays["Up"] * arrays["Bt"]
    Et = arrays["Up"] * arrays["Br"] - arrays["Ur"] * arrays["Bp"]
    Ep = arrays["Ur"] * arrays["Bt"] - arrays["Ut"] * arrays["Br"]
    return (
        np.ascontiguousarray(Er, dtype=np.float64),
        np.ascontiguousarray(Et, dtype=np.float64),
        np.ascontiguousarray(Ep, dtype=np.float64),
    )


@cached_calculation
def compute_induction_from_emf(
    Er: np.ndarray,
    Et: np.ndarray,
    Ep: np.ndarray,
    r: np.ndarray,
    theta: np.ndarray,
    phi: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    r"""Return curl(u x B) from EMF components in spherical coordinates.

    For A = u x B,

      (curl A)_r     = [d_theta(sin(theta) A_phi) - d_phi A_theta]
                       / [r sin(theta)]
      (curl A)_theta = [(d_phi A_r)/sin(theta) - d_r(r A_phi)] / r
      (curl A)_phi   = [d_r(r A_theta) - d_theta A_r] / r

    The full-sphere r=0 layer is reconstructed as one Cartesian vector from the
    nearest non-zero radial shell, avoiding division by zero at the coordinate
    singularity.
    """
    Er = np.asarray(Er, dtype=np.float64)
    Et = np.asarray(Et, dtype=np.float64)
    Ep = np.asarray(Ep, dtype=np.float64)
    rr = np.asarray(r, dtype=np.float64)
    th = np.asarray(theta, dtype=np.float64)
    ph = np.asarray(phi, dtype=np.float64)

    if Er.shape != Et.shape or Er.shape != Ep.shape:
        raise ValueError(
            f"EMF component shapes differ: Er={Er.shape}, Et={Et.shape}, Ep={Ep.shape}."
        )
    if Er.shape != (rr.size, th.size, ph.size):
        raise ValueError(
            f"Expected EMF shape {(rr.size, th.size, ph.size)}, received {Er.shape}."
        )
    if rr.size < 3 or th.size < 3 or ph.size < 3:
        raise ValueError("At least three points are required in r, theta, and phi.")

    theta3 = th[None, :, None]
    sin_theta = np.sin(theta3)
    sin_scale = max(1.0, float(np.max(np.abs(sin_theta))))
    sin_safe = np.where(np.abs(sin_theta) > 1.0e-12 * sin_scale, sin_theta, np.nan)

    r3 = rr[:, None, None]
    r_scale = max(1.0, float(np.max(np.abs(rr))))
    center_mask = np.abs(rr) <= 1.0e-12 * r_scale
    r_safe = np.where(center_mask, np.nan, rr)[:, None, None]

    dtheta_sinEp = np.gradient(
        sin_theta * Ep, th, axis=1, edge_order=2
    )
    dphi_Et = gradient_phi_periodic(Et, ph)
    dphi_Er = gradient_phi_periodic(Er, ph)
    dr_rEp = np.gradient(r3 * Ep, rr, axis=0, edge_order=2)
    dr_rEt = np.gradient(r3 * Et, rr, axis=0, edge_order=2)
    dtheta_Er = np.gradient(Er, th, axis=1, edge_order=2)

    with np.errstate(invalid="ignore", divide="ignore", over="ignore"):
        Ir = (dtheta_sinEp - dphi_Et) / (r_safe * sin_safe)
        It = ((dphi_Er / sin_safe) - dr_rEp) / r_safe
        Ip = (dr_rEt - dtheta_Er) / r_safe

    # SHTns Gaussian grids normally exclude the poles. If a user-supplied grid
    # contains a pole, use the closest finite angular value there.
    for arr in (Ir, It, Ip):
        if np.any(~np.isfinite(arr[:, 0, :])) and th.size > 1:
            arr[:, 0, :] = np.where(np.isfinite(arr[:, 0, :]), arr[:, 0, :], arr[:, 1, :])
        if np.any(~np.isfinite(arr[:, -1, :])) and th.size > 1:
            arr[:, -1, :] = np.where(np.isfinite(arr[:, -1, :]), arr[:, -1, :], arr[:, -2, :])

    # At r=0, estimate the regular Cartesian limit from the closest non-zero
    # shell, then project that single vector onto every spherical basis vector.
    if np.any(center_mask):
        noncenter = np.flatnonzero(~center_mask)
        if noncenter.size == 0:
            raise ValueError("Induction cannot be reconstructed on an all-zero radial grid.")
        src = int(noncenter[0])
        tt = th[:, None]
        pp = ph[None, :]
        st, ct = np.sin(tt), np.cos(tt)
        sp, cp = np.sin(pp), np.cos(pp)

        rr_src, tt_src, pp_src = Ir[src], It[src], Ip[src]
        vx = rr_src * st * cp + tt_src * ct * cp - pp_src * sp
        vy = rr_src * st * sp + tt_src * ct * sp + pp_src * cp
        vz = rr_src * ct - tt_src * st
        finite = np.isfinite(vx) & np.isfinite(vy) & np.isfinite(vz)
        if not np.any(finite):
            raise ValueError("No finite induction values exist near the full-sphere centre.")
        center = np.array(
            [np.mean(vx[finite]), np.mean(vy[finite]), np.mean(vz[finite])],
            dtype=np.float64,
        )
        for ir in np.flatnonzero(center_mask):
            Ir[int(ir)] = center[0] * st * cp + center[1] * st * sp + center[2] * ct
            It[int(ir)] = center[0] * ct * cp + center[1] * ct * sp - center[2] * st
            Ip[int(ir)] = -center[0] * sp + center[1] * cp

    for name, arr in (("Ir", Ir), ("It", It), ("Ip", Ip)):
        if not np.all(np.isfinite(arr)):
            count = int(np.sum(~np.isfinite(arr)))
            raise ValueError(f"{name} contains {count} non-finite values.")

    return (
        np.ascontiguousarray(Ir, dtype=np.float64),
        np.ascontiguousarray(It, dtype=np.float64),
        np.ascontiguousarray(Ip, dtype=np.float64),
    )



VORTICITY_METADATA = {
    "definition": "omega = curl(u), relative vorticity in the input velocity reference frame",
    "units": "source velocity / source length; no planetary 2*Omega term added",
    "method": "second-order spherical finite differences; periodic longitude; computed before output downsampling",
    "domain": "fluid only; solid inner-core padding excluded from derivatives",
    "centre": "one Cartesian-vector estimate from the nearest nonzero shell, projected onto the spherical basis",
}


@cached_calculation
def vorticity_fields(Ur, Ut, Up, r, theta, phi):
    """Relative vorticity curl(u), in source velocity/length units.

    Reuse the validated physical spherical curl, including its regular Cartesian
    centre estimate. No planetary 2*Omega term is added. Take derivatives on the
    fluid grid before embedding/remapping into a master grid containing solid IC.
    """
    if not all(np.isfinite(component).all() for component in (Ur, Ut, Up)):
        raise ValueError("Vorticity requires finite velocity samples.")
    wr, wt, wp = compute_induction_from_emf(Ur, Ut, Up, r, theta, phi)
    th = np.asarray(theta)[None, :, None]
    return {
        "vort_r": wr, "vort_theta": wt, "vort_phi": wp,
        "vort_s": wr * np.sin(th) + wt * np.cos(th),
        "vort_z": wr * np.cos(th) - wt * np.sin(th),
        "vort_abs": np.sqrt(wr * wr + wt * wt + wp * wp),
    }


@cached_calculation
def annotate_line_radial_field(lines, Br, r, theta, phi):
    """Add local signed Br without retracing cached field lines.

    Preserve points/order/identifiers and do not mutate cached input records.
    A Cartesian origin has no radial direction and is marked unknown (null).
    """
    output = []
    sampler = _FieldLineSampler(Br, Br, Br, r, theta, phi)
    for line in lines:
        values = []
        for point in line.get("points", []):
            radius, colatitude, longitude = cart_to_sph(np.asarray(point))
            value = sampler.sample(radius, colatitude, longitude)[0] if radius > 1e-14 * max(1.,float(r[-1])) else math.nan
            values.append(float(value) if math.isfinite(value) else None)
        output.append({**line, "radial_field": values,
                       "radial_field_definition": "local B dot e_r: positive outward, negative inward; null at undefined samples"})
    return output


def compute_induction(
    Ur: np.ndarray,
    Ut: np.ndarray,
    Up: np.ndarray,
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
    r: np.ndarray,
    theta: np.ndarray,
    phi: np.ndarray,
    curl_spat: Any | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Backward-compatible wrapper returning curl(u x B).

    When ``curl_spat`` is supplied, the vector-curl implementation from the
    bundled ``modules.py`` is used.  The explicit implementation is retained as
    a fallback and as an independent validation reference.
    """
    Er, Et, Ep = compute_emf(Ur, Ut, Up, Br, Bt, Bp)
    if curl_spat is not None:
        return curl_spat(Er, Et, Ep, r, theta, phi)
    return compute_induction_from_emf(Er, Et, Ep, r, theta, phi)


# -----------------------------------------------------------------------------
# Spherical geometry / field-line helpers
# -----------------------------------------------------------------------------


def prepare_exterior_tracing(
    r_cmb: float, rmax: float, nr: int, lmax: int,
    step_size: float | None = None,
) -> tuple[np.ndarray, float, dict[str, Any]]:
    """Resolve a surface-clustered grid and a CMB-scale integration step.

    A degree-l potential field decays on a radial scale approximately R/(l+1).
    Resolve that layer with r=R+a*expm1(q), a=R/(lmax+1), uniform in q.
    This avoids coupling the CMB resolution and step to a distant outer limit.
    """
    R, limit = float(r_cmb), float(rmax)
    if not math.isfinite(R) or not math.isfinite(limit) or R <= 0.0 or limit <= R:
        raise ValueError("Exterior radii must be finite with 0 < r_cmb < external_rmax.")
    count, degree = max(8, int(nr)), max(1, int(lmax))
    scale = R / (degree + 1)
    qmax = math.log1p((limit - R) / scale)
    grid = R + scale * np.expm1(np.linspace(0.0, qmax, count))
    grid[0], grid[-1] = R, limit
    if not np.all(np.isfinite(grid)) or not np.all(np.diff(grid) > 0.0):
        raise ValueError("Exterior radial grid must be finite and strictly increasing.")
    step = float(step_size) if step_size is not None else min(0.01 * R, 0.4 * scale)
    if not math.isfinite(step) or step <= 0.0:
        raise ValueError("--line-step-size must be finite and strictly positive.")
    info = {
        "radial_grid": "exponential_surface_cluster",
        "nr": count, "r_cmb": R, "rmax": limit, "lmax": degree,
        "first_radial_spacing": float(grid[1] - grid[0]),
        "last_radial_spacing": float(grid[-1] - grid[-2]),
        "cmb_step_size": step,
        "step_policy": "fixed" if step_size is not None else "grows_with_radius_capped_at_2_percent",
    }
    print(
        f"  Exterior grid: nr={count}, r_cmb={R:.8g}, rmax={limit:.8g}, "
        f"first dr={info['first_radial_spacing']:.6g}; CMB step={step:.6g} "
        f"({info['step_policy']})"
    )
    return grid, step, info


def radial_boundary_tolerance(radius: float) -> float:
    """A local rounding tolerance; a distant outer radius must not enlarge it."""
    return 64.0 * np.finfo(np.float64).eps * max(abs(float(radius)), np.finfo(np.float64).tiny)


def radial_coordinate_in_domain(r: float, rmin: float, rmax: float) -> float | None:
    """Clamp roundoff at a boundary, while rejecting genuinely exterior points."""
    if not math.isfinite(r):
        return None
    if r < rmin:
        return float(rmin) if rmin - r <= radial_boundary_tolerance(rmin) else None
    if r > rmax:
        return float(rmax) if r - rmax <= radial_boundary_tolerance(rmax) else None
    return float(r)


def sph_to_cart(r: float, theta: float, phi: float) -> np.ndarray:
    st = math.sin(theta)
    return np.array(
        [r * st * math.cos(phi), r * st * math.sin(phi), r * math.cos(theta)],
        dtype=np.float64,
    )


def cart_to_sph(x: np.ndarray) -> tuple[float, float, float]:
    xx, yy, zz = float(x[0]), float(x[1]), float(x[2])
    r = math.sqrt(xx * xx + yy * yy + zz * zz)
    if r == 0.0:
        return 0.0, 0.0, 0.0
    theta = math.acos(max(-1.0, min(1.0, zz / r)))
    phi = math.atan2(yy, xx) % (2.0 * math.pi)
    return r, theta, phi


def spherical_basis(theta: float, phi: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    st, ct = math.sin(theta), math.cos(theta)
    sp, cp = math.sin(phi), math.cos(phi)

    er = np.array([st * cp, st * sp, ct], dtype=np.float64)
    et = np.array([ct * cp, ct * sp, -st], dtype=np.float64)
    ep = np.array([-sp, cp, 0.0], dtype=np.float64)
    return er, et, ep


def interp_spherical_field(
    arr: np.ndarray,
    r_grid: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    r: float,
    theta: float,
    phi: float,
) -> float:
    """Trilinear interpolation for arr[ir, itheta, iphi], periodic in phi."""
    nr, nt, np_ = arr.shape

    r = radial_coordinate_in_domain(r, float(r_grid[0]), float(r_grid[-1]))
    if r is None:
        return float("nan")

    theta = max(float(theta_grid[0]), min(float(theta_grid[-1]), theta))
    phi = phi % (2.0 * math.pi)

    ir1 = int(np.searchsorted(r_grid, r, side="right"))
    ir0 = max(0, min(nr - 2, ir1 - 1))
    ir1 = ir0 + 1

    it1 = int(np.searchsorted(theta_grid, theta, side="right"))
    it0 = max(0, min(nt - 2, it1 - 1))
    it1 = it0 + 1

    # Periodic phi interpolation.  Use the actual SHTns longitude array when
    # available, but fall back to a uniform grid if it is absent/malformed.
    if len(phi_grid) == np_ and np_ > 1:
        dphi = float(np.median(np.diff(np.unwrap(phi_grid))))
        phi0 = float(phi_grid[0])
        if not math.isfinite(dphi) or abs(dphi) <= 1.0e-300:
            dphi = 2.0 * math.pi / np_
            phi0 = 0.0
    else:
        dphi = 2.0 * math.pi / np_
        phi0 = 0.0

    fp = ((phi - phi0) % (2.0 * math.pi)) / dphi
    ip0 = int(math.floor(fp)) % np_
    ip1 = (ip0 + 1) % np_

    wr = (r - r_grid[ir0]) / (r_grid[ir1] - r_grid[ir0] + 1.0e-300)
    wt = (theta - theta_grid[it0]) / (theta_grid[it1] - theta_grid[it0] + 1.0e-300)
    wp = fp - math.floor(fp)

    c000 = arr[ir0, it0, ip0]
    c001 = arr[ir0, it0, ip1]
    c010 = arr[ir0, it1, ip0]
    c011 = arr[ir0, it1, ip1]
    c100 = arr[ir1, it0, ip0]
    c101 = arr[ir1, it0, ip1]
    c110 = arr[ir1, it1, ip0]
    c111 = arr[ir1, it1, ip1]

    c00 = c000 * (1.0 - wp) + c001 * wp
    c01 = c010 * (1.0 - wp) + c011 * wp
    c10 = c100 * (1.0 - wp) + c101 * wp
    c11 = c110 * (1.0 - wp) + c111 * wp

    c0 = c00 * (1.0 - wt) + c01 * wt
    c1 = c10 * (1.0 - wt) + c11 * wt

    return float(c0 * (1.0 - wr) + c1 * wr)


class _FieldLineSampler:
    """Reuse a fixed longitude spacing and one interpolation cell for B_r,t,p.

    Scoped to one tracing operation; there is no global cache keyed by array
    identity. Keep the grids fixed for its lifetime. The scalar interpolator
    above remains the reference implementation, with the same arithmetic.
    """
    def __init__(self, Br, Bt, Bp, r_grid, theta_grid, phi_grid):
        if Br.shape != Bt.shape or Br.shape != Bp.shape:
            raise ValueError("Field-line vector component grids must match.")
        self.fields = (Br, Bt, Bp)
        self.r, self.theta = r_grid, theta_grid
        self.nr, self.nt, self.np = Br.shape
        if len(phi_grid) == self.np and self.np > 1:
            self.dphi = float(np.median(np.diff(np.unwrap(phi_grid))))
            self.phi0 = float(phi_grid[0])
            if not math.isfinite(self.dphi) or abs(self.dphi) <= 1.0e-300:
                self.dphi, self.phi0 = 2.0 * math.pi / self.np, 0.0
        else:
            self.dphi, self.phi0 = 2.0 * math.pi / self.np, 0.0

    def sample(self, r, theta, phi):
        r = radial_coordinate_in_domain(r, float(self.r[0]), float(self.r[-1]))
        if r is None:
            return (float("nan"),) * 3
        theta = max(float(self.theta[0]), min(float(self.theta[-1]), theta))
        phi = phi % (2.0 * math.pi)
        ir0 = max(0, min(self.nr - 2, int(np.searchsorted(self.r, r, side="right")) - 1))
        it0 = max(0, min(self.nt - 2, int(np.searchsorted(self.theta, theta, side="right")) - 1))
        ir1, it1 = ir0 + 1, it0 + 1
        fp = ((phi - self.phi0) % (2.0 * math.pi)) / self.dphi
        ip0 = int(math.floor(fp)) % self.np
        ip1 = (ip0 + 1) % self.np
        wr = (r - self.r[ir0]) / (self.r[ir1] - self.r[ir0] + 1.0e-300)
        wt = (theta - self.theta[it0]) / (self.theta[it1] - self.theta[it0] + 1.0e-300)
        wp = fp - math.floor(fp)
        result = []
        for arr in self.fields:
            c00 = arr[ir0, it0, ip0] * (1.0 - wp) + arr[ir0, it0, ip1] * wp
            c01 = arr[ir0, it1, ip0] * (1.0 - wp) + arr[ir0, it1, ip1] * wp
            c10 = arr[ir1, it0, ip0] * (1.0 - wp) + arr[ir1, it0, ip1] * wp
            c11 = arr[ir1, it1, ip0] * (1.0 - wp) + arr[ir1, it1, ip1] * wp
            c0 = c00 * (1.0 - wt) + c01 * wt
            c1 = c10 * (1.0 - wt) + c11 * wt
            result.append(float(c0 * (1.0 - wr) + c1 * wr))
        return tuple(result)


def interpolate_B_cartesian(
    x: np.ndarray,
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
    r_grid: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    sampler=None,
) -> np.ndarray | None:
    r, theta, phi = cart_to_sph(x)

    r = radial_coordinate_in_domain(r, float(r_grid[0]), float(r_grid[-1]))
    if r is None:
        return None

    if sampler is None:
        br = interp_spherical_field(Br, r_grid, theta_grid, phi_grid, r, theta, phi)
        bt = interp_spherical_field(Bt, r_grid, theta_grid, phi_grid, r, theta, phi)
        bp = interp_spherical_field(Bp, r_grid, theta_grid, phi_grid, r, theta, phi)
    else:
        br, bt, bp = sampler.sample(r, theta, phi)

    if not np.isfinite([br, bt, bp]).all():
        return None

    er, et, ep = spherical_basis(theta, phi)
    B = br * er + bt * et + bp * ep
    norm = float(np.linalg.norm(B))

    if norm <= 1.0e-300:
        return None

    return B / norm



def sample_line_strengths(
    points: list[list[float]],
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
    r_grid: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    sampler=None,
    progress=None,
) -> list[float | None]:
    """
    Sample |B| along a traced field line.

    JSON does not allow NaN/Inf.  Non-finite interpolation samples are written
    as None, which becomes null in JSON and is safely ignored by the viewer.
    """
    strengths: list[float | None] = []
    if sampler is None:
        sampler = _FieldLineSampler(Br, Bt, Bp, r_grid, theta_grid, phi_grid)
    for index, p in enumerate(points):
        if progress is not None and index % 128 == 0:
            progress.tick(f"sampling strength {index}/{len(points)}")
        x = np.asarray(p, dtype=np.float64)
        r, theta, phi = cart_to_sph(x)
        br, bt, bp = sampler.sample(r, theta, phi)
        if not np.isfinite([br, bt, bp]).all():
            strengths.append(None)
        else:
            babs = float(math.sqrt(br * br + bt * bt + bp * bp))
            strengths.append(babs if math.isfinite(babs) else None)
    return strengths


def radius_of(x: np.ndarray) -> float:
    return float(np.linalg.norm(x))


def append_point(points: list[list[float]], x: np.ndarray, min_separation: float = 0.0) -> None:
    if min_separation > 0.0 and points:
        last = np.asarray(points[-1], dtype=np.float64)
        if float(np.linalg.norm(np.asarray(x, dtype=np.float64) - last)) <= min_separation:
            return
    points.append([float(x[0]), float(x[1]), float(x[2])])


def segment_sphere_intersection(x0: np.ndarray, x1: np.ndarray, radius: float) -> np.ndarray:
    """Return the point where the Cartesian segment x0->x1 intersects |x|=radius."""
    x0 = np.asarray(x0, dtype=np.float64)
    x1 = np.asarray(x1, dtype=np.float64)
    d = x1 - x0
    a = float(np.dot(d, d))
    b = 2.0 * float(np.dot(x0, d))
    c = float(np.dot(x0, x0) - radius * radius)

    if a <= 1.0e-300:
        r0, th0, ph0 = cart_to_sph(x0)
        return sph_to_cart(radius, th0, ph0)

    disc = max(0.0, b * b - 4.0 * a * c)
    sqrt_disc = math.sqrt(disc)
    roots = [(-b - sqrt_disc) / (2.0 * a), (-b + sqrt_disc) / (2.0 * a)]
    roots = [t for t in roots if -1.0e-12 <= t <= 1.0 + 1.0e-12]

    if roots:
        # Prefer the intersection reached while moving from x0 to x1.
        t = min(max(0.0, min(1.0, t)) for t in roots)
        if abs(roots[-1]) < abs(t):
            t = min(max(0.0, roots[-1]), 1.0)
        hit = x0 + t * d
    else:
        # Fallback: use the closest point to the target radius and project radially.
        t = max(0.0, min(1.0, -b / (2.0 * a)))
        hit = x0 + t * d

    r_hit, th_hit, ph_hit = cart_to_sph(hit)
    return sph_to_cart(radius, th_hit, ph_hit)


def local_boundary_hit(x: np.ndarray, unit_velocity: np.ndarray, boundary_radius: float) -> np.ndarray:
    """First-order event point on a spherical boundary, radially projected exactly."""
    r, th, ph = cart_to_sph(x)
    er, _, _ = spherical_basis(th, ph)
    drds = float(np.dot(unit_velocity, er))
    if abs(drds) <= 1.0e-300:
        return sph_to_cart(boundary_radius, th, ph)
    h = (boundary_radius - r) / drds
    guess = np.asarray(x, dtype=np.float64) + h * np.asarray(unit_velocity, dtype=np.float64)
    _, th_hit, ph_hit = cart_to_sph(guess)
    return sph_to_cart(boundary_radius, th_hit, ph_hit)


def boundary_limited_rk4_step(
    x: np.ndarray,
    direction: float,
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
    r_grid: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    step_size: float,
    boundary_mode: str,
    boundary_margin: float = 0.20,
    sampler=None,
) -> tuple[np.ndarray | None, str, float | None]:
    """
    Boundary-aware RK4 step for dx/ds = +/-B/|B|.

    Returns (x_new, status, hit_radius).  status is one of:
      ok, hit_inner, hit_outer, hit_cmb, interpolation_stop.

    The step uses RK4 away from boundaries.  When the local radial derivative
    predicts a boundary crossing within this step, the endpoint is placed
    exactly on the spherical boundary.  Otherwise the step length is reduced
    adaptively if an intermediate RK4 sample would leave the interpolation
    domain.
    """
    x = np.asarray(x, dtype=np.float64)
    r_now, th_now, ph_now = cart_to_sph(x)
    rmin = float(r_grid[0])
    rmax = float(r_grid[-1])
    h_requested = float(step_size)
    if not math.isfinite(h_requested) or h_requested <= 0.0:
        raise ValueError("Field-line step size must be finite and strictly positive.")
    h_min = max(radial_boundary_tolerance(r_now), 1.0e-7 * h_requested)
    r_now = radial_coordinate_in_domain(r_now, rmin, rmax)
    if r_now is None:
        return None, "interpolation_stop", None

    k1 = interpolate_B_cartesian(x, Br, Bt, Bp, r_grid, theta_grid, phi_grid, sampler)
    if k1 is None:
        return None, "interpolation_stop", None
    velocity = float(direction) * k1
    er, _, _ = spherical_basis(th_now, ph_now)
    drds = float(np.dot(velocity, er))

    boundary_radius = None
    boundary_status = None

    if boundary_mode == "shell":
        if drds > 0.0 and r_now < rmax:
            h_to_outer = (rmax - r_now) / drds
            if 0.0 <= h_to_outer <= h_requested:
                boundary_radius = rmax
                boundary_status = "hit_outer"
        elif drds < 0.0 and r_now > rmin:
            h_to_inner = (rmin - r_now) / drds
            if 0.0 <= h_to_inner <= h_requested:
                boundary_radius = rmin
                boundary_status = "hit_inner"
    elif boundary_mode == "exterior":
        if drds < 0.0 and r_now >= rmin:
            h_to_cmb = (rmin - r_now) / drds
            if 0.0 <= h_to_cmb <= h_requested:
                boundary_radius = rmin
                boundary_status = "hit_cmb"
        elif drds > 0.0 and r_now <= rmax:
            h_to_outer = (rmax - r_now) / drds
            if 0.0 <= h_to_outer <= h_requested:
                boundary_radius = rmax
                boundary_status = "hit_outer"

    if boundary_radius is not None:
        return local_boundary_hit(x, velocity, float(boundary_radius)), str(boundary_status), float(boundary_radius)

    h = h_requested
    while abs(h) >= h_min:
        x_new = rk4_step_cartesian(x, direction, Br, Bt, Bp, r_grid, theta_grid, phi_grid, h, sampler)
        if x_new is None:
            h *= 0.5
            continue

        r_new = radius_of(x_new)
        if boundary_mode == "shell" and (r_new < rmin or r_new > rmax):
            hit_radius = rmin if r_new < rmin else rmax
            status = "hit_inner" if r_new < rmin else "hit_outer"
            return segment_sphere_intersection(x, x_new, hit_radius), status, float(hit_radius)
        if boundary_mode == "exterior" and (r_new < rmin or r_new > rmax):
            hit_radius = rmin if r_new < rmin else rmax
            status = "hit_cmb" if r_new < rmin else "hit_outer"
            return segment_sphere_intersection(x, x_new, hit_radius), status, float(hit_radius)

        return x_new, "ok", None

    return None, "interpolation_stop", None

def trace_one_line(
    seed: np.ndarray,
    direction: float,
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
    r_grid: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    step_size: float,
    max_steps: int,
    sampler=None,
    progress=None,
    branch="internal",
) -> list[list[float]]:
    """Trace one shell field-line branch with RK4 and exact shell-boundary endpoints."""
    points: list[list[float]] = []
    x = np.asarray(seed, dtype=np.float64).copy()

    rmin = float(r_grid[0])
    rmax = float(r_grid[-1])
    min_sep = 1.0e-6 * max(abs(rmax), 1.0)
    if sampler is None:
        sampler = _FieldLineSampler(Br, Bt, Bp, r_grid, theta_grid, phi_grid)

    for step in range(max_steps):
        if progress is not None and step % 64 == 0:
            progress.tick(f"{branch}, step {step + 1}/{max_steps}")
        r_now = radius_of(x)
        if radial_coordinate_in_domain(r_now, rmin, rmax) is None:
            break

        append_point(points, x, min_sep)

        x_new, status, _ = boundary_limited_rk4_step(
            x,
            direction,
            Br,
            Bt,
            Bp,
            r_grid,
            theta_grid,
            phi_grid,
            step_size,
            boundary_mode="shell",
            sampler=sampler,
        )
        if x_new is None:
            break

        if status in ("hit_inner", "hit_outer"):
            append_point(points, x_new, min_sep)
            break

        append_point(points, x_new, min_sep)
        x = x_new

    return points

def rk4_step_cartesian(
    x: np.ndarray,
    direction: float,
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
    r_grid: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    step_size: float,
    sampler=None,
) -> np.ndarray | None:
    """One RK4 step for dx/ds = +/- B/|B| in Cartesian coordinates."""
    k1 = interpolate_B_cartesian(x, Br, Bt, Bp, r_grid, theta_grid, phi_grid, sampler)
    if k1 is None:
        return None
    k1 *= direction

    k2 = interpolate_B_cartesian(x + 0.5 * step_size * k1, Br, Bt, Bp, r_grid, theta_grid, phi_grid, sampler)
    if k2 is None:
        return None
    k2 *= direction

    k3 = interpolate_B_cartesian(x + 0.5 * step_size * k2, Br, Bt, Bp, r_grid, theta_grid, phi_grid, sampler)
    if k3 is None:
        return None
    k3 *= direction

    k4 = interpolate_B_cartesian(x + step_size * k3, Br, Bt, Bp, r_grid, theta_grid, phi_grid, sampler)
    if k4 is None:
        return None
    k4 *= direction

    return x + (step_size / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4)


def trace_exterior_cmb_to_cmb_arc(
    seed: np.ndarray,
    direction: float,
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
    r_grid: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    step_size: float,
    max_steps: int,
    min_points: int,
    adaptive_step: bool = False,
    sampler=None,
    progress=None,
) -> tuple[list[list[float]], str, float]:
    """Trace an exterior arc, refining short returns instead of deleting them.

    Closure requires a resolved excursion above rounding noise, independent of
    the step and of rmax. Retry under-sampled short arcs with smaller steps so
    min_points controls curve sampling rather than a minimum physical height.
    """
    if not math.isfinite(step_size) or step_size <= 0.0 or max_steps < 1:
        raise ValueError("Exterior tracing requires a positive step and max_steps >= 1.")
    if sampler is None:
        sampler = _FieldLineSampler(Br, Bt, Bp, r_grid, theta_grid, phi_grid)
    for refinement in range(9):
        result = _trace_exterior_arc(
            seed, direction, Br, Bt, Bp, r_grid, theta_grid, phi_grid,
            step_size * 0.5**refinement, max_steps, max(3, int(min_points)), adaptive_step,
            sampler, progress,
        )
        if result[1] not in ("short_arc", "immediate_cmb"):
            return result
    return result


def _trace_exterior_arc(
    seed: np.ndarray, direction: float,
    Br: np.ndarray, Bt: np.ndarray, Bp: np.ndarray,
    r_grid: np.ndarray, theta_grid: np.ndarray, phi_grid: np.ndarray,
    step_size: float, max_steps: int, min_points: int, adaptive_step: bool,
    sampler=None, progress=None,
) -> tuple[list[list[float]], str, float]:
    """
    Trace one exterior potential-field arc as a CMB-to-CMB segment.

    The arc is integrated with boundary-aware RK4 in the exterior domain.  When
    the line returns to the CMB, the endpoint is placed exactly on r = r_cmb.
    This gives more geometrically coherent exterior arcs than the previous
    first-order stepping while avoiding invalid RK4 samples just inside the CMB.
    """
    r_outer = float(r_grid[0])
    r_max_allowed = float(r_grid[-1])
    # Preserve the paired shell footpoint bit for bit. Its computed norm may
    # differ from R by a few ulps; only project seeds genuinely off the sphere.
    x = np.asarray(seed, dtype=np.float64).copy()
    r_seed, theta_seed, phi_seed = cart_to_sph(x)
    tolerance = radial_boundary_tolerance(r_outer)
    if abs(r_seed - r_outer) > tolerance:
        x = sph_to_cart(r_outer, theta_seed, phi_seed)

    points: list[list[float]] = []
    append_point(points, x)

    r0 = radius_of(x)
    max_r_seen = float(r0)
    moved_outward = False
    outward_threshold = r_outer + 4.0 * tolerance
    min_sep = tolerance

    for step in range(max_steps):
        if progress is not None and step % 64 == 0:
            progress.tick(f"exterior, step {step + 1}/{max_steps}")
        r_now = radius_of(x)
        max_r_seen = max(max_r_seen, r_now)

        if r_now > r_max_allowed + radial_boundary_tolerance(r_max_allowed):
            return points, "hit_external_rmax", max_r_seen

        if r_now < r_outer - tolerance:
            if moved_outward:
                _, tt, pp = cart_to_sph(x)
                foot = sph_to_cart(r_outer, tt, pp)
                append_point(points, foot, min_sep)
                return points, "returned_cmb" if len(points) >= min_points else "short_arc", max_r_seen
            return points, "immediate_cmb", max_r_seen

        # Potential fields become smoother far from the CMB. Growing steps
        # allow long arcs within the step budget, then shrink again on return.
        # Explicit --line-step-size retains fixed requested steps.
        local_step = step_size
        if adaptive_step:
            local_step = min(step_size * max(1.0, r_now / r_outer)**2, 0.02 * r_now)
        x_new, status, hit_radius = boundary_limited_rk4_step(
            x,
            direction,
            Br,
            Bt,
            Bp,
            r_grid,
            theta_grid,
            phi_grid,
            local_step,
            boundary_mode="exterior",
            sampler=sampler,
        )

        if x_new is None:
            return points, "interpolation_stop", max_r_seen

        r_new = radius_of(x_new)
        max_r_seen = max(max_r_seen, r_new)

        if r_new >= outward_threshold:
            moved_outward = True

        if status == "hit_outer":
            append_point(points, x_new, min_sep)
            return points, "hit_external_rmax", max_r_seen

        if status == "hit_cmb" or r_new < r_outer - tolerance:
            if moved_outward:
                # x_new is already projected exactly to r_cmb by the event handler.
                _, tt, pp = cart_to_sph(x_new)
                foot = sph_to_cart(r_outer, tt, pp)
                append_point(points, foot, min_sep)
                return points, "returned_cmb" if len(points) >= min_points else "short_arc", max_r_seen
            return points, "immediate_cmb", max_r_seen

        append_point(points, x_new, min_sep)
        x = x_new

    return points, "max_steps", max_r_seen

@cached_calculation(mutates=("exterior_lines",))
def connect_exterior_return_footpoints(
    shell_lines, exterior_lines, Br, Bt, Bp, r_grid, theta, phi, step_size, max_steps,
):
    """Continue closed exterior arcs into the simulated field at their return end.

    One extra internal branch per arc, with no recursive tracing of subsequent
    CMB crossings. Keep the same oriented +/-B direction across the boundary.
    A radial-polarity mismatch is reported rather than fabricating continuity.
    """
    extra, counts = [], {}
    R = float(r_grid[-1])
    source_ids = {line.get("line_id") for line in shell_lines}
    sampler = _FieldLineSampler(Br, Bt, Bp, r_grid, theta, phi)
    progress = TraceProgress("Tracing internal return branches", len(exterior_lines), max_steps, item="arcs")
    for index, arc in enumerate(exterior_lines):
        progress.begin(index)
        if arc.get("status") != "returned_cmb" or len(arc.get("points", [])) < 2:
            continue
        origin_id = arc.get("paired_shell_line_id")
        if origin_id is None or origin_id not in source_ids:
            continue
        arc["line_group_id"] = origin_id
        seed = np.asarray(arc["points"][-1], dtype=np.float64)
        radius, th, ph = cart_to_sph(seed)
        br = interp_spherical_field(Br, r_grid, theta, phi, radius, th, ph)
        direction = float(arc["direction"])
        if not math.isfinite(br) or abs(br) <= 1e-300:
            status = "invalid_or_zero_br"
        elif direction * br >= 0.0:
            status = "radial_polarity_mismatch"
        else:
            points = trace_one_line(seed, direction, Br, Bt, Bp, r_grid, theta, phi, step_size, max_steps,
                                    sampler=sampler, progress=progress, branch="return")
            if len(points) < 2 or min(radius_of(np.asarray(p)) for p in points) >= R - radial_boundary_tolerance(R):
                status = "no_inward_branch"
            else:
                line_id = f"{origin_id}:return"
                extra.append({
                    "line_id": line_id, "line_group_id": origin_id,
                    "paired_exterior_line_id": arc.get("line_id"),
                    "seed": seed.tolist(), "cmb_seed": seed.tolist(),
                    "cmb_seed_source": "exterior_return_footpoint", "cmb_seed_point_index": 0,
                    "cmb_br_seed": float(br), "polarity": 1 if br > 0 else -1,
                    "polarity_definition": "sign of simulation Br at this returning CMB footpoint",
                    "region": "fluid_shell", "mode": "shell_from_exterior_return",
                    "direction": direction, "points": points,
                    "strength": sample_line_strengths(points, Br, Bt, Bp, r_grid, theta, phi,
                                                       sampler=sampler, progress=progress),
                    "start_r": radius_of(np.asarray(points[0])),
                    "end_r": radius_of(np.asarray(points[-1])),
                })
                arc["paired_shell_return_line_id"] = line_id
                status = "connected"
        arc["return_connection_status"] = status
        counts[status] = counts.get(status, 0) + 1
    progress.finish(len(extra))
    print(f"  Exterior return-footpoint connections: {counts}", flush=True)
    return extra, counts


@cached_calculation
def external_potential_field_from_BP(
    BP_lsd: np.ndarray,
    r_state: np.ndarray,
    r_ext: np.ndarray,
    lmax: int,
    mmax: int,
    user_modules: Any,
    btheta_sign: float = -1.0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Build a potential magnetic field outside the CMB from the surface poloidal
    coefficients.

    For r >= r_cmb, the exterior poloidal scalar is taken as

        P_lm(r) = P_lm(r_cmb) * (r_cmb / r)^(l+1)

    and the toroidal component is zero. This gives exterior field lines, not
    field lines inside the fluid shell.
    """
    if not hasattr(user_modules, "shtns") or not hasattr(user_modules, "lsd_to_shtns"):
        raise RuntimeError("modules.py must expose shtns and lsd_to_shtns for exterior field-line tracing.")

    shtns = user_modules.shtns
    sh = shtns.sht(int(lmax), int(mmax), 1, shtns.sht_schmidt | shtns.SHT_NO_CS_PHASE)
    nlat, nphi = sh.set_grid()

    theta_ext = np.arccos(sh.cos_theta)
    phi_ext = np.linspace(0.0, 2.0 * np.pi, nphi, endpoint=False)

    BP_shtns = user_modules.lsd_to_shtns(BP_lsd, sh)
    P_cmb = BP_shtns[:, -1]

    ell = np.asarray(sh.l, dtype=np.float64)
    r_cmb = float(r_state[-1])

    Br_ext = np.zeros((len(r_ext), nlat, nphi), dtype=np.float64)
    Bt_ext = np.zeros_like(Br_ext)
    Bp_ext = np.zeros_like(Br_ext)

    zero = np.zeros_like(P_cmb)

    for k, rr in enumerate(r_ext):
        rr = float(rr)
        factor = (r_cmb / rr) ** (ell + 1.0)
        P = P_cmb * factor

        Qlm = (ell * (ell + 1.0) / rr) * P
        # SHTns defines the tangential spheroidal field as r*grad(S).  Since
        # P_lm is proportional to r^(-l-1) outside the CMB, its divergence-free
        # relation S_lm = r^(-1) d(r P_lm)/dr gives S_lm = -l P_lm/r.
        # The override is retained only for explicit diagnostic comparisons.
        Slm = float(btheta_sign) * (ell / rr) * P
        Tlm = zero

        Br_ext[k], Bt_ext[k], Bp_ext[k] = sh.synth(Qlm, Slm, Tlm)

    return Br_ext, Bt_ext, Bp_ext, np.ascontiguousarray(theta_ext), np.ascontiguousarray(phi_ext)



@cached_calculation
def synthesize_cmb_Br_ltrunc(
    BP_lsd: np.ndarray,
    r_state: np.ndarray,
    lmax: int,
    mmax: int,
    l_trunc: int,
    user_modules: Any,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Synthesize B_r on the CMB after truncating the poloidal magnetic
    coefficients to spherical-harmonic degree l <= l_trunc.

    Output is a 2-D array shaped as (ntheta, nphi), using the same SHTns grid
    convention as PolTor_to_spat/SH_to_spat.
    """
    if not hasattr(user_modules, "shtns") or not hasattr(user_modules, "lsd_to_shtns"):
        raise RuntimeError("modules.py must expose shtns and lsd_to_shtns for CMB Br truncation.")

    l_trunc = int(l_trunc)
    if l_trunc < 0:
        raise ValueError("--cmb-br-ltrunc must be >= 0")

    shtns = user_modules.shtns
    sh = shtns.sht(int(lmax), int(mmax), 1, shtns.sht_schmidt | shtns.SHT_NO_CS_PHASE)
    nlat, nphi = sh.set_grid()

    theta = np.arccos(sh.cos_theta)
    phi = np.linspace(0.0, 2.0 * np.pi, nphi, endpoint=False)

    BP_shtns = user_modules.lsd_to_shtns(BP_lsd, sh)
    P_cmb = BP_shtns[:, -1].copy()
    P_cmb[np.asarray(sh.l) > l_trunc] = 0.0

    ell = np.asarray(sh.l, dtype=np.float64)
    r_cmb = float(r_state[-1])
    Qlm = (ell * (ell + 1.0) / r_cmb) * P_cmb

    Br_cmb = sh.synth(Qlm)
    return np.ascontiguousarray(Br_cmb, dtype=np.float64), np.ascontiguousarray(theta), np.ascontiguousarray(phi)


@cached_calculation
def synthesize_potential_Br_surface_ltrunc(
    BP_lsd: np.ndarray,
    r_state: np.ndarray,
    lmax: int,
    mmax: int,
    l_trunc: int,
    target_radius: float,
    user_modules: Any,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Synthesize external potential-field B_r at ``target_radius``.

    The CMB poloidal coefficients are truncated to ``l <= l_trunc`` and
    continued through the current-free mantle.  For each spherical-harmonic
    degree, the radial field obeys

        B_r^{l,m}(r) = B_r^{l,m}(r_cmb) (r_cmb / r)^(l + 2).

    ``target_radius`` and the state radii must use the same nondimensional
    length scale.
    """
    if not hasattr(user_modules, "shtns") or not hasattr(user_modules, "lsd_to_shtns"):
        raise RuntimeError("modules.py must expose shtns and lsd_to_shtns for Earth-surface Br.")

    l_trunc = int(l_trunc)
    if l_trunc < 0:
        raise ValueError("--earth-br-ltrunc must be >= 0")

    r_cmb = float(r_state[-1])
    target_radius = float(target_radius)
    if r_cmb <= 0.0 or target_radius < r_cmb:
        raise ValueError("Earth-surface target radius must be at or outside the CMB.")

    shtns = user_modules.shtns
    sh = shtns.sht(int(lmax), int(mmax), 1, shtns.sht_schmidt | shtns.SHT_NO_CS_PHASE)
    nlat, nphi = sh.set_grid()
    theta = np.arccos(sh.cos_theta)
    phi = np.linspace(0.0, 2.0 * np.pi, nphi, endpoint=False)

    BP_shtns = user_modules.lsd_to_shtns(BP_lsd, sh)
    P_cmb = BP_shtns[:, -1].copy()
    ell = np.asarray(sh.l, dtype=np.float64)
    P_cmb[ell > l_trunc] = 0.0
    P_cmb[ell == 0] = 0.0

    # Exterior poloidal potential: P_lm(r) = P_lm(r_cmb) (r_cmb/r)^(l+1).
    P_target = P_cmb * (r_cmb / target_radius) ** (ell + 1.0)
    Qlm_target = (ell * (ell + 1.0) / target_radius) * P_target
    Br_target = sh.synth(Qlm_target)
    return (
        np.ascontiguousarray(Br_target, dtype=np.float64),
        np.ascontiguousarray(theta),
        np.ascontiguousarray(phi),
    )


@cached_calculation(attributes=("last_status_counts", "last_seed_counts"))
def compute_external_field_lines_from_cmb(
    Br_ext: np.ndarray,
    Bt_ext: np.ndarray,
    Bp_ext: np.ndarray,
    r_ext: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    ntheta_seed: int,
    nphi_seed: int,
    max_steps: int,
    step_size: float,
    min_points: int = 8,
    closed_only: bool = True,
    seed_records: list[dict[str, Any]] | None = None,
    adaptive_step: bool = False,
) -> list[dict[str, Any]]:
    """
    Trace exterior potential/poloidal field lines as CMB-to-CMB arcs.

    With ``seed_records``, each line starts at the exact ``cmb_seed`` recorded
    for a shell line, so the interior and exterior segments meet geometrically.
    Without it, a regular CMB grid is used.  The integration direction is the
    sign of B_r at the starting footpoint, which always selects the branch that
    initially points out of the CMB.
    """
    r_outer = float(r_ext[0])

    seeds: list[dict[str, Any]] = []
    skipped: dict[str, int] = {}
    if seed_records is None:
        theta_seeds = np.linspace(0.08 * math.pi, 0.92 * math.pi, ntheta_seed)
        phi_seeds = np.linspace(0.0, 2.0 * math.pi, nphi_seed, endpoint=False)
        for itheta, theta in enumerate(theta_seeds):
            for iphi, phi in enumerate(phi_seeds):
                seeds.append(
                    {
                        "theta": float(theta),
                        "phi": float(phi),
                        "line_id": f"cmb-grid-{itheta:04d}-{iphi:04d}",
                        "seed_source": "regular_cmb_grid",
                    }
                )
    else:
        for record in seed_records:
            if record.get("cmb_seed_source") != "traced_cmb_intersection":
                skipped["no_traced_cmb_intersection"] = skipped.get("no_traced_cmb_intersection", 0) + 1
                continue
            raw_seed = np.asarray(record.get("cmb_seed", []), dtype=np.float64)
            if raw_seed.shape != (3,) or not np.isfinite(raw_seed).all():
                skipped["invalid_cmb_seed"] = skipped.get("invalid_cmb_seed", 0) + 1
                continue
            _, theta, phi = cart_to_sph(raw_seed)
            seeds.append(
                {
                    "theta": float(theta),
                    "phi": float(phi),
                    "line_id": record.get("line_id"),
                    "seed_source": "paired_shell_cmb_intersection",
                    "source_cmb_br_seed": record.get("cmb_br_seed"),
                    "source_polarity": record.get("polarity"),
                    "point": raw_seed.copy(),
                }
            )

    lines: list[dict[str, Any]] = []
    status_counts: dict[str, int] = {}

    sampler = _FieldLineSampler(Br_ext, Bt_ext, Bp_ext, r_ext, theta_grid, phi_grid)
    progress = TraceProgress("Tracing exterior field lines", len(seeds), max_steps)
    for index, seed_record in enumerate(seeds):
        progress.begin(index)
        theta = float(seed_record["theta"])
        phi = float(seed_record["phi"])
        br_cmb = interp_spherical_field(Br_ext, r_ext, theta_grid, phi_grid, r_outer, theta, phi)
        if not math.isfinite(br_cmb) or abs(br_cmb) <= 1.0e-300:
            skipped["zero_or_invalid_br"] = skipped.get("zero_or_invalid_br", 0) + 1
            continue

        cmb_seed = np.asarray(seed_record["point"], dtype=np.float64).copy() if "point" in seed_record else sph_to_cart(r_outer, theta, phi)
        # dx/ds = direction*B/|B|.  Choosing direction=sign(Br) makes
        # direction*Br positive, hence the first step is into r > r_cmb.
        direction = 1.0 if br_cmb > 0.0 else -1.0
        points, status, max_r_seen = trace_exterior_cmb_to_cmb_arc(
            cmb_seed,
            direction,
            Br_ext,
            Bt_ext,
            Bp_ext,
            r_ext,
            theta_grid,
            phi_grid,
            step_size,
            max_steps,
            min_points,
            adaptive_step=adaptive_step,
            sampler=sampler,
            progress=progress,
        )
        status_counts[status] = status_counts.get(status, 0) + 1
        if closed_only and (status != "returned_cmb" or len(points) < min_points):
            continue
        if len(points) < 2:
            continue

        polarity = 1 if br_cmb > 0.0 else -1
        source_br = seed_record.get("source_cmb_br_seed")
        source_polarity = seed_record.get("source_polarity")
        polarity_matches_source = (
            None if source_polarity is None else bool(int(source_polarity) == polarity)
        )
        start_r = radius_of(np.asarray(points[0], dtype=np.float64)) if points else float("nan")
        end_r = radius_of(np.asarray(points[-1], dtype=np.float64)) if points else float("nan")
        strengths = sample_line_strengths(points, Br_ext, Bt_ext, Bp_ext, r_ext, theta_grid, phi_grid,
                                         sampler=sampler, progress=progress)
        lines.append(
            {
                "line_id": seed_record.get("line_id"),
                "paired_shell_line_id": (
                    seed_record.get("line_id")
                    if seed_record.get("seed_source") == "paired_shell_cmb_intersection"
                    else None
                ),
                "seed": [float(cmb_seed[0]), float(cmb_seed[1]), float(cmb_seed[2])],
                "cmb_seed": [float(cmb_seed[0]), float(cmb_seed[1]), float(cmb_seed[2])],
                "seed_source": seed_record.get("seed_source"),
                "polarity": polarity,
                "polarity_definition": "sign of exterior Br at the starting CMB footpoint: +1 outward, -1 inward",
                "cmb_br_seed": float(br_cmb),
                "source_cmb_br_seed": float(source_br) if source_br is not None else None,
                "polarity_matches_source": polarity_matches_source,
                "region": "outside_cmb_potential_poloidal",
                "mode": "exterior_potential_poloidal_cmb_to_cmb_rk4",
                "integrator": "boundary-aware RK4 with CMB roundoff tolerance and short-arc refinement",
                "status": status,
                "direction": float(direction),
                "max_r": float(max_r_seen),
                "start_r": float(start_r),
                "end_r": float(end_r),
                "end_r_error": float(abs(end_r - r_outer)) if math.isfinite(end_r) else None,
                "strength_kind": "Babs",
                "strength": strengths,
                "points": points,
            }
        )

    progress.finish(len(lines))
    compute_external_field_lines_from_cmb.last_status_counts = status_counts
    compute_external_field_lines_from_cmb.last_seed_counts = {
        "input": len(seed_records) if seed_records is not None else int(ntheta_seed * nphi_seed),
        "traced": sum(status_counts.values()), "retained": len(lines), "skipped": skipped,
    }
    return lines


@cached_calculation
def compute_shell_field_lines_from_cmb(
    Br: np.ndarray,
    Bt: np.ndarray,
    Bp: np.ndarray,
    r_grid: np.ndarray,
    theta_grid: np.ndarray,
    phi_grid: np.ndarray,
    ntheta_seed: int,
    nphi_seed: int,
    max_steps: int,
    step_size: float,
    seed_offset: float,
    min_points: int = 12,
    full_sphere: bool = False,
) -> list[dict[str, Any]]:
    """
    Trace the actual simulation magnetic field inside the conducting fluid domain.
    For shell models the solid inner core is excluded; for full-sphere models the
    exact centre is treated as the coordinate-singular inner endpoint. Each line
    is integrated in both
    directions from a seed just below the CMB, then concatenated so the visible
    object is a complete field-line segment rather than a one-sided trace.

    This is the mode to use when you want the dynamo field lines to loop through
    the outer-core fluid shell.
    """
    r_inner = float(r_grid[0])
    r_outer = float(r_grid[-1])
    seed_r = max(r_inner + 2.0 * step_size, r_outer - seed_offset)

    # Avoid exactly the poles because spherical basis components are singular.
    theta_seeds = np.linspace(0.08 * math.pi, 0.92 * math.pi, ntheta_seed)
    phi_seeds = np.linspace(0.0, 2.0 * math.pi, nphi_seed, endpoint=False)

    lines: list[dict[str, Any]] = []
    sampler = _FieldLineSampler(Br, Bt, Bp, r_grid, theta_grid, phi_grid)
    progress = TraceProgress("Tracing internal field lines", ntheta_seed * nphi_seed, max_steps)

    for itheta, theta in enumerate(theta_seeds):
        for iphi, phi in enumerate(phi_seeds):
            progress.begin(itheta * nphi_seed + iphi)
            # Use the CMB value for polarity so shell and exterior lines seeded
            # at the same (theta, phi) use the same colour convention.
            br_cmb = interp_spherical_field(Br, r_grid, theta_grid, phi_grid, r_outer, theta, phi)
            br_seed = interp_spherical_field(Br, r_grid, theta_grid, phi_grid, seed_r, theta, phi)
            if not math.isfinite(br_seed) or abs(br_seed) <= 1.0e-300:
                continue
            if not math.isfinite(br_cmb) or abs(br_cmb) <= 1.0e-300:
                br_cmb = br_seed

            seed = sph_to_cart(seed_r, float(theta), float(phi))
            nominal_cmb_seed = sph_to_cart(r_outer, float(theta), float(phi))

            forward = trace_one_line(
                seed,
                1.0,
                Br,
                Bt,
                Bp,
                r_grid,
                theta_grid,
                phi_grid,
                step_size,
                max_steps,
                sampler=sampler,
                progress=progress,
                branch="forward",
            )
            backward = trace_one_line(
                seed,
                -1.0,
                Br,
                Bt,
                Bp,
                r_grid,
                theta_grid,
                phi_grid,
                step_size,
                max_steps,
                sampler=sampler,
                progress=progress,
                branch="backward",
            )

            if not forward and not backward:
                continue

            if backward:
                points = list(reversed(backward))
                if forward:
                    points += forward[1:]
            else:
                points = forward

            if len(points) < min_points:
                continue

            p0 = np.asarray(points[0], dtype=np.float64)
            p1 = np.asarray(points[-1], dtype=np.float64)
            endpoint_distance = float(np.linalg.norm(p1 - p0))
            closed = endpoint_distance <= 2.5 * step_size

            start_r = radius_of(np.asarray(points[0], dtype=np.float64)) if points else float("nan")
            end_r = radius_of(np.asarray(points[-1], dtype=np.float64)) if points else float("nan")
            outer_tolerance = max(1.0e-10 * max(abs(r_outer), 1.0), 1.0e-8 * step_size)
            cmb_candidates = [
                (index, point)
                for index, point in ((0, p0), (len(points) - 1, p1))
                if abs(radius_of(point) - r_outer) <= outer_tolerance
            ]
            if cmb_candidates:
                cmb_point_index, cmb_point = min(
                    cmb_candidates,
                    key=lambda item: float(np.linalg.norm(item[1] - nominal_cmb_seed)),
                )
                _, cmb_theta, cmb_phi = cart_to_sph(cmb_point)
                cmb_seed = sph_to_cart(r_outer, cmb_theta, cmb_phi)
                cmb_seed_source = "traced_cmb_intersection"
            else:
                cmb_point_index = None
                cmb_seed = nominal_cmb_seed
                cmb_seed_source = "nominal_radial_projection"

            _, cmb_theta, cmb_phi = cart_to_sph(cmb_seed)
            br_at_cmb_seed = interp_spherical_field(
                Br, r_grid, theta_grid, phi_grid, r_outer, cmb_theta, cmb_phi
            )
            if not math.isfinite(br_at_cmb_seed) or abs(br_at_cmb_seed) <= 1.0e-300:
                br_at_cmb_seed = br_cmb
            polarity = 1 if br_at_cmb_seed >= 0.0 else -1
            strengths = sample_line_strengths(points, Br, Bt, Bp, r_grid, theta_grid, phi_grid,
                                             sampler=sampler, progress=progress)
            lines.append(
                {
                    "line_id": f"cmb-grid-{itheta:04d}-{iphi:04d}",
                    "seed": [float(seed[0]), float(seed[1]), float(seed[2])],
                    "cmb_seed": [float(cmb_seed[0]), float(cmb_seed[1]), float(cmb_seed[2])],
                    "nominal_cmb_seed": [
                        float(nominal_cmb_seed[0]),
                        float(nominal_cmb_seed[1]),
                        float(nominal_cmb_seed[2]),
                    ],
                    "cmb_seed_source": cmb_seed_source,
                    "cmb_seed_point_index": cmb_point_index,
                    "cmb_seed_offset_from_nominal": float(np.linalg.norm(cmb_seed - nominal_cmb_seed)),
                    "polarity": polarity,
                    "polarity_definition": "sign of actual simulation Br at the traced CMB footpoint: +1 outward, -1 inward",
                    "cmb_br_seed": float(br_at_cmb_seed),
                    "region": "full_fluid_sphere" if full_sphere else "fluid_shell_outside_inner_core",
                    "mode": "full_sphere_bidirectional_actual_B_rk4" if full_sphere else "shell_bidirectional_actual_B_rk4",
                    "integrator": "boundary-aware RK4 with exact inner/outer spherical-boundary endpoints",
                    "closed": bool(closed),
                    "endpoint_distance": endpoint_distance,
                    "start_r": float(start_r),
                    "end_r": float(end_r),
                    "strength_kind": "Babs",
                    "strength": strengths,
                    "points": points,
                }
            )

    progress.finish(len(lines))
    return lines

# -----------------------------------------------------------------------------
# Main converter
# -----------------------------------------------------------------------------


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Convert a spectral Leeds spherical-dynamo state into Three.js viewer data."
    )

    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--state", "--file", dest="state", help="Path to a specific state*.cdf.dat file. --file is an alias for --state.")
    src.add_argument("--folder", help="Folder containing state*.cdf.dat files; the latest state number is used.")

    p.add_argument("--pattern", default="state*.cdf.dat", help="State filename pattern when using --folder.")
    add_output_argument(p)
    p.add_argument("--out", default="public/data", help="Output directory for viewer data.")
    p.add_argument("--modules-dir", default=None, help="Directory containing modules.py, if not in the current directory.")
    p.add_argument(
        "--skip-inner-core-data", action="store_true",
        help=("Do not read or append the separate icr/icBP/icBT records. "
              "Use for unused or invalid IC records when only the main grid is needed. "
              "Preserves the main grid and geometry detection; does not replace missing data with zeros. "
              "Cannot be combined with --inner-core-only."),
    )
    p.add_argument(
        "--no-inner-core",
        "--full-sphere",
        dest="no_inner_core",
        action="store_true",
        help=(
            "Convert a full-sphere Leeds state whose radial grid includes r=0. "
            "Stage-5/6 regular coefficients G_lm(x), x=r^2, are detected from the "
            "NetCDF radial_representation attributes and transformed with the same "
            "direct regular QST formulae and seven-point x derivatives as Leeds. "
            "Legacy conventional coefficients are projected with the bounded Leeds "
            "K=7 regular projector. Alias: --full-sphere. Full-sphere states are also "
            "detected automatically."
        ),
    )
    p.add_argument(
        "--center-tolerance",
        type=float,
        default=1.0e-12,
        help="Relative tolerance used to identify r=0 in full-sphere states. Default: 1e-12.",
    )
    p.add_argument(
        "--geometry",
        choices=["auto", "full-sphere", "shell", "conducting-inner-core"],
        default="auto",
        help=(
            "Physical fluid geometry. In auto mode, r=0 selects the regular full-radius "
            "transform, but a leading zero-velocity interval with magnetic field inside it "
            "is classified as a shell with a conducting inner core."
        ),
    )
    p.add_argument(
        "--conducting-inner-core",
        action="store_true",
        help="Alias for --geometry conducting-inner-core.",
    )
    p.add_argument(
        "--fluid-inner-radius",
        type=float,
        default=None,
        help=(
            "Explicit fluid inner-boundary radius. Use this when a no-slip boundary makes "
            "the exact ICB ambiguous from the first non-zero velocity point."
        ),
    )
    p.add_argument(
        "--flow-zero-rel-tol",
        type=float,
        default=1.0e-10,
        help="Relative spectral velocity threshold used to detect a zero-flow inner core.",
    )
    p.add_argument(
        "--flow-zero-abs-tol",
        type=float,
        default=0.0,
        help="Absolute spectral velocity threshold used to detect a zero-flow inner core.",
    )
    p.add_argument(
        "--min-inner-core-points",
        type=int,
        default=2,
        help="Minimum leading zero-velocity radial points required for automatic inner-core detection.",
    )
    p.add_argument(
        "--min-inner-core-radius-fraction",
        type=float,
        default=0.02,
        help=(
            "Minimum inferred ICB radius divided by r_outer for automatic inner-core "
            "detection. This prevents regular full-sphere behaviour confined to the "
            "first few central points from being mistaken for a solid inner core."
        ),
    )
    p.add_argument(
        "--inner-core-validation-buffer-points",
        type=int,
        default=3,
        help=(
            "Radial points excluded immediately below the inferred ICB when validating "
            "zero physical velocity. Default 3 matches the half-width of the Leeds "
            "seven-point x-derivative stencil."
        ),
    )

    # Optional explicit parameter overrides. If omitted, the converter tries to
    # read them from the state-file global attributes, then prompts for missing values.
    p.add_argument("--Pm", "--PrMag", dest="Pm", type=float, help="Magnetic Prandtl number override.")
    p.add_argument("--Ek", "--E", dest="Ek", type=float, default=None, help="Ekman number metadata/N2 override. Aliases: --Ek, --E.")
    p.add_argument("--Pr", "--PrT", "--Pr_T", dest="Pr", type=float, default=None, help="Thermal Prandtl number metadata/N2 override.")
    p.add_argument("--Sc", "--PrC", "--Pr_C", dest="Sc", type=float, default=None, help="Compositional Prandtl/Schmidt number metadata/N2 override.")
    p.add_argument("--RaT", "--Ra", "--Ra_T", dest="RaT", type=float, default=None, help="Thermal Rayleigh number metadata/N2 override.")
    p.add_argument("--RaC", "--Ra_C", "--Ra_comp", dest="RaC", type=float, default=None, help="Compositional Rayleigh number metadata/N2 override.")
    p.add_argument(
        "--no-parameter-prompt",
        action="store_true",
        help="Do not prompt for missing Ek/Pr/Sc/RaT/RaC/Pm; keep missing values as NaN.",
    )

    p.add_argument("--alpha-map", type=int, default=-1, help="alpha_map argument passed to PolTor_to_spat.")
    p.add_argument(
        "--magnetic-tol",
        type=float,
        default=1.0e-300,
        help="If max(max(abs(BP)), max(abs(BT))) is <= this value, treat the state as non-magnetic and skip B fields.",
    )
    p.add_argument(
        "--cmb-br-ltrunc",
        type=int,
        default=None,
        help=(
            "If set, export an extra CMB-only field Br_CMB_lmax<L> obtained by "
            "synthesizing B_r at the CMB after truncating BP to spherical-harmonic "
            "degree l <= L. This appears only in the CMB field selector."
        ),
    )
    p.add_argument(
        "--earth-br-ltrunc",
        type=int,
        default=DEFAULT_EARTH_BR_LMAX,
        help=(
            "Export B_r at the Earth's surface by potential-field continuation "
            "of the CMB field, retaining l <= L. Default: 13."
        ),
    )
    p.add_argument(
        "--earth-radius-scale",
        type=float,
        default=DEFAULT_EARTH_RADIUS_SCALE,
        help=(
            "Earth-surface radius divided by the dynamo CMB radius. "
            f"Default: 6371/3480 = {DEFAULT_EARTH_RADIUS_SCALE:.8f}."
        ),
    )
    p.add_argument(
        "--no-earth-br",
        action="store_true",
        help="Do not export the l-truncated Earth-surface radial magnetic field.",
    )
    p.add_argument(
        "--external-rmax",
        type=float,
        default=None,
        help="Absolute maximum exterior radius in state-file length units; default 2.5 * r_outer.",
    )
    p.add_argument(
        "--external-nr",
        type=int,
        default=96,
        help="Number of exterior radial points, exponentially clustered near the CMB.",
    )
    p.add_argument(
        "--spectral-lmax",
        type=nonnegative_lmax,
        default=0,
        help=(
            "Angular spectral cutoff applied before physical-space synthesis. "
            "Default is 0: retain all source degrees. The original angular grid is retained; use angular downsampling for smaller files. "
            "Use --downsample-theta/--downsample-phi separately to reduce the exported grid."
        ),
    )
    p.add_argument("--downsample-r", type=int, default=1, help="Keep every Nth radial point, plus CMB/ICB and radial endpoints.")
    p.add_argument("--downsample-theta", type=int, default=1, help="Low-pass in colatitude, then reduce theta samples. Usually leave at 1 when using --spectral-lmax.")
    p.add_argument("--downsample-phi", type=int, default=1, help="Fourier-resample to about 1/N of the longitude samples. Usually leave at 1 when using --spectral-lmax.")

    p.add_argument("--skip-field-lines", action="store_true", help="Do not compute magnetic field lines.")
    p.add_argument(
        "--field-line-mode",
        choices=["shell", "exterior", "both"],
        default="shell",
        help=(
            "Field-line mode. 'shell' traces the actual simulation B field inside the fluid shell "
            "outside the inner core. 'exterior' traces the exterior potential/poloidal field outside the CMB from BP at "
            "the CMB. 'both' writes both sets into the same line file."
        ),
    )
    p.add_argument(
        "--external-closed-only",
        action=argparse.BooleanOptionalAction,
        default=True,
        help=(
            "For exterior lines, keep only lines that return to the CMB after moving outward. "
            "This gives CMB-to-CMB arcs. Use --no-external-closed-only to keep truncated/open traces too."
        ),
    )
    p.add_argument(
        "--external-btheta-sign",
        choices=["auto", "plus", "minus"],
        default="auto",
        help=(
            "Sign convention for the exterior poloidal B_theta coefficient. "
            "auto uses the analytic SHTns potential-field sign (minus). plus/minus "
            "are retained only for explicit diagnostic comparisons."
        ),
    )

    p.add_argument("--line-seeds", type=int, default=None, help="Approximate total number of regular CMB seed points for field lines, e.g. 360. Overrides --line-seed-theta/--line-seed-phi.")
    p.add_argument("--line-seed-theta", type=int, default=9, help="Number of CMB seed colatitudes for field lines.")
    p.add_argument("--line-seed-phi", type=int, default=18, help="Number of CMB seed longitudes for field lines.")
    p.add_argument("--line-max-steps", type=int, default=1000, help="Maximum RK4 steps for each field-line branch.")
    p.add_argument(
        "--line-step-size",
        type=float,
        default=None,
        help="Fixed requested RK4 step. Default: half the median shell spacing; exterior steps use the CMB radius and degree, growing farther out.",
    )

    magnetic_diagnostics = p.add_argument_group("optional magnetic diagnostics")
    magnetic_diagnostics.add_argument(
        "--emf",
        action="store_true",
        help="Export the motional EMF u x B. Disabled by default.",
    )
    magnetic_diagnostics.add_argument(
        "--induction",
        action="store_true",
        help="Export curl(u x B). Disabled by default; EMF is computed internally.",
    )

    p.add_argument(
        "--no-gradients",
        action="store_true",
        help="Skip scalar gradients, mean derivatives and scalar advection. N2 and helicity are still computed.",
    )

    p.add_argument("--sequence-first", type=int, default=None, help="First state number to convert in a multi-frame sequence.")
    p.add_argument("--sequence-last", type=int, default=None, help="Last state number to convert in a multi-frame sequence.")
    p.add_argument("--sequence-step", type=int, default=1, help="State-number interval for multi-frame conversion.")
    p.add_argument("--sequence-subdir", default="frames", help="Subdirectory under --out where sequence frames are written.")
    p.add_argument("--sequence-clear", action="store_true", help="Compatibility option: sequences are always rebuilt in staging; previous output is backed up only after success.")

    add_incremental_arguments(p)
    return p



def run_sequence_conversion(args: argparse.Namespace) -> None:
    """Convert several state files into public/data/frames/stateXXXXX and write sequence.json."""
    if not args.folder:
        raise ValueError("--sequence-first/--sequence-last requires --folder.")

    first = int(args.sequence_first)
    last = int(args.sequence_last)
    step = max(1, int(args.sequence_step))
    if last < first:
        raise ValueError("--sequence-last must be >= --sequence-first.")

    files = list_state_files(args.folder, args.pattern)
    selected: list[str] = []
    wanted = set(range(first, last + 1, step))
    for path in files:
        n = parse_state_number(path)
        if n in wanted:
            selected.append(path)

    if not selected:
        raise FileNotFoundError(f"No state files found for requested sequence {first}:{step}:{last}")

    outdir = Path(args.out)
    frames_root = bundle_path(outdir, str(args.sequence_subdir))
    frames_root.mkdir(parents=True, exist_ok=True)

    script_path = Path(__file__).resolve()
    frames = []

    for state_path in selected:
        state_number = parse_state_number(state_path)
        frame_name = f"state{state_number:05d}"
        frame_out = frames_root / frame_name

        cmd = [
            sys.executable,
            str(script_path),
            "--state", str(state_path),
            "--out", str(frame_out),
            "--alpha-map", str(args.alpha_map),
            "--magnetic-tol", str(args.magnetic_tol),
            "--spectral-lmax", str(args.spectral_lmax),
            "--field-line-mode", str(args.field_line_mode),
            "--line-max-steps", str(args.line_max_steps),
            "--external-nr", str(args.external_nr),
            "--external-btheta-sign", str(args.external_btheta_sign),
            "--no-parameter-prompt",
        ]

        if getattr(args, "output", None) is not None:
            cmd += ["--output", *args.output]
        if args.modules_dir:
            cmd += ["--modules-dir", str(args.modules_dir)]
        if args.no_inner_core:
            cmd += ["--no-inner-core"]
        if getattr(args, "skip_inner_core_data", False):
            cmd += ["--skip-inner-core-data"]
        cmd += ["--geometry", str(args.geometry)]
        if args.conducting_inner_core:
            cmd += ["--conducting-inner-core"]
        if args.fluid_inner_radius is not None:
            cmd += ["--fluid-inner-radius", str(args.fluid_inner_radius)]
        cmd += ["--flow-zero-rel-tol", str(args.flow_zero_rel_tol)]
        cmd += ["--flow-zero-abs-tol", str(args.flow_zero_abs_tol)]
        cmd += ["--min-inner-core-points", str(args.min_inner_core_points)]
        cmd += ["--min-inner-core-radius-fraction", str(args.min_inner_core_radius_fraction)]
        cmd += ["--inner-core-validation-buffer-points", str(args.inner_core_validation_buffer_points)]
        cmd += ["--center-tolerance", str(args.center_tolerance)]
        frame_parameters = resolve_parameter_values(state_path, args, prompt_missing=not args.no_parameter_prompt)
        append_parameter_overrides(cmd, argparse.Namespace(**{
            key: value for key, value in frame_parameters.items()
            if args._parameter_sources.get(key) != "native"}))
        if args.cmb_br_ltrunc is not None:
            cmd += ["--cmb-br-ltrunc", str(args.cmb_br_ltrunc)]
        cmd += ["--earth-br-ltrunc", str(args.earth_br_ltrunc)]
        cmd += ["--earth-radius-scale", str(args.earth_radius_scale)]
        if args.no_earth_br:
            cmd += ["--no-earth-br"]
        if args.external_rmax is not None:
            cmd += ["--external-rmax", str(args.external_rmax)]
        if args.line_step_size is not None:
            cmd += ["--line-step-size", str(args.line_step_size)]
        if args.line_seeds is not None:
            cmd += ["--line-seeds", str(args.line_seeds)]
        else:
            cmd += ["--line-seed-theta", str(args.line_seed_theta), "--line-seed-phi", str(args.line_seed_phi)]
        if args.skip_field_lines:
            cmd += ["--skip-field-lines"]
        if args.emf:
            cmd += ["--emf"]
        if args.induction:
            cmd += ["--induction"]
        if not args.external_closed_only:
            cmd += ["--no-external-closed-only"]
        if args.no_gradients:
            cmd += ["--no-gradients"]
        if args.downsample_r != 1:
            cmd += ["--downsample-r", str(args.downsample_r)]
        if args.downsample_theta != 1:
            cmd += ["--downsample-theta", str(args.downsample_theta)]
        if args.downsample_phi != 1:
            cmd += ["--downsample-phi", str(args.downsample_phi)]

        if args.incremental:
            cmd += ["--incremental", "--cache-dir", str(args.cache_dir)]
            if args.force:
                cmd += ["--force"]
            previous = Path(args._incremental_source_root) / args.sequence_subdir / frame_name
            if previous.is_dir():
                shutil.copytree(previous, frame_out)

        print(f"\n=== Converting frame {frame_name}: {state_path} ===")
        subprocess.run(cmd, check=True)

        metadata_path = frame_out / "metadata.json"
        t = None
        if metadata_path.exists():
            try:
                with open(metadata_path, "r", encoding="utf-8") as f:
                    meta = json.load(f)
                t = meta.get("time")
            except Exception:
                t = None

        frames.append({
            "state_number": state_number,
            "time": t,
            "path": f"{args.sequence_subdir}/{frame_name}",
            "metadata": f"{args.sequence_subdir}/{frame_name}/metadata.json",
            "label": frame_name,
        })

    sequence = {
        "version": 1,
        "frame_count": len(frames),
        "first": first,
        "last": last,
        "step": step,
        "frames": frames,
    }

    outdir.mkdir(parents=True, exist_ok=True)
    with open(outdir / "sequence.json", "w", encoding="utf-8") as f:
        json.dump(sequence, f, indent=2, allow_nan=False)

    # Also copy the first frame to --out so the viewer can load normally before playback starts.
    first_frame_dir = frames_root / frames[0]["label"]
    for item in first_frame_dir.iterdir():
        dst = outdir / item.name
        if item.is_file() and item.name not in ("view.DTV2", "conversion_manifest.json"):
            shutil.copy2(item, dst)

    print("\nDone.")
    print(f"Sequence written to: {(outdir / 'sequence.json').resolve()}")
    print(f"Frames written under: {frames_root.resolve()}")
    print(f"Copied first frame to: {outdir.resolve()}")



def convert_state(args: argparse.Namespace) -> None:

    selection = OutputSelection(args)
    composition_enabled = not selection.composition_disabled
    if not composition_enabled:
        print("Composition disabled by explicit --RaC 0; Comp and its derived fields are omitted.")

    if not math.isfinite(float(args.center_tolerance)) or float(args.center_tolerance) <= 0.0:
        raise ValueError("--center-tolerance must be finite and > 0.")
    if int(args.min_inner_core_points) < 2:
        raise ValueError("--min-inner-core-points must be >= 2.")
    if not (0.0 <= float(args.min_inner_core_radius_fraction) < 1.0):
        raise ValueError("--min-inner-core-radius-fraction must satisfy 0 <= value < 1.")
    if int(args.inner_core_validation_buffer_points) < 0:
        raise ValueError("--inner-core-validation-buffer-points must be >= 0.")
    if float(args.flow_zero_rel_tol) < 0.0 or float(args.flow_zero_abs_tol) < 0.0:
        raise ValueError("Flow-zero tolerances must be non-negative.")

    if args.sequence_first is not None or args.sequence_last is not None:
        if args.sequence_first is None or args.sequence_last is None:
            raise ValueError("Both --sequence-first and --sequence-last are required for sequence conversion.")
        run_sequence_conversion(args)
        return

    add_modules_dir(args.modules_dir)

    try:
        user_modules = importlib.import_module("modules")
    except Exception as exc:
        raise ImportError(
            "Could not import modules.py. Run from the directory containing modules.py, "
            "or pass --modules-dir /path/to/directory."
        ) from exc

    load_state = cached_calculation(user_modules.load_state)
    PolTor_to_spat = cached_calculation(user_modules.PolTor_to_spat)
    SH_to_spat = cached_calculation(user_modules.SH_to_spat)
    SH_to_spat_nom0 = cached_calculation(user_modules.SH_to_spat_nom0)
    gradient_spat = cached_calculation(user_modules.gradient_spat)
    curl_spat = cached_calculation(user_modules.curl_spat)
    PolTor_to_spat_fullsphere = getattr(user_modules, "PolTor_to_spat_fullsphere", None)
    if callable(PolTor_to_spat_fullsphere):
        PolTor_to_spat_fullsphere = cached_calculation(PolTor_to_spat_fullsphere)
    SH_to_spat_fullsphere = getattr(user_modules, "SH_to_spat_fullsphere", None)
    if callable(SH_to_spat_fullsphere):
        SH_to_spat_fullsphere = cached_calculation(SH_to_spat_fullsphere)
    SH_to_spat_nom0_fullsphere = getattr(user_modules, "SH_to_spat_nom0_fullsphere", None)
    if callable(SH_to_spat_nom0_fullsphere):
        SH_to_spat_nom0_fullsphere = cached_calculation(SH_to_spat_nom0_fullsphere)

    if args.folder:
        path = latest_state_file(args.folder, args.pattern)
    else:
        path = args.state

    path = str(Path(path).expanduser())
    state_number = parse_state_number(path)

    print(f"State file: {path}")
    print(f"State number: {state_number}")

    if args.line_seeds is not None:
        args.line_seed_theta, args.line_seed_phi = choose_regular_seed_grid(args.line_seeds)
        print(f"Regular field-line seed grid requested: ~{args.line_seeds} seeds -> "
              f"{args.line_seed_theta} x {args.line_seed_phi} = {args.line_seed_theta * args.line_seed_phi}")

    # Parameter extraction from CLI overrides, state-file global attributes, or prompt.
    params_resolved = resolve_parameter_values(path, args, prompt_missing=not args.no_parameter_prompt)
    E = params_resolved["Ek"]
    Pr = params_resolved["Pr"]
    Sc = params_resolved["Sc"]
    RaT = params_resolved["RaT"]
    RaC = params_resolved["RaC"]

    print(
        "Parameters: "
        f"Ek={E:.6g}, Pr={Pr:.6g}, Sc={Sc:.6g}, "
        f"RaT={RaT:.6g}, RaC={RaC:.6g}"
    )

    print("Loading spectral state...")
    state = load_state(path)
    radial_representations = read_state_radial_representations(path)
    try:
        from inner_core import read_leeds_inner_core, extend_leeds_inner_core
    except ImportError:
        from tools.inner_core import read_leeds_inner_core, extend_leeds_inner_core
    skip_inner_core_data = bool(getattr(args, "skip_inner_core_data", False))
    if skip_inner_core_data:
        print("Skipping separate icr/icBP/icBT records (--skip-inner-core-data); "
              "converting the main grid only.", flush=True)
    inner_core_state = None if skip_inner_core_data else read_leeds_inner_core(path)
    separate_inner_core_data = {
        "skipped_by_user": skip_inner_core_data,
        "source_variables": ["icr", "icBP", "icBT"],
        "status": "not_read" if skip_inner_core_data else ("read" if inner_core_state is not None else "absent_or_placeholder"),
    }

    uP = state["uP"]
    uT = state["uT"]
    BP = state["BP"]
    BT = state["BT"]
    C = state["C"]
    Comp = state.get("Comp") if composition_enabled else None
    composition_missing = composition_enabled and Comp is None
    composition_enabled = composition_enabled and Comp is not None
    missing_composition_n2 = composition_missing and not (np.isfinite(RaC) and RaC == 0)
    composition_metadata = {
        "available_in_state": state.get("Comp") is not None,
        "enabled": composition_enabled,
        "disabled_by_RaC_zero": selection.composition_disabled,
        "omission_reason": "explicit_RaC_zero" if selection.composition_disabled else ("missing_Comp" if composition_missing else None),
        "N2_requires_missing_composition": missing_composition_n2,
    }
    if composition_missing:
        print("WARNING: This checkpoint has no Comp coefficients. Composition C and its "
              "derived outputs are omitted; no zero field is invented.", flush=True)
        requested = set(selection.names or ())
        unavailable = requested & COMPOSITION
        if unavailable:
            raise ValueError("The Leeds state has no Comp coefficients required by --output "
                             + ", ".join(sorted(unavailable)) + ".")
        if missing_composition_n2:
            message = ("N2 requires the missing composition contribution because RaC is nonzero or unknown. "
                       "For a thermal-only simulation, specify its actual parameter --RaC 0.")
            if requested & {"N2", "N2_nom0"}:
                raise ValueError(message)
            print("WARNING: " + message + " N2 outputs are omitted.", flush=True)
    r = np.ascontiguousarray(np.asarray(state["r"], dtype=np.float64))
    lmax = as_scalar_int(state["lmax"], "lmax")
    mmax = as_scalar_int(state["mmax"], "mmax")
    time = float(np.asarray(state.get("t", np.nan)).item())

    if args.conducting_inner_core:
        if args.geometry not in ("auto", "conducting-inner-core"):
            raise ValueError("--conducting-inner-core conflicts with --geometry.")
        args.geometry = "conducting-inner-core"
    if args.no_inner_core:
        if args.geometry not in ("auto", "full-sphere"):
            raise ValueError("--full-sphere/--no-inner-core conflicts with --geometry.")
        args.geometry = "full-sphere"

    geometry = infer_leeds_geometry(
        r, uP, uT, BP, BT,
        center_tolerance=args.center_tolerance,
        magnetic_tolerance=args.magnetic_tol,
        flow_zero_relative_tolerance=args.flow_zero_rel_tol,
        flow_zero_absolute_tolerance=args.flow_zero_abs_tol,
        minimum_inner_core_points=args.min_inner_core_points,
        minimum_inner_core_radius_fraction=args.min_inner_core_radius_fraction,
        requested_geometry="shell" if inner_core_state is not None and args.geometry == "conducting-inner-core" else args.geometry,
        fluid_inner_radius=args.fluid_inner_radius,
    )
    center_mask = full_sphere_center_mask(r, args.center_tolerance)
    transform_fullsphere = bool(geometry["transform_fullsphere"])
    full_sphere = bool(geometry["full_sphere"])
    has_inner_core = bool(geometry["has_inner_core"])
    has_conducting_inner_core = bool(geometry["has_conducting_inner_core"])
    fluid_inner_index = int(geometry["fluid_inner_index"])
    r_icb = float(geometry["r_icb"])
    detected_full_sphere = bool(transform_fullsphere)

    print(
        "Geometry: "
        f"{geometry['physical_geometry']} (method={geometry['classification_method']}, "
        f"transform_fullsphere={transform_fullsphere}, r_icb={r_icb:.12g})"
    )
    if has_conducting_inner_core:
        print(
            "  Conducting inner core detected: velocity is zero in the leading radial "
            "interval while magnetic coefficients remain non-zero."
        )
    if transform_fullsphere:
        print(
            "  Radial grid includes r=0: using the Leeds regular representation "
            "f_lm=r^(l+p0)G_lm(x), x=r^2, through the bundled modules.py API."
        )
        required_fullsphere = {
            "PolTor_to_spat_fullsphere": PolTor_to_spat_fullsphere,
            "SH_to_spat_fullsphere": SH_to_spat_fullsphere,
            "SH_to_spat_nom0_fullsphere": SH_to_spat_nom0_fullsphere,
        }
        missing = [name for name, function in required_fullsphere.items() if not callable(function)]
        if missing:
            raise ImportError(
                "The selected modules.py does not provide the v2 full-sphere API: "
                + ", ".join(missing)
                + ". Use the modules.py bundled with this viewer release."
            )

    print(f"lmax={lmax}, mmax={mmax}, nr={len(r)}, time={time:.8e}")

    (
        uP,
        uT,
        BP,
        BT,
        C,
        Comp,
        lmax_transform,
        mmax_transform,
        spectral_meta,
    ) = apply_spectral_lmax_to_state(
        uP,
        uT,
        BP,
        BT,
        C,
        Comp,
        lmax,
        mmax,
        args.spectral_lmax,
        user_modules,
    )

    print(f"Transform grid: lmax={lmax_transform}, mmax={mmax_transform}")
    if getattr(args, "output", None) is not None:
        try:
            from selected_native_adapters import selected_leeds
        except ImportError:
            from tools.selected_native_adapters import selected_leeds
        return selected_leeds(locals())

    fullsphere_transform_meta: dict[str, Any] = {
        "enabled": bool(transform_fullsphere),
        "method": "shell_PolTor_to_spat" if not transform_fullsphere else "modules_v2_regular_qst_in_x",
        "fields": {},
    }

    if transform_fullsphere:
        print("Transforming velocity with modules.PolTor_to_spat_fullsphere...")
        uP_is_regular, uP_offset, uP_source = fullsphere_storage_info(
            radial_representations["uP"], "uP"
        )
        uT_is_regular, uT_offset, uT_source = fullsphere_storage_info(
            radial_representations["uT"], "uT"
        )
        Ur, Ut, Up, theta, phi = PolTor_to_spat_fullsphere(
            uP,
            uT,
            r,
            lmax_transform,
            mmax_transform,
            pol_power_offset=uP_offset,
            tor_power_offset=uT_offset,
            pol_regular_coefficients=uP_is_regular,
            tor_regular_coefficients=uT_is_regular,
            enforce_center=False,
        )
        fullsphere_transform_meta["fields"]["velocity"] = {
            "poloidal_input": uP_source,
            "toroidal_input": uT_source,
            "poloidal_power_offset": int(uP_offset),
            "toroidal_power_offset": int(uT_offset),
            "x_derivative": "leeds_local_finite_difference_x_KL3",
            "implementation": "modules.PolTor_to_spat_fullsphere",
            "shtns_qst_convention": {
                "Q": "+l(l+1) r^(l+pP-1) G",
                "S": "+r^(l+pP-1)[(l+pP+1)G+2xG_x]",
                "T": "+r^(l+pT) H",
                "source": "Leeds var_coll_TorPol2qst_fullsphere + tra_qst2rtp_shtns",
            },
        }
    else:
        print("Transforming velocity to physical space...")
        Ur, Ut, Up, theta, phi = PolTor_to_spat(
            uP, uT, r, lmax_transform, mmax_transform, alpha_map=args.alpha_map
        )

    # A purely toroidal magnetic field is still magnetic. Normalise a missing
    # spectral component to zero so the vector transform can proceed whenever
    # at least one of BP or BT is present.
    if BP is None and BT is not None:
        BP = np.zeros_like(BT)
    if BT is None and BP is not None:
        BT = np.zeros_like(BP)

    BP_abs_max = float(np.nanmax(np.abs(BP))) if BP is not None else 0.0
    BT_abs_max = float(np.nanmax(np.abs(BT))) if BT is not None else 0.0
    has_magnetic_field = (
        BP is not None
        and BT is not None
        and max(BP_abs_max, BT_abs_max) > args.magnetic_tol
    )

    if has_magnetic_field:
        print(f"Magnetic state detected: max(abs(BP))={BP_abs_max:.6e}, max(abs(BT))={BT_abs_max:.6e}")
        if transform_fullsphere:
            print("Transforming magnetic field with modules.PolTor_to_spat_fullsphere...")
            BP_is_regular, BP_offset, BP_source = fullsphere_storage_info(
                radial_representations["BP"], "BP"
            )
            BT_is_regular, BT_offset, BT_source = fullsphere_storage_info(
                radial_representations["BT"], "BT"
            )
            Br, Bt, Bp, theta_B, phi_B = PolTor_to_spat_fullsphere(
                BP,
                BT,
                r,
                lmax_transform,
                mmax_transform,
                pol_power_offset=BP_offset,
                tor_power_offset=BT_offset,
                pol_regular_coefficients=BP_is_regular,
                tor_regular_coefficients=BT_is_regular,
                enforce_center=False,
            )
            fullsphere_transform_meta["fields"]["magnetic"] = {
                "poloidal_input": BP_source,
                "toroidal_input": BT_source,
                "poloidal_power_offset": int(BP_offset),
                "toroidal_power_offset": int(BT_offset),
                "x_derivative": "leeds_local_finite_difference_x_KL3",
                "implementation": "modules.PolTor_to_spat_fullsphere",
                "shtns_qst_convention": {
                    "Q": "+l(l+1) r^(l+pP-1) G",
                    "S": "+r^(l+pP-1)[(l+pP+1)G+2xG_x]",
                    "T": "+r^(l+pT) H",
                    "source": "Leeds var_coll_TorPol2qst_fullsphere + tra_qst2rtp_shtns",
                },
            }
        else:
            print("Transforming magnetic field to physical space...")
            Br, Bt, Bp, theta_B, phi_B = PolTor_to_spat(
                BP, BT, r, lmax_transform, mmax_transform, alpha_map=args.alpha_map
            )
    else:
        print(f"No magnetic/dynamo field detected: max(abs(BP),abs(BT))={max(BP_abs_max, BT_abs_max):.6e} <= {args.magnetic_tol:.6e}")
        if BT_abs_max > args.magnetic_tol:
            print(f"Warning: BP is zero but BT is not zero: max(abs(BT))={BT_abs_max:.6e}. Exterior field lines require BP.")
        Br = Bt = Bp = None

    print("Transforming scalar fields to physical space...")
    if transform_fullsphere:
        C_is_regular, C_offset, C_source = fullsphere_storage_info(
            radial_representations["C"], "C"
        )
        Cspat, theta_C, phi_C = SH_to_spat_fullsphere(
            C, r, lmax_transform, mmax_transform,
            power_offset=C_offset, regular_coefficients=C_is_regular,
        )
        Cspatnom0, _, _ = SH_to_spat_nom0_fullsphere(
            C, r, lmax_transform, mmax_transform,
            power_offset=C_offset, regular_coefficients=C_is_regular,
        )
        fullsphere_transform_meta["fields"]["C"] = {
            "input": C_source,
            "power_offset": int(C_offset),
            "implementation": "modules.SH_to_spat_fullsphere",
        }
        Compspat = Compspatnom0 = None
        if composition_enabled:
            Comp_is_regular, Comp_offset, Comp_source = fullsphere_storage_info(
                radial_representations["Comp"], "Comp"
            )
            Compspat, theta_Comp, phi_Comp = SH_to_spat_fullsphere(
                Comp, r, lmax_transform, mmax_transform,
                power_offset=Comp_offset, regular_coefficients=Comp_is_regular,
            )
            Compspatnom0, _, _ = SH_to_spat_nom0_fullsphere(
                Comp, r, lmax_transform, mmax_transform,
                power_offset=Comp_offset, regular_coefficients=Comp_is_regular,
            )
            fullsphere_transform_meta["fields"]["Comp"] = {
                "input": Comp_source,
                "power_offset": int(Comp_offset),
                "implementation": "modules.SH_to_spat_fullsphere",
            }
    else:
        Cspat, theta_C, phi_C = SH_to_spat(C, lmax_transform, mmax_transform)
        Cspatnom0, _, _ = SH_to_spat_nom0(C, lmax_transform, mmax_transform)
        Compspat = Compspatnom0 = None
        if composition_enabled:
            Compspat, theta_Comp, phi_Comp = SH_to_spat(Comp, lmax_transform, mmax_transform)
            Compspatnom0, _, _ = SH_to_spat_nom0(Comp, lmax_transform, mmax_transform)

    theta = np.ascontiguousarray(np.asarray(theta, dtype=np.float64))
    phi = np.ascontiguousarray(np.asarray(phi, dtype=np.float64))

    nr = len(r)
    ntheta = len(theta)
    nphi = len(phi)

    # Validate and standardize shapes.
    Ur = as_r_theta_phi(Ur, nr, ntheta, nphi)
    Ut = as_r_theta_phi(Ut, nr, ntheta, nphi)
    Up = as_r_theta_phi(Up, nr, ntheta, nphi)
    if has_magnetic_field:
        Br = as_r_theta_phi(Br, nr, ntheta, nphi)
        Bt = as_r_theta_phi(Bt, nr, ntheta, nphi)
        Bp = as_r_theta_phi(Bp, nr, ntheta, nphi)
    Cspat = as_r_theta_phi(Cspat, nr, ntheta, nphi)
    Cspatnom0 = as_r_theta_phi(Cspatnom0, nr, ntheta, nphi)
    if composition_enabled:
        Compspat = as_r_theta_phi(Compspat, nr, ntheta, nphi)
        Compspatnom0 = as_r_theta_phi(Compspatnom0, nr, ntheta, nphi)

    center_vector_diagnostics: dict[str, Any] = {}
    if transform_fullsphere:
        Ur, Ut, Up, velocity_center_diag = enforce_fullsphere_cartesian_center_limit(
            Ur, Ut, Up, theta, phi, center_mask, "velocity"
        )
        center_vector_diagnostics["velocity"] = velocity_center_diag
        if has_magnetic_field:
            Br, Bt, Bp, magnetic_center_diag = enforce_fullsphere_cartesian_center_limit(
                Br, Bt, Bp, theta, phi, center_mask, "magnetic"
            )
            center_vector_diagnostics["magnetic"] = magnetic_center_diag
        Cspat = regularize_scalar_center(Cspat, center_mask, "C")
        Cspatnom0 = regularize_scalar_center(Cspatnom0, center_mask, "C_nom0")
        if composition_enabled:
            Compspat = regularize_scalar_center(Compspat, center_mask, "Comp")
            Compspatnom0 = regularize_scalar_center(Compspatnom0, center_mask, "Comp_nom0")

    Uabs = np.sqrt(Ur * Ur + Ut * Ut + Up * Up)
    if has_magnetic_field:
        Babs = np.sqrt(Br * Br + Bt * Bt + Bp * Bp)

    # Validate the spectral geometry classification in physical space before any
    # fluid-domain masking. This implements the physical criterion directly:
    # velocity must vanish inside the ICB while magnetic field remains present.
    spatial_velocity_profile = np.nanmax(Uabs, axis=(1, 2))
    spatial_velocity_scale = float(np.nanmax(spatial_velocity_profile))
    spatial_flow_threshold = max(
        float(args.flow_zero_abs_tol),
        float(args.flow_zero_rel_tol) * max(spatial_velocity_scale, 0.0),
    )
    spatial_magnetic_profile = (
        np.nanmax(Babs, axis=(1, 2))
        if has_magnetic_field
        else np.zeros_like(spatial_velocity_profile)
    )
    spatial_velocity_inside_absmax = 0.0
    spatial_velocity_deep_inside_absmax = 0.0
    spatial_magnetic_inside_absmax = 0.0
    inner_validation_stop = 0
    if transform_fullsphere and has_inner_core and fluid_inner_index > 0:
        spatial_velocity_inside_absmax = float(
            np.nanmax(spatial_velocity_profile[:fluid_inner_index])
        )
        spatial_magnetic_inside_absmax = float(
            np.nanmax(spatial_magnetic_profile[:fluid_inner_index])
        )
        inner_validation_stop = max(
            0,
            int(fluid_inner_index) - int(args.inner_core_validation_buffer_points),
        )
        if inner_validation_stop > 0:
            spatial_velocity_deep_inside_absmax = float(
                np.nanmax(spatial_velocity_profile[:inner_validation_stop])
            )
        else:
            spatial_velocity_deep_inside_absmax = spatial_velocity_inside_absmax
        if spatial_velocity_deep_inside_absmax > spatial_flow_threshold:
            message = (
                "The inferred inner-core interval contains non-zero physical velocity "
                "away from the ICB derivative stencil: "
                f"max|u|={spatial_velocity_deep_inside_absmax:.6e}, "
                f"threshold={spatial_flow_threshold:.6e}."
            )
            if args.geometry == "auto":
                print("WARNING: " + message + " Reclassifying as a full fluid sphere.")
                geometry["physical_geometry"] = "full_fluid_sphere"
                geometry["classification_method"] += "_rejected_by_spatial_velocity"
                geometry["full_sphere"] = True
                geometry["has_inner_core"] = False
                geometry["has_conducting_inner_core"] = False
                geometry["fluid_inner_index"] = 0
                geometry["r_icb"] = float(r[0])
                full_sphere = True
                has_inner_core = False
                has_conducting_inner_core = False
                fluid_inner_index = 0
                r_icb = float(r[0])
            else:
                raise ValueError(message)
        elif has_conducting_inner_core and spatial_magnetic_inside_absmax <= float(args.magnetic_tol):
            message = (
                "The inferred conducting inner core contains no non-zero physical magnetic field."
            )
            if args.geometry == "conducting-inner-core":
                raise ValueError(message)
            print("WARNING: " + message + " Keeping a non-conducting spherical-shell classification.")
            has_conducting_inner_core = False
            geometry["has_conducting_inner_core"] = False
            geometry["physical_geometry"] = "spherical_shell"

    geometry["spatial_flow_zero_threshold"] = float(spatial_flow_threshold)
    geometry["spatial_velocity_inside_absmax"] = float(spatial_velocity_inside_absmax)
    geometry["spatial_velocity_deep_inside_absmax"] = float(spatial_velocity_deep_inside_absmax)
    geometry["spatial_magnetic_inside_absmax"] = float(spatial_magnetic_inside_absmax)
    geometry["inner_core_validation_stop_index"] = int(inner_validation_stop)
    geometry["inner_core_validation_buffer_points"] = int(args.inner_core_validation_buffer_points)

    # Enforce the physical fluid domain independently of the full-radius transform.
    if has_inner_core:
        Ur = zero_inside_fluid_boundary(Ur, fluid_inner_index)
        Ut = zero_inside_fluid_boundary(Ut, fluid_inner_index)
        Up = zero_inside_fluid_boundary(Up, fluid_inner_index)
        Cspat = zero_inside_fluid_boundary(Cspat, fluid_inner_index)
        Cspatnom0 = zero_inside_fluid_boundary(Cspatnom0, fluid_inner_index)
        if composition_enabled:
            Compspat = zero_inside_fluid_boundary(Compspat, fluid_inner_index)
            Compspatnom0 = zero_inside_fluid_boundary(Compspatnom0, fluid_inner_index)

    Uabs = np.sqrt(Ur * Ur + Ut * Ut + Up * Up)
    if has_magnetic_field:
        Babs = np.sqrt(Br * Br + Bt * Bt + Bp * Bp)

    R, THETA, PHI = np.meshgrid(r, theta, phi, indexing="ij")
    Us = Ur * np.sin(THETA) + Ut * np.cos(THETA)
    Uz = Ur * np.cos(THETA) - Ut * np.sin(THETA)

    Er = Et = Ep = None
    Er_fluct = Et_fluct = Ep_fluct = None
    Ir = It = Ip = Iz = None
    if args.emf or args.induction:
        magnetic_components_ready = (
            has_magnetic_field
            and Br is not None
            and Bt is not None
            and Bp is not None
        )
        if not magnetic_components_ready:
            print(
                "Skipping optional EMF/induction diagnostics because no physical-space "
                "magnetic field is available."
            )
        else:
            print("Computing motional EMF u x B...")
            Er, Et, Ep = compute_emf(Ur, Ut, Up, Br, Bt, Bp)
            ur_fluct = remove_m0_phi(Ur)
            ut_fluct = remove_m0_phi(Ut)
            up_fluct = remove_m0_phi(Up)
            br_fluct = remove_m0_phi(Br)
            bt_fluct = remove_m0_phi(Bt)
            bp_fluct = remove_m0_phi(Bp)
            Er_fluct, Et_fluct, Ep_fluct = compute_emf(
                ur_fluct, ut_fluct, up_fluct,
                br_fluct, bt_fluct, bp_fluct,
            )
            if transform_fullsphere and not has_inner_core:
                Er, Et, Ep, emf_center_diag = enforce_fullsphere_cartesian_center_limit(
                    Er, Et, Ep, theta, phi, center_mask, "EMF"
                )
                center_vector_diagnostics["EMF"] = emf_center_diag
            if args.induction:
                print("Computing induction curl(u x B) with modules.curl_spat...")
                if has_inner_core:
                    r_fluid = r[fluid_inner_index:]
                    Ir_f, It_f, Ip_f = curl_spat(
                        Er[fluid_inner_index:],
                        Et[fluid_inner_index:],
                        Ep[fluid_inner_index:],
                        r_fluid,
                        theta,
                        phi,
                    )
                    Ir = embed_fluid_radial_field(Ir_f, len(r), fluid_inner_index)
                    It = embed_fluid_radial_field(It_f, len(r), fluid_inner_index)
                    Ip = embed_fluid_radial_field(Ip_f, len(r), fluid_inner_index)
                else:
                    Ir, It, Ip = curl_spat(Er, Et, Ep, r, theta, phi)
                if transform_fullsphere and not has_inner_core:
                    Ir, It, Ip, induction_center_diag = enforce_fullsphere_cartesian_center_limit(
                        Ir, It, Ip, theta, phi, center_mask, "induction"
                    )
                    center_vector_diagnostics["induction"] = induction_center_diag
                Iz = Ir * np.cos(THETA) - It * np.sin(THETA)


    print("Computing full 3-D scalar gradients, N2 fluctuations, and helicity...")
    if has_inner_core:
        r_fluid = r[fluid_inner_index:]
        grad_rC_f, grad_thetaC_f, grad_phiC_f = gradient_scalar_3d(
            Cspat[fluid_inner_index:], r_fluid, theta, phi
        )
        grad_rC_3d = embed_fluid_radial_field(grad_rC_f, len(r), fluid_inner_index)
        grad_thetaC_3d = embed_fluid_radial_field(grad_thetaC_f, len(r), fluid_inner_index)
        grad_phiC_3d = embed_fluid_radial_field(grad_phiC_f, len(r), fluid_inner_index)
        grad_rComp_3d = grad_thetaComp_3d = grad_phiComp_3d = None
        if composition_enabled:
            grad_rComp_f, grad_thetaComp_f, grad_phiComp_f = gradient_scalar_3d(
                Compspat[fluid_inner_index:], r_fluid, theta, phi
            )
            grad_rComp_3d = embed_fluid_radial_field(grad_rComp_f, len(r), fluid_inner_index)
            grad_thetaComp_3d = embed_fluid_radial_field(grad_thetaComp_f, len(r), fluid_inner_index)
            grad_phiComp_3d = embed_fluid_radial_field(grad_phiComp_f, len(r), fluid_inner_index)
    else:
        grad_rC_3d, grad_thetaC_3d, grad_phiC_3d = gradient_scalar_3d(Cspat, r, theta, phi)
        grad_rComp_3d = grad_thetaComp_3d = grad_phiComp_3d = None
        if composition_enabled:
            grad_rComp_3d, grad_thetaComp_3d, grad_phiComp_3d = gradient_scalar_3d(Compspat, r, theta, phi)
        if transform_fullsphere:
            grad_rC_3d, grad_thetaC_3d, grad_phiC_3d = regularize_scalar_gradient_center(
                grad_rC_3d, grad_thetaC_3d, grad_phiC_3d, center_mask, theta, phi
            )
            if composition_enabled:
                grad_rComp_3d, grad_thetaComp_3d, grad_phiComp_3d = regularize_scalar_gradient_center(
                    grad_rComp_3d, grad_thetaComp_3d, grad_phiComp_3d, center_mask, theta, phi
                )

    # Fluctuating (m != 0) gradient fields.
    grad_rC_fluct = remove_m0_phi(grad_rC_3d)
    grad_thetaC_fluct = remove_m0_phi(grad_thetaC_3d)
    grad_phiC_fluct = remove_m0_phi(grad_phiC_3d)
    grad_sC_3d, grad_zC_3d = cylindrical_gradient(grad_rC_3d, grad_thetaC_3d, theta)
    grad_sC_fluct = remove_m0_phi(grad_sC_3d)
    grad_zC_fluct = remove_m0_phi(grad_zC_3d)
    grad_rComp_fluct = grad_thetaComp_fluct = grad_phiComp_fluct = None
    grad_sComp_3d = grad_zComp_3d = grad_sComp_fluct = grad_zComp_fluct = None
    if composition_enabled:
        grad_rComp_fluct = remove_m0_phi(grad_rComp_3d)
        grad_thetaComp_fluct = remove_m0_phi(grad_thetaComp_3d)
        grad_phiComp_fluct = remove_m0_phi(grad_phiComp_3d)
        grad_sComp_3d, grad_zComp_3d = cylindrical_gradient(grad_rComp_3d, grad_thetaComp_3d, theta)
        grad_sComp_fluct = remove_m0_phi(grad_sComp_3d)
        grad_zComp_fluct = remove_m0_phi(grad_zComp_3d)

    thermal_n2_available = all(np.isfinite(value) for value in (E, Pr, RaT)) and Pr > 0
    composition_n2_available = composition_enabled and all(
        np.isfinite(value) for value in (E, Sc, RaC)
    ) and Sc > 0
    n2_available = (thermal_n2_available or composition_n2_available) and not missing_composition_n2
    N2_full = N2_nom0 = None
    if n2_available:
        N2_full = np.zeros_like(grad_rC_3d, dtype=np.float64)
        if thermal_n2_available:
            N2_full += r[:, None, None] * E**2 * grad_rC_3d * RaT / Pr
        if composition_n2_available:
            N2_full += r[:, None, None] * E**2 * grad_rComp_3d * RaC / Sc
        N2_nom0 = remove_m0_phi(N2_full)
    elif not missing_composition_n2:
        print("N2 omitted: no scalar has the finite parameters required by its contribution.", flush=True)

    if has_inner_core:
        helicity_fluid = compute_helicity(
            Ur[fluid_inner_index:], Ut[fluid_inner_index:], Up[fluid_inner_index:],
            r[fluid_inner_index:], theta, phi,
        )
        helicity = embed_fluid_radial_field(helicity_fluid, len(r), fluid_inner_index)
    else:
        helicity = compute_helicity(Ur, Ut, Up, r, theta, phi)

    fluid_start = fluid_inner_index if has_inner_core else 0
    vorticity = vorticity_fields(Ur[fluid_start:], Ut[fluid_start:], Up[fluid_start:],
                                 r[fluid_start:], theta, phi)
    if has_inner_core:
        vorticity = {name: embed_fluid_radial_field(value, len(r), fluid_inner_index)
                     for name, value in vorticity.items()}

    # Keep simple 1-D profiles for reference.
    N2_profile = np.mean(N2_full, axis=(1, 2)) if n2_available else None
    N2_nom0_rms = np.sqrt(np.mean(N2_nom0 * N2_nom0, axis=(1, 2))) if n2_available else None
    grad_rC_mean_r = np.mean(grad_rC_3d, axis=(1, 2))
    grad_rComp_mean_r = np.mean(grad_rComp_3d, axis=(1, 2)) if composition_enabled else None

    Ur_phiavg = phi_average_volume(Ur, "ur")
    Ut_phiavg = phi_average_volume(Ut, "ut")
    Up_phiavg = phi_average_volume(Up, "up")

    fields: dict[str, np.ndarray] = {
        "ur": Ur,
        "ut": Ut,
        "up": Up,
        "us": Us,
        "uz": Uz,
        "Uabs": Uabs,
        "ur_phiavg": Ur_phiavg,
        "ut_phiavg": Ut_phiavg,
        "up_phiavg": Up_phiavg,
        "ur_nom0": remove_m0_phi(Ur),
        "ut_nom0": remove_m0_phi(Ut),
        "up_nom0": remove_m0_phi(Up),
        "helicity": helicity,
        "T": Cspat,
        "T_nom0": Cspatnom0,
        "T_phiavg": phi_average_volume(Cspat, "T"),
        "N2": N2_full,
        "N2_nom0": N2_nom0,
    }

    if composition_enabled:
        fields.update({
            "C": Compspat,
            "C_nom0": Compspatnom0,
            "C_phiavg": phi_average_volume(Compspat, "C"),
        })

    if not n2_available:
        fields.pop("N2")
        fields.pop("N2_nom0")
    fields.update(vorticity)

    # Optional magnetic diagnostics are written only when explicitly requested.
    if args.emf and Er is not None and Et is not None and Ep is not None:
        fields.update({
            "EMFr": Er,
            "EMFt": Et,
            "EMFp": Ep,
            "EMFabs": np.sqrt(Er * Er + Et * Et + Ep * Ep),
            "EMFr_fluct": Er_fluct,
            "EMFt_fluct": Et_fluct,
            "EMFp_fluct": Ep_fluct,
        })

    if args.induction and Ir is not None and It is not None and Ip is not None:
        fields.update({
            "Ir": Ir,
            "It": It,
            "Ip": Ip,
            "Iz": Iz,
            "Iabs": np.sqrt(Ir * Ir + It * It + Ip * Ip),
        })

    if has_magnetic_field:
        Br_phiavg = phi_average_volume(Br, "Br")
        Bt_phiavg = phi_average_volume(Bt, "Bt")
        Bp_phiavg = phi_average_volume(Bp, "Bp")
        fields = {
            "Br": Br,
            "Bt": Bt,
            "Bp": Bp,
            "Babs": Babs,
            "Br_phiavg": Br_phiavg,
            "Bt_phiavg": Bt_phiavg,
            "Bp_phiavg": Bp_phiavg,
            "Br_nom0": remove_m0_phi(Br),
            "Bt_nom0": remove_m0_phi(Bt),
            "Bp_nom0": remove_m0_phi(Bp),
            **fields,
        }

    if not args.no_gradients:
        scalar_description = "thermal T and composition C" if composition_enabled else "thermal T"
        print(f"Exporting full and m=0-removed 3-D gradients of {scalar_description}...")

        # Unsuffixed names are the complete fields, including m=0.
        fields["grad_rT"] = grad_rC_3d
        fields["grad_thetaT"] = grad_thetaC_3d
        fields["grad_phiT"] = grad_phiC_3d
        fields["grad_sT"] = grad_sC_3d
        fields["grad_zT"] = grad_zC_3d

        # _nom0 names explicitly remove the axisymmetric component.
        fields["grad_rT_nom0"] = grad_rC_fluct
        fields["grad_thetaT_nom0"] = grad_thetaC_fluct
        fields["grad_phiT_nom0"] = grad_phiC_fluct
        fields["grad_sT_nom0"] = grad_sC_fluct
        fields["grad_zT_nom0"] = grad_zC_fluct
        if composition_enabled:
            fields["grad_rC"] = grad_rComp_3d
            fields["grad_thetaC"] = grad_thetaComp_3d
            fields["grad_phiC"] = grad_phiComp_3d
            fields["grad_sC"] = grad_sComp_3d
            fields["grad_zC"] = grad_zComp_3d
            fields["grad_rC_nom0"] = grad_rComp_fluct
            fields["grad_thetaC_nom0"] = grad_thetaComp_fluct
            fields["grad_phiC_nom0"] = grad_phiComp_fluct
            fields["grad_sC_nom0"] = grad_sComp_fluct
            fields["grad_zC_nom0"] = grad_zComp_fluct

    diagnostic_raw = {key: fields[key][fluid_start:] for key in ('ur', 'ut', 'up', 'T', 'C') if key in fields}
    diagnostic_radii = {key: r[fluid_start:] for key in diagnostic_raw}
    diagnostic_domains = {}
    def diagnostic_gradient(scalar):
        return tuple(fields[f'grad_{axis}{scalar}'][fluid_start:] for axis in ('r', 'theta', 'phi'))
    def diagnostic_remap(values, source_r, target_r):
        # Leeds fluid velocity and scalars share a grid; never interpolate over
        # the zero-padded solid interval to construct a derivative.
        if not np.array_equal(source_r, target_r):
            raise ValueError('Unexpected mismatched Leeds fluid grids for scalar advection.')
        return values
    for name, value, radius, source in iter_scalar_diagnostics(
            default_diagnostic_names(diagnostic_raw, args), diagnostic_raw, diagnostic_radii, theta, phi,
            diagnostic_gradient, diagnostic_remap):
        fields[name] = embed_fluid_radial_field(value, len(r), fluid_start)
        diagnostic_domains[name] = {'source': source, 'r_min': float(radius[0]),
                                    'r_max': float(radius[-1]), 'outside_native_domain': 'zero'}

    # Downsample after all derived quantities are computed.
    dr = max(1, int(args.downsample_r))
    dt = max(1, int(args.downsample_theta))
    dp = max(1, int(args.downsample_phi))

    sampling = ViewerSampling(r, theta, phi, dr, dt, dp, required_radii=[r_icb])
    fields = {name: sampling.volume(arr) for name, arr in fields.items()}
    r_out, theta_out, phi_out = sampling.r, sampling.theta, sampling.phi
    N2_profile_out = sampling.radial(N2_profile) if n2_available else []
    N2_nom0_rms_out = sampling.radial(N2_nom0_rms) if n2_available else []
    grad_rC_mean_r_out = sampling.radial(grad_rC_mean_r)
    grad_rComp_mean_r_out = sampling.radial(grad_rComp_mean_r) if composition_enabled else None

    nr_out = len(r_out)
    ntheta_out = len(theta_out)
    nphi_out = len(phi_out)
    spectral_meta["synthesis_grid"] = [len(theta), len(phi)]
    spectral_meta["output_grid"] = [ntheta_out, nphi_out]

    outdir = Path(args.out)
    outdir.mkdir(parents=True, exist_ok=True)

    # Remove stale viewer files from previous conversions, but keep .gitkeep if present.
    for old in outdir.glob("*_volume.f32"):
        old.unlink()
    for old in outdir.glob("*_cmb.f32"):
        old.unlink()
    for old in outdir.glob("*_earth.f32"):
        old.unlink()
    for old_name in ["metadata.json", "coordinates.json", "profiles.json", "B_lines.json", "B_lines_shell.json", "B_lines_exterior.json", "B_lines_exterior_poloidal.json", "B_lines_from_cmb.json"]:
        old = outdir / old_name
        if old.exists():
            old.unlink()

    print(f"Writing fields to {outdir}...")
    field_files: dict[str, str] = {}
    surface_fields: dict[str, dict[str, Any]] = {}
    ranges: dict[str, dict[str, float]] = {}

    for name, arr in fields.items():
        filename = f"{name}_volume.f32"
        ranges[name] = write_f32(outdir / filename, arr)
        field_files[name] = filename
        print(f"  {name:12s} {arr.shape} -> {filename}")

    if args.cmb_br_ltrunc is not None:
        if not has_magnetic_field:
            print("Skipping --cmb-br-ltrunc because this state is non-magnetic/BP is zero.")
        else:
            lcut = int(args.cmb_br_ltrunc)
            print(f"Synthesizing CMB Br truncated to l <= {lcut}...")
            effective_lcut = min(lcut, lmax_transform)
            if effective_lcut != lcut:
                print(f"Requested --cmb-br-ltrunc {lcut} exceeds transform lmax {lmax_transform}; using {effective_lcut}.")
            Br_cmb_lcut, theta_lcut, phi_lcut = synthesize_cmb_Br_ltrunc(
                BP,
                r,
                lmax_transform,
                mmax_transform,
                effective_lcut,
                user_modules,
            )

            # Use the same angular low-pass/resampling as the volume output.
            Br_cmb_lcut = sampling.angular(Br_cmb_lcut)
            if Br_cmb_lcut.shape != (ntheta_out, nphi_out):
                raise ValueError(
                    f"Truncated CMB Br shape {Br_cmb_lcut.shape} does not match viewer angular grid "
                    f"{(ntheta_out, nphi_out)}."
                )

            name = f"Br_CMB_lmax{lcut}"
            filename = f"{name}_cmb.f32"
            ranges[name] = write_f32(outdir / filename, Br_cmb_lcut)
            surface_fields[name] = {
                "file": filename,
                "surface": "cmb",
                "layout": "theta_phi",
                "l_trunc": lcut,
                "source": "BP at CMB",
                "description": f"B_r at the CMB synthesized from BP with l <= {lcut}",
            }
            print(f"  {name:12s} {Br_cmb_lcut.shape} -> {filename}")

    if not args.no_earth_br:
        if not has_magnetic_field:
            print("Skipping Earth-surface Br because this state is non-magnetic/BP is zero.")
        else:
            requested_lcut = int(args.earth_br_ltrunc)
            if requested_lcut < 0:
                raise ValueError("--earth-br-ltrunc must be >= 0")
            radius_scale = float(args.earth_radius_scale)
            if not math.isfinite(radius_scale) or radius_scale < 1.0:
                raise ValueError("--earth-radius-scale must be finite and >= 1.")
            effective_lcut = min(requested_lcut, lmax_transform)
            earth_radius = float(r[-1]) * radius_scale
            print(
                f"Synthesizing Earth-surface Br with l <= {effective_lcut} at "
                f"r/r_cmb={radius_scale:.8g}..."
            )
            Br_earth, _, _ = synthesize_potential_Br_surface_ltrunc(
                BP,
                r,
                lmax_transform,
                mmax_transform,
                effective_lcut,
                earth_radius,
                user_modules,
            )
            Br_earth = sampling.angular(Br_earth)
            if Br_earth.shape != (ntheta_out, nphi_out):
                raise ValueError(
                    f"Earth-surface Br shape {Br_earth.shape} does not match viewer angular grid "
                    f"{(ntheta_out, nphi_out)}."
                )
            name = f"Br_Earth_lmax{requested_lcut}"
            filename = f"{name}_earth.f32"
            ranges[name] = write_f32(outdir / filename, Br_earth)
            surface_fields[name] = {
                "file": filename,
                "surface": "earth",
                "layout": "theta_phi",
                "l_trunc": requested_lcut,
                "effective_l_trunc": effective_lcut,
                "radius_scale": radius_scale,
                "radius": earth_radius,
                "source": "BP at CMB continued as an external potential field",
                "radial_decay": "(r_cmb/r)^(l+2)",
                "description": (
                    f"Potential-field B_r at the Earth surface from CMB degrees "
                    f"1 <= l <= {effective_lcut}"
                ),
            }
            print(f"  {name:20s} {Br_earth.shape} -> {filename}")

    coordinates = {
        "r": [json_number(x) for x in r_out],
        "theta": [json_number(x) for x in theta_out],
        "phi": [json_number(x) for x in phi_out],
    }
    with open(outdir / "coordinates.json", "w", encoding="utf-8") as f:
        json.dump(coordinates, f, allow_nan=False)

    profiles = {
        "r": [json_number(x) for x in r_out],
        "N2": [json_number(x) for x in N2_profile_out],
        "N2_nom0_rms": [json_number(x) for x in N2_nom0_rms_out],
        "grad_rT_mean_r": [json_number(x) for x in grad_rC_mean_r_out],
    }
    if composition_enabled:
        profiles["grad_rC_mean_r"] = [json_number(x) for x in grad_rComp_mean_r_out]
    if not n2_available:
        profiles.pop("N2")
        profiles.pop("N2_nom0_rms")
    with open(outdir / "profiles.json", "w", encoding="utf-8") as f:
        json.dump(profiles, f, allow_nan=False)

    field_lines_meta: dict[str, Any] = {}

    if not args.skip_field_lines and has_magnetic_field:
        shell_count = 0
        exterior_count = 0

        field_lines_meta = {
            "mode": args.field_line_mode,
            "description": (
                (
                    "shell = actual simulation B traced inside the full fluid sphere; "
                    if full_sphere
                    else "shell = actual simulation B traced inside fluid shell outside the inner core; "
                )
                + "exterior = exterior potential/poloidal field outside the CMB reconstructed from BP at the CMB with toroidal field set to zero"
            ),
            "counts": {},
        }

        combined_lines: list[dict[str, Any]] = []
        shell_lines: list[dict[str, Any]] = []

        if args.field_line_mode in ("shell", "both"):
            print("Computing shell magnetic field lines from the actual simulation B field...")
            r_shell_field = r[fluid_inner_index:] if has_inner_core else r
            Br_shell_field = Br[fluid_inner_index:] if has_inner_core else Br
            Bt_shell_field = Bt[fluid_inner_index:] if has_inner_core else Bt
            Bp_shell_field = Bp[fluid_inner_index:] if has_inner_core else Bp
            shell_dr = np.diff(r_shell_field)
            shell_dr = np.abs(shell_dr[np.isfinite(shell_dr) & (np.abs(shell_dr) > 0.0)])
            if shell_dr.size == 0:
                raise ValueError("Could not determine radial spacing for shell field-line tracing.")

            shell_step_size = float(args.line_step_size) if args.line_step_size is not None else 0.5 * float(np.median(shell_dr))
            shell_seed_offset = 1.5 * shell_step_size

            shell_lines = compute_shell_field_lines_from_cmb(
                Br_shell_field,
                Bt_shell_field,
                Bp_shell_field,
                r_shell_field,
                theta,
                phi,
                ntheta_seed=args.line_seed_theta,
                nphi_seed=args.line_seed_phi,
                max_steps=args.line_max_steps,
                step_size=shell_step_size,
                seed_offset=shell_seed_offset,
                full_sphere=full_sphere,
            )
            shell_count = len(shell_lines)
            combined_lines.extend(shell_lines)
            write_field_lines(outdir / "B_lines_shell.json", shell_lines)
            field_lines_meta["shell"] = "B_lines_shell.json"
            field_lines_meta["B_lines_shell"] = "B_lines_shell.json"
            field_lines_meta["counts"]["shell"] = shell_count
            print(f"  wrote {shell_count} shell field-line segments to B_lines_shell.json")

        if args.field_line_mode in ("exterior", "both"):
            print("Computing exterior potential magnetic field lines from BP at the CMB...")

            r_outer = float(r[-1])
            external_rmax = float(args.external_rmax) if args.external_rmax is not None else 2.5 * r_outer
            if external_rmax <= r_outer:
                raise ValueError("--external-rmax must be larger than r_outer for exterior field-line tracing.")

            r_ext, exterior_step_size, exterior_sampling = prepare_exterior_tracing(
                r_outer, external_rmax, args.external_nr, lmax_transform, args.line_step_size,
            )
            field_lines_meta["exterior_sampling"] = exterior_sampling
            sign_choices = {"plus": [1.0], "minus": [-1.0], "auto": [-1.0]}[args.external_btheta_sign]
            best_choice = None

            for btheta_sign in sign_choices:
                Br_ext, Bt_ext, Bp_ext, theta_ext, phi_ext = external_potential_field_from_BP(
                    BP,
                    r,
                    r_ext,
                    lmax_transform,
                    mmax_transform,
                    user_modules,
                    btheta_sign=btheta_sign,
                )

                trial_lines = compute_external_field_lines_from_cmb(
                    Br_ext,
                    Bt_ext,
                    Bp_ext,
                    r_ext,
                    theta_ext,
                    phi_ext,
                    ntheta_seed=args.line_seed_theta,
                    nphi_seed=args.line_seed_phi,
                    max_steps=args.line_max_steps,
                    step_size=exterior_step_size,
                    closed_only=args.external_closed_only,
                    seed_records=shell_lines if args.field_line_mode == "both" else None,
                    adaptive_step=args.line_step_size is None,
                )
                trial_counts = getattr(compute_external_field_lines_from_cmb, "last_status_counts", {})
                returned = int(trial_counts.get("returned_cmb", 0))
                score = (len(trial_lines), returned)
                print(
                    f"  exterior Btheta sign {btheta_sign:+.0f}: "
                    f"kept {len(trial_lines)} lines; statuses={trial_counts}"
                )
                if best_choice is None or score > best_choice[0]:
                    best_choice = (score, btheta_sign, trial_lines, trial_counts)

            assert best_choice is not None
            _, exterior_btheta_sign, exterior_lines, exterior_status_counts = best_choice
            exterior_count = len(exterior_lines)
            combined_lines.extend(exterior_lines)
            write_field_lines(outdir / "B_lines_exterior_poloidal.json", exterior_lines)
            field_lines_meta["exterior"] = "B_lines_exterior_poloidal.json"
            field_lines_meta["exterior_poloidal"] = "B_lines_exterior_poloidal.json"
            field_lines_meta["B_lines_exterior_poloidal"] = "B_lines_exterior_poloidal.json"
            field_lines_meta["B_lines_exterior"] = "B_lines_exterior_poloidal.json"
            field_lines_meta["counts"]["exterior"] = exterior_count
            field_lines_meta["exterior_btheta_sign"] = float(exterior_btheta_sign)
            field_lines_meta["exterior_status_counts"] = exterior_status_counts
            field_lines_meta["exterior_seed_counts"] = compute_external_field_lines_from_cmb.last_seed_counts
            print(f"  Exterior seeds: {field_lines_meta['exterior_seed_counts']}")
            field_lines_meta["exterior_closed_only"] = bool(args.external_closed_only)
            field_lines_meta["exterior_seed_policy"] = (
                "paired_actual_shell_cmb_intersections"
                if args.field_line_mode == "both"
                else "regular_cmb_grid"
            )
            field_lines_meta["polarity_definition"] = (
                "sign of Br at each line's starting CMB footpoint: +1 outward, -1 inward"
            )
            print(
                f"  wrote {exterior_count} exterior potential/poloidal CMB-to-CMB arcs "
                f"to B_lines_exterior_poloidal.json using Btheta sign {exterior_btheta_sign:+.0f}"
            )

        if args.field_line_mode == "both":
            returns, return_counts = connect_exterior_return_footpoints(
                shell_lines, exterior_lines, Br_shell_field, Bt_shell_field, Bp_shell_field,
                r_shell_field, theta, phi, shell_step_size, args.line_max_steps,
            )
            field_lines_meta["counts"]["shell_seed_lines"] = len(shell_lines)
            field_lines_meta["counts"]["shell_return_branches"] = len(returns)
            field_lines_meta["return_connection_counts"] = return_counts
            # A cache hit replaces exterior records with their annotated copies.
            # Reassemble after connection so the combined file keeps those labels.
            combined_lines = [*shell_lines, *exterior_lines, *returns]
            shell_lines.extend(returns)
            shell_count = len(shell_lines)
            field_lines_meta["counts"]["shell"] = shell_count
            for filename, records in (("B_lines_shell.json", shell_lines),
                                      ("B_lines_exterior_poloidal.json", exterior_lines)):
                write_field_lines(outdir / filename, records)

        if args.field_line_mode in ("shell", "both"):
            shell_lines = annotate_line_radial_field(shell_lines, Br_shell_field, r_shell_field, theta, phi)
            write_field_lines(outdir / "B_lines_shell.json", shell_lines)
        if args.field_line_mode in ("exterior", "both"):
            exterior_lines = annotate_line_radial_field(exterior_lines, Br_ext, r_ext, theta_ext, phi_ext)
            write_field_lines(outdir / "B_lines_exterior_poloidal.json", exterior_lines)
        combined_lines = [*shell_lines, *(exterior_lines if args.field_line_mode in ("exterior", "both") else [])]
        if args.field_line_mode == "both":
            original_count = len(shell_lines) - len(returns)
            combined_lines = [*shell_lines[:original_count], *exterior_lines, *shell_lines[original_count:]]
        field_lines_meta["radial_field_definition"] = "local Br sampled independently at every line point"

        # Backward-compatible combined file for older viewer versions.  The new
        # viewer reads the separate shell/exterior files when available.
        write_field_lines(outdir / "B_lines.json", combined_lines)

        field_lines_meta["B_lines"] = "B_lines.json"
        field_lines_meta["count"] = len(combined_lines)
        print(
            f"  wrote {len(combined_lines)} total magnetic field lines to B_lines.json "
            f"(shell={shell_count}, exterior={exterior_count})"
        )
    elif not args.skip_field_lines and not has_magnetic_field:
        print("Skipping field lines because BP is zero/non-magnetic.")

    meta_title = (
        f"E={format_param(E, '.1e')}, "
        f"RaT={format_param(RaT, '.1e')}, "
        f"RaC={format_param(RaC, '.1e')}, "
        f"Pr={format_param(Pr, '.2f')}, "
        f"Sc={format_param(Sc, '.2f')}, "
        f"t={format_param(time, '.2e')}"
    )

    metadata = {
        "description": "Converted physical-space quantities from Leeds spherical-dynamo state file.",
        "source_format": "leeds",
        "converter_version": CONVERTER_PACKAGE_VERSION,
        "scalar_naming_version": 2,
        "viewer_field_contract": "dynamo-three-viewer-v2-common",
        "source_state": path,
        "state_number": state_number,
        "time": json_number(time),
        "parameters": {
            "Ek": json_number(E),
            "Pr": json_number(Pr),
            "Sc": json_number(Sc),
            "RaT": json_number(RaT),
            "RaC": json_number(RaC),
            **{key: json_number(value) for key, value in params_resolved.items()},
        },
        "parameter_sources": args._parameter_sources,
        "composition_disabled_by_RaC_zero": selection.composition_disabled,
        "composition": composition_metadata,
        "spectral": spectral_meta,
        "spectral_truncation": spectral_meta,
        "sampling": sampling.description(),
        "invalid_value_policy": "reject_nonfinite_and_float32_overflow",
        "optional_magnetic_diagnostics": {
            "emf_requested": bool(args.emf),
            "emf_exported": bool(args.emf and Er is not None),
            "induction_requested": bool(args.induction),
            "induction_exported": bool(args.induction and Ir is not None),
            "emf_definition": "u x B",
            "induction_definition": "curl(u x B)",
            "curl_implementation": "modules.curl_spat using gradient_spat",
        },
        "magnetic": {
            "has_magnetic_field": bool(has_magnetic_field),
            "classification": "dynamo" if has_magnetic_field else "non_magnetic",
            "BP_abs_max": json_number(BP_abs_max),
            "BT_abs_max": json_number(BT_abs_max),
            "criterion": "max(BP_abs_max, BT_abs_max) > magnetic_tol",
            "magnetic_tol": json_number(args.magnetic_tol),
            "has_conducting_inner_core": bool(has_conducting_inner_core),
        },
        "title": meta_title,
        "nr": nr_out,
        "ntheta": ntheta_out,
        "nphi": nphi_out,
        "r_inner": json_number(r_out[0]),
        "r_outer": json_number(r_out[-1]),
        "r_icb": json_number(r_icb),
        "icb_radius": json_number(r_icb),
        "icb_index": int(np.argmin(np.abs(r_out - r_icb))),
        "r_fluid_inner": json_number(r_icb),
        "has_inner_core": bool(has_inner_core),
        "has_conducting_inner_core": bool(has_conducting_inner_core),
        "full_sphere": bool(full_sphere),
        "physical_geometry": geometry["physical_geometry"],
        "geometry_detection": {
            "method": geometry["classification_method"],
            "transform_fullsphere": bool(transform_fullsphere),
            "transform_geometry": geometry["transform_geometry"],
            "grid_includes_center": bool(geometry["grid_includes_center"]),
            "fluid_inner_index_native": int(fluid_inner_index),
            "flow_zero_threshold": json_number(geometry["flow_zero_threshold"]),
            "velocity_absmax": json_number(geometry["velocity_absmax"]),
            "magnetic_absmax": json_number(geometry["magnetic_absmax"]),
            "magnetic_inside_inner_core": bool(geometry["magnetic_inside_inner_core"]),
            "first_sustained_active_velocity_index": geometry["first_sustained_active_velocity_index"],
            "minimum_inner_core_radius_fraction": json_number(geometry["minimum_inner_core_radius_fraction"]),
            "spatial_flow_zero_threshold": json_number(geometry["spatial_flow_zero_threshold"]),
            "spatial_velocity_inside_absmax": json_number(geometry["spatial_velocity_inside_absmax"]),
            "spatial_velocity_deep_inside_absmax": json_number(geometry["spatial_velocity_deep_inside_absmax"]),
            "spatial_magnetic_inside_absmax": json_number(geometry["spatial_magnetic_inside_absmax"]),
            "inner_core_validation_stop_index": int(geometry["inner_core_validation_stop_index"]),
            "inner_core_validation_buffer_points": int(geometry["inner_core_validation_buffer_points"]),
        },
        "state_radial_representations": radial_representations,
        "full_sphere_transform": fullsphere_transform_meta,
        "center_regularization": {
            "enabled": bool(transform_fullsphere),
            "requested_explicitly": bool(args.no_inner_core or args.geometry != "auto"),
            "detected_from_radius_grid": bool(detected_full_sphere),
            "center_tolerance": json_number(args.center_tolerance),
            "method": "Leeds direct regular coefficients f_lm=r^(l+p0)G_lm(x), x=r^2",
            "vector_center_policy": "analytic l=1 regular QST limit, enforced as one Cartesian vector",
            "magnetic_center_policy": "same analytic regular QST limit when magnetic data are present",
            "scalar_center_policy": "physical coefficients r^(l+p0)G_lm synthesized; centre reduced to its angular mean",
            "gradient_center_policy": "angular derivatives zero; radial derivative angular mean",
            "helicity_center_policy": "zero at the coordinate-singular centre",
            "vector_center_diagnostics": center_vector_diagnostics,
        },
        "layout": "r_theta_phi",
        "endianness": "little",
        "theta_min": json_number(theta_out[0]),
        "theta_max": json_number(theta_out[-1]),
        "phi_min": json_number(phi_out[0]),
        "phi_max": json_number(phi_out[-1]),
        "vorticity": VORTICITY_METADATA,
        "field_domains": {name: {"source": "velocity", "r_min": float(r[fluid_start]),
                                  "r_max": float(r[-1]), "outside_native_domain": "zero"}
                          for name in vorticity},
        "fields": field_files,
        "surface_fields": surface_fields,
        "ranges": ranges,
        "coordinates": "coordinates.json",
        "profiles": "profiles.json",
        "field_lines": field_lines_meta,
    }

    metadata["separate_inner_core_data"] = separate_inner_core_data
    metadata['scalar_diagnostics'] = scalar_diagnostic_metadata(field_files)
    metadata['field_domains'].update(diagnostic_domains)
    with open(outdir / "metadata.json", "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2, allow_nan=False)

    if inner_core_state is not None:
        extend_leeds_inner_core(outdir, path, user_modules, inner=inner_core_state)
        metadata = json.loads((outdir / "metadata.json").read_text())
        nr_out = metadata["nr"]

    print("Done.")
    print(f"Viewer data written to: {outdir.resolve()}")
    print(f"Grid written: nr={nr_out}, ntheta={ntheta_out}, nphi={nphi_out}")
    print(f"Fields: {', '.join(field_files.keys())}")


def run_leeds_conversion(args):
    if getattr(args, "skip_inner_core_data", False) and getattr(args, "inner_core_only", False):
        raise ValueError("--skip-inner-core-data conflicts with --inner-core-only.")
    add_modules_dir(args.modules_dir)
    user_modules = importlib.import_module("modules")
    if args.sequence_first is not None and args.sequence_last is not None:
        wanted = set(range(args.sequence_first, args.sequence_last + 1, max(1, args.sequence_step)))
        inputs = [p for p in list_state_files(args.folder, args.pattern) if parse_state_number(p) in wanted]
    else:
        inputs = [latest_state_file(args.folder, args.pattern) if args.folder else args.state]
    def inner_core_update(root, meta, sources):
        try:
            from inner_core import extend_leeds_inner_core
        except ImportError:
            from tools.inner_core import extend_leeds_inner_core
        source = str(Path(meta["source_state"]).expanduser().resolve())
        if source not in sources:
            raise ValueError("Cannot match this frame's source_state to the verified input files.")
        extend_leeds_inner_core(root, source, user_modules, required=True)
    run_conversion(args, "leeds", inputs, convert_state, backend_files=[user_modules.__file__],
                   inner_core_update=inner_core_update)


def main() -> None:
    args = build_arg_parser().parse_args()
    run_leeds_conversion(args)


if __name__ == "__main__":
    main()

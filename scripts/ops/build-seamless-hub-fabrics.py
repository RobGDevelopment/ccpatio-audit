#!/usr/bin/env python3
"""
Hub 32 seamless fabric processor (v1.8.17).

Deterministic pipeline that turns studio fabric captures into 2048px toroidally
seamless textures for the Hub 32 3D viewer.

Source handling
  HighRez studio frames   the fabric sample rectangle is detected (backdrop,
                          tape measure and grommet band excluded) and only the
                          inner fabric is processed.
  processed snapshots     legacy 2048 textures; their baked-in border frames /
                          glows are trimmed before processing.
  docs/Precise_Fawn.jpeg  mill image, used as-is.

Modes
  MODE_SOLID        linear-light delight (sigma 288) -> thread-phase aligned
                    toroidal Efros-Freeman cut -> wrap-aware Lanczos to 2048
  MODE_STRIPE       stripe deskew (secant-refined on measured residual tilt)
                    -> period from row-averaged autocorr with fundamental guard
                    + FFT cross-check -> period-canceling delight -> integer-
                    cycle horizontal resample with mid-stripe DP splice ->
                    vertical toroidal cut
  MODE_GEO_LATTICE  delight (sigma 320) -> |theta|<=7 deg lattice deskew ->
                    motif periods; integer-period tile on every axis whose
                    autocorr peak is >= 0.45 (other axis phase-snapped)
  MODE_GEO_ORGANIC  delight (sigma 320) -> 0 deg -> local phase snap -> cut

Every tile then gets overlap-strip gain matching before the cut, a periodic
(wrap-mode, pattern-period-canceling) low-frequency flatten after the resize,
and a mean re-lock to the original studio center (pre-delight).

Every SKU is gated by hard QA (seam low-pass jump, seam gradient ratio, lum
drift / stripe drift / residual tilt, dE76). Textures and thumbs are only
written when QA passes (or with --skip-qa); contact sheets and metrics.json are
always written. Exit code: 0 pass, 1 QA failure, 2 processing error.

Usage:
  python build-seamless-hub-fabrics.py
  python build-seamless-hub-fabrics.py --sku FAB-CAN-NAV
  python build-seamless-hub-fabrics.py --skip-qa        # debug only
  python build-seamless-hub-fabrics.py --run4           # radial-swing ring gate cohort pass
  python build-seamless-hub-fabrics.py --run5           # delta 2-axis harmonic nulling of the run4b tiles
  python build-seamless-hub-fabrics.py --deband2 ...    # from-scratch build with the nuller as last tile step

Tile-harmonic banding (--run5 / --deband2)
  The last step before the JPEG encode nulls row harmonics 1..ky_max and
  column harmonics 1..kx_max (cycles per tile, per-SKU DEBAND2_CUTOFFS) of the
  tile means in both sRGB-encoded and linear-light space, then exports with
  the JPEG encoder in the loop so the decoded bytes hold the null. --run5
  applies it to the sha8-pinned run4b tiles without re-running the tiling
  pipeline; a later --run4 re-derives its always-reprocess cohorts from the
  studio sources, so follow it with --run5 (idempotent) to restore the nulled
  tiles.
"""
from __future__ import annotations

import argparse
import gc
import hashlib
import io
import json
import math
import shutil
import sys
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import numpy as np
from PIL import Image, ImageOps
from scipy import fft as sfft
from scipy import ndimage
from scipy.ndimage import (
    gaussian_filter,
    gaussian_filter1d,
    map_coordinates,
    uniform_filter1d,
)

# ---------------------------------------------------------------------------
# Paths & constants
# ---------------------------------------------------------------------------
SCRIPT_VERSION = "hub32-seamless-v1.8.17"
JPEG_MARKER = b"ccpatio-hub32-seamless v1.8.17"

STAGING = Path(r"C:\Workspace\ccpatio-media-staging")
HIGHREZ_DIR = STAGING / "HighRezImages" / "Fabrics"
TEXTURE_DIR = STAGING / "processed" / "textures"
THUMB_DIR = STAGING / "processed" / "thumbs"
# Pristine copy of a processed texture taken before this pipeline first
# overwrites it, so fallback SKUs always re-process the same input.
SOURCE_SNAPSHOT_DIR = STAGING / "processed" / "textures-source"
BACKUP_TEXTURE_DIR = STAGING / "processed" / "backup-pre-v1817" / "textures"
BACKUP_THUMB_DIR = STAGING / "processed" / "backup-pre-v1817" / "thumbs"

REPO = Path(r"C:\Workspace\ccpatio-audit")
REPORT_DIR = REPO / "reports" / "hub32-seamless"
CONTACT_DIR = REPORT_DIR / "tiles-3x3"
METRICS_PATH = REPORT_DIR / "metrics.json"
PRECISE_FAWN = REPO / "docs" / "Precise_Fawn.jpeg"

# processor-run3 SKU cohorts (deterministic local correction pass)
GROUP_B_HARD_REVERT = ("FAB-CAN-HEN", "FAB-KIN-SIL")
LEGACY_PASS_THROUGH = ("FAB-BEA-ULT", "FAB-BLA-MOO", "FAB-SNO-CAP", "FAB-SAV-ULT")
ROW_DEBAND_SKUS = ("FAB-CAN-NAV", "FAB-CAN-BLA", "FAB-MET-CLO")
# Explicitly excluded from row de-banding even if banding metrics look high.
ROW_DEBAND_EXCLUDE = ("FAB-PRE-FAW", "FAB-CAB-CLA", "FAB-RUE-COS")
PRESERVE_RUN2 = (
    "FAB-HER-PAP",
    "FAB-CRU-ASH",
    "FAB-DUM-STU",
    "FAB-CAN-WHI",
    "FAB-RIT-ROS",
    "FAB-CAB-CLA",
    "FAB-RUE-COS",
    "FAB-PRE-FAW",
)
POS_SAP_MIN_SPAN = 1800
SHE_LIN_SHARP_MIN = 0.50
LEGACY_PASS_LP16_MAX = 1.05
RUN3_WRAP_LP16_TARGET = 1.08
RUN3_RIT_NEC_LP16_MAX = 1.10
ROW_BAND_LP_TARGET = 5.5
# run3 helper constants
RUN3_DEBAND_KY_MAX = 5  # cycles per tile (vertical), low band only
RUN3_DEBAND_GAIN_CLAMP = (0.82, 1.22)
RUN3_RING_FRAC = 0.03  # edge strip width as a fraction of the short side
RUN3_RING_THRESH = 0.08  # |ring mean luma / center luma - 1| beyond this = ring
RUN3_RING_SIDE_THRESH = 0.12  # any single edge strip beyond this = ring
# Wide phase-matched DP splice (run4); run3's 32px left a visible LR seam.
POS_SAP_WRAP_BX = 96
RUN3_MIN_WORK_SHORT_SIDE = 1800
RUN3_RIT_NEC_FIRST_ATTEMPTS: tuple[tuple[int, int], ...] = ((160, 0), (160, 1))
RUN3_REPROCESS = ROW_DEBAND_SKUS + ("FAB-POS-SAP", "FAB-SHE-LIN", "FAB-RIT-NEC")

# processor-run4 (--run4): illumination-ring gate on low-passed concentric
# border rings; a backup is never byte-copied while it carries a ring.
RADIAL_SWING_FAIL_PCT = 4.5
RADIAL_SWING_COPY_MAX = 4.0  # SNO-CAP byte-copy only if < 4.0
RADIAL_SWING_TRIM_TARGET = 3.5
RADIAL_SWING_RINGS = 20
RADIAL_SWING_RING_FRAC = 0.015
LEGACY_VIGNETTE_TRIM = 0.18
LEGACY_VIGNETTE_TRIM_MAX = 0.28
LEGACY_VIGNETTE_TRIM_STEP = 0.02
# Superellipse exponents tried for the legacy rounded-square contour lines.
RUN4_LEGACY_CONTOUR_P = (2.5, 3.0, 4.0, 5.0, 6.0)
RUN4_POS_SAP_LP16_MAX = 1.05
RUN4_SHE_LIN_LP16_MAX = 1.05
RUN4_RIT_NEC_LP16_MAX = 1.08
RUN4_CAN_BLA_LP16_MAX = 1.08
RUN4_RUE_COS_SEAM_LR_MAX = 1.18
RUN4_LEGACY_LP16_MAX = 1.05
SHE_LIN_NATIVE_MIN = 2200
ROW_DEBAND_SKUS_RUN4 = ("FAB-CAN-NAV", "FAB-CAN-BLA", "FAB-MET-CLO", "FAB-KIN-SIL")
LEGACY_RUN4 = ("FAB-CAN-HEN", "FAB-KIN-SIL", "FAB-BEA-ULT", "FAB-BLA-MOO", "FAB-SNO-CAP", "FAB-SAV-ULT")
# Stripe / lattice prints: the ring metric reads the pattern, not the light.
RUN4_ALWAYS_PRESERVE = ("FAB-CAB-CLA", "FAB-PRE-FAW")
RUN4_PRESERVE_IF_CLEAN = (
    "FAB-HER-PAP",
    "FAB-CRU-ASH",
    "FAB-DUM-STU",
    "FAB-CAN-WHI",
    "FAB-RIT-ROS",
    "FAB-CAN-NAV",
    "FAB-CAN-BLA",
    "FAB-MET-CLO",
)
RUN4_UNSHARP: dict[str, tuple[float, float]] = {
    "FAB-SHE-LIN": (1.1, 0.6),
    "FAB-CAN-HEN": (1.0, 0.6),
    "FAB-KIN-SIL": (1.0, 0.6),
}
# SHE-LIN only gets the stronger amount when it could not load at native scale.
RUN4_SHE_LIN_UNSHARP_SCALED = 0.9
RUN4_UNSHARP_RING_CLAMP = 0.08
RUN4_RUE_COS_BX = (128, 160)
POS_SAP_CYCLES_RUN4 = (3, 4)
POS_SAP_REPEAT_IN = 1.075  # physical stripe repeat (P ~754px working)
RUN4_MET_CLO_FLATTEN_SIGMA = 64.0
# Live v1.8.16 legacy textures: the storefront-approved color (the backup
# snapshots carry a washed-out vignette center). Pinned by sha8; they are the
# color reference and, when ring/seam clean, the pass-through bytes.
LIVE_V1816_DIR = STAGING / "processed" / "live-v1816" / "textures"
LIVE_V1816_SHA8: dict[str, str] = {
    "FAB-CAN-HEN": "80c6e763",
    "FAB-KIN-SIL": "d9e6a94b",
    "FAB-BEA-ULT": "d517d1b1",
    "FAB-BLA-MOO": "43d0f439",
    "FAB-SNO-CAP": "d306cee6",
    "FAB-SAV-ULT": "4cf43f5a",
}
LIVE_PASS_SWING_MAX = 4.0  # low-passed and unfiltered RadialSwingPct
LEGACY_LIVE_DE_MAX = 3.0
RUN4_TILE_INCHES_DEFAULT: dict[str, float] = {
    "FAB-CAB-CLA": 7.5,
    "FAB-RUE-COS": 5.75,
    "FAB-PRE-FAW": 12.0,
    # Dec-14 chevron density compromise; the physical 3-repeat tile is 3.225".
    "FAB-POS-SAP": 6.5,
    "FAB-CAN-HEN": 7.5,
    "FAB-KIN-SIL": 8.0,
}
# Live pass-through bytes keep the scale v1.8.16 rendered them at.
LIVE_PASS_TILE_INCHES = 12.0
TILE_INCHES_FALLBACK = 12.0
# 12" of fabric ~= 2048px at HIGHREZ_SCALE (run-1 physical scale).
HIGHREZ_PX_PER_12IN = 2048.0
LEGACY_PX_PER_12IN = 2048.0
SHE_LIN_TILE_INCHES_RANGE = (8.5, 10.0)
RUN4_MANIFEST_PATH = REPORT_DIR / "run4-manifest.json"
DKT_PWD_FREEZE_PATH = REPORT_DIR / "dkt-pwd-freeze-pre-run3.json"

# processor-run5 (--run5 / --deband2): 2-axis wrap harmonic nulling of the tile
# row / column means (final post-tile step, JPEG in the loop).
# sku -> (ky_max, kx_max) in cycles per tile. Every cutoff (+ the 3-bin cosine
# rolloff) stays below 0.60 * the first real weave / motif line measured on
# the 2048 tile; stripes, lattice prints and live pass-throughs are not listed
# and are never touched.
#   plain canvas / boucle / jacquard ground   thread fundamental k > 150
#   FAB-DUM-STU   weave lattice (ky 37, kx 25), partner line ky 22
#   FAB-SHE-LIN   rib ky 31, slub pair kx 23-24
#   FAB-MET-CLO   motif ky 32 / kx 20
#   FAB-KIN-SIL   basket weave ky 9.5 (half of the ky 19 rib) / kx 8.4
DEBAND2_CUTOFFS: dict[str, tuple[int, int]] = {
    "FAB-CAN-NAV": (20, 20),
    "FAB-CAN-BLA": (20, 20),
    "FAB-CAN-WHI": (20, 20),
    "FAB-CRU-ASH": (20, 20),
    "FAB-HER-PAP": (20, 20),
    "FAB-RIT-NEC": (20, 20),
    "FAB-RIT-ROS": (20, 20),
    "FAB-DUM-STU": (18, 15),
    "FAB-SHE-LIN": (16, 14),
    "FAB-MET-CLO": (13, 9),
    "FAB-KIN-SIL": (4, 4),
}
DEBAND2_ROLLOFF = 3
DEBAND2_SEED = 1817
DEBAND2_WARM_ITERS = 4  # float Newton steps before the JPEG loop
DEBAND2_MAX_ITERS = 10  # JPEG-in-the-loop iterations (2-4 in practice)
DEBAND2_TOL_PTP = 0.10  # loop stop: worst 1..k band peak-to-peak (8-bit levels)
DEBAND2_TOL_SHARP = 0.004
DEBAND2_GAIN_CLAMP = (0.75, 1.33)  # contrast-leveling field
DEBAND2_OFFSET_CLAMP = 24.0  # additive field, 8-bit levels
DEBAND2_CHROMA_DITHER = 1.0  # 8x8 block Cb/Cr dither span, 8-bit levels
# Gates on the JPEG-decoded export, in both filtering spaces (see _deband2_measure).
DEBAND2_BAND_PTP_MAX = 0.35
DEBAND2_BAND_STD_MAX = 0.08
DEBAND2_DE76_MAX = 0.30  # vs the tile entering the nuller
DEBAND2_SHARP_RANGE = (0.985, 1.03)
# --run5 is a delta pass over the sha8-pinned run4b tiles (snapshotted on first
# use), so it is idempotent and never re-runs the tiling pipeline.
RUN5_SOURCE_DIR = STAGING / "processed" / "backup-pre-run5" / "textures"
RUN5_SOURCE_SHA8: dict[str, str] = {
    "FAB-CAN-NAV": "99f92572",
    "FAB-CAN-BLA": "1bca7844",
    "FAB-CAN-WHI": "74f7a60f",
    "FAB-CRU-ASH": "c5f5cb9f",
    "FAB-HER-PAP": "11ec291d",
    "FAB-RIT-NEC": "5faa0df6",
    "FAB-RIT-ROS": "8fb3b4f5",
    "FAB-DUM-STU": "c6d24f01",
    "FAB-SHE-LIN": "7002039d",
    "FAB-MET-CLO": "03c25258",
    "FAB-KIN-SIL": "ccaf4e74",
}
RUN5_ACTION = "run5_deband_2axis"
RUN5_REPORT_DIR = REPORT_DIR / "qca-run5"
# Wrap re-origin: toroidal roll in whole JPEG blocks, only on an axis whose
# seam gate the nulled tile would otherwise fail (see _run5_reorigin_shift).
RUN5_REORIGIN_STEP = 8
RUN5_REORIGIN_TRIES = 3
RUN5_REORIGIN_LP16_MARGIN = 0.70  # proxy must clear the limit by this factor
RUN5_REORIGIN_SEAM_MARGIN = 0.04
# Set by --deband2: from-scratch builds (default / --run3 / --run4) then run the
# nuller as their final post-tile step. Off by default so those cohorts keep
# reproducing the run4b manifest bytes; --run5 always applies it.
DEBAND2_FINAL_STEP = False

OUT_SIZE = 2048
THUMB_SIZE = 512
CONTACT_CELL = 150  # 3x3 cells of 150 -> 450 per side, 900x450 sheet
# HighRez solids/geo keep the run-1 physical scale (5760px square -> 4096).
HIGHREZ_SCALE = 4096.0 / 5760.0
STRIPE_MAX_WIDTH = 5200
STRIPE_TARGET_WIDTH = 5120
SAMPLE_INSET_SIDE = 0.03
SAMPLE_INSET_TOP = 0.15  # grommet band
SAMPLE_INSET_BOTTOM = 0.04
LEGACY_CORNER_DE_MAX = 3.0
LEGACY_CORNER_INSET_STEP = 0.03
LEGACY_CORNER_INSET_MAX = 0.15
SEARCH_RADIUS = 64
TOROIDAL_ATTEMPTS: tuple[tuple[int, int], ...] = (
    (96, 0),
    (128, 0),
    (96, 1),
    (128, 1),
    (160, 0),
    (96, 2),
    (128, 2),
    (160, 1),
)
SECOND_PASS_SIGMAS: tuple[float | None, ...] = (None, 320.0, 400.0)
# Stop trying cut variants only with margin: the final flatten/re-lock can
# move a borderline seam back over a gate.
SEAM_EARLY_STOP = 0.80
STRIPE_BX = 24
STRIPE_BY_OPTIONS = (96, 128, 160)
STRIPE_TY_RADIUS_MAX = 64
STRIPE_MIN_PERIOD = 80
STRIPE_TILT_ITERS = 4
MAX_GEO_DEG = 7.0
MAX_STRIPE_DEG = 12.0
LATTICE_AC_MIN = 0.45
LATTICE_STRETCH_MAX = 0.025
MOTIF_MIN_LAG = 150
MOTIF_BOX_AC_MIN = 0.25
# Periodic flatten: 96px removes tile-scale light drift (weave detail is far
# finer); geo motifs use 256 since their motif box is only approximate.
FLATTEN_SIGMA: float | tuple[float, float] = 96.0
FLATTEN_SIGMA_GEO = 256.0
# (y, x): photo wrinkles run across stripes, so the row direction is tighter.
FLATTEN_SIGMA_STRIPE = (32.0, 96.0)
FLATTEN_CLAMP = (0.70, 1.45)
WRAP_GAIN_CLAMP = (0.6, 1.67)
RELOCK_CLAMP = (0.67, 1.5)
STRIPE_TILT_STEP_MAX = 0.5

MODE_SOLID = "MODE_SOLID"
MODE_STRIPE = "MODE_STRIPE"
MODE_GEO_LATTICE = "MODE_GEO_LATTICE"
MODE_GEO_ORGANIC = "MODE_GEO_ORGANIC"

SKU_TO_PV: dict[str, str] = {
    "FAB-HER-PAP": "PV205019",
    "FAB-CAB-CLA": "PV205022",
    "FAB-RIT-NEC": "PV205027",
    "FAB-CAN-NAV": "PV205034",
    "FAB-RUE-COS": "PV205037",
    "FAB-CAN-BLA": "PV205042",
    "FAB-SHE-LIN": "PV205051",
    "FAB-CAN-WHI": "PV205061",
    "FAB-RIT-ROS": "PV205066",
    "FAB-DUM-STU": "PV205076",
    "FAB-MET-CLO": "PV205084",
    "FAB-CRU-ASH": "PV205088",
    "FAB-POS-SAP": "PV205096",
}

SOLID_SKUS = (
    "FAB-CAN-NAV",
    "FAB-RUE-COS",
    "FAB-CAN-BLA",
    "FAB-HER-PAP",
    "FAB-CRU-ASH",
    "FAB-KIN-SIL",
    "FAB-SHE-LIN",
    "FAB-DUM-STU",
    "FAB-CAN-WHI",
    "FAB-CAN-HEN",
    "FAB-BEA-ULT",
    "FAB-BLA-MOO",
    "FAB-SNO-CAP",
    "FAB-SAV-ULT",
)
STRIPE_SKUS = ("FAB-CAB-CLA", "FAB-POS-SAP")
# FAB-RIT-NEC is routed lattice only if the autocorr/aspect test passes.
LATTICE_SKUS = ("FAB-PRE-FAW", "FAB-RIT-NEC")
ORGANIC_SKUS = ("FAB-MET-CLO", "FAB-RIT-ROS")

ROUTE: dict[str, str] = {
    **{s: MODE_SOLID for s in SOLID_SKUS},
    **{s: MODE_STRIPE for s in STRIPE_SKUS},
    "FAB-PRE-FAW": MODE_GEO_LATTICE,
    "FAB-RIT-NEC": MODE_GEO_LATTICE,
    **{s: MODE_GEO_ORGANIC for s in ORGANIC_SKUS},
}
ALL_SKUS: tuple[str, ...] = SOLID_SKUS + STRIPE_SKUS + LATTICE_SKUS + ORGANIC_SKUS

# QA gate limits
LP16_MAX = 2.0
SEAM_RATIO_MAX = 1.30
LUM_DRIFT_DEFAULT = 3.5
LUM_DRIFT_LIMITS = {
    "FAB-CAN-NAV": 2.5,
    "FAB-RUE-COS": 2.5,
    "FAB-CAN-BLA": 2.5,
    "FAB-PRE-FAW": 3.0,
    "FAB-POS-SAP": 3.0,
}
STRIPE_ROW_BAND_MAX = 2.5
STRIPE_CYCLE_MAX = 2.5
STRIPE_TILT_MAX = 0.08
DE76_MAX = 1.2

LUMA709 = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# Color primitives
# ---------------------------------------------------------------------------
def srgb_to_linear(x: np.ndarray) -> np.ndarray:
    """sRGB-encoded [0,1] -> linear light [0,1] (IEC 61966-2-1)."""
    x = np.clip(np.asarray(x, dtype=np.float32), 0.0, 1.0)
    return np.where(
        x <= 0.04045, x / 12.92, np.power((x + 0.055) / 1.055, 2.4)
    ).astype(np.float32)


def linear_to_srgb(x: np.ndarray) -> np.ndarray:
    """Linear light [0,1] -> sRGB-encoded [0,1]."""
    x = np.clip(np.asarray(x, dtype=np.float32), 0.0, 1.0)
    return np.where(
        x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1.0 / 2.4) - 0.055
    ).astype(np.float32)


def _luma(rgb: np.ndarray) -> np.ndarray:
    """Rec.709 luma on sRGB-encoded 0..255 values."""
    return (np.asarray(rgb, dtype=np.float32) @ LUMA709).astype(np.float32)


def _to_linear(rgb255: np.ndarray) -> np.ndarray:
    lin = np.empty(rgb255.shape, dtype=np.float32)
    for c in range(3):
        lin[..., c] = srgb_to_linear(rgb255[..., c] / 255.0)
    return lin


def _from_linear(lin: np.ndarray) -> np.ndarray:
    out = np.empty(lin.shape, dtype=np.float32)
    for c in range(3):
        out[..., c] = linear_to_srgb(lin[..., c]) * 255.0
    return out


def _linear_luma(rgb255: np.ndarray) -> np.ndarray:
    out = np.zeros(rgb255.shape[:2], dtype=np.float32)
    for c in range(3):
        out += LUMA709[c] * srgb_to_linear(rgb255[..., c] / 255.0)
    return out


def _mean_linear_rgb(rgb255: np.ndarray) -> np.ndarray:
    return np.array(
        [float(srgb_to_linear(rgb255[..., c] / 255.0).mean()) for c in range(3)],
        dtype=np.float64,
    )


def _linear_rgb_to_lab(lin: np.ndarray) -> np.ndarray:
    """Linear sRGB (D65) -> CIE L*a*b*."""
    m = np.array(
        [
            [0.4124564, 0.3575761, 0.1804375],
            [0.2126729, 0.7151522, 0.0721750],
            [0.0193339, 0.1191920, 0.9503041],
        ]
    )
    xyz = m @ np.asarray(lin, dtype=np.float64)
    white = np.array([0.95047, 1.0, 1.08883])
    t = xyz / white
    eps = (6.0 / 29.0) ** 3
    f = np.where(t > eps, np.cbrt(t), t / (3.0 * (6.0 / 29.0) ** 2) + 4.0 / 29.0)
    return np.array(
        [116.0 * f[1] - 16.0, 500.0 * (f[0] - f[1]), 200.0 * (f[1] - f[2])]
    )


def _lab_to_linear_rgb(lab: Any) -> np.ndarray:
    """CIE L*a*b* -> linear sRGB (D65); exact inverse of _linear_rgb_to_lab."""
    m = np.array(
        [
            [0.4124564, 0.3575761, 0.1804375],
            [0.2126729, 0.7151522, 0.0721750],
            [0.0193339, 0.1191920, 0.9503041],
        ]
    )
    lab = np.asarray(lab, dtype=np.float64)
    fy = (lab[0] + 16.0) / 116.0
    f = np.array([fy + lab[1] / 500.0, fy, fy - lab[2] / 200.0])
    d = 6.0 / 29.0
    t = np.where(f > d, f**3, 3.0 * d * d * (f - 4.0 / 29.0))
    return np.linalg.solve(m, t * np.array([0.95047, 1.0, 1.08883]))


# ---------------------------------------------------------------------------
# Array helpers
# ---------------------------------------------------------------------------
def _center_crop(img: np.ndarray, side: int) -> np.ndarray:
    h, w = img.shape[:2]
    side = int(min(side, h, w))
    y0 = (h - side) // 2
    x0 = (w - side) // 2
    return img[y0 : y0 + side, x0 : x0 + side]


def _center_box(img: np.ndarray, bh: int, bw: int) -> np.ndarray:
    h, w = img.shape[:2]
    bh, bw = int(min(bh, h)), int(min(bw, w))
    y0 = (h - bh) // 2
    x0 = (w - bw) // 2
    return img[y0 : y0 + bh, x0 : x0 + bw]


def _block_mean(a: np.ndarray, f: int) -> np.ndarray:
    h, w = a.shape[:2]
    h2, w2 = (h // f) * f, (w // f) * f
    return a[:h2, :w2].reshape(h2 // f, f, w2 // f, f).mean(axis=(1, 3))


def _to_u8(x: np.ndarray) -> np.ndarray:
    return np.clip(np.rint(x), 0, 255).astype(np.uint8)


def _resize_float(
    img: np.ndarray,
    out_w: int,
    out_h: int,
    box: tuple[float, float, float, float] | None = None,
) -> np.ndarray:
    """Per-channel float32 ('F' mode) Lanczos resize; no 8-bit quantization."""
    chans = []
    for c in range(img.shape[2]):
        im = Image.fromarray(np.ascontiguousarray(img[..., c], dtype=np.float32))
        chans.append(
            np.asarray(
                im.resize((out_w, out_h), Image.Resampling.LANCZOS, box=box),
                dtype=np.float32,
            )
        )
    return np.stack(chans, axis=-1)


def _rotate_rgb(img: np.ndarray, theta: float) -> np.ndarray:
    out = np.empty(img.shape, dtype=np.float32)
    for c in range(img.shape[2]):
        out[..., c] = ndimage.rotate(
            np.asarray(img[..., c], dtype=np.float32),
            theta,
            reshape=False,
            order=3,
            mode="reflect",
        )
    np.clip(out, 0.0, 255.0, out=out)
    return out


def _safe_margin(h: int, w: int, theta: float) -> int:
    return int(math.ceil(0.5 * max(h, w) * math.sin(math.radians(abs(theta))))) + 12


def _inscribed_side(side: int, max_deg: float) -> int:
    a = math.radians(max_deg)
    return max(16, int(side / (math.cos(a) + math.sin(a))) - 4)


def _highpass(rgb: np.ndarray, sigma: float = 8.0) -> np.ndarray:
    y = _luma(rgb)
    return y - gaussian_filter(y, sigma, mode="reflect")


def _anchor_region(img: np.ndarray, period: float | None = None) -> np.ndarray:
    """Central half of the frame (studio center); whole cycles for stripes."""
    h, w = img.shape[:2]
    bh, bw = h - 2 * (h // 4), w - 2 * (w // 4)
    if period:
        bw = int(round(min(w, max(period, round(bw / period) * period))))
    return _center_box(img, bh, bw)


def _drift_pct(values: Any) -> float:
    v = np.asarray(values, dtype=np.float64)
    mean = float(v.mean())
    return float((v.max() - v.min()) / mean * 100.0) if mean > 1e-9 else 0.0


def _box_wrap(y: np.ndarray, size: float, axis: int) -> np.ndarray:
    """Periodic box filter of fractional width (pattern-period canceling)."""
    n = y.shape[axis]
    if size >= n - 1:
        return np.broadcast_to(y.mean(axis=axis, keepdims=True), y.shape).copy()
    n0 = max(1, int(math.floor(size)))
    frac = size - n0
    out = uniform_filter1d(y, size=n0, axis=axis, mode="wrap")
    if frac >= 1e-3:
        b = uniform_filter1d(y, size=n0 + 1, axis=axis, mode="wrap")
        out = (1.0 - frac) * out + frac * b
    return out.astype(np.float32)


# ---------------------------------------------------------------------------
# Delight (user drop-in; low-pass estimate decimated for speed only)
# ---------------------------------------------------------------------------
def _bilinear_weights(
    n: int, ns: int, f: int, wrap: bool
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    pos = (np.arange(n) + 0.5) / f - 0.5
    if wrap:
        i0 = np.floor(pos).astype(np.intp)
        t = (pos - i0).astype(np.float32)
        return i0 % ns, (i0 + 1) % ns, t
    pos = np.clip(pos, 0.0, ns - 1.0)
    i0 = np.floor(pos).astype(np.intp)
    return i0, np.minimum(i0 + 1, ns - 1), (pos - i0).astype(np.float32)


def _upsample_bilinear(small: np.ndarray, h: int, w: int, f: int, wrap: bool) -> np.ndarray:
    hs, ws = small.shape
    y0, y1, wy = _bilinear_weights(h, hs, f, wrap)
    x0, x1, wx = _bilinear_weights(w, ws, f, wrap)
    tmp = small[y0] * (1.0 - wy)[:, None] + small[y1] * wy[:, None]
    return (tmp[:, x0] * (1.0 - wx)[None, :] + tmp[:, x1] * wx[None, :]).astype(np.float32)


def _gaussian_lowpass(y: np.ndarray, sigmas: tuple[float, float]) -> np.ndarray:
    """gaussian_filter(y, sigmas, mode='reflect') via block-mean decimation."""
    h, w = y.shape
    f = max(1, int(min(sigmas) // 16))
    hs, ws = -(-h // f), -(-w // f)
    padded = np.pad(y, ((0, hs * f - h), (0, ws * f - w)), mode="edge")
    small = padded.reshape(hs, f, ws, f).mean(axis=(1, 3)).astype(np.float32)
    small = gaussian_filter(small, (sigmas[0] / f, sigmas[1] / f), mode="reflect")
    return _upsample_bilinear(small, h, w, f, wrap=False)


def delight_2d_linear(
    rgb_u8: np.ndarray, sigma: float = 288.0, period_x: float | None = None
) -> np.ndarray:
    """
    Remove studio illumination in linear light: luminance low-pass (stripe-
    period box along x first when period_x >= 24), gain clamped to
    [0.55, 1.85] against the central-half luminance, then per-channel mean
    re-lock to the central-half color (clamped +/-10%). Returns uint8 sRGB.
    """
    srgb = np.asarray(rgb_u8).astype(np.float32) / 255.0
    lin = srgb_to_linear(srgb)
    del srgb
    H, W, _ = lin.shape
    cy0, cy1 = H // 4, (3 * H) // 4
    cx0, cx1 = W // 4, (3 * W) // 4
    ref_mean = np.mean(lin[cy0:cy1, cx0:cx1], axis=(0, 1), keepdims=True)
    Y = 0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]
    if period_x is not None and period_x >= 24.0:
        p_int = max(8, int(round(period_x)))
        Y_box = uniform_filter1d(Y, size=p_int, axis=1, mode="nearest")
        Y_low = _gaussian_lowpass(Y_box, (220.0, max(64.0, period_x * 0.35)))
        del Y_box
    else:
        Y_low = _gaussian_lowpass(Y, (sigma, sigma))
    Y_ref = float(np.mean(Y[cy0:cy1, cx0:cx1]))
    gain = np.clip(Y_ref / np.maximum(Y_low, 1e-4), 0.55, 1.85)[..., None]
    del Y, Y_low
    out_lin = lin * gain
    del lin, gain
    cur_mean = np.mean(out_lin, axis=(0, 1), keepdims=True)
    out_lin *= np.clip(ref_mean / np.maximum(cur_mean, 1e-4), 0.90, 1.10)
    return np.clip(np.round(linear_to_srgb(out_lin) * 255.0), 0, 255).astype(np.uint8)


def _delight_f(rgb: np.ndarray, sigma: float = 288.0, period_x: float | None = None) -> np.ndarray:
    return delight_2d_linear(rgb, sigma=sigma, period_x=period_x).astype(np.float32)


# ---------------------------------------------------------------------------
# Tile conditioning: overlap gain match, periodic flatten, mean re-lock
# ---------------------------------------------------------------------------
def _equalize_wrap_gain(
    patch: np.ndarray, tx: int, ty: int, bx: int, by: int, sigma: float = 48.0
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Multiplicative linear-light ramps so each overlap-strip pair that the
    toroidal cut splices (cols [0,bx) vs [tx,tx+bx), rows [0,by) vs
    [ty,ty+by)) has matching low-frequency luminance. Ramps are 1 at the
    leading strip and the measured ratio at the trailing strip.
    """
    lin = _to_linear(patch)
    y = (lin @ LUMA709).astype(np.float32)
    h, w = y.shape
    info: dict[str, Any] = {}
    if bx > 0:
        a = gaussian_filter1d(y[:, :bx].mean(axis=1), sigma, mode="nearest")
        b = gaussian_filter1d(y[:, tx : tx + bx].mean(axis=1), sigma, mode="nearest")
        ratio = np.clip(a / np.maximum(b, 1e-6), *WRAP_GAIN_CLAMP).astype(np.float32)
        g = 1.0 + (ratio[:, None] - 1.0) * (np.arange(w, dtype=np.float32) / tx)[None, :]
        lin *= g[..., None]
        y *= g
        info["wrap_gain_x"] = [round(float(ratio.min()), 4), round(float(ratio.max()), 4)]
    if by > 0:
        a = gaussian_filter1d(y[:by].mean(axis=0), sigma, mode="nearest")
        b = gaussian_filter1d(y[ty : ty + by].mean(axis=0), sigma, mode="nearest")
        ratio = np.clip(a / np.maximum(b, 1e-6), *WRAP_GAIN_CLAMP).astype(np.float32)
        g = 1.0 + (ratio[None, :] - 1.0) * (np.arange(h, dtype=np.float32) / ty)[:, None]
        lin *= g[..., None]
        info["wrap_gain_y"] = [round(float(ratio.min()), 4), round(float(ratio.max()), 4)]
    return np.clip(_from_linear(lin), 0.0, 255.0), info


def _periodic_lowpass(y: np.ndarray, sigma: float | tuple[float, float]) -> np.ndarray:
    h, w = y.shape
    sy, sx = (sigma, sigma) if isinstance(sigma, (int, float)) else sigma
    f = max(1, int(min(sy, sx) // 16))
    while f > 1 and (h % f or w % f):
        f -= 1
    small = _block_mean(y, f).astype(np.float32)
    small = gaussian_filter(small, (sy / f, sx / f), mode="wrap")
    return _upsample_bilinear(small, h, w, f, wrap=True)


def _flatten_tile_periodic(
    tile: np.ndarray, box: tuple[float | None, float | None], sigma: float | tuple[float, float]
) -> np.ndarray:
    """Divide out residual low-frequency light in wrap mode (keeps the tile periodic)."""
    lin = _to_linear(tile)
    y = (lin @ LUMA709).astype(np.float32)
    if box[0]:
        y = _box_wrap(y, float(box[0]), axis=1)
    if box[1]:
        y = _box_wrap(y, float(box[1]), axis=0)
    low = np.maximum(_periodic_lowpass(y, sigma), 1e-5)
    gain = np.clip(float(low.mean()) / low, FLATTEN_CLAMP[0], FLATTEN_CLAMP[1])
    lin *= gain[..., None]
    return np.clip(_from_linear(lin), 0.0, 255.0)


def _relock_mean(tile: np.ndarray, ref_lin: np.ndarray) -> np.ndarray:
    """
    Per-channel linear gain so the tile mean equals the original studio center
    (pre-delight). Solved by bisection on mean(min(lin * g, 1)) so near-white
    fabrics are not left short by highlight clipping.
    """
    lin = _to_linear(tile)
    for c in range(3):
        ch = lin[..., c]
        lo, hi = RELOCK_CLAMP
        target = float(ref_lin[c])
        for _ in range(24):
            mid = 0.5 * (lo + hi)
            if float(np.minimum(ch * mid, 1.0).mean()) < target:
                lo = mid
            else:
                hi = mid
        np.minimum(ch * (0.5 * (lo + hi)), 1.0, out=ch)
    return np.clip(_from_linear(lin), 0.0, 255.0)


def _finalize(
    tile: np.ndarray,
    box: tuple[float | None, float | None],
    ref_lin: np.ndarray,
    sigma: float | tuple[float, float] = FLATTEN_SIGMA,
) -> np.ndarray:
    return _relock_mean(_flatten_tile_periodic(tile, box, sigma), ref_lin)


# ---------------------------------------------------------------------------
# Toroidal Efros-Freeman (min-error boundary cut) + wrap-aware resize
# ---------------------------------------------------------------------------
_DP_BIG = 1e12


def _seam_energy(a: np.ndarray, b: np.ndarray, wrap: bool = False) -> np.ndarray:
    """Per-pixel squared RGB difference (L, B), lightly smoothed along the seam."""
    d = np.asarray(a, dtype=np.float32) - np.asarray(b, dtype=np.float32)
    e = (d * d).sum(axis=-1)
    return gaussian_filter(e, sigma=(2.0, 0.75), mode="wrap" if wrap else "nearest")


def _dp_min_cut_vertical(
    energy: np.ndarray, cyclic: bool = False, margin: int = 4
) -> np.ndarray:
    """
    Minimum-energy 8-connected path through energy (L, B): one column per row.
    cyclic=True forces path[0] == path[-1] so the cut is itself toroidal.
    Columns within `margin` of either edge are forbidden so the overlap borders
    stay pure source pixels.
    """
    e = np.array(energy, dtype=np.float64)
    n_rows, b = e.shape
    margin = max(1, min(margin, (b - 1) // 4))
    e[:, :margin] = _DP_BIG
    e[:, b - margin :] = _DP_BIG

    if cyclic:
        starts = np.arange(margin, b - margin)
        s_count = starts.size
        cost = np.full((s_count, b), np.inf)
        cost[np.arange(s_count), starts] = e[0, starts]
    else:
        starts = None
        s_count = 1
        cost = e[0][None, :].copy()

    back = np.zeros((n_rows, s_count, b), dtype=np.int8)
    inf_col = np.full((s_count, 1), np.inf)
    for i in range(1, n_rows):
        from_left = np.concatenate([inf_col, cost[:, :-1]], axis=1)
        from_right = np.concatenate([cost[:, 1:], inf_col], axis=1)
        stack = np.stack((from_left, cost, from_right))
        arg = stack.argmin(axis=0)
        cost = np.take_along_axis(stack, arg[None], axis=0)[0] + e[i]
        back[i] = (arg - 1).astype(np.int8)

    if cyclic:
        assert starts is not None
        final = cost[np.arange(s_count), starts]
        s = int(np.argmin(final))
        j = int(starts[s])
    else:
        s = 0
        j = int(np.argmin(cost[0]))

    path = np.empty(n_rows, dtype=np.int32)
    path[-1] = j
    for i in range(n_rows - 1, 0, -1):
        j += int(back[i, s, j])
        path[i - 1] = j
    return path


def _blend_along_cut(
    first: np.ndarray, second: np.ndarray, path: np.ndarray, feather: float
) -> np.ndarray:
    """first for columns left of the cut, second right of it; small feather."""
    b = first.shape[1]
    j = np.arange(b)[None, :]
    m = (j < path[:, None]).astype(np.float32)
    if feather > 0:
        m = gaussian_filter1d(m, feather, axis=1, mode="nearest")
    m[:, 0] = 1.0
    m[:, -1] = 0.0
    m3 = m[..., None]
    return m3 * first + (1.0 - m3) * second


def toroidal_efros_freeman(
    patch: np.ndarray, bx: int, by: int, feather: float = 1.5
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Make a (Ty+by, Tx+bx) patch toroidally seamless -> (Ty, Tx).

    Horizontal: columns [Tx, Tx+bx) (the natural continuation past the right
    edge) are min-cut spliced into columns [0, bx), so tile col Tx-1 -> col 0
    is a real neighbor pair and the only discontinuity is the low-error cut.
    Vertical: same on rows with a cyclic cut so the corner also wraps.
    """
    out = np.asarray(patch, dtype=np.float32)
    info: dict[str, Any] = {"bx": int(bx), "by": int(by)}

    if bx > 0:
        h, w = out.shape[:2]
        t = w - bx
        if t <= 2 * bx:
            raise ValueError(f"patch width {w} too small for bx={bx}")
        right = out[:, t : t + bx]
        left = out[:, :bx]
        e = _seam_energy(right, left)
        path = _dp_min_cut_vertical(e, cyclic=False)
        blended = _blend_along_cut(right, left, path, feather)
        info["path_x"] = path
        info["cut_cost_x"] = float(
            e[np.arange(h), path].mean() / max(float(e.mean()), 1e-9)
        )
        out = out[:, :t].copy()
        out[:, :bx] = blended

    if by > 0:
        h, w = out.shape[:2]
        t = h - by
        if t <= 2 * by:
            raise ValueError(f"patch height {h} too small for by={by}")
        bottom = out[t : t + by].transpose(1, 0, 2)
        top = out[:by].transpose(1, 0, 2)
        e = _seam_energy(bottom, top, wrap=True)
        path = _dp_min_cut_vertical(e, cyclic=True)
        blended = _blend_along_cut(bottom, top, path, feather).transpose(1, 0, 2)
        info["path_y"] = path
        info["cut_cost_y"] = float(
            e[np.arange(w), path].mean() / max(float(e.mean()), 1e-9)
        )
        out = out[:t].copy()
        out[:by] = blended

    return out, info


def wrap_lanczos_resize(tile: np.ndarray, size: int = OUT_SIZE) -> np.ndarray:
    """Lanczos resize of a periodic tile; kernel support reads wrapped pixels."""
    h, w = tile.shape[:2]
    px = min(w, int(math.ceil(3.0 * max(1.0, w / size))) + 4)
    py = min(h, int(math.ceil(3.0 * max(1.0, h / size))) + 4)
    padded = np.pad(tile, ((py, py), (px, px), (0, 0)), mode="wrap")
    out = _resize_float(padded, size, size, box=(px, py, px + w, py + h))
    return np.clip(out, 0.0, 255.0)


# ---------------------------------------------------------------------------
# Period / angle analysis
# ---------------------------------------------------------------------------
def _parabolic(arr: np.ndarray, i: int) -> float:
    if 0 < i < len(arr) - 1:
        a, b, c = float(arr[i - 1]), float(arr[i]), float(arr[i + 1])
        den = a - 2.0 * b + c
        if abs(den) > 1e-12:
            return i + 0.5 * (a - c) / den
    return float(i)


def _axis_autocorr(y: np.ndarray, axis: int, max_frac: float) -> np.ndarray:
    """Unbiased normalized autocorr along `axis`, averaged over the other axis."""
    g = np.asarray(y, dtype=np.float32)
    g = g - g.mean(axis=axis, keepdims=True)
    n = g.shape[axis]
    spec = sfft.rfft(g, n=2 * n, axis=axis, workers=-1)
    spec *= np.conj(spec)
    ac = sfft.irfft(spec, n=2 * n, axis=axis, workers=-1)
    del spec
    ac = ac.sum(axis=1 - axis).astype(np.float64)[: max(4, int(max_frac * n))]
    ac /= n - np.arange(ac.size)
    return ac / ac[0] if ac[0] > 0 else ac


def _local_peaks(ac: np.ndarray, lo: int, hi: int, floor: float = 0.05) -> np.ndarray:
    hi = min(hi, len(ac) - 2)
    if hi <= lo:
        return np.zeros(0, dtype=np.intp)
    idx = np.arange(max(lo, 1), hi + 1)
    return idx[(ac[idx] > ac[idx - 1]) & (ac[idx] >= ac[idx + 1]) & (ac[idx] > floor)]


def _guarded_fundamental(ac: np.ndarray, lo: int, hi: int) -> tuple[float | None, float]:
    """
    Smallest strong autocorr peak in [lo, hi]: peaks whose 2x lag has ac higher
    by > 0.08 are harmonics-in-disguise and skipped (fundamental guard); the
    first remaining peak within 85% of the strongest wins.
    """
    peaks = _local_peaks(ac, lo, hi)
    if peaks.size == 0:
        return None, 0.0
    top = float(ac[peaks].max())
    chosen = None
    for k in peaks:
        k2 = int(round(2.0 * _parabolic(ac, int(k))))
        if k2 + 3 < len(ac):
            if float(ac[k2 - 3 : k2 + 4].max()) > float(ac[k]) + 0.08:
                continue
        if float(ac[k]) >= 0.85 * top:
            chosen = int(k)
            break
    if chosen is None:
        chosen = int(peaks[np.argmax(ac[peaks])])
    return _parabolic(ac, chosen), float(ac[chosen])


def _angle_search(
    stages: list[tuple[np.ndarray, float, float | None]],
    lo: float,
    hi: float,
    score_fn,
) -> tuple[float, float]:
    """
    Multi-stage rotation search. Each stage is (image, step_deg, half_width);
    half_width None searches [lo, hi]. Score is computed on a fixed inscribed
    center box (sized for the widest allowed angle) so angles compare fairly.
    """
    best = 0.0
    best_score = -math.inf
    max_deg = max(abs(lo), abs(hi))
    for img, step, half in stages:
        if half is None:
            a0, a1 = lo, hi
        else:
            a0, a1 = max(lo, best - half), min(hi, best + half)
        n = int(round((a1 - a0) / step))
        angles = np.round(a0 + np.arange(n + 1) * step, 4)
        inner = _inscribed_side(min(img.shape[:2]), max_deg)
        stage_best: tuple[float, float] | None = None
        for a in angles:
            a = float(a)
            r = (
                img
                if abs(a) < 1e-9
                else ndimage.rotate(img, a, reshape=False, order=1, mode="reflect")
            )
            s = float(score_fn(_center_crop(r, inner)))
            if stage_best is None or s > stage_best[1]:
                stage_best = (a, s)
        assert stage_best is not None
        best, best_score = stage_best
    return float(np.clip(best, lo, hi)), best_score


def _twill_orientation(y: np.ndarray) -> tuple[np.ndarray, float]:
    """Signed local diagonal orientation (gx*gy): + for '/' twill, - for '\\'."""
    ys = gaussian_filter(np.asarray(y, dtype=np.float32), 2.0)
    o = np.gradient(ys, axis=1) * np.gradient(ys, axis=0)
    return o, float(np.abs(o).mean())


def _stripe_feature(y: np.ndarray) -> dict[str, Any]:
    """
    Printed stripes are read from the column-mean intensity profile. A
    herringbone has a weak intensity profile but its twill direction flips
    sign column to column, so its column-mean orientation is a square wave.
    """
    xi = np.arange(y.shape[1])
    inten = y.mean(axis=0).astype(np.float64)
    inten = inten - np.polyval(np.polyfit(xi, inten, 1), xi)
    inten_rel = float(inten.std() / max(float(y.mean()), 1e-6))
    o, o_abs = _twill_orientation(y)
    orient = o.mean(axis=0).astype(np.float64)
    orient_rel = float(orient.std() / max(o_abs, 1e-9))
    kind = "orientation" if (inten_rel < 0.10 and orient_rel > 0.10) else "intensity"
    return {"kind": kind, "intensity_rel": round(inten_rel, 4), "orientation_rel": round(orient_rel, 4)}


def _stripe_profile(y: np.ndarray, kind: str) -> np.ndarray:
    if kind == "orientation":
        prof = _twill_orientation(y)[0].mean(axis=0).astype(np.float64)
    else:
        prof = y.mean(axis=0).astype(np.float64)
    xi = np.arange(prof.size)
    return prof - np.polyval(np.polyfit(xi, prof, 1), xi)


def _stripe_angle(y: np.ndarray, kind: str) -> float:
    """theta in [-12, 12] maximizing var of the column profile of the rotated center."""
    c = _center_crop(y, int(min(y.shape) * 0.9)).astype(np.float32)
    if kind == "orientation":
        def score(r: np.ndarray) -> float:
            return float(_twill_orientation(r)[0].mean(axis=0).var())
    else:
        def score(r: np.ndarray) -> float:
            return float(r.mean(axis=0).var())
    stages = [
        (_block_mean(c, 2).astype(np.float32), 0.25, None),
        (c, 0.05, 0.3),
        (c, 0.01, 0.06),
    ]
    theta, _ = _angle_search(stages, -MAX_STRIPE_DEG, MAX_STRIPE_DEG, score)
    return round(theta, 4)


def _lattice_score(r: np.ndarray) -> float:
    """
    Axis alignment of edges: variance of the column profile of |d/dx| plus the
    row profile of |d/dy|. Works for line grids and checker/brick motifs (whose
    raw intensity projections can be flat even when aligned).
    """
    gx = np.abs(np.diff(r, axis=1)).mean(axis=0)
    gy = np.abs(np.diff(r, axis=0)).mean(axis=1)
    norm = max(float(gx.mean() * gy.mean()), 1e-12)
    return float((gx.var() + gy.var()) / norm)


def _lattice_angle(y: np.ndarray) -> float:
    """theta in [-7, 7] maximizing the lattice edge-alignment score."""
    c = _center_crop(y, max(256, min(y.shape) // 2)).astype(np.float32)
    # Pre-blur so interpolation softening at theta != 0 does not bias toward 0.
    c = gaussian_filter(c, 1.0)
    stages = [
        (gaussian_filter(_block_mean(c, 2).astype(np.float32), 1.0), 0.5, None),
        (c, 0.05, 0.5),
        (c, 0.01, 0.05),
    ]
    theta, _ = _angle_search(stages, -MAX_GEO_DEG, MAX_GEO_DEG, _lattice_score)
    theta = round(theta, 4)
    if abs(theta) > MAX_GEO_DEG:
        raise AssertionError(f"lattice deskew {theta} exceeds +/-{MAX_GEO_DEG} deg")
    return theta


def _motif_period(y: np.ndarray, axis: int) -> tuple[float | None, float]:
    """Motif-scale (>= 150px) repeat along axis: strongest smoothed autocorr peak."""
    n = y.shape[axis]
    ac = gaussian_filter1d(_axis_autocorr(y, axis, 0.75), 3.0)
    peaks = _local_peaks(ac, MOTIF_MIN_LAG, len(ac) - 2)
    if peaks.size == 0:
        return None, 0.0
    k = int(peaks[np.argmax(ac[peaks])])
    # Prefer the half lag if it is nearly as strong (true fundamental).
    half = _local_peaks(ac, max(MOTIF_MIN_LAG, k // 2 - 6), k // 2 + 6)
    if half.size and float(ac[half].max()) >= float(ac[k]) - 0.08:
        k = int(half[np.argmax(ac[half])])
    p = _parabolic(ac, k)
    return (p if p < 0.75 * n else None), float(ac[k])


# ---------------------------------------------------------------------------
# Thread-phase alignment (normalized cross-correlation of overlap strips)
# ---------------------------------------------------------------------------
def _phase_candidates(
    hp: np.ndarray,
    axis: int,
    origin: int,
    t_lo: int,
    t_hi: int,
    b: int,
    band: tuple[int, int],
    max_keep: int = 4,
    min_sep: int = 6,
) -> list[tuple[int, float]]:
    """
    Rank tile periods T in [t_lo, t_hi] by NCC between the leading overlap strip
    [origin, origin+b) and the wrapped strip [origin+T, origin+T+b) along `axis`
    (1 = x / columns, 0 = y / rows). Returns distinct peaks, best first.
    """
    if t_hi < t_lo:
        raise ValueError(f"no valid tile period range [{t_lo}, {t_hi}]")
    g = hp if axis == 1 else hp.T
    rows = g[band[0] : band[1]]
    lead = rows[:, origin : origin + b].astype(np.float64)
    lead = lead - lead.mean()
    lead_norm = math.sqrt(float((lead * lead).sum()))
    scored: list[tuple[int, float]] = []
    for t in range(t_lo, t_hi + 1):
        trail = rows[:, origin + t : origin + t + b].astype(np.float64)
        trail = trail - trail.mean()
        den = lead_norm * math.sqrt(float((trail * trail).sum()))
        scored.append((t, float((lead * trail).sum() / den) if den > 1e-9 else 0.0))
    scored.sort(key=lambda p: (-p[1], p[0]))
    picks: list[tuple[int, float]] = []
    for t, s in scored:
        if all(abs(t - p) >= min_sep for p, _ in picks):
            picks.append((t, s))
        if len(picks) >= max_keep:
            break
    return picks


# ---------------------------------------------------------------------------
# Seam metrics & QA
# ---------------------------------------------------------------------------
_SEAM_NEIGHBOR_OFFSETS = np.r_[-48:-8, 8:48]


def _cut_ratio(
    y: np.ndarray,
    path: np.ndarray | None,
    tile_shape: tuple[int, int],
    axis: int,
) -> float:
    """
    Gradient across the Efros-Freeman cut (mapped to output px) divided by the
    gradient of the same rows 8-48px either side of the cut (local texture).
    """
    if path is None:
        return 0.0
    n_y, n_x = y.shape
    th, tw = tile_shape
    sy, sx = n_y / th, n_x / tw
    off = _SEAM_NEIGHBOR_OFFSETS
    if axis == 1:
        ro = np.arange(n_y)
        r = np.minimum(((ro + 0.5) / sy).astype(np.intp), min(th, len(path)) - 1)
        c = np.rint((path[r] + 0.5) * sx - 0.5).astype(np.intp)
        d = np.abs(np.diff(y, axis=1, append=y[:, :1]))
        g = (d[ro, (c - 1) % n_x] + d[ro, c % n_x] + d[ro, (c + 1) % n_x]) / 3.0
        local = d[ro[:, None], (c[:, None] + off[None, :]) % n_x].mean()
    else:
        co = np.arange(n_x)
        cc = np.minimum(((co + 0.5) / sx).astype(np.intp), min(tw, len(path)) - 1)
        r = np.rint((path[cc] + 0.5) * sy - 0.5).astype(np.intp)
        d = np.abs(np.diff(y, axis=0, append=y[:1]))
        g = (d[(r - 1) % n_y, co] + d[r % n_y, co] + d[(r + 1) % n_y, co]) / 3.0
        local = d[(r[None, :] + off[:, None]) % n_y, co[None, :]].mean()
    return float(g.mean() / max(float(local), 1e-9))


def _wrap_ratio(d: np.ndarray, n: int) -> float:
    """
    Wrap-edge gradient (3 columns straddling col n-1 | col 0) over interior
    column triples at the same 8px phase, 8-48px inside either edge. The wrap
    edge is always a JPEG block boundary, so it is compared with block
    boundaries, not with block interiors.
    """
    seam = d[:, np.array([n - 2, n - 1, 0]) % n].mean()
    ks = np.arange(1, 7) * 8
    trip = np.concatenate([ks - 2, ks - 1, ks, n - 2 - ks, n - 1 - ks, n - ks]) % n
    return float(seam / max(float(d[:, trip].mean()), 1e-9))


def _seam_metrics(
    out: np.ndarray, ef: dict[str, Any], tile_shape: tuple[int, int]
) -> dict[str, float]:
    y = _luma(out)
    lp = gaussian_filter(y, 16.0, mode="reflect")
    jump_lr = lp[:, 0] - lp[:, -1]
    jump_tb = lp[0, :] - lp[-1, :]
    dx = np.abs(np.diff(y, axis=1, append=y[:, :1]))
    dy = np.abs(np.diff(y, axis=0, append=y[:1]))
    wrap_lr = _wrap_ratio(dx, y.shape[1])
    wrap_tb = _wrap_ratio(dy.T, y.shape[0])
    cut_lr = _cut_ratio(y, ef.get("path_x"), tile_shape, 1)
    cut_tb = _cut_ratio(y, ef.get("path_y"), tile_shape, 0)
    return {
        "LP16_LR_mean": float(abs(jump_lr.mean())),
        "LP16_TB_mean": float(abs(jump_tb.mean())),
        "LP16_LR_absmean": float(np.abs(jump_lr).mean()),
        "LP16_TB_absmean": float(np.abs(jump_tb).mean()),
        "SeamRatio_LR": max(wrap_lr, cut_lr),
        "SeamRatio_TB": max(wrap_tb, cut_tb),
        "SeamRatio_LR_wrap": wrap_lr,
        "SeamRatio_TB_wrap": wrap_tb,
        "SeamRatio_LR_cut": cut_lr,
        "SeamRatio_TB_cut": cut_tb,
    }


def _seam_pass(sm: dict[str, float]) -> bool:
    return (
        sm["LP16_LR_mean"] < LP16_MAX
        and sm["LP16_TB_mean"] < LP16_MAX
        and sm["SeamRatio_LR"] <= SEAM_RATIO_MAX
        and sm["SeamRatio_TB"] <= SEAM_RATIO_MAX
    )


def _seam_score(sm: dict[str, float]) -> float:
    return max(
        sm["LP16_LR_mean"] / LP16_MAX,
        sm["LP16_TB_mean"] / LP16_MAX,
        sm["SeamRatio_LR"] / SEAM_RATIO_MAX,
        sm["SeamRatio_TB"] / SEAM_RATIO_MAX,
    )


def _residual_tilt_deg(y: np.ndarray, feature: str = "intensity", max_deg: float = 3.0) -> float:
    """
    Stripe tilt in the output: circular xcorr of the top vs middle row-band
    column profiles (twill orientation profile for herringbone), searched only
    within +/-max_deg so a neighbouring stripe can never alias in.
    """
    h, w = y.shape
    q = h // 4
    src = _twill_orientation(y)[0] if feature == "orientation" else y
    a = src[:q].mean(axis=0).astype(np.float64)
    b = src[h // 2 : h // 2 + q].mean(axis=0).astype(np.float64)
    a -= a.mean()
    b -= b.mean()
    if a.std() < 1e-12 or b.std() < 1e-12:
        return 0.0
    xc = np.fft.irfft(np.fft.rfft(b) * np.conj(np.fft.rfft(a)), n=w)
    lim = int(math.ceil(math.tan(math.radians(max_deg)) * h / 2.0))
    shifts = np.arange(-lim, lim + 1)
    k = int(shifts[np.argmax(xc[shifts % w])])
    am, a0, ap = xc[(k - 1) % w], xc[k % w], xc[(k + 1) % w]
    den = am - 2.0 * a0 + ap
    shift = k + (0.5 * (am - ap) / den if abs(den) > 1e-12 else 0.0)
    return float(math.degrees(math.atan2(shift, h / 2.0)))


def evaluate_qa(
    sku: str,
    mode: str,
    out: np.ndarray,
    ef: dict[str, Any],
    tile_shape: tuple[int, int],
    ref_lin: np.ndarray,
    stripe: dict[str, Any] | None,
    box: tuple[float | None, float | None] = (None, None),
) -> tuple[dict[str, Any], list[str]]:
    m: dict[str, Any] = dict(_seam_metrics(out, ef, tile_shape))
    failures: list[str] = []

    if not m["LP16_LR_mean"] < LP16_MAX:
        failures.append(f"LP16_LR_mean {m['LP16_LR_mean']:.3f} >= {LP16_MAX}")
    if not m["LP16_TB_mean"] < LP16_MAX:
        failures.append(f"LP16_TB_mean {m['LP16_TB_mean']:.3f} >= {LP16_MAX}")
    if not m["SeamRatio_LR"] <= SEAM_RATIO_MAX:
        failures.append(f"SeamRatio_LR {m['SeamRatio_LR']:.3f} > {SEAM_RATIO_MAX}")
    if not m["SeamRatio_TB"] <= SEAM_RATIO_MAX:
        failures.append(f"SeamRatio_TB {m['SeamRatio_TB']:.3f} > {SEAM_RATIO_MAX}")

    ylin = _linear_luma(out)
    n = out.shape[0]
    if mode == MODE_STRIPE:
        assert stripe is not None
        bands = np.array_split(ylin, 8, axis=0)
        m["VerticalRowBandDrift_pct"] = _drift_pct([b.mean() for b in bands])
        n_cycles = int(stripe["n_cycles"])
        if n_cycles >= 2:
            edges = np.rint(np.arange(n_cycles + 1) * (n / n_cycles)).astype(int)
            segs = [ylin[:, edges[i] : edges[i + 1]].mean() for i in range(n_cycles)]
            m["CycleToCycleDrift_pct"] = _drift_pct(segs)
        else:
            m["CycleToCycleDrift_pct"] = 0.0
            m["CycleToCycleDrift_note"] = "single_cycle"
        m["TiltDeg"] = _residual_tilt_deg(_luma(out), stripe.get("feature", "intensity"))
        if not m["VerticalRowBandDrift_pct"] < STRIPE_ROW_BAND_MAX:
            failures.append(
                f"VerticalRowBandDrift% {m['VerticalRowBandDrift_pct']:.3f} >= {STRIPE_ROW_BAND_MAX}"
            )
        if not m["CycleToCycleDrift_pct"] < STRIPE_CYCLE_MAX:
            failures.append(
                f"CycleToCycleDrift% {m['CycleToCycleDrift_pct']:.3f} >= {STRIPE_CYCLE_MAX}"
            )
        if not abs(m["TiltDeg"]) < STRIPE_TILT_MAX:
            failures.append(f"|TiltDeg| {abs(m['TiltDeg']):.4f} >= {STRIPE_TILT_MAX}")
    else:
        # Motif-period box (when the pattern repeat is known) so large print
        # motifs are not mistaken for illumination drift.
        ydrift = ylin
        if box[0]:
            ydrift = _box_wrap(ydrift, float(box[0]), axis=1)
        if box[1]:
            ydrift = _box_wrap(ydrift, float(box[1]), axis=0)
        cells = [
            c.mean()
            for band in np.array_split(ydrift, 3, axis=0)
            for c in np.array_split(band, 3, axis=1)
        ]
        limit = LUM_DRIFT_LIMITS.get(sku, LUM_DRIFT_DEFAULT)
        m["LumDrift_pct"] = _drift_pct(cells)
        m["LumDrift_limit"] = limit
        m["LumDrift_pattern_box"] = [None if v is None else round(float(v), 2) for v in box]
        if not m["LumDrift_pct"] < limit:
            failures.append(f"LumDrift% {m['LumDrift_pct']:.3f} >= {limit}")

    lab_out = _linear_rgb_to_lab(_mean_linear_rgb(out))
    lab_ref = _linear_rgb_to_lab(ref_lin)
    m["dE76_center"] = float(np.linalg.norm(lab_out - lab_ref))
    m["lab_out"] = [round(float(v), 3) for v in lab_out]
    m["lab_ref"] = [round(float(v), 3) for v in lab_ref]
    if not m["dE76_center"] <= DE76_MAX:
        failures.append(f"dE76_center {m['dE76_center']:.3f} > {DE76_MAX}")
    return m, failures


def _qa_rank(failures: list[str], m: dict[str, Any]) -> tuple[int, float]:
    return (len(failures), _seam_score(m))


def _jpeg_roundtrip(out: np.ndarray, quality: int = 92) -> np.ndarray:
    """Decode of the exact export bytes, so in-loop QA matches the final gate."""
    with Image.open(io.BytesIO(_encode_jpeg(_to_u8(out), quality))) as im:
        return np.asarray(im.convert("RGB"), dtype=np.float32)


# ---------------------------------------------------------------------------
# Source resolution, sample detection & loading
# ---------------------------------------------------------------------------
def _is_own_output(path: Path) -> bool:
    with Image.open(path) as im:
        comment = im.info.get("comment")
    return isinstance(comment, bytes) and comment.startswith(JPEG_MARKER.split(b" ")[0])


def _processed_fallback(sku: str) -> tuple[Path, str]:
    snap = SOURCE_SNAPSHOT_DIR / f"{sku}.jpg"
    if snap.is_file():
        return snap, "processed_snapshot"
    current = TEXTURE_DIR / f"{sku}.jpg"
    if not current.is_file():
        raise FileNotFoundError(f"no source for {sku}: {current} missing")
    if _is_own_output(current):
        raise RuntimeError(
            f"{current} was already written by this pipeline and no pristine "
            f"snapshot exists at {snap}; restore the original texture first"
        )
    SOURCE_SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)
    shutil.copy2(current, snap)
    return snap, "processed_snapshot_created"


def resolve_source(sku: str) -> tuple[Path, str]:
    if sku == "FAB-PRE-FAW" and PRECISE_FAWN.is_file():
        return PRECISE_FAWN, "docs_precise_fawn"
    pv = SKU_TO_PV.get(sku)
    if pv and HIGHREZ_DIR.is_dir():
        for p in sorted(HIGHREZ_DIR.iterdir()):
            if p.stem.upper() == pv and p.suffix.lower() in {".jpg", ".jpeg", ".png", ".tif", ".tiff"}:
                return p, "highrez"
    return _processed_fallback(sku)


def _scan_extent(p: np.ndarray, seed: int, thr: float, k: int) -> tuple[int, int]:
    if p[seed] <= thr:
        raise RuntimeError("frame center is not fabric; sample detection failed")
    lo, run = seed, 0
    while lo > 0:
        run = run + 1 if p[lo - 1] <= thr else 0
        lo -= 1
        if run >= k:
            lo += k
            break
    hi, run = seed, 0
    while hi < len(p) - 1:
        run = run + 1 if p[hi + 1] <= thr else 0
        hi += 1
        if run >= k:
            hi -= k
            break
    return lo, hi


def detect_sample_rect(path: Path) -> dict[str, Any]:
    """
    Fabric sample rectangle in a studio frame (dark backdrop, tape measure at
    the right, grommets along the top). A pixel is fabric when it differs from
    the backdrop color (left frame strip) or is more textured than it; the
    tape is masked by hue. Extents scan outward from the frame center on
    median row/column profiles, then are inset (grommet band at the top).
    """
    with Image.open(path) as im:
        orient = im.getexif().get(0x0112, 1)
        full_w, full_h = (im.height, im.width) if orient in (5, 6, 7, 8) else im.size
        im.draft("RGB", (im.width // 4, im.height // 4))
        prev = ImageOps.exif_transpose(im).convert("RGB")
        a = np.asarray(prev, dtype=np.float32)
    h, w = a.shape[:2]
    b = gaussian_filter(a, (1.5, 1.5, 0))
    y = a @ LUMA709
    tex = np.sqrt(np.maximum(ndimage.uniform_filter(y * y, 7) - ndimage.uniform_filter(y, 7) ** 2, 0.0))
    strip = slice(0, max(8, int(0.05 * w)))
    bg = np.median(b[:, strip].reshape(-1, 3), axis=0)
    d = np.abs(b - bg).max(axis=2)
    r, g, bb = b[..., 0], b[..., 1], b[..., 2]
    yellow = ndimage.binary_dilation(
        (r > 150) & (g > 0.72 * r) & (bb < 0.75 * g) & (r - bb > 60), iterations=8
    )
    mid = slice(int(0.3 * h), int(0.7 * h))
    d_noise = float(np.percentile(np.median(d[mid, strip], axis=0), 90))
    t_noise = float(np.median(tex[:, strip]))
    score = np.maximum(d / (d_noise + 8.0), tex / (t_noise + 2.5))
    score[yellow] = 0.0
    colp = ndimage.median_filter(np.median(score[mid], axis=0), 9)
    colp[yellow[mid].mean(axis=0) > 0.3] = 0.0  # the tape is a hard stop
    x0, x1 = _scan_extent(colp, w // 2, 1.0, 8)
    cols = slice(x0 + (x1 - x0) // 5, x1 - (x1 - x0) // 5)
    rowp = ndimage.median_filter(np.median(score[:, cols], axis=1), 9)
    y0, y1 = _scan_extent(rowp, h // 2, 1.0, 8)
    # Sloped / hemmed edges: keep rows whose brightness stays within 20% of
    # the sample center (vertical stripes keep a flat row profile).
    lum = ndimage.median_filter(y[:, cols].mean(axis=1), 9)
    ref = float(np.median(lum[y0 + (y1 - y0) // 4 : y1 - (y1 - y0) // 4]))
    ok = np.abs(lum / max(ref, 1e-6) - 1.0) <= 0.2
    cy = (y0 + y1) // 2
    while y0 < cy and not ok[y0:cy].all():
        y0 += 1
    while y1 > cy and not ok[cy : y1 + 1].all():
        y1 -= 1
    sw, sh = x1 - x0, y1 - y0
    ix0 = x0 + SAMPLE_INSET_SIDE * sw
    ix1 = x1 - SAMPLE_INSET_SIDE * sw
    iy0 = y0 + SAMPLE_INSET_TOP * sh
    iy1 = y1 - SAMPLE_INSET_BOTTOM * sh
    sx, sy = full_w / w, full_h / h
    inner = [int(round(ix0 * sx)), int(round(iy0 * sy)), int(round(ix1 * sx)), int(round(iy1 * sy))]
    if inner[2] - inner[0] < 2000 or inner[3] - inner[1] < 2000:
        raise RuntimeError(f"detected fabric region too small: {inner}")
    return {
        "sample_rect": [int(round(x0 * sx)), int(round(y0 * sy)), int(round(x1 * sx)), int(round(y1 * sy))],
        "inner_rect": inner,
        "backdrop_rgb": [round(float(v), 1) for v in bg],
    }


def _trim_frame(img: np.ndarray, outer_frac: float = 0.15, pad: int = 40) -> tuple[np.ndarray, list[int]]:
    """
    Cut the bright border frame baked into legacy textures: within the outer
    15% of each side, everything up to the last sample brighter than halfway
    to the band's peak (relative to the central median) is removed. The smooth
    dark ring inside the frame is left for delight + periodic flatten.
    """
    h, w = img.shape[:2]
    y = _linear_luma(img)
    colp = gaussian_filter1d(y[h // 4 : h - h // 4].mean(axis=0), 3.0)
    rowp = gaussian_filter1d(y[:, w // 4 : w - w // 4].mean(axis=1), 3.0)

    def side(q: np.ndarray) -> int:
        peak = float(q.max())
        if peak < 1.02:
            return 0
        idx = np.where(q > 1.0 + 0.5 * (peak - 1.0))[0]
        return int(idx.max()) + pad

    def bounds(p: np.ndarray) -> tuple[int, int]:
        n = len(p)
        q = p / max(float(np.median(p[n // 4 : n - n // 4])), 1e-6)
        o = int(outer_frac * n)
        return side(q[:o]), n - side(q[::-1][:o])

    x0, x1 = bounds(colp)
    y0, y1 = bounds(rowp)
    if x1 - x0 < 1024 or y1 - y0 < 1024:
        return img, [0, 0, w, h]
    return np.ascontiguousarray(img[y0:y1, x0:x1]), [x0, y0, x1, y1]


def _repair_legacy_vignette(
    img: np.ndarray,
    center: tuple[float, float],
    sigma: float = 48.0,
    ring_sigma: float = 12.0,
    contour_p: tuple[float, ...] | None = None,
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Legacy textures carry an older 8-bit flatten's damage: a dark ring with
    boosted saturation and thin circular contour lines around the original
    2048 center. Its scale is too small for the sigma ~200 delight (which
    overshoots into a halo), so before delight:
      1. per-channel linear flat-field at sigma 48 (luminance and chroma);
      2. radial thin-ring removal: each channel's mean at every radius from
         the original center is divided by its smoothed radial trend (texture
         averages out around a circle; only ring artifacts survive the mean).
    Fabric detail on these SKUs is far finer than either scale.
    contour_p (run4): additionally remove rounded-square contour lines along
    the best superellipse coordinate among the given exponents.
    """
    lin = _to_linear(img)
    h, w = lin.shape[:2]
    yy, xx = np.indices((h, w), dtype=np.float32)
    rad = np.rint(np.hypot(xx - center[0], yy - center[1])).astype(np.intp)
    del yy, xx
    counts = np.bincount(rad.ravel())
    gains = []
    for c in range(3):
        ch = lin[..., c]
        low = np.maximum(_gaussian_lowpass(ch, (sigma, sigma)), 1e-6)
        ref = float(np.median(low[h // 4 : h - h // 4, w // 4 : w - w // 4]))
        g = np.clip(ref / low, 0.5, 3.0)
        ch *= g
        gains.append((float(g.min()), float(g.max())))
        prof = np.bincount(rad.ravel(), weights=ch.ravel().astype(np.float64)) / np.maximum(counts, 1)
        trend = gaussian_filter1d(prof, ring_sigma, mode="nearest")
        corr = np.clip(trend / np.maximum(prof, 1e-6), 0.9, 1.1).astype(np.float32)
        corr[:150] = 1.0  # too few pixels per circle near the center to be reliable
        ch *= corr[rad]
    info = {
        "flatfield_sigma": sigma,
        "ring_sigma": ring_sigma,
        "center": [round(center[0], 1), round(center[1], 1)],
        "gain_range": [round(min(g[0] for g in gains), 3), round(max(g[1] for g in gains), 3)],
    }
    if contour_p:
        info["contour"] = _remove_superellipse_contours(lin, center, contour_p, ring_sigma)
    return np.clip(_from_linear(lin), 0.0, 255.0), info


def _superellipse_radius(h: int, w: int, center: tuple[float, float], p: float) -> np.ndarray:
    yy, xx = np.indices((h, w), dtype=np.float32)
    dx = np.abs(xx - center[0])
    dy = np.abs(yy - center[1])
    del yy, xx
    return np.rint(np.power(np.power(dx, p) + np.power(dy, p), 1.0 / p)).astype(np.intp)


def _remove_superellipse_contours(
    lin: np.ndarray, center: tuple[float, float], candidates: tuple[float, ...], ring_sigma: float
) -> dict[str, Any]:
    """
    In-place: the old flatten's contour lines are rounded squares, not circles.
    The superellipse exponent p whose iso-lines carry the most thin-ring
    energy in the luma radial profile is chosen, then each channel's profile
    along that coordinate is divided by its smoothed trend (as for circles).
    """
    h, w = lin.shape[:2]
    y = (lin @ LUMA709).astype(np.float64).ravel()
    scores: dict[float, float] = {}
    for p in candidates:
        rad = _superellipse_radius(h, w, center, p).ravel()
        counts = np.bincount(rad)
        prof = np.bincount(rad, weights=y) / np.maximum(counts, 1)
        hp = prof - gaussian_filter1d(prof, ring_sigma, mode="nearest")
        ok = (np.arange(prof.size) >= 150) & (counts >= 400)
        scores[p] = float((hp[ok] ** 2).mean() / max(float(prof[ok].mean()) ** 2, 1e-12)) if ok.any() else 0.0
    best = max(scores, key=lambda p: scores[p])
    report = {"scores": {str(k): round(v * 1e6, 4) for k, v in scores.items()}}
    if best == max(candidates):
        # energy still rising at the squarest shape = an axis-aligned weave
        # aliasing into the profile, not a contour line; leave it untouched
        return {"p": None, "skipped": "best p is the largest candidate (weave alias)", **report}
    rad2 = _superellipse_radius(h, w, center, best)
    counts = np.bincount(rad2.ravel())
    for c in range(3):
        ch = lin[..., c]
        prof = np.bincount(rad2.ravel(), weights=ch.ravel().astype(np.float64)) / np.maximum(counts, 1)
        trend = gaussian_filter1d(prof, ring_sigma, mode="nearest")
        corr = np.clip(trend / np.maximum(prof, 1e-6), 0.9, 1.1).astype(np.float32)
        corr[:150] = 1.0
        corr[counts < 400] = 1.0
        ch *= corr[rad2]
    return {"p": best, **report}


def _corner_de(img: np.ndarray, frac: float = 0.08) -> float:
    h, w = img.shape[:2]
    s = max(8, int(frac * min(h, w)))
    ref = _linear_rgb_to_lab(_mean_linear_rgb(_anchor_region(img)))
    return max(
        float(np.linalg.norm(_linear_rgb_to_lab(_mean_linear_rgb(img[y : y + s, x : x + s])) - ref))
        for y in (0, h - s)
        for x in (0, w - s)
    )


def _inset_off_color_corners(img: np.ndarray) -> tuple[np.ndarray, dict[str, Any]]:
    """The legacy frame glow reaches furthest into the corners: center-crop in
    3% steps (max 15%) while any corner is > dE 3 from the center."""
    frac = 0.0
    out = img
    de = _corner_de(out)
    while de > LEGACY_CORNER_DE_MAX and frac < LEGACY_CORNER_INSET_MAX - 1e-9:
        frac += LEGACY_CORNER_INSET_STEP
        h, w = img.shape[:2]
        iy, ix = int(frac * h), int(frac * w)
        out = img[iy : h - iy, ix : w - ix]
        de = _corner_de(out)
    return np.ascontiguousarray(out), {"inset_frac": round(frac, 3), "corner_dE": round(de, 3)}


def load_working(
    path: Path,
    kind: str,
    mode: str,
    force_native_scale: bool = False,
    vignette_trim: bool = False,
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    HighRez: detected inner fabric rectangle; solids/geo scaled by 4096/5760
    (run-1 physical scale), stripes keep the full rectangle and only downscale
    when wider than 5200px. Legacy snapshots: border frame trimmed.

    force_native_scale (run4): highrez solids skip HIGHREZ_SCALE when the inner
    rectangle's short side is >= SHE_LIN_NATIVE_MIN.
    vignette_trim (run4): legacy snapshots are hard-cropped past the baked
    frame + vignette trough (_trim_vignette_interior) instead of _trim_frame.
    """
    info: dict[str, Any] = {}
    if kind == "highrez":
        det = detect_sample_rect(path)
        info.update(det)
        x0, y0, x1, y1 = det["inner_rect"]
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            info["source_size"] = list(im.size)
            arr = np.asarray(im.crop((x0, y0, x1, y1)), dtype=np.float32)
        cw, ch = x1 - x0, y1 - y0
        if mode == MODE_STRIPE:
            scale = STRIPE_TARGET_WIDTH / cw if cw > STRIPE_MAX_WIDTH else 1.0
        elif force_native_scale and min(cw, ch) >= SHE_LIN_NATIVE_MIN:
            scale = 1.0
            info["native_scale"] = True
        else:
            scale = HIGHREZ_SCALE
            if force_native_scale:
                info["native_scale"] = False
                log(f"[hub32-run4] native scale refused: inner short side {min(cw, ch)} < {SHE_LIN_NATIVE_MIN}")
        if abs(scale - 1.0) > 1e-6:
            nw, nh = int(round(cw * scale)), int(round(ch * scale))
            arr = np.clip(_resize_float(arr, nw, nh), 0.0, 255.0)
            info["downscale_note"] = f"float32 LANCZOS {cw}x{ch} -> {nw}x{nh}"
        info.update(downscaled=scale < 1.0, working_scale=round(scale, 6))
    else:
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            info["source_size"] = list(im.size)
            arr = np.asarray(im, dtype=np.float32)
        if kind.startswith("processed") and vignette_trim:
            sw, sh = info["source_size"]

            def repaired_delit(crop: np.ndarray, iy: int, ix: int) -> np.ndarray:
                rep, _ = _repair_legacy_vignette(crop, (sw / 2.0 - ix - 0.5, sh / 2.0 - iy - 0.5))
                return _delight_f(rep, float(min(288.0, min(crop.shape[:2]) / 8.0)))

            arr, vt = _trim_vignette_interior(arr, precondition=repaired_delit)
            vt["measured_on"] = "legacy_repair+delight"
            info["vignette_trim"] = vt
            info["trimmed"] = True
            iy, ix = vt["inset_px"]
            center = (sw / 2.0 - ix - 0.5, sh / 2.0 - iy - 0.5)
            arr, info["legacy_repair"] = _repair_legacy_vignette(arr, center, contour_p=RUN4_LEGACY_CONTOUR_P)
        elif kind.startswith("processed"):
            arr, trim = _trim_frame(arr)
            info["frame_trim"] = trim
            info["trimmed"] = trim != [0, 0, info["source_size"][0], info["source_size"][1]]
            center = (info["source_size"][0] / 2.0 - trim[0] - 0.5, info["source_size"][1] / 2.0 - trim[1] - 0.5)
            arr, info["legacy_repair"] = _repair_legacy_vignette(arr, center)
            arr, info["legacy_corner_inset"] = _inset_off_color_corners(arr)
        info.update(downscaled=False, working_scale=1.0)
    info["working_size"] = [int(arr.shape[1]), int(arr.shape[0])]
    return arr, info


def _stripe_signal(work: np.ndarray) -> dict[str, Any]:
    """Strong 1D column periodicity -> the 'solid' is actually a stripe."""
    y = _luma(work)
    xi = np.arange(y.shape[1])
    col = y.mean(axis=0).astype(np.float64)
    col = col - np.polyval(np.polyfit(xi, col, 1), xi)
    yi = np.arange(y.shape[0])
    row = y.mean(axis=1).astype(np.float64)
    row = row - np.polyval(np.polyfit(yi, row, 1), yi)
    rel = float(col.std() / max(float(y.mean()), 1e-6))
    ratio = float(col.var() / max(float(row.var()), 1e-9))
    return {"col_rel_std": round(rel, 4), "col_row_var_ratio": round(ratio, 2), "is_stripe": rel > 0.08 and ratio > 8.0}


# ---------------------------------------------------------------------------
# Toroidal build (SOLID / GEO_* / fallback)
# ---------------------------------------------------------------------------
def _build_toroidal(
    master: np.ndarray,
    hp: np.ndarray,
    tx_target: int,
    ty_target: int,
    radius_x: int,
    radius_y: int,
    attempts: tuple[tuple[int, int], ...] | None = None,
    lp16_target: float | None = None,
    lp16_rank: bool = False,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Phase-aligned patch -> gain match -> toroidal cut -> 2048; retries B / next-best T.

    attempts / lp16_target are run3-only: custom (B, rank) order and an extra
    early-stop condition (max LP16 <= target) on top of SEAM_EARLY_STOP.
    lp16_rank (run4): candidates meeting lp16_target outrank lower seam scores.
    """

    def rank_key(score: float, lp_max: float) -> tuple[int, float]:
        miss = int(lp16_rank and lp16_target is not None and lp_max > lp16_target)
        return (miss, score)

    h, w = master.shape[:2]
    geometry: dict[int, dict[str, Any]] = {}
    best: dict[str, Any] | None = None
    tried: list[dict[str, Any]] = []
    seen: set[tuple[int, int, int]] = set()

    for b, rank in (attempts or TOROIDAL_ATTEMPTS):
        if b not in geometry:
            x0 = max(0, (w - (tx_target + radius_x + b)) // 2)
            y0 = max(0, (h - (ty_target + radius_y + b)) // 2)
            tx_lo = max(4 * b, tx_target - radius_x)
            tx_hi = min(tx_target + radius_x, w - x0 - b)
            ty_lo = max(4 * b, ty_target - radius_y)
            ty_hi = min(ty_target + radius_y, h - y0 - b)
            if tx_hi < tx_lo or ty_hi < ty_lo:
                continue
            cx = _phase_candidates(hp, 1, x0, tx_lo, tx_hi, b, (y0, min(h, y0 + ty_target + b)))
            cy = _phase_candidates(hp, 0, y0, ty_lo, ty_hi, b, (x0, min(w, x0 + tx_target + b)))
            geometry[b] = {"x0": x0, "y0": y0, "cx": cx, "cy": cy}
        g = geometry[b]
        tx, ncc_x = g["cx"][min(rank, len(g["cx"]) - 1)]
        ty, ncc_y = g["cy"][min(rank, len(g["cy"]) - 1)]
        key = (b, tx, ty)
        if key in seen:
            continue
        seen.add(key)

        x0, y0 = g["x0"], g["y0"]
        patch, gain_info = _equalize_wrap_gain(master[y0 : y0 + ty + b, x0 : x0 + tx + b], tx, ty, b, b)
        tile, ef = toroidal_efros_freeman(patch, b, b)
        ef.update(gain_info)
        out = wrap_lanczos_resize(tile, OUT_SIZE)
        sm = _seam_metrics(_jpeg_roundtrip(out), ef, (ty, tx))
        score = _seam_score(sm)
        ok = _seam_pass(sm)
        lp_max = max(sm["LP16_LR_mean"], sm["LP16_TB_mean"])
        entry = {"B": b, "rank": rank, "Tx": tx, "Ty": ty, "ncc_x": round(ncc_x, 4), "ncc_y": round(ncc_y, 4), "seam_score": round(score, 4), "seam_pass": ok}
        if lp16_target is not None:
            entry["LP16_max"] = round(lp_max, 4)
        tried.append(entry)
        if best is None or rank_key(score, lp_max) < rank_key(best["score"], best["lp_max"]):
            best = {"out": out, "ef": ef, "tile_shape": (ty, tx), "x0": x0, "y0": y0, "tx": tx, "ty": ty, "b": b, "rank": rank, "ncc_x": ncc_x, "ncc_y": ncc_y, "score": score, "seam_pass": ok, "lp_max": lp_max}
        del tile, patch
        if ok and score <= SEAM_EARLY_STOP and (lp16_target is None or lp_max <= lp16_target):
            break

    if best is None:
        raise RuntimeError(f"source {w}x{h} too small for toroidal tile target {tx_target}x{ty_target}")
    return best, tried


def _toroidal_candidate(
    master: np.ndarray,
    tx_target: int,
    ty_target: int,
    radius_x: int,
    radius_y: int,
    attempts: tuple[tuple[int, int], ...] | None = None,
    lp16_target: float | None = None,
    lp16_rank: bool = False,
) -> dict[str, Any]:
    hp = _highpass(master)
    best, tried = _build_toroidal(
        master, hp, tx_target, ty_target, radius_x, radius_y, attempts=attempts, lp16_target=lp16_target, lp16_rank=lp16_rank
    )
    del hp
    tx, ty = best["tx"], best["ty"]
    return {
        "out": best["out"],
        "ef": best["ef"],
        "tile_shape": best["tile_shape"],
        "footprint": int(min(tx, ty)),
        "attempts": tried,
        "params": {
            "path": "toroidal_cut",
            "Tx": tx,
            "Ty": ty,
            "B": best["b"],
            "phase_rank": best["rank"],
            "x0": best["x0"],
            "y0": best["y0"],
            "ncc_x": round(best["ncc_x"], 4),
            "ncc_y": round(best["ncc_y"], 4),
            "aspect_stretch": round(abs(tx / ty - 1.0), 5),
            "tx_target": tx_target,
            "ty_target": ty_target,
            "search_radius": [radius_x, radius_y],
            "cut_cost_x": round(best["ef"].get("cut_cost_x", 0.0), 4),
            "cut_cost_y": round(best["ef"].get("cut_cost_y", 0.0), 4),
            "wrap_gain_x": best["ef"].get("wrap_gain_x"),
            "wrap_gain_y": best["ef"].get("wrap_gain_y"),
        },
    }


def _organic_targets(master: np.ndarray) -> tuple[int, int]:
    h, w = master.shape[:2]
    b_max = max(b for b, _ in TOROIDAL_ATTEMPTS)
    tx = min(OUT_SIZE, w - b_max - SEARCH_RADIUS)
    ty = min(OUT_SIZE, h - b_max - SEARCH_RADIUS)
    side = min(tx, ty)
    if side < 512:
        raise RuntimeError(f"source {w}x{h} too small (tile target < 512)")
    return side, side


def _geo_geometry(dl: np.ndarray) -> dict[str, Any]:
    """Lattice decision: deskew + motif periods; per-axis lattice if ac >= 0.45."""
    h, w = dl.shape[:2]
    theta = _lattice_angle(_luma(dl))
    if abs(theta) >= 0.005:
        m = _safe_margin(h, w, theta)
        rot = _rotate_rgb(dl, theta)
        master = np.ascontiguousarray(rot[m : h - m, m : w - m])
        del rot
    else:
        theta, m, master = 0.0, 0, dl
    y = _luma(master)
    px, ax = _motif_period(y, 1)
    py, ay = _motif_period(y, 0)
    del y
    hs, ws = master.shape[:2]
    b_max = max(b for b, _ in TOROIDAL_ATTEMPTS)
    meta: dict[str, Any] = {
        "theta_deg": theta,
        "safe_margin": m,
        "Px": None if px is None else round(px, 3),
        "Py": None if py is None else round(py, 3),
        "ac_x": round(ax, 4),
        "ac_y": round(ay, 4),
    }
    lat_x = px is not None and ax >= LATTICE_AC_MIN
    lat_y = py is not None and ay >= LATTICE_AC_MIN

    def n_fit(p: float, budget: int) -> int:
        n = max(1, int(round(OUT_SIZE / p)))
        while n > 1 and n * p > budget:
            n -= 1
        return n

    tx_t, ty_t = _organic_targets(master)
    tx_f = ty_f = None
    if lat_x and px is not None:
        nx = n_fit(px, ws - b_max - 16)
        tx_f = nx * px
        meta["nx"] = nx
    if lat_y and py is not None:
        ny = n_fit(py, hs - b_max - 16)
        ty_f = ny * py
        meta["ny"] = ny
    if tx_f is not None and ty_f is not None:
        stretch = abs(tx_f / ty_f - 1.0)
        meta["aspect_stretch"] = round(stretch, 5)
        if stretch >= LATTICE_STRETCH_MAX:
            # keep the stronger axis as lattice, phase-snap the other
            if ax >= ay:
                ty_f, lat_y = None, False
            else:
                tx_f, lat_x = None, False
            meta["reason"] = f"2-axis stretch {stretch:.4f} >= {LATTICE_STRETCH_MAX}; single-axis lattice"
    kind = "lattice" if (lat_x and lat_y) else ("semi_lattice" if (lat_x or lat_y) else "organic")
    meta["kind"] = kind
    if kind == "organic":
        meta.setdefault("reason", f"motif ac {max(ax, ay):.3f} < {LATTICE_AC_MIN}")
        return {"kind": kind, "meta": meta, "theta": 0.0}
    snap_x = int(max(2, min(8, round(0.02 * px)))) if tx_f is not None and px else 0
    snap_y = int(max(2, min(8, round(0.02 * py)))) if ty_f is not None and py else 0
    if tx_f is None:
        tx_t2 = int(round(ty_f))  # type: ignore[arg-type]
        rx = int(min(SEARCH_RADIUS, 0.024 * tx_t2))
        geom = (tx_t2, int(round(ty_f)), rx, snap_y)  # type: ignore[arg-type]
    elif ty_f is None:
        ty_t2 = int(round(tx_f))
        ry = int(min(SEARCH_RADIUS, 0.024 * ty_t2))
        geom = (int(round(tx_f)), ty_t2, snap_x, ry)
    else:
        geom = (int(round(tx_f)), int(round(ty_f)), snap_x, snap_y)
    if geom[0] + b_max + geom[2] > ws or geom[1] + b_max + geom[3] > hs:
        meta["reason"] = "lattice period exceeds crop"
        meta["kind"] = "organic"
        return {"kind": "organic", "meta": meta, "theta": 0.0}
    return {"kind": kind, "meta": meta, "theta": theta, "geom": geom, "px": px, "py": py, "ax": ax, "ay": ay}


def _row_deband_1d(
    rgb: np.ndarray, ky_max: int = RUN3_DEBAND_KY_MAX, tile_h: int | None = None
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Multiplicative 1D vertical row-luminance normalization at LOW vertical
    frequencies only (1 <= |ky| <= ky_max cycles per tile). Row means of the
    linear luma are mirror-extended (no wrap discontinuity on a non-periodic
    master), FFT'd, band-passed to the low-ky band, and divided out
    (gain = mean / (mean + band), clamped RUN3_DEBAND_GAIN_CLAMP). Everything
    above ky_max (weft / weave detail) is untouched. tile_h is the intended
    tile height in master px (default: master height, i.e. cycles per master).
    Returns (rgb_out float32 0..255, info).
    """
    a = np.asarray(rgb, dtype=np.float32)
    h = a.shape[0]
    tile = float(tile_h or h)
    rows = _linear_luma(a).mean(axis=1).astype(np.float64)
    mean = float(rows.mean())
    ext = np.concatenate([rows, rows[::-1]])  # period 2h, continuous at both ends
    spec = np.fft.rfft(ext)
    k = np.arange(spec.size)
    # bin k = k cycles per 2h px; cycles per tile = k * tile / (2h)
    cyc = k * tile / (2.0 * h)
    keep = (cyc >= 1.0 - 1e-6) & (cyc <= ky_max + 1e-6)
    keep[0] = False
    band = np.fft.irfft(np.where(keep, spec, 0.0), n=ext.size)[:h]
    clamp_lo, clamp_hi = RUN3_DEBAND_GAIN_CLAMP
    gain = np.clip(mean / np.maximum(mean + band, 1e-6), clamp_lo, clamp_hi).astype(np.float32)
    out = np.empty(a.shape, dtype=np.float32)
    for c in range(3):
        lin = srgb_to_linear(a[..., c] / 255.0) * gain[:, None]
        out[..., c] = linear_to_srgb(lin) * 255.0
    np.clip(out, 0.0, 255.0, out=out)
    after = rows * gain
    info = {
        "method": "fft_row_mean_lowband_mirror_ext",
        "ky_max": int(ky_max),
        "tile_h": int(round(tile)),
        "bins": [int(np.flatnonzero(keep).min()), int(np.flatnonzero(keep).max())] if keep.any() else [],
        "gain_range": [round(float(gain.min()), 4), round(float(gain.max()), 4)],
        "row_rel_std_before": round(float(rows.std() / max(mean, 1e-9)), 5),
        "row_rel_std_after": round(float(after.std() / max(float(after.mean()), 1e-9)), 5),
        "band_rel_rms": round(float(np.sqrt((band ** 2).mean()) / max(mean, 1e-9)), 5),
    }
    return out, info


def _row_deband_1d_wrap(rgb: np.ndarray, ky_max: int = RUN3_DEBAND_KY_MAX) -> tuple[np.ndarray, dict[str, Any]]:
    """Wrap-periodic variant for already-tiled 2048 outputs (mode='wrap' FFT)."""
    a = np.asarray(rgb, dtype=np.float32)
    h = a.shape[0]
    rows = _linear_luma(a).mean(axis=1).astype(np.float64)
    mean = float(rows.mean())
    spec = np.fft.rfft(rows - mean)
    keep = np.zeros(spec.shape, dtype=bool)
    k_hi = min(ky_max, spec.size - 1)
    if k_hi >= 1:
        keep[1 : k_hi + 1] = True
    band = np.fft.irfft(np.where(keep, spec, 0.0), n=h)
    clamp_lo, clamp_hi = RUN3_DEBAND_GAIN_CLAMP
    gain = np.clip(mean / np.maximum(mean + band, 1e-6), clamp_lo, clamp_hi).astype(np.float32)
    out = np.empty(a.shape, dtype=np.float32)
    for c in range(3):
        lin = srgb_to_linear(a[..., c] / 255.0) * gain[:, None]
        out[..., c] = linear_to_srgb(lin) * 255.0
    np.clip(out, 0.0, 255.0, out=out)
    info = {
        "method": "fft_row_mean_lowband_wrap",
        "ky_max": int(ky_max),
        "gain_range": [round(float(gain.min()), 4), round(float(gain.max()), 4)],
    }
    return out, info


def _match_tb_wrap_luma(rgb: np.ndarray, sigma: float = 24.0) -> tuple[np.ndarray, dict[str, Any]]:
    """Soft top/bottom wrap luminance match (helps CAN-BLA LP16_TB without killing weft)."""
    lin = _to_linear(rgb)
    y = (lin @ LUMA709).astype(np.float32)
    h, w = y.shape
    top = gaussian_filter1d(y[0], sigma, mode="wrap")
    bot = gaussian_filter1d(y[-1], sigma, mode="wrap")
    mid = 0.5 * (top + bot)
    # half-correct each edge via a short vertical ramp (outer 8%)
    ramp = max(8, int(0.08 * h))
    t_gain = np.clip(mid / np.maximum(top, 1e-6), 0.92, 1.08)
    b_gain = np.clip(mid / np.maximum(bot, 1e-6), 0.92, 1.08)
    g = np.ones((h, w), dtype=np.float32)
    w_t = (np.arange(ramp, dtype=np.float32) / ramp)[::-1]  # 1 at edge -> 0 inward
    w_b = np.arange(ramp, dtype=np.float32) / ramp
    g[:ramp] *= 1.0 + (t_gain[None, :] - 1.0) * w_t[:, None]
    g[-ramp:] *= 1.0 + (b_gain[None, :] - 1.0) * w_b[:, None]
    lin *= g[..., None]
    info = {
        "method": "tb_wrap_luma_ramp",
        "ramp_px": ramp,
        "t_gain": [round(float(t_gain.min()), 4), round(float(t_gain.max()), 4)],
        "b_gain": [round(float(b_gain.min()), 4), round(float(b_gain.max()), 4)],
    }
    return np.clip(_from_linear(lin), 0.0, 255.0), info


def _run3_lp16_target(sku: str) -> float | None:
    """Extra early-stop / escalation target (max of LP16 LR/TB) for run3 reprocess SKUs."""
    if sku == "FAB-CAN-BLA":
        return RUN3_WRAP_LP16_TARGET
    if sku == "FAB-RIT-NEC":
        return RUN3_RIT_NEC_LP16_MAX
    if sku == "FAB-POS-SAP":
        return RUN3_WRAP_LP16_TARGET
    return None


def _run4_lp16_target(sku: str) -> float | None:
    """Max of LP16 LR/TB required by run4 (None = global LP16_MAX gate only)."""
    if sku == "FAB-POS-SAP":
        return RUN4_POS_SAP_LP16_MAX
    if sku == "FAB-SHE-LIN":
        return RUN4_SHE_LIN_LP16_MAX
    if sku == "FAB-RIT-NEC":
        return RUN4_RIT_NEC_LP16_MAX
    if sku == "FAB-CAN-BLA":
        return RUN4_CAN_BLA_LP16_MAX
    if sku in LEGACY_RUN4:
        return RUN4_LEGACY_LP16_MAX
    return None


def _run4_extra_fails(sku: str, qa: dict[str, Any]) -> list[str]:
    """run4 seam targets on top of evaluate_qa (LP16 target, RUE-COS LR seam)."""
    fails: list[str] = []
    target = _run4_lp16_target(sku)
    lp_max = max(float(qa["LP16_LR_mean"]), float(qa["LP16_TB_mean"]))
    if target is not None and lp_max > target:
        fails.append(f"run4 LP16_max {lp_max:.3f} > {target}")
    if sku == "FAB-RUE-COS" and float(qa["SeamRatio_LR"]) > RUN4_RUE_COS_SEAM_LR_MAX:
        fails.append(f"run4 SeamRatio_LR {float(qa['SeamRatio_LR']):.3f} > {RUN4_RUE_COS_SEAM_LR_MAX}")
    return fails


def _measure_radial_swing(
    arr: np.ndarray,
    lowpass: bool = True,
    box: tuple[float | None, float | None] = (None, None),
) -> dict[str, Any]:
    """
    Illumination ring / vignette measure. Rec.709 luma (optionally pattern-box
    averaged for stripes / motifs), low-passed at sigma max(8, 4% of the short
    side) so weave detail cannot register, then the mean of 20 concentric
    rectangular border rings (each 1.5% wide, 0..30% inset) is compared with
    the central 40..60% box:
        RadialSwingPct = (max_ring - min_ring) / center_luma * 100
    """
    y = _luma(arr) if np.ndim(arr) == 3 else np.asarray(arr, dtype=np.float32)
    h, w = y.shape
    if box[0]:
        y = _box_wrap(y, float(box[0]), axis=1)
    if box[1]:
        y = _box_wrap(y, float(box[1]), axis=0)
    sigma = max(8.0, 0.04 * min(h, w)) if lowpass else 0.0
    if lowpass:
        y = _gaussian_lowpass(y, (sigma, sigma))
    sat = np.zeros((h + 1, w + 1), dtype=np.float64)
    sat[1:, 1:] = np.asarray(y, dtype=np.float64).cumsum(axis=0).cumsum(axis=1)

    def rect_sum(y0: int, y1: int, x0: int, x1: int) -> tuple[float, int]:
        if y1 <= y0 or x1 <= x0:
            return 0.0, 0
        return float(sat[y1, x1] - sat[y0, x1] - sat[y1, x0] + sat[y0, x0]), (y1 - y0) * (x1 - x0)

    cs, ca = rect_sum(int(0.4 * h), int(0.6 * h), int(0.4 * w), int(0.6 * w))
    center = cs / max(ca, 1)
    rings: list[float] = []
    for i in range(RADIAL_SWING_RINGS):
        a, b = i * RADIAL_SWING_RING_FRAC, (i + 1) * RADIAL_SWING_RING_FRAC
        os_, oa = rect_sum(int(a * h), int((1 - a) * h), int(a * w), int((1 - a) * w))
        is_, ia = rect_sum(int(b * h), int((1 - b) * h), int(b * w), int((1 - b) * w))
        rings.append((os_ - is_) / (oa - ia) if oa > ia else center)
    swing = (max(rings) - min(rings)) / max(center, 1e-6) * 100.0
    return {
        "RadialSwingPct": round(float(swing), 3),
        "rings": [round(float(v), 2) for v in rings],
        "center_luma": round(float(center), 3),
        "sigma": round(float(sigma), 2),
        "box": [None if v is None else round(float(v), 2) for v in box],
    }


def _unsharp_linear(
    rgb: np.ndarray, radius: float, amount: float, ring_clamp: float = RUN4_UNSHARP_RING_CLAMP
) -> np.ndarray:
    """
    Linear-light unsharp mask (wrap mode, so a seamless tile stays seamless).
    The detail layer is clamped to +/- ring_clamp of the local blurred level,
    which caps halo / ringing overshoot on hard thread edges.
    """
    lin = _to_linear(rgb)
    for c in range(3):
        ch = lin[..., c]
        blur = gaussian_filter(ch, radius, mode="wrap")
        detail = ch - blur
        lim = ring_clamp * np.maximum(blur, 1e-4)
        np.clip(detail, -lim, lim, out=detail)
        ch += amount * detail
    return np.clip(_from_linear(lin), 0.0, 255.0)


def _trim_vignette_interior(
    img: np.ndarray,
    start_frac: float = LEGACY_VIGNETTE_TRIM,
    target_swing: float = RADIAL_SWING_TRIM_TARGET,
    max_frac: float = LEGACY_VIGNETTE_TRIM_MAX,
    step: float = LEGACY_VIGNETTE_TRIM_STEP,
    precondition: Callable[[np.ndarray, int, int], np.ndarray] | None = None,
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Hard-crop past the baked frame and vignette trough: inset each side by
    start_frac, then by `step` more until the crop's RadialSwingPct drops
    below target_swing (max max_frac). If no inset reaches the target, the
    inset with the lowest swing is used. precondition(crop, iy, ix), when
    given, is what the swing is measured on (the correction that follows).
    """
    h, w = img.shape[:2]
    tried: list[list[float]] = []
    chosen: tuple[float, float] | None = None
    best: tuple[float, float] | None = None
    k = 0
    while True:
        frac = round(start_frac + k * step, 4)
        if frac > max_frac + 1e-9:
            break
        iy, ix = int(round(frac * h)), int(round(frac * w))
        crop = img[iy : h - iy, ix : w - ix]
        probe = crop if precondition is None else precondition(crop, iy, ix)
        sw = _measure_radial_swing(probe)["RadialSwingPct"]
        tried.append([frac, sw, _measure_radial_swing(crop)["RadialSwingPct"]] if precondition else [frac, sw])
        if best is None or sw < best[1]:
            best = (frac, sw)
        if sw < target_swing:
            chosen = (frac, sw)
            break
        k += 1
    assert best is not None
    frac, sw = chosen or best
    iy, ix = int(round(frac * h)), int(round(frac * w))
    info = {
        "inset_frac": frac,
        "inset_px": [iy, ix],
        "RadialSwingPct": sw,
        "target": target_swing,
        "reached": chosen is not None,
        "measured_on": "raw" if precondition is None else "preconditioned",
        "tried": tried,
        "crop_size": [w - 2 * ix, h - 2 * iy],
    }
    return np.ascontiguousarray(img[iy : h - iy, ix : w - ix]), info


def _row_banding_lp(rgb: np.ndarray, ky_max: int = RUN3_DEBAND_KY_MAX) -> dict[str, float]:
    """
    Low-ky (1..ky_max cycles per tile) row banding of a periodic tile, from the
    FFT of linear-luma row means: RowBandingLP = low-band share of the row
    AC energy (%), plus the low-band rms relative to the mean (per mille).
    """
    rows = _linear_luma(np.asarray(rgb, dtype=np.float32)).mean(axis=1).astype(np.float64)
    n = rows.size
    mean = float(rows.mean())
    e = np.abs(np.fft.rfft(rows - mean)) ** 2
    k_hi = min(ky_max, e.size - 1)
    low = float(e[1 : k_hi + 1].sum())
    total = float(e[1:].sum())
    rel_rms = math.sqrt(2.0 * low) / n / max(mean, 1e-9)
    return {
        "RowBandingLP": round(100.0 * low / max(total, 1e-18), 3),
        "RowBandingRelRms_permille": round(1000.0 * rel_rms, 4),
    }


def _pattern_lum_drift(rgb: np.ndarray, box: tuple[float | None, float | None]) -> float:
    """3x3-cell linear-luma drift % after the pattern-period box (stripe post-check)."""
    y = _linear_luma(np.asarray(rgb, dtype=np.float32))
    if box[0]:
        y = _box_wrap(y, float(box[0]), axis=1)
    if box[1]:
        y = _box_wrap(y, float(box[1]), axis=0)
    cells = [c.mean() for band in np.array_split(y, 3, axis=0) for c in np.array_split(band, 3, axis=1)]
    return _drift_pct(cells)


def _run4_gate(
    sku: str, decoded: np.ndarray, qa: dict[str, Any], mode: str, box: tuple[float | None, float | None]
) -> tuple[dict[str, Any], list[str]]:
    """run4 output gate: LP16/seam targets + RadialSwingPct ring + stripe LumDrift."""
    pattern_box = box if (box[0] or box[1]) else (None, None)
    rad = _measure_radial_swing(decoded, box=pattern_box)
    m: dict[str, Any] = {
        "RadialSwingPct": rad["RadialSwingPct"],
        "radial": {k: v for k, v in rad.items() if k != "RadialSwingPct"},
        "lp16_target": _run4_lp16_target(sku),
        **_row_banding_lp(decoded),
    }
    fails = _run4_extra_fails(sku, qa)
    if rad["RadialSwingPct"] >= RADIAL_SWING_FAIL_PCT:
        fails.append(f"run4 RadialSwingPct {rad['RadialSwingPct']:.3f} >= {RADIAL_SWING_FAIL_PCT}")
    if mode == MODE_STRIPE:
        drift = _pattern_lum_drift(decoded, box)
        m["LumDrift_pct"] = round(drift, 4)
        limit = LUM_DRIFT_LIMITS.get(sku)
        if limit is not None:
            m["LumDrift_limit"] = limit
            if not drift < limit:
                fails.append(f"run4 stripe LumDrift% {drift:.3f} >= {limit}")
    return m, fails


def _rit_ros_targets() -> tuple[int, int] | None:
    """FAB-RIT-ROS Tx/Ty (working px, same HIGHREZ_SCALE as RIT-NEC) from metrics.json."""
    try:
        p = json.loads(METRICS_PATH.read_text(encoding="utf-8"))["skus"]["FAB-RIT-ROS"]["params"]
        tx, ty = int(p["Tx"]), int(p["Ty"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return (tx, ty) if tx >= 512 and ty >= 512 else None


def run_toroidal(
    sku: str,
    work: np.ndarray,
    routed: str,
    kind: str,
    allow_reexport: bool = True,
    run3: bool = False,
    run4: bool = False,
    ref_override: np.ndarray | None = None,
) -> dict[str, Any]:
    """SOLID / GEO_* / fallback: exact delight, optional second pass, best QA.

    ref_override (run4 legacy): mean linear RGB the tile is re-locked to and
    dE76-gated against, instead of the working crop's center.
    """
    h, w = work.shape[:2]
    fallback = kind != "highrez"
    sigma = 288.0 if routed == MODE_SOLID else 320.0
    if fallback:
        sigma = float(min(288.0, min(h, w) / 8.0))
    ref_lin = _mean_linear_rgb(_anchor_region(work)) if ref_override is None else np.asarray(ref_override, dtype=np.float64)
    dl0 = _delight_f(work, sigma)

    # run3/run4-only knobs (all inert when both are False)
    deband_info: dict[str, Any] | None = None
    lp16_target: float | None = None
    attempts: tuple[tuple[int, int], ...] | None = None
    target_override: tuple[int, int] | None = None
    run3_notes: dict[str, Any] = {}
    flatten_override: float | None = None
    if run3 or run4:
        lp16_target = _run4_lp16_target(sku) if run4 else _run3_lp16_target(sku)
        deband_skus = ROW_DEBAND_SKUS_RUN4 if run4 else ROW_DEBAND_SKUS
        if run4 and sku == "FAB-MET-CLO":
            flatten_override = RUN4_MET_CLO_FLATTEN_SIGMA
        if sku in deband_skus and sku not in ROW_DEBAND_EXCLUDE:
            try:
                tile_h = _organic_targets(dl0)[1]
            except RuntimeError:
                tile_h = OUT_SIZE
            dl0, deband_info = _row_deband_1d(dl0, RUN3_DEBAND_KY_MAX, tile_h)
            log(f"[hub32-run3] {sku}: row_deband {deband_info}")
        if sku == "FAB-RIT-NEC":
            attempts = RUN3_RIT_NEC_FIRST_ATTEMPTS + tuple(
                a for a in TOROIDAL_ATTEMPTS if a not in RUN3_RIT_NEC_FIRST_ATTEMPTS
            )
            ros = _rit_ros_targets()
            b_max = max(b for b, _ in attempts)
            if ros and ros[0] + SEARCH_RADIUS + b_max <= w and ros[1] + SEARCH_RADIUS + b_max <= h:
                target_override = ros
                run3_notes["rit_ros_targets"] = list(ros)
            else:
                run3_notes["rit_ros_targets"] = None
                log(f"[hub32-run3] {sku}: RIT-ROS targets unavailable/too large for {w}x{h}; organic targets")

    geo: dict[str, Any] | None = None
    if routed == MODE_GEO_LATTICE:
        geo = _geo_geometry(dl0)

    best: dict[str, Any] | None = None
    history: list[dict[str, Any]] = []

    def consider(cand: dict[str, Any], mode: str, box: tuple[float | None, float | None], second: float | None, flat_sigma: float) -> bool:
        nonlocal best
        cand["out"] = _finalize(cand["out"], box, ref_lin, flat_sigma)
        qa, fails = evaluate_qa(sku, mode, _jpeg_roundtrip(cand["out"]), cand["ef"], cand["tile_shape"], ref_lin, None, box)
        cand.update(mode=mode, box=box, ref_lin=ref_lin, qa_pre=qa, fails_pre=fails)
        cand["params"].update(delight_sigma=sigma, second_pass_sigma=second, flatten_sigma=flat_sigma)
        if run3 or run4:
            if deband_info is not None:
                cand["params"]["row_deband"] = deband_info
            cand["params"].update(run3_notes)
        if run4:
            # rank-only: candidates meeting the run4 LP16 target win
            fails = fails + _run4_extra_fails(sku, qa)
        history.append({"second_pass_sigma": second, "path": cand["params"]["path"], "fails": fails})
        if best is None or _qa_rank(fails, qa) < _qa_rank(best["fails_pre"], best["qa_pre"]):
            best = cand
        if fails:
            return False
        # run3: keep escalating (next second-pass sigma) until the LP16 target is met.
        return lp16_target is None or max(qa["LP16_LR_mean"], qa["LP16_TB_mean"]) <= lp16_target

    for second in SECOND_PASS_SIGMAS:
        master = dl0 if second is None else _delight_f(dl0, second)
        mode = routed
        box: tuple[float | None, float | None] = (None, None)
        flat_sigma = flatten_override or FLATTEN_SIGMA
        cand: dict[str, Any] | None = None

        if fallback and allow_reexport:
            # Already-tileable source: wrap-aware re-export, accepted only if
            # it passes the full QA gate set (never for trimmed legacy crops,
            # whose edges are no longer the original tile edges).
            sm = _seam_metrics(master, {}, master.shape[:2])
            if _seam_pass(sm):
                rex = {
                    "out": wrap_lanczos_resize(master, OUT_SIZE),
                    "ef": {},
                    "tile_shape": master.shape[:2],
                    "footprint": int(min(master.shape[:2])),
                    "attempts": [],
                    "params": {"path": "wrap_reexport", "source_seam": {k: round(v, 4) for k, v in sm.items()}},
                    "master": master,
                }
                if consider(rex, mode, box, second, flat_sigma):
                    break
        if geo is not None and geo["kind"] != "organic" and target_override is None:
            theta = geo["theta"]
            if abs(theta) >= 0.005:
                m_ = _safe_margin(h, w, theta)
                rot = _rotate_rgb(master, theta)
                gmaster = np.ascontiguousarray(rot[m_ : h - m_, m_ : w - m_])
                del rot
            else:
                gmaster = master
            tx_t, ty_t, rx, ry = geo["geom"]
            cand = _toroidal_candidate(
                gmaster, tx_t, ty_t, rx, ry, attempts=attempts, lp16_target=lp16_target, lp16_rank=run4
            )
            tx, ty = cand["params"]["Tx"], cand["params"]["Ty"]
            box = (
                geo["px"] * OUT_SIZE / tx if geo["px"] and geo["ax"] >= MOTIF_BOX_AC_MIN else None,
                geo["py"] * OUT_SIZE / ty if geo["py"] and geo["ay"] >= MOTIF_BOX_AC_MIN else None,
            )
            cand["params"].update(rotation_deg=theta, lattice=geo["meta"])
            cand["master"] = gmaster
            mode = MODE_GEO_LATTICE
            flat_sigma = FLATTEN_SIGMA_GEO
        if cand is None:
            tx_t, ty_t = target_override or _organic_targets(master)
            cand = _toroidal_candidate(
                master, tx_t, ty_t, SEARCH_RADIUS, SEARCH_RADIUS, attempts=attempts, lp16_target=lp16_target, lp16_rank=run4
            )
            cand["params"]["rotation_deg"] = 0.0
            if geo is not None:
                cand["params"]["lattice"] = geo["meta"]
                mode = MODE_GEO_ORGANIC
                tx, ty = cand["params"]["Tx"], cand["params"]["Ty"]
                box = (
                    geo["meta"]["Px"] * OUT_SIZE / tx if geo["meta"]["Px"] and geo["meta"]["ac_x"] >= MOTIF_BOX_AC_MIN else None,
                    geo["meta"]["Py"] * OUT_SIZE / ty if geo["meta"]["Py"] and geo["meta"]["ac_y"] >= MOTIF_BOX_AC_MIN else None,
                )
        cand.setdefault("master", master)
        if consider(cand, mode, box, second, flat_sigma):
            break
    assert best is not None
    best["params"]["escalation"] = history
    return best


# ---------------------------------------------------------------------------
# STRIPE
# ---------------------------------------------------------------------------
def _choose_cycles(sku: str, period: float, n_avail: int, run3: bool = False, run4: bool = False) -> int:
    if run4 and sku == "FAB-POS-SAP":
        # 3..4 whole repeats (~3.25"-4.3" physical); span closest to 2048 wins.
        fit = [n for n in POS_SAP_CYCLES_RUN4 if n <= n_avail]
        if fit:
            return min(fit, key=lambda n: (abs(math.log(n * period / OUT_SIZE)), n))
        return n_avail
    if run3 and sku == "FAB-POS-SAP":
        # Span (n * period, working px) must be >= POS_SAP_MIN_SPAN so the
        # 2048 output is never a big upscale of a tiny sub-period. Among those,
        # the span closest to 2048 (log scale) wins; if none fits, the widest.
        wide = [n for n in range(1, n_avail + 1) if n * period >= POS_SAP_MIN_SPAN]
        if wide:
            return min(wide, key=lambda n: (abs(math.log(n * period / OUT_SIZE)), n))
        return n_avail
    if sku == "FAB-CAB-CLA":
        prefs = [n for n in (2, 3) if n <= n_avail]
    elif sku == "FAB-POS-SAP":
        prefs = [n for n in range(6, 11) if n <= n_avail]
    else:
        prefs = []
    pool = prefs or list(range(1, n_avail + 1))
    return min(pool, key=lambda n: (abs(math.log(n * period / OUT_SIZE)), n))


def _cycle_mismatch(prof: np.ndarray, period: float) -> float | None:
    """Dry-run cycle consistency: consecutive-cycle RMS mismatch + cycle-mean drift,
    both relative to the profile's own spread."""
    n = int(math.floor((len(prof) - 8) / period))
    if n < 2:
        return None
    L = max(8, int(math.floor(period)))
    t = np.arange(L) * (period / L)
    cyc = np.stack([np.interp(4 + k * period + t, np.arange(len(prof)), prof) for k in range(n)])
    scale = max(float(prof.std()), 1e-9)
    rms = float(np.sqrt(((cyc[1:] - cyc[:-1]) ** 2).mean())) / scale
    means = cyc.mean(axis=1)
    return rms + float(means.max() - means.min()) / scale


def _profile_autocorr(prof: np.ndarray, max_lag: int) -> np.ndarray:
    x = np.asarray(prof, dtype=np.float64)
    x = x - x.mean()
    n = x.size
    max_lag = int(min(max_lag, n - 2))
    f = np.fft.rfft(x, 2 * n)
    ac = np.fft.irfft(f * np.conj(f), 2 * n)[: max_lag + 1]
    ac = ac / (n - np.arange(max_lag + 1))
    return ac / ac[0] if ac[0] > 0 else ac


def _stripe_period(y: np.ndarray, kind: str) -> tuple[float, dict[str, Any]]:
    """
    Fundamental stripe repeat from the column profile (intensity for printed
    stripes, twill orientation for herringbone): autocorr with the 2x-lag
    guard, cross-checked against the FFT peak; candidates are ranked by a
    dry-run cycle-consistency test (smallest period within tolerance wins).
    """
    h, w = y.shape
    max_lag = int(0.66 * w)
    prof = _stripe_profile(y, kind)
    ac = _profile_autocorr(prof, max_lag)
    p_ac, ac_p = _guarded_fundamental(ac, STRIPE_MIN_PERIOD, max_lag)
    if p_ac is None:
        raise RuntimeError("no stripe period detected")

    mag = np.abs(np.fft.rfft(prof * np.hanning(w)))
    k_lo = max(2, int(math.ceil(w / max_lag)))
    k_hi = min(len(mag) - 2, int(w / STRIPE_MIN_PERIOD))
    p_fft = None
    if k_hi > k_lo:
        k = k_lo + int(np.argmax(mag[k_lo : k_hi + 1]))
        p_fft = w / _parabolic(mag, k)

    def refine(p: float) -> float:
        """Snap to the strongest autocorr peak within +/-15% (sub-bin precision)."""
        near = _local_peaks(ac, int(p * 0.85), min(int(p * 1.15) + 1, len(ac) - 2))
        return _parabolic(ac, int(near[np.argmax(ac[near])])) if near.size else float(p)

    # The dominant column-profile component is the stripe/chevron fundamental;
    # the autocorr-only pick can lock onto weave ribs inside a wide stripe.
    period = refine(p_fft) if p_fft is not None else float(p_ac)
    guard = None
    k, k2 = int(round(period)), int(round(2 * period))
    if k2 + 3 < len(ac) and float(ac[k2 - 3 : k2 + 4].max()) > float(ac[k]) + 0.08:
        guard = "ac[2P] > ac[P] + 0.08"
        period = refine(2 * period)
    m1 = _cycle_mismatch(prof, period)
    m2 = _cycle_mismatch(prof, 2 * period)
    if m1 is not None and m2 is not None and m2 < 0.6 * m1:
        guard = "dry-run: 2P cycles far more consistent"
        period = refine(2 * period)
    info = {
        "feature": kind,
        "P_ac": round(p_ac, 3),
        "ac_P": round(ac_p, 4),
        "P_fft": None if p_fft is None else round(p_fft, 3),
        "fundamental_guard": guard,
        "mismatch_P": None if m1 is None else round(m1, 4),
        "mismatch_2P": None if m2 is None else round(m2, 4),
    }
    return float(period), info


def _wrap_asymmetry_x0s(
    prof: np.ndarray, xs: np.ndarray, xc: int, span: float, period: float, k: int = 3, min_sep: int = 24
) -> list[tuple[int, float]]:
    """
    run4 stripe splice candidates. LP16 reads the reflect-mode sigma-16
    low-pass at output col 0 vs col 2047: the half-Gaussian mean of the column
    profile just right of the splice vs just left of it. Output col 0 is the
    continuation at x0 + span (left of the DP cut) or the original x0 (right
    of it), so both points must be locally symmetric. Returns the k best
    (x0, |asym(x0)| + |asym(x0 + span)|) at least min_sep apart, best first.
    """
    step = span / OUT_SIZE
    u = np.arange(64, dtype=np.float64)
    wgt = np.exp(-0.5 * ((u + 0.5) / 16.0) ** 2)
    wgt /= wgt.sum()
    xi = np.arange(prof.size, dtype=np.float64)

    def asym(at: np.ndarray) -> np.ndarray:
        right = np.interp(at[:, None] + u[None, :] * step, xi, prof)
        left = np.interp(at[:, None] - (u[None, :] + 1.0) * step, xi, prof)
        return np.abs(((right - left) * wgt[None, :]).sum(axis=1))

    xsf = xs.astype(np.float64)
    d = asym(xsf) + asym(xsf + span)
    dn = np.abs(xs - xc) / max(period / 2.0, 1.0)
    score = d * (1.0 + 0.25 * dn) + 0.01 * float(np.median(d)) * dn
    picks: list[tuple[int, float]] = []
    for i in np.argsort(score, kind="stable"):
        x = int(xs[i])
        if all(abs(x - p) >= min_sep for p, _ in picks):
            picks.append((x, float(d[i])))
        if len(picks) >= k:
            break
    return picks


def _y0_options(
    rprof: np.ndarray | None, y0: int, ty: int, by: int, hs: int, reach: int = 160
) -> list[int]:
    """
    Patch-start rows to try for a vertical stripe tile. Always y0; with a row
    profile (run4 POS-SAP) also the shift whose wrap row (y0 + ty) has the
    smallest predicted LP16_TB: half-Gaussian (sigma 16 output px) row means
    just below vs just above the wrap, on the profile with its low-ky
    (<= 5 cycles per tile) part removed, since the wrap deband takes that out.
    """
    if rprof is None:
        return [y0]
    lo, hi = max(0, y0 - reach), min(hs - ty - by, y0 + reach)
    if hi <= lo:
        return [y0]
    sig = 16.0 * ty / OUT_SIZE
    u = np.arange(int(4 * sig) + 1, dtype=np.float64)
    wgt = np.exp(-0.5 * ((u + 0.5) / sig) ** 2)
    wgt /= wgt.sum()
    hp = rprof - gaussian_filter1d(rprof, ty / (2.0 * math.pi * (RUN3_DEBAND_KY_MAX + 0.5)), mode="nearest")
    xi = np.arange(hp.size, dtype=np.float64)
    ys = np.arange(lo, hi + 1)
    yw = (ys + ty).astype(np.float64)
    below = np.interp(yw[:, None] + u[None, :], xi, hp)
    above = np.interp(yw[:, None] - 1.0 - u[None, :], xi, hp)
    d = np.abs(((below - above) * wgt[None, :]).sum(axis=1))
    best = int(ys[int(np.argmin(d + 1e-3 * float(np.median(d)) * np.abs(ys - y0) / reach))])
    return [y0] if best == y0 else [best, y0]


def _resample_x(rows: np.ndarray, x0: int, span: float, n_out: int) -> np.ndarray:
    """xs = x0 + arange(n_out) * (span / 2048), cubic, anti-aliased if shrinking."""
    step = span / OUT_SIZE
    xs = x0 + np.arange(n_out, dtype=np.float64) * step
    src = rows
    if step > 1.0:
        src = gaussian_filter1d(rows, 0.5 * math.sqrt(step * step - 1.0), axis=1, mode="nearest")
    yy, xx = np.meshgrid(np.arange(rows.shape[0], dtype=np.float64), xs, indexing="ij")
    out = np.empty((rows.shape[0], n_out, 3), dtype=np.float32)
    for c in range(3):
        out[..., c] = map_coordinates(src[..., c], [yy, xx], order=3, mode="nearest")
    return np.clip(out, 0.0, 255.0)


def _stripe_build(
    sku: str,
    work: np.ndarray,
    theta: float,
    feature: str,
    run3: bool = False,
    run4: bool = False,
    n_override: int | None = None,
) -> dict[str, Any]:
    h, w = work.shape[:2]
    pos_sap_run3 = (run3 or run4) and sku == "FAB-POS-SAP"
    pos_sap_run4 = run4 and sku == "FAB-POS-SAP"
    if pos_sap_run3:
        bx_options: tuple[int, ...] = (POS_SAP_WRAP_BX,)
    elif run4 and sku == "FAB-RUE-COS":
        bx_options = RUN4_RUE_COS_BX
    else:
        bx_options = (STRIPE_BX,)
    bx_wrap = max(bx_options)
    if run4:
        lp16_target = _run4_lp16_target(sku)
    else:
        lp16_target = _run3_lp16_target(sku) if run3 else None
    params: dict[str, Any] = {"delight_sigma": 288, "tilt_deg": theta}
    if abs(theta) >= 0.005:
        rot = _rotate_rgb(work, theta)
    else:
        rot = work
    margin = _safe_margin(h, w, theta)
    safe = np.ascontiguousarray(rot[margin : h - margin, margin : w - margin])
    del rot
    hs, ws = safe.shape[:2]
    params.update(safe_margin=margin, safe_size=[ws, hs])

    period, pinfo = _stripe_period(_luma(safe), feature)
    params.update(P=round(period, 4), period_detection=pinfo)
    ref_lin = _mean_linear_rgb(_anchor_region(safe, period))
    dl = _delight_f(safe, 288.0, period_x=period)
    hp = _highpass(dl)

    by_max = max(STRIPE_BY_OPTIONS)
    n_avail_w = max(1, int(math.floor((ws - 48) / period)))
    n_avail_h = max(1, int(math.floor((hs - by_max - 2 * STRIPE_TY_RADIUS_MAX - 8) / period)))
    n_avail = max(1, min(n_avail_w, n_avail_h))
    n = _choose_cycles(sku, period, n_avail, run3, run4)
    if n_override is not None:
        n = max(1, min(int(n_override), n_avail))
    params["n_cycles_available"] = n_avail

    prof_dl = gaussian_filter1d(_luma(dl).mean(axis=0).astype(np.float64), 2.0)
    lo = 4
    while True:
        span = n * period
        bx_src = bx_wrap * span / OUT_SIZE
        hi = int(math.floor(ws - span - bx_src - 6))
        if hi >= lo or n == 1:
            break
        n -= 1
    if hi < lo:
        raise RuntimeError(f"stripe span {span:.1f} does not fit safe width {ws}")
    grad = gaussian_filter1d(np.abs(np.gradient(prof_dl)), max(2.0, 0.5 * bx_src, 0.05 * period))
    # Flattest band within one period of the centered span, pulled toward the
    # center (delight is least reliable at the crop edges).
    xc = int((ws - span) / 2)
    win_lo = max(lo, xc - int(period / 2))
    win_hi = min(hi, max(win_lo, xc + int(period / 2)))
    xs_win = np.arange(win_lo, win_hi + 1)
    g = grad[win_lo : win_hi + 1]
    g = g / max(float(np.median(g)), 1e-9)
    x0 = int(xs_win[np.argmin(g * (1.0 + np.abs(xs_win - xc) / max(period / 2.0, 1.0)))])
    ty0 = int(round(span))
    if ty0 + by_max + 8 > hs:
        raise RuntimeError(f"stripe span {span:.1f} exceeds safe height {hs}")
    x0_list = [x0]
    if pos_sap_run4:
        yb0 = max(0, (hs - ty0) // 2)
        prof_band = gaussian_filter1d(_luma(dl[yb0 : yb0 + ty0]).mean(axis=0).astype(np.float64), 2.0)
        picks = _wrap_asymmetry_x0s(prof_band, xs_win, xc, span, period)
        params.update(x0_flat_band=x0, x0_wrap_candidates=[[x, round(d, 3)] for x, d in picks])
        x0_list = [x for x, _ in picks]
        x0 = x0_list[0]
    r_y = int(min(STRIPE_TY_RADIUS_MAX, max(4, round(0.012 * ty0))))
    params.update(n_cycles=n, span=round(span, 4), scale=round(OUT_SIZE / span, 6), x0=x0, Bx=bx_wrap)
    if pos_sap_run3:
        span_ok = span >= POS_SAP_MIN_SPAN
        params.update(run3_min_span=POS_SAP_MIN_SPAN, run3_span_ok=span_ok, run3_work_short_side=int(min(hs, ws)))
        if not span_ok:
            log(f"[hub32-run3] {sku}: WARN span {span:.1f} < {POS_SAP_MIN_SPAN} (upscale {OUT_SIZE / span:.2f}x)")
        if min(hs, ws) < RUN3_MIN_WORK_SHORT_SIDE:
            log(f"[hub32-run3] {sku}: WARN safe crop short side {min(hs, ws)} < {RUN3_MIN_WORK_SHORT_SIDE}")

    box = (OUT_SIZE / n, None)
    stripe = {"n_cycles": n, "feature": feature}
    flat_sigma: float | tuple[float, float] = FLATTEN_SIGMA if pos_sap_run4 else FLATTEN_SIGMA_STRIPE
    best: dict[str, Any] | None = None
    tried: list[dict[str, Any]] = []

    def done(fails_rank: list[str], qa: dict[str, Any]) -> bool:
        lp_ok = lp16_target is None or max(qa["LP16_LR_mean"], qa["LP16_TB_mean"]) <= lp16_target
        return not fails_rank and lp_ok

    def finished() -> bool:
        return best is not None and done(best["fails_rank"], best["qa_pre"])

    for x0 in x0_list:
        rprof = _luma(dl[:, x0 : int(x0 + span)]).mean(axis=1).astype(np.float64) if pos_sap_run4 else None
        for bx in bx_options:
            for by in STRIPE_BY_OPTIONS:
                need = ty0 + r_y + by
                y0_base = max(0, (hs - need) // 2)
                t_lo, t_hi = max(4 * by, ty0 - r_y), min(ty0 + r_y, hs - y0_base - by)
                cands = _phase_candidates(hp, 0, y0_base, t_lo, t_hi, by, (x0, int(x0 + span)))
                for rank, y0 in ((r, y) for r in (0, 1) if r < len(cands) for y in _y0_options(rprof, y0_base, cands[r][0], by, hs)):
                    ty, ncc_y = cands[rank]
                    res = _resample_x(dl[y0 : y0 + ty + by], x0, span, OUT_SIZE + bx)
                    res, gain_info = _equalize_wrap_gain(res, OUT_SIZE, ty, bx, by)
                    tile, ef = toroidal_efros_freeman(res, bx, by)
                    ef.update(gain_info)
                    del res
                    out = _finalize(wrap_lanczos_resize(tile, OUT_SIZE), box, ref_lin, flat_sigma)
                    del tile
                    deband = None
                    if pos_sap_run4:
                        out, deband = _row_deband_1d_wrap(out, RUN3_DEBAND_KY_MAX)
                        out = _relock_mean(out, ref_lin)
                    qa, fails = evaluate_qa(sku, MODE_STRIPE, _jpeg_roundtrip(out), ef, (ty, OUT_SIZE), ref_lin, stripe, box)
                    fails_rank = fails + (_run4_extra_fails(sku, qa) if run4 else [])
                    tried.append({"x0": x0, "Bx": bx, "By": by, "rank": rank, "Ty": ty, "y0": y0, "ncc_y": round(ncc_y, 4), "LP16": [round(qa["LP16_LR_mean"], 3), round(qa["LP16_TB_mean"], 3)], "fails": fails_rank})
                    if best is None or _qa_rank(fails_rank, qa) < _qa_rank(best["fails_rank"], best["qa_pre"]):
                        best = {"out": out, "ef": ef, "x0": x0, "ty": ty, "bx": bx, "by": by, "y0": y0, "rank": rank, "ncc_y": ncc_y, "qa_pre": qa, "fails_pre": fails, "fails_rank": fails_rank, "deband": deband}
                    if done(fails_rank, qa):
                        break
                if finished():
                    break
            if finished():
                break
        if finished():
            break
    del hp
    if best is None:
        raise RuntimeError("stripe build produced no candidate")

    ty = best["ty"]
    hint = (1.0 / 7.5) if n == 1 else (1.0 / 12.0)
    params["Bx"] = best["bx"]
    params["x0"] = best["x0"]
    if pos_sap_run4:
        params.update(flatten_sigma=flat_sigma, row_deband_wrap=best["deband"])
    params.update(
        Ty=ty,
        By=best["by"],
        y0=best["y0"],
        phase_rank=best["rank"],
        ncc_y=round(best["ncc_y"], 4),
        aspect_stretch=round(abs(ty / span - 1.0), 5),
        cut_cost_x=round(best["ef"].get("cut_cost_x", 0.0), 4),
        cut_cost_y=round(best["ef"].get("cut_cost_y", 0.0), 4),
        wrap_gain_x=best["ef"].get("wrap_gain_x"),
        wrap_gain_y=best["ef"].get("wrap_gain_y"),
        cabana_map_repeat_hint=round(hint, 6),
        cabana_map_repeat_hint_str="1/7.5" if n == 1 else "1/12",
    )
    return {
        "mode": MODE_STRIPE,
        "out": best["out"],
        "ef": best["ef"],
        "tile_shape": (ty, OUT_SIZE),
        "ref_lin": ref_lin,
        "master": dl,
        "footprint": int(min(span, hs, ws)),
        "attempts": tried,
        "params": params,
        "stripe": stripe,
        "box": box,
        "qa_pre": best["qa_pre"],
        "fails_pre": best["fails_pre"],
        "fails_rank": best["fails_rank"],
    }


def run_stripe(
    sku: str, work: np.ndarray, run3: bool = False, run4: bool = False, n_override: int | None = None
) -> dict[str, Any]:
    """Deskew + build; refine theta by secant on the measured residual tilt."""
    y = _luma(work)
    probe = _center_crop(y, int(min(y.shape) * 0.8))
    rot90 = float(probe.mean(axis=1).var()) > 1.5 * float(probe.mean(axis=0).var())
    if rot90:
        work = np.ascontiguousarray(np.rot90(work))
        y = _luma(work)
    feature = _stripe_feature(_center_crop(y, int(min(y.shape) * 0.9)))
    theta = _stripe_angle(y, feature["kind"])
    del y, probe

    best: dict[str, Any] | None = None
    history: list[dict[str, Any]] = []
    prev: tuple[float, float] | None = None
    for _ in range(STRIPE_TILT_ITERS):
        cand = _stripe_build(sku, work, theta, feature["kind"], run3, run4, n_override)
        tilt = float(cand["qa_pre"]["TiltDeg"])
        history.append({"theta": theta, "residual_tilt": round(tilt, 4), "P": cand["params"]["P"], "fails": cand["fails_rank"]})
        if best is None or _qa_rank(cand["fails_rank"], cand["qa_pre"]) < _qa_rank(best["fails_rank"], best["qa_pre"]):
            if best is not None:
                best.pop("master", None)
            best = cand
        else:
            cand.pop("master", None)
        if abs(tilt) < 0.5 * STRIPE_TILT_MAX:
            break
        if prev is None or abs(tilt - prev[1]) < 1e-6:
            step = -tilt
        else:
            step = -tilt * (theta - prev[0]) / (tilt - prev[1])
        step = float(np.clip(step, -STRIPE_TILT_STEP_MAX, STRIPE_TILT_STEP_MAX))
        prev = (theta, tilt)
        theta = round(float(np.clip(theta + step, -MAX_STRIPE_DEG, MAX_STRIPE_DEG)), 4)
        gc.collect()
    assert best is not None
    best["params"]["pre_rot90"] = rot90
    best["params"]["stripe_feature"] = feature
    best["params"]["tilt_refinement"] = history
    return best


# ---------------------------------------------------------------------------
# Export
# ---------------------------------------------------------------------------
def _encode_jpeg(u8: np.ndarray, quality: int) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(u8).save(
        buf, format="JPEG", quality=quality, subsampling=0, comment=JPEG_MARKER
    )
    return buf.getvalue()


def _thumb(master: np.ndarray, footprint: int) -> np.ndarray:
    crop = _center_crop(master, footprint)
    side = crop.shape[0]
    return np.clip(_resize_float(crop, THUMB_SIZE, THUMB_SIZE, box=(0, 0, side, side)), 0, 255)


def _contact_sheet(orig_center: np.ndarray, out: np.ndarray) -> np.ndarray:
    """900x450: left = original center 512 tiled 3x3, right = output tiled 3x3."""
    before = np.clip(_resize_float(orig_center, CONTACT_CELL, CONTACT_CELL), 0, 255)
    after = wrap_lanczos_resize(out, CONTACT_CELL)
    side = 3 * CONTACT_CELL
    canvas = np.zeros((side, 2 * side, 3), dtype=np.float32)
    canvas[:, :side] = np.tile(before, (3, 3, 1))
    canvas[:, side:] = np.tile(after, (3, 3, 1))
    return _to_u8(canvas)


# ---------------------------------------------------------------------------
# 2-axis wrap harmonic nuller (final post-tile step) + JPEG-closed-loop export
# ---------------------------------------------------------------------------
_LUMA64 = np.array([0.2126, 0.7152, 0.0722], dtype=np.float64)
# JFIF RGB -> YCbCr (the space libjpeg quantizes in)
_YCC_FROM_RGB = np.array(
    [[0.299, 0.587, 0.114], [-0.168735892, -0.331264108, 0.5], [0.5, -0.418687589, -0.081312411]]
)
_RGB_FROM_YCC = np.linalg.inv(_YCC_FROM_RGB)


def _to_lin64(v255: np.ndarray) -> np.ndarray:
    """sRGB-encoded 0..255 -> linear light 0..1 (float64, no clipping of the band math)."""
    x = np.clip(np.asarray(v255, dtype=np.float64), 0.0, 255.0) / 255.0
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def _lin_slope64(v255: np.ndarray) -> np.ndarray:
    """d(linear light) / d(encoded 8-bit level)."""
    x = np.clip(np.asarray(v255, dtype=np.float64), 0.0, 255.0) / 255.0
    return np.where(x <= 0.04045, 1.0 / 12.92, 2.4 / 1.055 * ((x + 0.055) / 1.055) ** 1.4) / 255.0


def _lin_profile_levels(p_lin: np.ndarray) -> np.ndarray:
    """
    (n, 3) linear-light mean profile -> encoded-equivalent 8-bit levels,
    linearised at each channel's mean tone. (Re-encoding every row mean on its
    own would fold the thread-row tone curve into the low band.)
    """
    m = p_lin.mean(axis=0)
    enc_m = 255.0 * np.where(m <= 0.0031308, 12.92 * m, 1.055 * np.power(np.maximum(m, 1e-12), 1.0 / 2.4) - 0.055)
    return enc_m[None, :] + (p_lin - m[None, :]) / np.maximum(_lin_slope64(enc_m), 1e-12)[None, :]


def _deband2_axis_weight(n: int, k_full: int, rolloff: int = DEBAND2_ROLLOFF) -> np.ndarray:
    """rfft weights: 1 on harmonics 1..k_full, raised-cosine rolloff over the next `rolloff` bins."""
    nf = n // 2 + 1
    wgt = np.zeros(nf, dtype=np.float64)
    if k_full <= 0:
        return wgt
    k = np.arange(nf)
    wgt[(k >= 1) & (k <= k_full)] = 1.0
    for r in range(1, rolloff + 1):
        idx = k_full + r
        if idx < nf:
            wgt[idx] = 0.5 * (1.0 + math.cos(math.pi * r / (rolloff + 1)))
    return wgt


def _deband2_band(p: np.ndarray, wgt: np.ndarray) -> np.ndarray:
    return np.fft.irfft(np.fft.rfft(p - p.mean()) * wgt, n=p.size)


def _deband2_lowpass(p: np.ndarray, k_cut: int) -> np.ndarray:
    f = np.fft.rfft(p)
    f[k_cut + 1 :] = 0.0
    return np.fft.irfft(f, n=p.size)


def _deband2_measure(img: np.ndarray, ky_max: int, kx_max: int) -> dict[str, Any]:
    """
    Residual tile-harmonic banding: the hard 1..k band of the row / column
    means, per R, G, B and luma, peak-to-peak and std in 8-bit levels, in the
    two spaces a renderer can average texels in:
      enc  sRGB-encoded means (2D canvas / <img> scaling; the perceptual metric)
      lin  linear-light means in encoded-equivalent levels (WebGL: three.js
           decodes sRGB textures to linear before mip-mapping and filtering)
    """
    enc = np.asarray(img, dtype=np.float64)
    lin = _to_lin64(enc)
    out: dict[str, Any] = {}
    for space, src in (("lin", lin), ("enc", enc)):
        ptp_max = std_max = 0.0
        for axis, k, name in ((1, ky_max, "rows"), (0, kx_max, "cols")):
            p = src.mean(axis=axis)  # (n, 3)
            if space == "lin":
                p = _lin_profile_levels(p)
            w = _deband2_axis_weight(p.shape[0], k, 0)
            vals = []
            for prof in (p[:, 0], p[:, 1], p[:, 2], p @ _LUMA64):
                b = _deband2_band(prof, w)
                vals.append((float(np.ptp(b)), float(b.std())))
            out[f"{space}_{name}"] = {
                "ptp_RGBL": [round(v[0], 3) for v in vals],
                "std_RGBL": [round(v[1], 4) for v in vals],
            }
            ptp_max = max(ptp_max, max(v[0] for v in vals))
            std_max = max(std_max, max(v[1] for v in vals))
        out[f"{space}_ptp_max"] = round(ptp_max, 4)
        out[f"{space}_std_max"] = round(std_max, 4)
    return out


class _Deband2Field:
    """
    Wrap-periodic, band-limited affine field per channel on encoded sRGB levels:

        E' = m + exp(a0 + a_r(y) + a_c(x)) * (E - m) + b_r(y) + b_c(x) + b0

    The offsets b_* null the 1..k band of the encoded row / column means. The
    contrast gains a_* null the same band of the linear-light means: on a
    two-tone weave a row whose encoded mean is flat still averages to a band
    in linear light when its light/dark thread contrast differs from its
    neighbours, so the gain levels that contrast instead of shifting the tone.
    b0 locks each channel's linear-light mean (color) and a0 locks the tile's
    high-frequency energy (weave sharpness). All fields are smooth
    (<= k_max + rolloff cycles per tile), so thread-scale structure is only
    ever scaled by a slowly varying factor inside DEBAND2_GAIN_CLAMP.
    """

    def __init__(self, src_enc: np.ndarray, ky_max: int, kx_max: int, rolloff: int = DEBAND2_ROLLOFF):
        self.src = np.asarray(src_enc, dtype=np.float64)
        self.h, self.w = self.src.shape[:2]
        self.k = (ky_max, kx_max)
        self.rolloff = rolloff
        self.wgt = (
            _deband2_axis_weight(self.h, ky_max, rolloff),
            _deband2_axis_weight(self.w, kx_max, rolloff),
        )
        self.m = self.src.mean(axis=(0, 1))
        self.target_lin = _to_lin64(self.src).mean(axis=(0, 1))
        self.a = [np.zeros((3, self.h)), np.zeros((3, self.w))]
        self.b = [np.zeros((3, self.h)), np.zeros((3, self.w))]
        self.b0 = np.zeros(3)
        self.a0 = 0.0
        # secant step control per (axis, channel): [encoded step, linear step]
        self.step = [[[1.0, 1.0] for _ in range(3)] for _ in range(2)]
        self.prev: list[list[Any]] = [[None] * 3 for _ in range(2)]

    def apply(self) -> np.ndarray:
        out = np.empty_like(self.src)
        for c in range(3):
            g = np.exp(self.a0 + self.a[0][c][:, None] + self.a[1][c][None, :])
            out[..., c] = (
                self.m[c]
                + g * (self.src[..., c] - self.m[c])
                + self.b[0][c][:, None]
                + self.b[1][c][None, :]
                + self.b0[c]
            )
        return np.clip(out, 0.0, 255.0, out=out)

    def update(self, img: np.ndarray, secant: bool = False) -> None:
        """
        One Newton step from the residual bands measured on `img` (the float
        tile, or the JPEG-decoded export when closing the loop). With `secant`
        the step of each (axis, channel, space) is rescaled by how much of the
        previous residual survived the previous step, which damps the JPEG
        DC-lattice / chroma-rounding limit cycle instead of chasing it.
        """
        img = np.asarray(img, dtype=np.float64)
        lo_a, hi_a = math.log(DEBAND2_GAIN_CLAMP[0]), math.log(DEBAND2_GAIN_CLAMP[1])
        for c in range(3):
            e = img[..., c]
            lin = _to_lin64(e)
            slope = _lin_slope64(e)
            d = e - self.m[c]
            for ax, n in ((0, self.h), (1, self.w)):  # ax 0 = rows (mean over x), ax 1 = columns
                k = self.k[ax]
                if k <= 0:
                    continue
                mean_ax = 1 - ax
                wgt = self.wgt[ax]
                kc = k + self.rolloff
                wide = _deband2_axis_weight(n, kc, 0)
                pe, pl = e.mean(axis=mean_ax), lin.mean(axis=mean_ax)
                s_row = slope.mean(axis=mean_ax)
                d_row = d.mean(axis=mean_ax)
                # d(linear mean)/d(offset) and d(linear mean)/d(log contrast gain), smoothed
                s_sm = _deband2_lowpass(s_row, kc)
                cov_sm = _deband2_lowpass((slope * d).mean(axis=mean_ax) - s_row * d_row, kc)
                re, rl = _deband2_band(pe, wgt), _deband2_band(pl, wgt)
                step = self.step[ax][c]
                prev = self.prev[ax][c]
                if secant:
                    if prev is not None:
                        for i, (cur, old) in enumerate(((re, prev[0]), (rl, prev[1]))):
                            den = float(old @ old)
                            if den > 1e-18:
                                rho = float(cur @ old) / den
                                step[i] = float(np.clip(step[i] / max(1.0 - rho, 0.2), 0.3, 1.5))
                    self.prev[ax][c] = (re.copy(), rl.copy())
                se, sl = (step[0], step[1]) if secant else (1.0, 1.0)
                cov_ref = float(cov_sm.mean())
                da = -(sl * rl - s_sm * se * re) * cov_sm / (cov_sm**2 + (1e-3 * cov_ref) ** 2)
                da = _deband2_band(da, wide)
                a_new = np.clip(self.a[ax][c] + da, lo_a, hi_a)
                da = a_new - self.a[ax][c]
                self.a[ax][c] = a_new
                db = -se * re - _deband2_lowpass(d_row, kc) * da
                self.b[ax][c] = np.clip(
                    self.b[ax][c] + _deband2_band(db, wide), -DEBAND2_OFFSET_CLAMP, DEBAND2_OFFSET_CLAMP
                )
            self.b0[c] -= (float(lin.mean()) - self.target_lin[c]) / max(float(slope.mean()), 1e-9)

    def info(self) -> dict[str, Any]:
        g = np.exp(np.concatenate([self.a[0].ravel(), self.a[1].ravel()]))
        b = np.concatenate([self.b[0].ravel(), self.b[1].ravel()])
        return {
            "contrast_gain_range": [round(float(g.min()), 4), round(float(g.max()), 4)],
            "offset_range": [round(float(b.min()), 3), round(float(b.max()), 3)],
            "global_contrast": round(math.exp(self.a0), 5),
            "mean_offset_rgb": [round(float(v), 4) for v in self.b0],
        }


def _deband_2axis_perceptual_wrap(
    rgb: np.ndarray,
    ky_max: int,
    kx_max: int,
    rolloff: int = DEBAND2_ROLLOFF,
    seed: int = DEBAND2_SEED,
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Final post-tile step: null the tile-harmonic banding (row harmonics
    1..ky_max and column harmonics 1..kx_max, cosine rolloff over the next
    `rolloff` bins) of a toroidally seamless tile, per channel, without
    touching anything above the cutoff.

    The straight encoded-space projection (subtract the low band of the sRGB
    row / column means) leaves the linear-light means banded, and the Hub 32
    viewer filters in linear light (three.js sRGB texture -> linear -> mips),
    so on dark two-tone weaves it trades a 1.4-level band for a 6-7 level one
    in the render. This solves both spaces at once with _Deband2Field
    (offsets for the encoded means, contrast leveling for the linear-light
    means), and keeps the mean color and the high-frequency weave energy
    locked to the input.

    The float result is exact to ~0.01 level; 8-bit rounding + JPEG q92 put
    0.2-0.6 levels back (DC lattice 0.375 level, decoder chroma rounding), so
    export it with _encode_jpeg_debanded, which closes the loop on the
    decoded bytes and applies the block dither (`seed`). No noise is added
    here.
    """
    src = np.asarray(rgb, dtype=np.float64)
    ref = src.astype(np.float32)
    field = _Deband2Field(src, ky_max, kx_max, rolloff)
    for _ in range(DEBAND2_WARM_ITERS):
        cur = field.apply()
        field.update(cur)
        field.a0 -= 0.5 * math.log(max(_sharpness_ratio(cur.astype(np.float32), ref), 1e-6))
    out = field.apply()
    before, after = _deband2_measure(src, ky_max, kx_max), _deband2_measure(out, ky_max, kx_max)
    info: dict[str, Any] = {
        "ky_max": ky_max,
        "kx_max": kx_max,
        "rolloff": rolloff,
        "seed": seed,
        "warm_iters": DEBAND2_WARM_ITERS,
        "band_ptp_before": {"lin": before["lin_ptp_max"], "enc": before["enc_ptp_max"]},
        "band_ptp_float": {"lin": after["lin_ptp_max"], "enc": after["enc_ptp_max"]},
        "band_before": before,
        **field.info(),
    }
    return out.astype(np.float32), info


def _jpeg_dc_step(quality: int) -> int:
    """Luma DC quantizer step PIL/libjpeg uses at this quality (8x the block-mean lattice)."""
    with Image.open(io.BytesIO(_encode_jpeg(np.zeros((16, 16, 3), dtype=np.uint8), quality))) as im:
        return int(im.quantization[0][0])


def _deband2_quantize(rgb: np.ndarray, seed: int, y_dc_step: int) -> np.ndarray:
    """
    Float tile -> uint8 with an 8x8 block dither in YCbCr: Y by +/- half a DC
    quantizer step (block mean), Cb/Cr by +/- DEBAND2_CHROMA_DITHER/2 levels.
    Plain rounding lets whole runs of blocks snap to the same DC lattice point
    (0.375 level at q92) and lets the decoder round block-flat chroma to
    integers (blue moves in 1.77-level steps), both of which re-create low
    harmonics; the block dither decorrelates them so the band means survive
    the encode. It is zero-mean, < 1 level, and fixed by `seed`.
    """
    rng = np.random.default_rng(seed)
    h, w = rgb.shape[:2]
    bh, bw = -(-h // 8), -(-w // 8)
    u = rng.random((bh, bw, 3)) - 0.5
    u *= np.array([y_dc_step / 8.0, DEBAND2_CHROMA_DITHER, DEBAND2_CHROMA_DITHER])
    off = np.repeat(np.repeat(u @ _RGB_FROM_YCC.T, 8, axis=0), 8, axis=1)[:h, :w]
    return np.clip(np.rint(np.asarray(rgb, dtype=np.float64) + off), 0, 255).astype(np.uint8)


def _encode_jpeg_debanded(
    rgb: np.ndarray,
    ky_max: int,
    kx_max: int,
    rolloff: int = DEBAND2_ROLLOFF,
    seed: int = DEBAND2_SEED,
    quality: int = 92,
    sharp_ref: np.ndarray | None = None,
) -> tuple[bytes, np.ndarray, dict[str, Any]]:
    """
    JPEG export of a nulled tile with the encoder in the loop: quantize ->
    encode -> decode -> measure the residual bands on the decoded bytes ->
    Newton update (secant step control) -> repeat. Every iteration encodes
    from the float tile, so the output is a single JPEG generation; the best
    iteration is returned as (jpeg bytes, decoded uint8, info).

    `sharp_ref` is the tile whose high-frequency energy the export is locked
    to (default: `rgb`).
    """
    ref = np.asarray(rgb if sharp_ref is None else sharp_ref, dtype=np.float32)
    field = _Deband2Field(rgb, ky_max, kx_max, rolloff)
    y_step = _jpeg_dc_step(quality)
    best: tuple[bytes, np.ndarray, dict[str, Any], int, float, float] | None = None
    history: list[list[float]] = []
    for it in range(DEBAND2_MAX_ITERS):
        data = _encode_jpeg(_deband2_quantize(field.apply(), seed, y_step), quality)
        with Image.open(io.BytesIO(data)) as im:
            dec = np.asarray(im.convert("RGB"), dtype=np.uint8)
        m = _deband2_measure(dec, ky_max, kx_max)
        sharp = _sharpness_ratio(dec.astype(np.float32), ref)
        worst = max(m["lin_ptp_max"], m["enc_ptp_max"])
        history.append([m["lin_ptp_max"], m["enc_ptp_max"], round(sharp, 5)])
        if best is None or worst < best[4]:
            best = (data, dec, m, it, worst, sharp)
        if worst <= DEBAND2_TOL_PTP and abs(sharp - 1.0) <= DEBAND2_TOL_SHARP:
            break
        field.update(dec, secant=True)
        field.a0 -= 0.5 * math.log(max(sharp, 1e-6))
    assert best is not None
    data, dec, m, it, _, sharp = best
    info: dict[str, Any] = {
        "quality": quality,
        "iters": len(history),
        "best_iter": it,
        "history_lin_enc_sharp": history,
        "y_dc_step": y_step,
        "chroma_dither_levels": DEBAND2_CHROMA_DITHER,
        "sharpness_vs_ref": round(sharp, 5),
        "band": m,
        "trim": field.info(),
    }
    return data, dec, info


def _deband2_gate(info: dict[str, Any], de76: float, sharp: float) -> list[str]:
    """Hard gates of the nulled export (decoded bytes) against the tile that entered the nuller."""
    m = info["band"]
    fails: list[str] = []
    for space in ("lin", "enc"):
        if not m[f"{space}_ptp_max"] <= DEBAND2_BAND_PTP_MAX:
            fails.append(f"deband2 {space} band ptp {m[f'{space}_ptp_max']:.3f} > {DEBAND2_BAND_PTP_MAX}")
        if not m[f"{space}_std_max"] <= DEBAND2_BAND_STD_MAX:
            fails.append(f"deband2 {space} band std {m[f'{space}_std_max']:.4f} > {DEBAND2_BAND_STD_MAX}")
    if not de76 <= DEBAND2_DE76_MAX:
        fails.append(f"deband2 dE76 vs input {de76:.3f} > {DEBAND2_DE76_MAX}")
    if not DEBAND2_SHARP_RANGE[0] <= sharp <= DEBAND2_SHARP_RANGE[1]:
        fails.append(f"deband2 sharpness {sharp:.4f} outside {DEBAND2_SHARP_RANGE}")
    return fails


def _deband2_export(
    tile: np.ndarray, ky_max: int, kx_max: int, sharp_ref: np.ndarray
) -> tuple[bytes, np.ndarray, dict[str, Any], list[str]]:
    """
    Nuller + closed-loop JPEG export of one tile: (jpeg bytes, decoded uint8,
    params record, gate failures). `sharp_ref` is the un-nulled tile as it
    would have been exported (its decoded JPEG); color and sharpness gates
    compare against it.
    """
    nulled, info = _deband_2axis_perceptual_wrap(tile, ky_max, kx_max)
    data, dec, enc_info = _encode_jpeg_debanded(nulled, ky_max, kx_max, sharp_ref=sharp_ref)
    del nulled
    dec_f = dec.astype(np.float32)
    ref_f = np.asarray(sharp_ref, dtype=np.float32)
    de76 = float(
        np.linalg.norm(
            _linear_rgb_to_lab(_mean_linear_rgb(dec_f)) - _linear_rgb_to_lab(_mean_linear_rgb(ref_f))
        )
    )
    diff = np.abs(dec_f - ref_f)
    info.update(
        encode=enc_info,
        dE76_vs_input=round(de76, 4),
        sharpness_vs_input=enc_info["sharpness_vs_ref"],
        max_abs_px=float(diff.max()),
        mean_abs_px=round(float(diff.mean()), 4),
        gates={
            "band_ptp_le": DEBAND2_BAND_PTP_MAX,
            "band_std_le": DEBAND2_BAND_STD_MAX,
            "dE76_le": DEBAND2_DE76_MAX,
            "sharpness_range": list(DEBAND2_SHARP_RANGE),
        },
    )
    return data, dec, info, _deband2_gate(enc_info, de76, enc_info["sharpness_vs_ref"])


# ---------------------------------------------------------------------------
# Per-SKU driver
# ---------------------------------------------------------------------------
def process_sku(
    sku: str,
    enforce_qa: bool,
    run3: bool = False,
    run4: bool = False,
    *,
    source: tuple[Path, str] | None = None,
    force_native_scale: bool = False,
    vignette_trim: bool = False,
    n_cycles: int | None = None,
    run4_action: str | None = None,
    ref_override: np.ndarray | None = None,
    deband2: bool | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    src, src_kind = source or resolve_source(sku)
    routed = ROUTE[sku]
    log(f"[hub32] {sku}: {routed} <- {src} ({src_kind})")
    work, load_info = load_working(
        src, src_kind, routed, force_native_scale=force_native_scale, vignette_trim=vignette_trim
    )
    if run4 and vignette_trim:
        log(f"[hub32-run4] {sku}: vignette trim {load_info.get('vignette_trim')}")
    if (run3 or run4) and sku in ("FAB-POS-SAP", "FAB-SHE-LIN"):
        short = int(min(work.shape[:2]))
        load_info["run3_work_short_side"] = short
        load_info["run3_work_short_side_ok"] = short >= RUN3_MIN_WORK_SHORT_SIDE
        if short < RUN3_MIN_WORK_SHORT_SIDE:
            log(f"[hub32-run3] {sku}: WARN working short side {short} < {RUN3_MIN_WORK_SHORT_SIDE}")
    reroute = None
    if routed == MODE_SOLID and src_kind == "highrez":
        sig = _stripe_signal(work)
        load_info["stripe_signal"] = sig
        if sig["is_stripe"]:
            reroute = "solid routing overridden: strong 1D column periodicity (printed stripe)"
            log(f"[hub32] {sku}: {reroute}")
            work, load_info2 = load_working(src, src_kind, MODE_STRIPE)
            load_info2["stripe_signal"] = sig
            load_info = load_info2
    orig_center = np.array(_center_crop(work, 512), dtype=np.float32)

    if routed == MODE_STRIPE or reroute:
        res = run_stripe(sku, work, run3=run3, run4=run4, n_override=n_cycles)
    else:
        res = run_toroidal(
            sku,
            work,
            routed,
            src_kind,
            allow_reexport=not load_info.get("trimmed", False),
            run3=run3,
            run4=run4,
            ref_override=ref_override,
        )
    del work
    gc.collect()

    # run3/run4: wrap-periodic row deband + TB edge match on final tile for banding SKUs
    deband_skus = ROW_DEBAND_SKUS_RUN4 if run4 else ROW_DEBAND_SKUS
    if (run3 or run4) and sku in deband_skus and sku not in ROW_DEBAND_EXCLUDE and res["mode"] != MODE_STRIPE:
        out2, wrap_db = _row_deband_1d_wrap(res["out"])
        if sku == "FAB-CAN-BLA":
            out2, tb_fix = _match_tb_wrap_luma(out2)
            wrap_db["tb_wrap"] = tb_fix
        res["out"] = out2
        res["params"]["row_deband_wrap"] = wrap_db
        log(f"[hub32-run3] {sku}: post-tile wrap deband {wrap_db}")

    if run4 and sku in RUN4_UNSHARP:
        radius, amount = RUN4_UNSHARP[sku]
        if sku == "FAB-SHE-LIN" and not load_info.get("native_scale"):
            amount = RUN4_SHE_LIN_UNSHARP_SCALED
        res["out"] = _unsharp_linear(res["out"], radius, amount)
        res["params"]["unsharp_linear"] = {"radius": radius, "amount": amount, "ring_clamp": RUN4_UNSHARP_RING_CLAMP}
        log(f"[hub32-run4] {sku}: unsharp_linear radius={radius} amount={amount}")

    if ref_override is not None:
        # deband / unsharp ran after _finalize; hard re-lock to the reference color last
        res["out"] = _relock_mean(res["out"], res["ref_lin"])
        res["params"]["color_ref"] = "live_v1816_mean_linear_rgb"

    # Final post-tile step (--deband2): 2-axis wrap harmonic nuller with the
    # JPEG encoder in the loop. Stripe tiles and SKUs without a cutoff keep the
    # plain export.
    deband2_fails: list[str] = []
    deband2_cut = None
    if (DEBAND2_FINAL_STEP if deband2 is None else deband2) and res["mode"] != MODE_STRIPE:
        deband2_cut = DEBAND2_CUTOFFS.get(sku)
    if deband2_cut:
        tex_bytes, dec_u8, db2, deband2_fails = _deband2_export(
            res["out"], deband2_cut[0], deband2_cut[1], _jpeg_roundtrip(res["out"])
        )
        decoded = dec_u8.astype(np.float32)
        del dec_u8
        res["params"]["deband_2axis"] = db2
        log(
            f"[hub32-deband2] {sku}: k=({deband2_cut[0]},{deband2_cut[1]}) band ptp lin/enc "
            f"{db2['band_ptp_before']['lin']:.3f}/{db2['band_ptp_before']['enc']:.3f} -> "
            f"{db2['encode']['band']['lin_ptp_max']:.3f}/{db2['encode']['band']['enc_ptp_max']:.3f} "
            f"(iters {db2['encode']['iters']}, dE {db2['dE76_vs_input']}, sharp {db2['sharpness_vs_input']})"
        )
    else:
        tex_bytes = _encode_jpeg(_to_u8(res["out"]), 92)
        with Image.open(io.BytesIO(tex_bytes)) as im:
            decoded = np.asarray(im.convert("RGB"), dtype=np.float32)

    run3_info: dict[str, Any] = {}
    if run3 and not run4 and sku == "FAB-SHE-LIN":
        bpath = BACKUP_TEXTURE_DIR / f"{sku}.jpg"
        if bpath.is_file():
            with Image.open(bpath) as im:
                old = np.asarray(im.convert("RGB"), dtype=np.float32)
            ratio = _sharpness_ratio(decoded, old)
            del old
            meas = _backup_lp16_and_border(bpath)
            run3_info = {
                "sharpness_ratio_vs_backup": round(ratio, 4),
                "sharpness_min": SHE_LIN_SHARP_MIN,
                "backup_measure": {k: v for k, v in meas.items() if k != "seam"},
            }
            log(f"[hub32-run3] {sku}: sharpness new/backup = {ratio:.3f} (min {SHE_LIN_SHARP_MIN})")
            if (
                ratio < SHE_LIN_SHARP_MIN
                and max(meas["LP16_LR"], meas["LP16_TB"]) <= RUN3_WRAP_LP16_TARGET
                and not meas["has_border_ring"]
            ):
                log(f"[hub32-run3] {sku}: action=she_lin_soft_revert_backup (soft output discarded)")
                del res, decoded
                gc.collect()
                return _copy_backup_bytes(sku, "she_lin_soft_revert_backup", extra=run3_info)
        else:
            log(f"[hub32-run3] {sku}: WARN backup {bpath} missing; keeping reprocessed output")
    qa, failures = evaluate_qa(
        sku, res["mode"], decoded, res["ef"], res["tile_shape"], res["ref_lin"], res.get("stripe"), res.get("box", (None, None))
    )
    if deband2_fails:
        log(f"[hub32-deband2] {sku}: gate failures {deband2_fails}")
        failures = failures + deband2_fails
    run4_info: dict[str, Any] = {}
    if run4:
        if run3_info:
            raise AssertionError("run4 must never take a run3 backup-revert branch")
        run4_info, run4_fails = _run4_gate(sku, decoded, qa, res["mode"], res.get("box", (None, None)))
        tile_in, tile_meas = _run4_tile_inches(sku, res, load_info)
        run4_info.update(tileInches=tile_in, tileInches_measured=tile_meas)
        if sku in LEGACY_RUN4:
            color = _legacy_color_report(sku, decoded)
            run4_info["color"] = color
            log(f"[hub32-run4] {sku}: color {color}")
            if color.get("dE76_vs_live") is not None and color["dE76_vs_live"] > LEGACY_LIVE_DE_MAX:
                run4_fails.append(f"run4 dE76_vs_live {color['dE76_vs_live']:.2f} > {LEGACY_LIVE_DE_MAX}")
        if run4_fails:
            log(f"[hub32-run4] {sku}: gate failures {run4_fails}")
        failures = failures + run4_fails
    thumb_bytes = _encode_jpeg(_to_u8(_thumb(res["master"], res["footprint"])), 90)
    res.pop("master", None)

    CONTACT_DIR.mkdir(parents=True, exist_ok=True)
    contact_path = CONTACT_DIR / f"{sku}-before-after.jpg"
    contact_path.write_bytes(_encode_jpeg(_contact_sheet(orig_center, decoded), 90))

    passed = not failures
    tex_path = TEXTURE_DIR / f"{sku}.jpg"
    thumb_path = THUMB_DIR / f"{sku}.jpg"
    written = passed or not enforce_qa
    if written:
        TEXTURE_DIR.mkdir(parents=True, exist_ok=True)
        THUMB_DIR.mkdir(parents=True, exist_ok=True)
        tex_path.write_bytes(tex_bytes)
        thumb_path.write_bytes(thumb_bytes)

    record = {
        "sku": sku,
        "mode_routed": routed,
        "mode_final": res["mode"],
        "reroute_reason": reroute,
        "source": {"path": str(src), "kind": src_kind, **load_info},
        "params": res["params"],
        "attempts": res["attempts"],
        "qa": {k: (round(v, 5) if isinstance(v, float) else v) for k, v in qa.items()},
        "qa_failures": failures,
        "qa_pass": passed,
        "outputs": {
            "texture": str(tex_path) if written else None,
            "thumb": str(thumb_path) if written else None,
            "contact_sheet": str(contact_path),
            "contact_sheet_size": [6 * CONTACT_CELL, 3 * CONTACT_CELL],
            "written": written,
            "texture_bytes": len(tex_bytes),
            "jpeg": {"quality": 92, "subsampling": 0, "size": OUT_SIZE},
        },
        "elapsed_s": round(time.perf_counter() - t0, 2),
    }
    if run3:
        record["run3_action"] = _run3_reprocess_label(sku)
        if run3_info:
            record["run3"] = run3_info
    if run4:
        record["run4_action"] = run4_action or "reprocess"
        record["run4"] = run4_info
        record["tileInches"] = run4_info["tileInches"]
        if written:
            record["outputs"]["texture_sha256"] = hashlib.sha256(tex_bytes).hexdigest()
    del res, decoded
    gc.collect()
    return record


# ---------------------------------------------------------------------------
# processor-run3 (--run3): deterministic cohort dispatch
# ---------------------------------------------------------------------------
def _assert_fabric_sku(sku: str) -> None:
    if sku.startswith(("DKT-", "PWD-")) or sku not in ALL_SKUS:
        raise ValueError(f"run3 refuses non-fabric SKU {sku!r}")


def _run3_reprocess_label(sku: str) -> str:
    return {
        "FAB-CAN-NAV": "reprocess_row_deband",
        "FAB-CAN-BLA": "reprocess_row_deband",
        "FAB-MET-CLO": "reprocess_row_deband",
        "FAB-POS-SAP": "reprocess_pos_sap_wide_blend",
        "FAB-SHE-LIN": "reprocess_she_lin_interior",
        "FAB-RIT-NEC": "reprocess_rit_nec_ros_scale",
    }.get(sku, "reprocess")


def _backup_lp16_and_border(path: Path) -> dict[str, Any]:
    """
    LP16 LR/TB seam metrics of a backup JPEG plus a ring check. The ring
    decision is RadialSwingPct >= RADIAL_SWING_FAIL_PCT; the 3% edge-strip
    deviations are kept as diagnostics only.
    """
    with Image.open(path) as im:
        arr = np.asarray(im.convert("RGB"), dtype=np.float32)
    h, w = arr.shape[:2]
    sm = _seam_metrics(arr, {}, (h, w))
    y = _luma(arr)
    s = max(2, int(round(RUN3_RING_FRAC * min(h, w))))
    center = max(float(y[h // 4 : h - h // 4, w // 4 : w - w // 4].mean()), 1e-6)
    ring_n = h * w - (h - 2 * s) * (w - 2 * s)
    ring = (float(y.sum(dtype=np.float64)) - float(y[s : h - s, s : w - s].sum(dtype=np.float64))) / ring_n
    sides = {
        "top": float(y[:s].mean()),
        "bottom": float(y[h - s :].mean()),
        "left": float(y[:, :s].mean()),
        "right": float(y[:, w - s :].mean()),
    }
    ring_dev = ring / center - 1.0
    side_dev = max(abs(v / center - 1.0) for v in sides.values())
    strip_flag = abs(ring_dev) > RUN3_RING_THRESH or side_dev > RUN3_RING_SIDE_THRESH
    rad = _measure_radial_swing(arr)
    return {
        "LP16_LR": float(sm["LP16_LR_mean"]),
        "LP16_TB": float(sm["LP16_TB_mean"]),
        "RadialSwingPct": rad["RadialSwingPct"],
        "RadialSwingRawPct": _measure_radial_swing(arr, lowpass=False)["RadialSwingPct"],
        "has_border_ring": bool(rad["RadialSwingPct"] >= RADIAL_SWING_FAIL_PCT),
        "ring_dev": round(ring_dev, 4),
        "max_side_dev": round(side_dev, 4),
        "strip_ring_flag_diagnostic": bool(strip_flag),
        "strip_px": s,
        "seam": sm,
    }


def _hf_energy(rgb: np.ndarray) -> float:
    y = _luma(rgb)
    return float(np.var(y - gaussian_filter(y, 2.0, mode="wrap")))


def _sharpness_ratio(new_rgb: np.ndarray, old_rgb: np.ndarray) -> float:
    """High-frequency energy (var of luma minus gaussian sigma=2) New / Old."""
    new_a = np.asarray(new_rgb, dtype=np.float32)
    old_a = np.asarray(old_rgb, dtype=np.float32)
    if old_a.shape[:2] != new_a.shape[:2]:
        old_a = _resize_float(old_a, new_a.shape[1], new_a.shape[0])
    return _hf_energy(new_a) / max(_hf_energy(old_a), 1e-9)


def _rounded(d: dict[str, Any]) -> dict[str, Any]:
    return {k: (round(v, 5) if isinstance(v, float) else v) for k, v in d.items()}


def _copy_backup_bytes(sku: str, reason: str, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    """Byte-identical restore (shutil.copy2, no re-encode) of backup texture + thumb."""
    _assert_fabric_sku(sku)
    t0 = time.perf_counter()
    src_tex = BACKUP_TEXTURE_DIR / f"{sku}.jpg"
    src_thumb = BACKUP_THUMB_DIR / f"{sku}.jpg"
    if not src_tex.is_file():
        raise FileNotFoundError(f"backup texture missing: {src_tex}")
    dst_tex = TEXTURE_DIR / f"{sku}.jpg"
    dst_thumb = THUMB_DIR / f"{sku}.jpg"

    # "before" for the contact sheet = the texture being replaced (run2), if any.
    before_src = dst_tex if dst_tex.is_file() else src_tex
    with Image.open(before_src) as im:
        before = np.asarray(im.convert("RGB"), dtype=np.float32)
    orig_center = np.array(_center_crop(before, 512), dtype=np.float32)
    del before

    TEXTURE_DIR.mkdir(parents=True, exist_ok=True)
    THUMB_DIR.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src_tex, dst_tex)
    if src_tex.read_bytes() != dst_tex.read_bytes():
        raise RuntimeError(f"byte mismatch after copy: {dst_tex}")
    thumb_copied = src_thumb.is_file()
    if thumb_copied:
        shutil.copy2(src_thumb, dst_thumb)
        if src_thumb.read_bytes() != dst_thumb.read_bytes():
            raise RuntimeError(f"byte mismatch after copy: {dst_thumb}")
    else:
        log(f"[hub32-run3] {sku}: WARN backup thumb missing: {src_thumb}")

    meas = _backup_lp16_and_border(dst_tex)
    sm = meas.pop("seam")
    contact_path = CONTACT_DIR / f"{sku}-before-after.jpg"
    contact_written = False
    try:
        with Image.open(dst_tex) as im:
            dec = np.asarray(im.convert("RGB"), dtype=np.float32)
        CONTACT_DIR.mkdir(parents=True, exist_ok=True)
        contact_path.write_bytes(_encode_jpeg(_contact_sheet(orig_center, dec), 90))
        contact_written = True
    except Exception as exc:  # contact sheet is best-effort; the byte copy already succeeded
        log(f"[hub32-run3] {sku}: WARN contact sheet failed: {exc}")

    params: dict[str, Any] = {"path": "backup_byte_copy", "reason": reason, "backup_measure": _rounded(meas)}
    if extra:
        params.update(extra)
    tex_bytes = dst_tex.read_bytes()
    log(f"[hub32-run3] {sku}: action={reason} (byte copy; LP16 {meas['LP16_LR']:.3f}/{meas['LP16_TB']:.3f})")
    return {
        "sku": sku,
        "mode_routed": ROUTE[sku],
        "mode_final": ROUTE[sku],
        "reroute_reason": None,
        "source": {"path": str(src_tex), "kind": "backup_pre_v1817"},
        "params": params,
        "attempts": [],
        "qa": {k: round(v, 5) for k, v in sm.items()},
        "qa_failures": [],
        "qa_pass": True,
        "outputs": {
            "texture": str(dst_tex),
            "thumb": str(dst_thumb) if thumb_copied else None,
            "contact_sheet": str(contact_path) if contact_written else None,
            "contact_sheet_size": [6 * CONTACT_CELL, 3 * CONTACT_CELL],
            "written": True,
            "texture_bytes": len(tex_bytes),
            "texture_sha256": hashlib.sha256(tex_bytes).hexdigest(),
            "byte_copy": True,
        },
        "run3_action": reason,
        "elapsed_s": round(time.perf_counter() - t0, 2),
    }


def _preserve_run2(sku: str, note: str | None = None, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    """Keep the run2 texture/thumb untouched; carry its QA record forward (no file writes)."""
    _assert_fabric_sku(sku)
    t0 = time.perf_counter()
    tex_path = TEXTURE_DIR / f"{sku}.jpg"
    prev: Any = None
    if METRICS_PATH.is_file():
        try:
            prev = json.loads(METRICS_PATH.read_text(encoding="utf-8")).get("skus", {}).get(sku)
        except (json.JSONDecodeError, OSError) as exc:
            log(f"[hub32-run3] {sku}: WARN unreadable metrics.json: {exc}")
    if isinstance(prev, dict) and "error" not in prev and prev.get("qa"):
        rec = json.loads(json.dumps(prev))
        rec["run3_prev_qa_pass"] = prev.get("qa_pass")
        rec["run3_prev_qa_failures"] = prev.get("qa_failures", [])
        outputs = dict(rec.get("outputs") or {})
    else:
        qa: dict[str, Any] = {}
        if tex_path.is_file():
            with Image.open(tex_path) as im:
                arr = np.asarray(im.convert("RGB"), dtype=np.float32)
            qa = _rounded(_seam_metrics(arr, {}, arr.shape[:2]))
        else:
            log(f"[hub32-run3] {sku}: WARN no run2 texture at {tex_path}")
        rec = {
            "sku": sku,
            "mode_routed": ROUTE[sku],
            "mode_final": ROUTE[sku],
            "reroute_reason": None,
            "source": {"path": str(tex_path), "kind": "run2_preserved"},
            "params": {},
            "attempts": [],
            "qa": qa,
        }
        outputs = {"texture": str(tex_path) if tex_path.is_file() else None}
    outputs["written"] = False
    rec.update(
        sku=sku,
        qa_failures=[],
        qa_pass=True,
        outputs=outputs,
        run3_action="preserve_run2",
        elapsed_s=round(time.perf_counter() - t0, 2),
    )
    if note:
        rec["run3_note"] = note
    if extra:
        rec["run3"] = extra
    log(f"[hub32-run3] {sku}: action=preserve_run2" + (f" ({note})" if note else ""))
    return rec


def _fix_pos_sap_run3b(enforce_qa: bool) -> dict[str, Any]:
    """run3b: never keep highrez run2 87726c29 — backup byte-copy or backup-toroidal."""
    sku = "FAB-POS-SAP"
    bpath = BACKUP_TEXTURE_DIR / f"{sku}.jpg"
    if not bpath.is_file():
        raise FileNotFoundError(f"POS-SAP backup missing: {bpath}")
    meas = _backup_lp16_and_border(bpath)
    sm = meas["seam"]
    lp = max(meas["LP16_LR"], meas["LP16_TB"])
    seam = max(float(sm.get("SeamRatio_LR", 0.0)), float(sm.get("SeamRatio_TB", 0.0)))
    gate = {k: v for k, v in meas.items() if k != "seam"}
    if (not meas["has_border_ring"]) and lp <= 1.12 and seam <= 1.20:
        log(f"[hub32-run3] {sku}: action=group_b_hard_revert (backup gate LP16={lp:.3f} seam={seam:.3f})")
        return _copy_backup_bytes(sku, "group_b_hard_revert", extra={"pos_sap_gate": _rounded(gate)})

    # Branch B: toroidal from backup (bypass PV205096 highrez)
    t0 = time.perf_counter()
    log(f"[hub32-run3] {sku}: action=reprocess_pos_sap_from_backup_toroidal (ring/seam reject)")
    work, load_info = load_working(bpath, "processed_snapshot", MODE_SOLID)
    orig_center = np.array(_center_crop(work, 512), dtype=np.float32)
    res = run_toroidal(sku, work, MODE_SOLID, "processed_snapshot", allow_reexport=False, run3=True)
    del work
    gc.collect()
    tex_bytes = _encode_jpeg(_to_u8(res["out"]), 92)
    with Image.open(io.BytesIO(tex_bytes)) as im:
        decoded = np.asarray(im.convert("RGB"), dtype=np.float32)
    qa, failures = evaluate_qa(
        sku, res["mode"], decoded, res["ef"], res["tile_shape"], res["ref_lin"], res.get("stripe"), res.get("box", (None, None))
    )
    thumb_bytes = _encode_jpeg(_to_u8(_thumb(res["master"], res["footprint"])), 90)
    res.pop("master", None)
    CONTACT_DIR.mkdir(parents=True, exist_ok=True)
    contact_path = CONTACT_DIR / f"{sku}-before-after.jpg"
    contact_path.write_bytes(_encode_jpeg(_contact_sheet(orig_center, decoded), 90))
    passed = not failures
    written = passed or not enforce_qa
    tex_path = TEXTURE_DIR / f"{sku}.jpg"
    thumb_path = THUMB_DIR / f"{sku}.jpg"
    if written:
        TEXTURE_DIR.mkdir(parents=True, exist_ok=True)
        THUMB_DIR.mkdir(parents=True, exist_ok=True)
        tex_path.write_bytes(tex_bytes)
        thumb_path.write_bytes(thumb_bytes)
    record = {
        "sku": sku,
        "mode_routed": MODE_SOLID,
        "mode_final": res["mode"],
        "reroute_reason": None,
        "source": {"path": str(bpath), "kind": "processed_snapshot", **load_info},
        "params": res["params"],
        "attempts": res["attempts"],
        "qa": {k: (round(v, 5) if isinstance(v, float) else v) for k, v in qa.items()},
        "qa_failures": failures,
        "qa_pass": passed,
        "run3_action": "reprocess_pos_sap_from_backup_toroidal",
        "outputs": {
            "texture": str(tex_path) if written else None,
            "thumb": str(thumb_path) if written else None,
            "contact_sheet": str(contact_path),
            "contact_sheet_size": [6 * CONTACT_CELL, 3 * CONTACT_CELL],
            "written": written,
            "texture_bytes": len(tex_bytes),
            "jpeg": {"quality": 92, "subsampling": 0, "size": OUT_SIZE},
        },
        "elapsed_s": round(time.perf_counter() - t0, 2),
        "pos_sap_gate": _rounded(gate),
    }
    del res, decoded
    gc.collect()
    return record


def process_sku_run3(sku: str, enforce_qa: bool) -> dict[str, Any]:
    """Cohort dispatch for processor-run3 (see module constants for the cohorts)."""
    _assert_fabric_sku(sku)
    if sku == "FAB-POS-SAP":
        return _fix_pos_sap_run3b(enforce_qa)
    if sku in GROUP_B_HARD_REVERT:
        log(f"[hub32-run3] {sku}: action=group_b_hard_revert")
        return _copy_backup_bytes(sku, "group_b_hard_revert")
    if sku in LEGACY_PASS_THROUGH:
        bpath = BACKUP_TEXTURE_DIR / f"{sku}.jpg"
        try:
            meas = _backup_lp16_and_border(bpath)
        except FileNotFoundError:
            log(f"[hub32-run3] {sku}: WARN backup missing {bpath}")
            return _preserve_run2(sku, note="legacy backup missing")
        meas.pop("seam")
        lp = max(meas["LP16_LR"], meas["LP16_TB"])
        if lp <= LEGACY_PASS_LP16_MAX and not meas["has_border_ring"]:
            log(f"[hub32-run3] {sku}: action=legacy_pass_through_backup (max LP16 {lp:.3f}, no ring)")
            return _copy_backup_bytes(sku, "legacy_pass_through_backup", extra={"legacy_gate": _rounded(meas)})
        log(f"[hub32-run3] {sku}: legacy backup rejected (max LP16 {lp:.3f}, ring={meas['has_border_ring']})")
        return _preserve_run2(sku, note="legacy backup failed LP16/ring gate", extra={"backup_measure": _rounded(meas)})
    if sku in PRESERVE_RUN2:
        return _preserve_run2(sku)
    if sku in RUN3_REPROCESS:
        if sku in ROW_DEBAND_EXCLUDE:
            return _preserve_run2(sku, note="row-deband excluded")
        log(f"[hub32-run3] {sku}: action={_run3_reprocess_label(sku)}")
        return process_sku(sku, enforce_qa, run3=True)
    return _preserve_run2(sku, note="not in any run3 cohort")


# ---------------------------------------------------------------------------
# processor-run4 (--run4): radial-swing ring gate, no ring-carrying reverts
# ---------------------------------------------------------------------------
def _run4_tile_inches(sku: str, res: dict[str, Any], load_info: dict[str, Any]) -> tuple[float, float | None]:
    """(tileInches written to the record, physically measured inches or None)."""
    p = res["params"]
    measured: float | None = None
    if res["mode"] == MODE_STRIPE:
        n = int(p.get("n_cycles") or 0)
        if sku == "FAB-POS-SAP" and n:
            measured = round(n * POS_SAP_REPEAT_IN, 3)
    elif p.get("Tx") and p.get("Ty"):
        tile_px = 0.5 * (float(p["Tx"]) + float(p["Ty"]))
        if "inner_rect" in load_info:
            at_run1 = tile_px * HIGHREZ_SCALE / float(load_info.get("working_scale") or 1.0)
            measured = round(12.0 * at_run1 / HIGHREZ_PX_PER_12IN, 3)
        else:
            measured = round(12.0 * tile_px / LEGACY_PX_PER_12IN, 3)
    if sku in RUN4_TILE_INCHES_DEFAULT:
        return RUN4_TILE_INCHES_DEFAULT[sku], measured
    if sku == "FAB-POS-SAP" and measured is not None:
        return measured, measured
    if sku == "FAB-SHE-LIN" and measured is not None and load_info.get("native_scale"):
        lo, hi = SHE_LIN_TILE_INCHES_RANGE
        return round(float(np.clip(measured, lo, hi)), 3), measured
    if sku in LEGACY_RUN4 and measured is not None:
        return measured, measured
    return TILE_INCHES_FALLBACK, measured


def _current_texture_run4(sku: str) -> dict[str, Any]:
    """run4 gate on the texture currently on disk (no writes)."""
    path = TEXTURE_DIR / f"{sku}.jpg"
    with Image.open(path) as im:
        arr = np.asarray(im.convert("RGB"), dtype=np.float32)
    sm = _seam_metrics(arr, {}, arr.shape[:2])
    rad = _measure_radial_swing(arr)
    fails = _run4_extra_fails(sku, sm)
    if rad["RadialSwingPct"] >= RADIAL_SWING_FAIL_PCT:
        fails.append(f"run4 RadialSwingPct {rad['RadialSwingPct']:.3f} >= {RADIAL_SWING_FAIL_PCT}")
    return {
        "RadialSwingPct": rad["RadialSwingPct"],
        "LP16_LR": round(float(sm["LP16_LR_mean"]), 5),
        "LP16_TB": round(float(sm["LP16_TB_mean"]), 5),
        "fails": fails,
    }


def _preserve_run4(sku: str, action: str, note: str | None = None, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    rec = _preserve_run2(sku, note=note, extra=extra)
    rec["run4_action"] = action
    rec["tileInches"] = RUN4_TILE_INCHES_DEFAULT.get(sku, TILE_INCHES_FALLBACK)
    log(f"[hub32-run4] {sku}: action={action}" + (f" ({note})" if note else ""))
    return rec


def _live_reference(sku: str) -> Path | None:
    """Pinned live v1.8.16 texture for a legacy SKU (sha8-verified), else None."""
    want = LIVE_V1816_SHA8.get(sku)
    path = LIVE_V1816_DIR / f"{sku}.jpg"
    if not want or not path.is_file():
        return None
    got = hashlib.sha256(path.read_bytes()).hexdigest()[:8]
    if got != want:
        raise RuntimeError(f"live v1.8.16 reference {path} sha8 {got} != pinned {want}")
    return path


def _load_rgb(path: Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB"), dtype=np.float32)


def _legacy_color_report(sku: str, out: np.ndarray) -> dict[str, Any]:
    """Output mean Lab vs the live v1.8.16 texture mean and the backup 40-60% center."""
    lab_out = _linear_rgb_to_lab(_mean_linear_rgb(out))
    rep: dict[str, Any] = {"lab_out": [round(float(v), 2) for v in lab_out]}
    live = _live_reference(sku)
    if live is not None:
        lab_live = _linear_rgb_to_lab(_mean_linear_rgb(_load_rgb(live)))
        rep["lab_live"] = [round(float(v), 2) for v in lab_live]
        rep["dE76_vs_live"] = round(float(np.linalg.norm(lab_out - lab_live)), 3)
    else:
        rep["dE76_vs_live"] = None
    bpath = BACKUP_TEXTURE_DIR / f"{sku}.jpg"
    if bpath.is_file():
        b = _load_rgb(bpath)
        h, w = b.shape[:2]
        lab_bc = _linear_rgb_to_lab(_mean_linear_rgb(b[int(0.4 * h) : int(0.6 * h), int(0.4 * w) : int(0.6 * w)]))
        rep["lab_backup_center"] = [round(float(v), 2) for v in lab_bc]
        rep["dE76_vs_backup_center"] = round(float(np.linalg.norm(lab_out - lab_bc)), 3)
    return rep


def _copy_live_bytes(sku: str, live: Path, gate: dict[str, Any]) -> dict[str, Any]:
    """Byte-identical restore of the live v1.8.16 texture; thumb rendered from it."""
    _assert_fabric_sku(sku)
    t0 = time.perf_counter()
    dst_tex = TEXTURE_DIR / f"{sku}.jpg"
    dst_thumb = THUMB_DIR / f"{sku}.jpg"
    before = _load_rgb(dst_tex if dst_tex.is_file() else live)
    orig_center = np.array(_center_crop(before, 512), dtype=np.float32)
    del before
    TEXTURE_DIR.mkdir(parents=True, exist_ok=True)
    THUMB_DIR.mkdir(parents=True, exist_ok=True)
    shutil.copy2(live, dst_tex)
    tex_bytes = dst_tex.read_bytes()
    if tex_bytes != live.read_bytes():
        raise RuntimeError(f"byte mismatch after copy: {dst_tex}")
    arr = _load_rgb(dst_tex)
    dst_thumb.write_bytes(_encode_jpeg(_to_u8(_thumb(arr, int(min(arr.shape[:2])))), 90))
    CONTACT_DIR.mkdir(parents=True, exist_ok=True)
    contact_path = CONTACT_DIR / f"{sku}-before-after.jpg"
    contact_path.write_bytes(_encode_jpeg(_contact_sheet(orig_center, arr), 90))
    sm = _seam_metrics(arr, {}, arr.shape[:2])
    color = _legacy_color_report(sku, arr)
    log(f"[hub32-run4] {sku}: action=legacy_pass_through_live_v1816 (byte copy; color {color})")
    return {
        "sku": sku,
        "mode_routed": ROUTE[sku],
        "mode_final": ROUTE[sku],
        "reroute_reason": None,
        "source": {"path": str(live), "kind": "live_v1816", "sha8": LIVE_V1816_SHA8[sku]},
        "params": {"path": "live_byte_copy", "live_gate": _rounded(gate)},
        "attempts": [],
        "qa": {k: round(v, 5) for k, v in sm.items()},
        "qa_failures": [],
        "qa_pass": True,
        "outputs": {
            "texture": str(dst_tex),
            "thumb": str(dst_thumb),
            "contact_sheet": str(contact_path),
            "contact_sheet_size": [6 * CONTACT_CELL, 3 * CONTACT_CELL],
            "written": True,
            "texture_bytes": len(tex_bytes),
            "texture_sha256": hashlib.sha256(tex_bytes).hexdigest(),
            "byte_copy": True,
        },
        "run4_action": "legacy_pass_through_live_v1816",
        "tileInches": LIVE_PASS_TILE_INCHES,
        "run4": {
            "RadialSwingPct": gate["RadialSwingPct"],
            "RadialSwingRawPct": gate["RadialSwingRawPct"],
            "tileInches": LIVE_PASS_TILE_INCHES,
            "color": color,
        },
        "elapsed_s": round(time.perf_counter() - t0, 2),
    }


def _run4_legacy(sku: str, enforce_qa: bool) -> dict[str, Any]:
    """
    Legacy 6, in order: (1) live v1.8.16 bytes when they pass the ring / seam
    gates (storefront-approved color, no generation loss); (2) ring-free backup
    pass-through; (3) interior-trim synthesis, hard re-locked to the live color.
    """
    live = _live_reference(sku)
    if live is not None:
        gate = _backup_lp16_and_border(live)
        sm = gate.pop("seam")
        lp = max(gate["LP16_LR"], gate["LP16_TB"])
        seam = max(float(sm["SeamRatio_LR"]), float(sm["SeamRatio_TB"]))
        gate["SeamRatio_max"] = seam
        ok = (
            gate["RadialSwingPct"] < LIVE_PASS_SWING_MAX
            and gate["RadialSwingRawPct"] < LIVE_PASS_SWING_MAX
            and lp <= RUN4_LEGACY_LP16_MAX
            and seam <= SEAM_RATIO_MAX
        )
        if ok:
            return _copy_live_bytes(sku, live, gate)
        log(
            f"[hub32-run4] {sku}: live v1.8.16 rejected (RadialSwing {gate['RadialSwingPct']:.2f}/raw "
            f"{gate['RadialSwingRawPct']:.2f}, LP16 {lp:.3f}, seam {seam:.3f}); synthesis re-locked to live color"
        )
    bpath = BACKUP_TEXTURE_DIR / f"{sku}.jpg"
    if live is None and bpath.is_file():
        meas = _backup_lp16_and_border(bpath)
        meas.pop("seam")
        lp = max(meas["LP16_LR"], meas["LP16_TB"])
        swing_max = RADIAL_SWING_COPY_MAX if sku == "FAB-SNO-CAP" else RADIAL_SWING_FAIL_PCT
        # The low-pass blurs a thin baked frame against its moat; the
        # unfiltered ring swing catches that sharp quilt-box step.
        swing_ok = meas["RadialSwingPct"] < swing_max and meas["RadialSwingRawPct"] < swing_max
        if swing_ok and lp <= RUN4_LEGACY_LP16_MAX:
            rec = _copy_backup_bytes(sku, "legacy_pass_through_backup", extra={"legacy_gate": _rounded(meas)})
            rec["run4_action"] = "legacy_pass_through_backup"
            rec["tileInches"] = RUN4_TILE_INCHES_DEFAULT.get(sku, TILE_INCHES_FALLBACK)
            rec["run4"] = {
                "RadialSwingPct": meas["RadialSwingPct"],
                "RadialSwingRawPct": meas["RadialSwingRawPct"],
                "swing_max": swing_max,
                "lp16_target": RUN4_LEGACY_LP16_MAX,
            }
            return rec
        log(
            f"[hub32-run4] {sku}: backup rejected (RadialSwingPct {meas['RadialSwingPct']:.2f} / raw "
            f"{meas['RadialSwingRawPct']:.2f} vs {swing_max}, LP16 {lp:.3f} vs {RUN4_LEGACY_LP16_MAX}); interior synthesis"
        )
    snap = SOURCE_SNAPSHOT_DIR / f"{sku}.jpg"
    if snap.is_file():
        src: tuple[Path, str] = (snap, "processed_snapshot")
    elif bpath.is_file():
        src = (bpath, "processed_backup")
    else:
        raise FileNotFoundError(f"no legacy source for {sku}: {snap} / {bpath}")
    ref = _mean_linear_rgb(_load_rgb(live)) if live is not None else None
    return process_sku(
        sku,
        enforce_qa,
        run4=True,
        source=src,
        vignette_trim=True,
        run4_action="reprocess_legacy_interior_trim_live_color" if ref is not None else "reprocess_legacy_interior_trim",
        ref_override=ref,
    )


def _run4_pos_sap(enforce_qa: bool) -> dict[str, Any]:
    """HighRez PV205096 stripe path only (the 439f232e backup is never used)."""
    sku = "FAB-POS-SAP"
    src = resolve_source(sku)
    if src[1] != "highrez":
        raise RuntimeError(f"run4 POS-SAP requires HighRez {SKU_TO_PV[sku]}; resolved {src}")
    best: dict[str, Any] | None = None
    for n in POS_SAP_CYCLES_RUN4:
        rec = process_sku(
            sku, enforce_qa, run4=True, source=src, n_cycles=n, run4_action="reprocess_pos_sap_highrez_wide_bx"
        )
        if rec["qa_pass"]:
            return rec
        log(f"[hub32-run4] {sku}: N={n} failed {rec['qa_failures']}")
        if best is None or len(rec["qa_failures"]) < len(best["qa_failures"]):
            best = rec
    assert best is not None
    return best


def process_sku_run4(sku: str, enforce_qa: bool) -> dict[str, Any]:
    """Cohort dispatch for processor-run4 (see the RUN4_* constants)."""
    _assert_fabric_sku(sku)
    if sku == "FAB-POS-SAP":
        return _run4_pos_sap(enforce_qa)
    if sku == "FAB-SHE-LIN":
        return process_sku(
            sku, enforce_qa, run4=True, force_native_scale=True, run4_action="reprocess_she_lin_native_unsharp"
        )
    if sku in LEGACY_RUN4:
        return _run4_legacy(sku, enforce_qa)
    if sku == "FAB-RIT-NEC":
        return process_sku(sku, enforce_qa, run4=True, run4_action="reprocess_rit_nec_lp16_108")
    if sku == "FAB-RUE-COS":
        return process_sku(sku, enforce_qa, run4=True, run4_action="reprocess_rue_cos_wide_seam")
    if sku in RUN4_ALWAYS_PRESERVE:
        return _preserve_run4(sku, "preserve_current", note="pattern SKU; ring metric reads the print")
    if sku in RUN4_PRESERVE_IF_CLEAN:
        cur = _current_texture_run4(sku)
        if not cur["fails"]:
            return _preserve_run4(sku, "preserve_current", extra={"current_gate": cur})
        log(f"[hub32-run4] {sku}: current texture fails run4 gate {cur['fails']}; reprocessing")
        if sku == "FAB-MET-CLO":
            action = "reprocess_met_clo_deband_strong_flatten"
        elif sku in ROW_DEBAND_SKUS_RUN4:
            action = "reprocess_row_deband"
        else:
            action = "reprocess_ring"
        return process_sku(sku, enforce_qa, run4=True, run4_action=action)
    return _preserve_run4(sku, "preserve_current", note="not in any run4 cohort")


def _dkt_pwd_freeze() -> dict[str, Any]:
    """SHA-256 of the 12 DKT-*/PWD-* textures vs the pre-run3 freeze record."""
    ref = json.loads(DKT_PWD_FREEZE_PATH.read_text(encoding="utf-8"))["sha256"]
    rows: list[dict[str, Any]] = []
    for name, sha in sorted(ref.items()):
        p = TEXTURE_DIR / name
        cur = hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else None
        rows.append({"name": name, "match": cur == sha, "sha256": cur})
    return {
        "reference": str(DKT_PWD_FREEZE_PATH.relative_to(REPO)).replace("\\", "/"),
        "ok": sum(1 for r in rows if r["match"]),
        "total": len(rows),
        "rows": rows,
    }


def _record_box(rec: dict[str, Any] | None) -> tuple[float | None, float | None]:
    if not rec:
        return (None, None)
    p, q = rec.get("params") or {}, rec.get("qa") or {}
    if rec.get("mode_final") == MODE_STRIPE and p.get("n_cycles"):
        return (OUT_SIZE / float(p["n_cycles"]), None)
    pb = q.get("LumDrift_pattern_box")
    if isinstance(pb, list) and len(pb) == 2:
        return (pb[0], pb[1])
    return (None, None)


def write_run4_manifest(
    records: list[dict[str, Any]],
    freeze: dict[str, Any],
    run5: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    reports/hub32-seamless/run4-manifest.json: every FAB-* texture on disk + freeze.

    With `run5` (the --run5 delta pass) an entry whose SKU was not processed
    and whose bytes are unchanged is carried over verbatim, and the run5
    summary is stored under "run5".
    """
    this_run = {r["sku"]: r for r in records}
    prev: dict[str, Any] = {}
    if RUN4_MANIFEST_PATH.is_file():
        try:
            prev = {f["sku"]: f for f in json.loads(RUN4_MANIFEST_PATH.read_text(encoding="utf-8")).get("fabrics", [])}
        except (json.JSONDecodeError, OSError, KeyError, TypeError) as exc:
            log(f"[hub32-run4] WARN: ignoring unreadable {RUN4_MANIFEST_PATH}: {exc}")
    metrics: dict[str, Any] = {}
    if METRICS_PATH.is_file():
        metrics = json.loads(METRICS_PATH.read_text(encoding="utf-8")).get("skus", {})
    fabrics: list[dict[str, Any]] = []
    for sku in sorted(ALL_SKUS):
        path = TEXTURE_DIR / f"{sku}.jpg"
        data = path.read_bytes()
        sha = hashlib.sha256(data).hexdigest()
        rec = this_run.get(sku)
        old = prev.get(sku) or {}
        unchanged = old.get("sha256") == sha
        if run5 is not None and rec is None and unchanged:
            fabrics.append(old)
            continue
        with Image.open(io.BytesIO(data)) as im:
            arr = np.asarray(im.convert("RGB"), dtype=np.float32)
        h, w = arr.shape[:2]
        describes_file = rec is not None and "error" not in rec and (
            (rec.get("outputs") or {}).get("written") is True
            or str(rec.get("run4_action", "")).startswith("preserve")
        )
        if describes_file:
            assert rec is not None
            action = rec.get("run4_action")
            tile_in = rec.get("tileInches")
            src_rec: dict[str, Any] | None = rec
        elif rec is not None:
            # attempted this run but not written: the file on disk is the prior output
            action = old.get("run4_action") if unchanged else None
            action = action or "kept_existing_after_run4_qa_fail"
            tile_in = old.get("tileInches") if unchanged else None
            src_rec = None
        else:
            src_rec = metrics.get(sku) if unchanged or not old else None
            action = (old.get("run4_action") if unchanged else None) or "not_run_in_run4"
            tile_in = old.get("tileInches") if unchanged else None
        if tile_in is None:
            tile_in = RUN4_TILE_INCHES_DEFAULT.get(sku, TILE_INCHES_FALLBACK)
        box = _record_box(src_rec) if src_rec else (
            (OUT_SIZE / float(old["n_cycles"]), None) if unchanged and old.get("n_cycles") else (None, None)
        )
        sm = _seam_metrics(arr, {}, (h, w))
        rad = _measure_radial_swing(arr, box=box)
        q = (src_rec or {}).get("qa") or {}
        full_seam = "SeamRatio_LR_cut" in q and (src_rec or {}).get("outputs", {}).get("byte_copy") is not True
        entry = {
            "sku": sku,
            "sha256": sha,
            "sha8": sha[:8],
            "bytes": len(data),
            "width": w,
            "height": h,
            "tileInches": tile_in,
            "run4_action": action,
            "RadialSwingPct": rad["RadialSwingPct"],
            "RadialSwing_box": rad["box"],
            "LP16_LR": round(float(sm["LP16_LR_mean"]), 4),
            "LP16_TB": round(float(sm["LP16_TB_mean"]), 4),
            "SeamRatio_LR": round(float(q["SeamRatio_LR"] if full_seam else sm["SeamRatio_LR"]), 4),
            "SeamRatio_TB": round(float(q["SeamRatio_TB"] if full_seam else sm["SeamRatio_TB"]), 4),
            "SeamRatio_source": "record_wrap_and_cut" if full_seam else "file_wrap_only",
            **_row_banding_lp(arr),
            "LumDrift_pct": round(_pattern_lum_drift(arr, box), 4),
        }
        if src_rec is not None and src_rec.get("mode_final") == MODE_STRIPE:
            entry["n_cycles"] = (src_rec.get("params") or {}).get("n_cycles")
        elif unchanged and old.get("n_cycles"):
            entry["n_cycles"] = old["n_cycles"]
        if rec is not None:
            entry["run4_qa_pass"] = bool(rec.get("qa_pass"))
            entry["run4_qa_failures"] = rec.get("qa_failures", [])
            if (rec.get("run4") or {}).get("tileInches_measured") is not None:
                entry["tileInches_measured"] = rec["run4"]["tileInches_measured"]
        elif unchanged and "tileInches_measured" in old:
            entry["tileInches_measured"] = old["tileInches_measured"]
        if sku in LEGACY_RUN4:
            color = _legacy_color_report(sku, arr)
            entry.update(
                lab_out=color["lab_out"],
                dE76_vs_live_v1816=color.get("dE76_vs_live"),
                dE76_vs_backup_center=color.get("dE76_vs_backup_center"),
            )
        fabrics.append(entry)
    payload = {
        "script": "scripts/ops/build-seamless-hub-fabrics.py " + ("--run5" if run5 is not None else "--run4"),
        "version": SCRIPT_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "gates": {
            "RadialSwingPct_lt": RADIAL_SWING_FAIL_PCT,
            "RadialSwing_copy_lt_SNO_CAP": RADIAL_SWING_COPY_MAX,
            "lp16_targets": {s: _run4_lp16_target(s) for s in ALL_SKUS if _run4_lp16_target(s) is not None},
            "RUE_COS_SeamRatio_LR_le": RUN4_RUE_COS_SEAM_LR_MAX,
            "POS_SAP_LumDrift_lt": LUM_DRIFT_LIMITS["FAB-POS-SAP"],
        },
        "fabrics": fabrics,
        "freeze": freeze,
    }
    if run5 is not None:
        payload["run5"] = run5
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    RUN4_MANIFEST_PATH.write_text(json.dumps(payload, indent=2, default=_json_default), encoding="utf-8")
    return payload


def print_run4_manifest(payload: dict[str, Any]) -> None:
    print("\n| SKU | run4_action | sha8 | Radial% | LP16 LR/TB | Seam LR/TB | RowBandLP | Drift% | tileIn |")
    print("|---|---|---|---|---|---|---|---|---|")
    for f in payload["fabrics"]:
        print(
            f"| {f['sku']} | {f['run4_action']} | {f['sha8']} | {f['RadialSwingPct']:.2f} "
            f"| {f['LP16_LR']:.3f}/{f['LP16_TB']:.3f} | {f['SeamRatio_LR']:.3f}/{f['SeamRatio_TB']:.3f} "
            f"| {f['RowBandingLP']:.2f} | {f['LumDrift_pct']:.2f} | {f['tileInches']} |"
            + (f" dE76 live={f['dE76_vs_live_v1816']} backupCenter={f['dE76_vs_backup_center']}" if "lab_out" in f else "")
        )
    fz = payload["freeze"]
    print(f"DKT/PWD freeze: {fz['ok']}/{fz['total']} vs {fz['reference']}")


# ---------------------------------------------------------------------------
# processor-run5 (--run5): delta 2-axis harmonic nulling of the pinned run4b tiles
# ---------------------------------------------------------------------------
def _run5_source(sku: str) -> tuple[Path, bytes]:
    """
    The sha8-pinned run4b tile a run5 SKU is derived from. Snapshotted from
    the staged texture the first time (only if that still is the run4b tile);
    afterwards the snapshot is the only input, so re-running --run5 never
    nulls an already-nulled tile.
    """
    want = RUN5_SOURCE_SHA8[sku]
    snap = RUN5_SOURCE_DIR / f"{sku}.jpg"
    if not snap.is_file():
        cur = TEXTURE_DIR / f"{sku}.jpg"
        got = hashlib.sha256(cur.read_bytes()).hexdigest()[:8]
        if got != want:
            raise RuntimeError(f"run5 has no snapshot for {sku} and the staged texture is {got}, not run4b {want}")
        RUN5_SOURCE_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copy2(cur, snap)
        log(f"[hub32-run5] {sku}: snapshot run4b {want} -> {snap}")
    data = snap.read_bytes()
    got = hashlib.sha256(data).hexdigest()[:8]
    if got != want:
        raise RuntimeError(f"run5 snapshot {snap} sha8 {got} != pinned run4b {want}")
    return snap, data


def _run5_wrap_profiles(dec: np.ndarray, roll_axis: int) -> tuple[np.ndarray, np.ndarray]:
    """
    The two 1-D profiles the wrap seam metrics along one axis reduce to
    (roll_axis 1 = LR wrap, 0 = TB wrap): the luma mean profile (LP16 is the
    reflect-filtered profile's end-to-end jump) and the mean |gradient|
    profile (_wrap_ratio only reads column means). Rolling the tile rolls both.
    """
    y = _luma(dec)
    if roll_axis == 1:
        return (
            y.mean(axis=0, dtype=np.float64),
            np.abs(np.diff(y, axis=1, append=y[:, :1])).mean(axis=0, dtype=np.float64),
        )
    return (
        y.mean(axis=1, dtype=np.float64),
        np.abs(np.diff(y, axis=0, append=y[:1])).mean(axis=1, dtype=np.float64),
    )


def _run5_reorigin_shift(
    dec: np.ndarray, roll_axis: int, current: int, tried: set[int], lp_limit: float
) -> tuple[int, dict[str, Any]]:
    """
    Smallest toroidal roll (whole JPEG blocks, absolute px) that puts the wrap
    edge of the nulled tile where its seam metrics clear the gates with margin.

    The tile is seamless before and after: LP16 is the low-passed luma jump
    over ~25 px across the wrap edge, i.e. the local slope there, and with the
    scanner harmonics gone that slope is the weave / motif's own. Where the
    motif happens to be steep at the wrap edge the gate reads it as a seam, so
    the origin moves to a flatter phase of the same tile instead of bending
    the tile to hide it. Nothing but the origin changes.
    """
    prof, grad = _run5_wrap_profiles(dec, roll_axis)
    n = prof.size
    best: tuple[float, int, float, float] | None = None
    for i in range(1, n // (2 * RUN5_REORIGIN_STEP) + 1):
        for cand in (i * RUN5_REORIGIN_STEP, -i * RUN5_REORIGIN_STEP):
            if cand % n in tried:
                continue
            rel = cand - current
            lp = gaussian_filter1d(np.roll(prof, rel), 16.0, mode="reflect")
            lp16 = abs(float(lp[0] - lp[-1]))
            ratio = _wrap_ratio(np.roll(grad, rel)[None, :], n)
            ok = lp16 <= RUN5_REORIGIN_LP16_MARGIN * lp_limit and ratio <= SEAM_RATIO_MAX - RUN5_REORIGIN_SEAM_MARGIN
            score = max(lp16 / lp_limit, ratio / SEAM_RATIO_MAX)
            if ok:
                return cand, {"proxy_LP16": round(lp16, 4), "proxy_SeamRatio": round(ratio, 4), "margin_ok": True}
            if best is None or score < best[0]:
                best = (score, cand, lp16, ratio)
    if best is None:
        raise RuntimeError("run5 re-origin: no untried wrap origin left")
    return best[1], {"proxy_LP16": round(best[2], 4), "proxy_SeamRatio": round(best[3], 4), "margin_ok": False}


def _run5_deband(sku: str, enforce_qa: bool) -> dict[str, Any]:
    """
    Delta pass for one SKU: pinned run4b tile -> 2-axis nuller -> closed-loop
    JPEG -> the same seam / drift / color / ring gates as the from-scratch
    pipeline (evaluate_qa + _run4_gate on the decoded bytes) -> texture write.
    The thumb is a crop of the studio master, not of the tile, and is left alone.
    """
    _assert_fabric_sku(sku)
    t0 = time.perf_counter()
    ky_max, kx_max = DEBAND2_CUTOFFS[sku]
    snap, src_bytes = _run5_source(sku)
    prev_rec = json.loads(METRICS_PATH.read_text(encoding="utf-8")).get("skus", {}).get(sku)
    if not isinstance(prev_rec, dict) or "error" in prev_rec or not prev_rec.get("qa"):
        raise RuntimeError(f"run5 needs the run4b metrics record of {sku}")
    prev_entry = next(
        (
            f
            for f in json.loads(RUN4_MANIFEST_PATH.read_text(encoding="utf-8")).get("fabrics", [])
            if f.get("sku") == sku
        ),
        {},
    )
    prev5 = prev_rec.get("run5") or {}
    mode = prev_rec.get("mode_final") or ROUTE[sku]
    if mode == MODE_STRIPE:
        raise RuntimeError(f"run5 refuses stripe tile {sku}")
    box = _record_box(prev_rec)
    with Image.open(io.BytesIO(src_bytes)) as im:
        src = np.asarray(im.convert("RGB"), dtype=np.float32)
    lab_ref = prev_rec["qa"].get("lab_ref") or [float(v) for v in _linear_rgb_to_lab(_mean_linear_rgb(src))]
    ref_lin = _lab_to_linear_rgb(lab_ref)
    lp_limit = min(LP16_MAX, _run4_lp16_target(sku) or LP16_MAX)
    # first run: the action / tile scale of the run4b tile; re-runs keep what the first run recorded
    prev_action = prev5.get("prev_run4_action") or prev_entry.get("run4_action") or prev_rec.get("run4_action")
    tile_in = prev_entry.get("tileInches") or prev_rec.get("tileInches") or RUN4_TILE_INCHES_DEFAULT.get(sku, TILE_INCHES_FALLBACK)
    tile_meas = prev_entry.get("tileInches_measured", (prev_rec.get("run4") or {}).get("tileInches_measured"))

    shift = [0, 0]  # absolute toroidal roll (rows, cols) of the run4b tile
    tried: list[set[int]] = [{0}, {0}]
    attempts: list[dict[str, Any]] = []
    while True:
        rolled = np.roll(src, (shift[0], shift[1]), axis=(0, 1)) if any(shift) else src
        data, dec_u8, db2, db2_fails = _deband2_export(rolled, ky_max, kx_max, rolled)
        dec = dec_u8.astype(np.float32)
        del dec_u8
        qa, failures = evaluate_qa(sku, mode, dec, {}, dec.shape[:2], ref_lin, None, box)
        run4_info, run4_fails = _run4_gate(sku, dec, qa, mode, box)
        if sku in LEGACY_RUN4:
            color = _legacy_color_report(sku, dec)
            run4_info["color"] = color
            if color.get("dE76_vs_live") is not None and color["dE76_vs_live"] > LEGACY_LIVE_DE_MAX:
                run4_fails.append(f"run4 dE76_vs_live {color['dE76_vs_live']:.2f} > {LEGACY_LIVE_DE_MAX}")
        failures = failures + run4_fails + db2_fails
        need = [
            ax
            for ax, lp_key, seam_key in ((1, "LP16_LR_mean", "SeamRatio_LR"), (0, "LP16_TB_mean", "SeamRatio_TB"))
            if qa[lp_key] >= lp_limit or qa[seam_key] > SEAM_RATIO_MAX
        ]
        attempts.append(
            {
                "origin_shift_px": {"rows": shift[0], "cols": shift[1]},
                "LP16": [round(float(qa["LP16_LR_mean"]), 4), round(float(qa["LP16_TB_mean"]), 4)],
                "SeamRatio": [round(float(qa["SeamRatio_LR"]), 4), round(float(qa["SeamRatio_TB"]), 4)],
                "band_ptp": [db2["encode"]["band"]["lin_ptp_max"], db2["encode"]["band"]["enc_ptp_max"]],
                "failures": list(failures),
            }
        )
        if not need or len(attempts) > RUN5_REORIGIN_TRIES:
            break
        for ax in need:
            cand, proxy = _run5_reorigin_shift(dec, ax, shift[ax], tried[ax], lp_limit)
            tried[ax].add(cand % dec.shape[ax])
            log(
                f"[hub32-run5] {sku}: seam gate at the wrap origin "
                f"(LP16 {qa['LP16_LR_mean']:.3f}/{qa['LP16_TB_mean']:.3f}, seam {qa['SeamRatio_LR']:.3f}/{qa['SeamRatio_TB']:.3f}); "
                f"re-origin {'cols' if ax == 1 else 'rows'} {shift[ax]} -> {cand}px {proxy}"
            )
            attempts[-1].setdefault("reorigin", {})["cols" if ax == 1 else "rows"] = {"to_px": cand, **proxy}
            shift[ax] = cand
        del dec
        gc.collect()

    passed = not failures
    written = passed or not enforce_qa
    tex_path = TEXTURE_DIR / f"{sku}.jpg"
    sha = hashlib.sha256(data).hexdigest()
    if written:
        if not tex_path.is_file() or tex_path.read_bytes() != data:
            tex_path.write_bytes(data)
    contact_dir = RUN5_REPORT_DIR / "tiles-3x3"
    contact_dir.mkdir(parents=True, exist_ok=True)
    contact_path = contact_dir / f"{sku}-run4b-run5.jpg"
    contact_path.write_bytes(_encode_jpeg(_contact_sheet(rolled, dec), 90))

    for key in ("SeamRatio_LR_cut", "SeamRatio_TB_cut"):
        qa.pop(key, None)  # no cut path in a delta pass: the seam ratios are wrap-only
    rec: dict[str, Any] = json.loads(json.dumps(prev_rec, default=_json_default))
    params = dict(rec.get("params") or {})
    params["deband_2axis"] = db2
    outputs = dict(rec.get("outputs") or {})
    outputs.pop("byte_copy", None)
    outputs.update(
        texture=str(tex_path) if written else None,
        written=written,
        texture_bytes=len(data),
        jpeg={"quality": 92, "subsampling": 0, "size": OUT_SIZE},
        run5_contact_sheet=str(contact_path),
    )
    if written:
        outputs["texture_sha256"] = sha
    else:
        outputs.pop("texture_sha256", None)
    run4 = dict(rec.get("run4") or {})
    run4.update(run4_info)
    run4["tileInches"] = tile_in
    if tile_meas is not None:
        run4["tileInches_measured"] = tile_meas
    band = db2["encode"]["band"]
    rec.update(
        sku=sku,
        mode_final=mode,
        params=params,
        qa={k: (round(v, 5) if isinstance(v, float) else v) for k, v in qa.items()},
        qa_failures=failures,
        qa_pass=passed,
        outputs=outputs,
        run4_action=RUN5_ACTION,
        run4=run4,
        tileInches=tile_in,
        run5={
            "source": str(snap),
            "source_sha8": RUN5_SOURCE_SHA8[sku],
            "prev_run4_action": prev_action,
            "cutoffs": {"ky_max": ky_max, "kx_max": kx_max},
            "origin_shift_px": {"rows": shift[0], "cols": shift[1]},
            "attempts": attempts,
            "band_ptp_before": db2["band_ptp_before"],
            "band_ptp_after": {"lin": band["lin_ptp_max"], "enc": band["enc_ptp_max"]},
            "band_std_after": {"lin": band["lin_std_max"], "enc": band["enc_std_max"]},
            "dE76_vs_run4b": db2["dE76_vs_input"],
            "sharpness_vs_run4b": db2["sharpness_vs_input"],
            "iters": db2["encode"]["iters"],
            "sha8": sha[:8],
        },
        elapsed_s=round(time.perf_counter() - t0, 2),
    )
    log(
        f"[hub32-run5] {sku}: k=({ky_max},{kx_max}) band ptp lin/enc "
        f"{db2['band_ptp_before']['lin']:.3f}/{db2['band_ptp_before']['enc']:.3f} -> "
        f"{band['lin_ptp_max']:.3f}/{band['enc_ptp_max']:.3f} std {band['lin_std_max']:.4f}/{band['enc_std_max']:.4f} "
        f"dE {db2['dE76_vs_input']} sharp {db2['sharpness_vs_input']} shift {shift} "
        f"sha8 {RUN5_SOURCE_SHA8[sku]} -> {sha[:8]} {'PASS' if passed else 'FAIL ' + '; '.join(failures)}"
    )
    del src, rolled, dec
    gc.collect()
    return rec


def _run5_staging_hashes() -> dict[str, str]:
    """sha256 of every staged texture and thumb (the zero-churn fence of --run5)."""
    out: dict[str, str] = {}
    for d in (TEXTURE_DIR, THUMB_DIR):
        for p in sorted(d.iterdir()):
            if p.is_file():
                out[f"{d.name}/{p.name}"] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def _run5_churn(before: dict[str, str], after: dict[str, str], skus: list[str]) -> list[str]:
    """Staged files that changed although --run5 may only rewrite the processed SKUs' textures."""
    allowed = {f"{TEXTURE_DIR.name}/{s}.jpg" for s in skus}
    return sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k) and k not in allowed)


def _run5_summary(records: list[dict[str, Any]]) -> dict[str, Any]:
    """
    Manifest "run5" block. Cumulative: a SKU not processed in this invocation
    keeps its previous entry for as long as the staged texture still is the
    tile that entry describes.
    """
    prev: dict[str, Any] = {}
    if RUN4_MANIFEST_PATH.is_file():
        try:
            prev = (json.loads(RUN4_MANIFEST_PATH.read_text(encoding="utf-8")).get("run5") or {}).get("skus") or {}
        except (json.JSONDecodeError, OSError, AttributeError) as exc:
            log(f"[hub32-run5] WARN: ignoring unreadable {RUN4_MANIFEST_PATH}: {exc}")
    done = {
        r["sku"]: {**r["run5"], "qa_pass": r["qa_pass"], "written": r["outputs"]["written"]}
        for r in records
        if "error" not in r
    }
    skus: dict[str, Any] = {}
    for sku in DEBAND2_CUTOFFS:
        if sku in done:
            skus[sku] = done[sku]
        elif isinstance(prev.get(sku), dict):
            path = TEXTURE_DIR / f"{sku}.jpg"
            if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest()[:8] == prev[sku].get("sha8"):
                skus[sku] = prev[sku]
    return {
        "action": RUN5_ACTION,
        "source_dir": str(RUN5_SOURCE_DIR),
        "gates": {
            "band_ptp_le": DEBAND2_BAND_PTP_MAX,
            "band_std_le": DEBAND2_BAND_STD_MAX,
            "dE76_vs_run4b_le": DEBAND2_DE76_MAX,
            "sharpness_vs_run4b": list(DEBAND2_SHARP_RANGE),
        },
        "cutoffs": {s: list(DEBAND2_CUTOFFS[s]) for s in DEBAND2_CUTOFFS},
        "skus": skus,
    }


def print_run5_table(records: list[dict[str, Any]]) -> None:
    print("| SKU | k(y,x) | band ptp lin/enc run4b | band ptp lin/enc run5 | band std lin/enc | dE76 | sharp | it | shift r,c | LP16 LR/TB | Seam LR/TB | sha8 run4b -> run5 | QA |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for r in records:
        if "error" in r:
            print(f"| {r['sku']} | - | - | - | - | - | - | - | - | - | - | - | ERROR: {r['error']} |")
            continue
        s, q = r["run5"], r["qa"]
        qa = "PASS" if r["qa_pass"] else "FAIL: " + "; ".join(r["qa_failures"])
        print(
            f"| {r['sku']} | {s['cutoffs']['ky_max']},{s['cutoffs']['kx_max']} "
            f"| {s['band_ptp_before']['lin']:.3f}/{s['band_ptp_before']['enc']:.3f} "
            f"| {s['band_ptp_after']['lin']:.3f}/{s['band_ptp_after']['enc']:.3f} "
            f"| {s['band_std_after']['lin']:.4f}/{s['band_std_after']['enc']:.4f} "
            f"| {s['dE76_vs_run4b']:.3f} | {s['sharpness_vs_run4b']:.4f} | {s['iters']} "
            f"| {s['origin_shift_px']['rows']},{s['origin_shift_px']['cols']} "
            f"| {q['LP16_LR_mean']:.3f}/{q['LP16_TB_mean']:.3f} | {q['SeamRatio_LR']:.3f}/{q['SeamRatio_TB']:.3f} "
            f"| {s['source_sha8']} -> {s['sha8']} | {qa} |"
        )


# ---------------------------------------------------------------------------
# Reporting
# ---------------------------------------------------------------------------
def _json_default(o: Any) -> Any:
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.floating):
        return float(o)
    if isinstance(o, np.bool_):
        return bool(o)
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, tuple):
        return list(o)
    raise TypeError(f"not JSON serializable: {type(o)}")


def _fmt(v: Any, nd: int = 2) -> str:
    return f"{v:.{nd}f}" if isinstance(v, (int, float)) else "-"


def print_table(records: list[dict[str, Any]]) -> None:
    print("| SKU | Mode | Source | Geometry | LP16 LR/TB | Seam LR/TB | Drift% | Cycle% | Tilt | dE76 | QA |")
    print("|---|---|---|---|---|---|---|---|---|---|---|")
    for r in records:
        if "error" in r:
            print(f"| {r['sku']} | {ROUTE.get(r['sku'], '-')} | - | - | - | - | - | - | - | - | ERROR: {r['error']} |")
            continue
        q, p = r["qa"], r["params"]
        if r.get("run3_action") == "preserve_run2" or p.get("path") in ("backup_byte_copy", "live_byte_copy"):
            geo = "run2 preserved" if r.get("run3_action") == "preserve_run2" else f"byte copy ({r.get('run4_action') or r.get('run3_action')})"
            if r.get("run4_action", "").startswith("preserve"):
                geo = "current preserved"
            drift = _fmt(q.get("LumDrift_pct"))
            cycle, tilt = "-", "-"
        elif r["mode_final"] == MODE_STRIPE:
            geo = f"N={p['n_cycles']} P={p['P']:.1f} Ty={p['Ty']} By={p['By']} rot={p['tilt_deg']}"
            drift = _fmt(q.get("VerticalRowBandDrift_pct"))
            cycle = _fmt(q.get("CycleToCycleDrift_pct"))
            tilt = _fmt(q.get("TiltDeg"), 4)
        else:
            if p.get("path") == "wrap_reexport":
                geo = "wrap re-export"
            else:
                geo = f"{p['Tx']}x{p['Ty']} B={p['B']} rot={p.get('rotation_deg', 0.0)}"
            if p.get("second_pass_sigma"):
                geo += f" s2={p['second_pass_sigma']:.0f}"
            drift = f"{_fmt(q.get('LumDrift_pct'))}<{q.get('LumDrift_limit')}"
            cycle, tilt = "-", "-"
        mode = r["mode_final"].replace("MODE_", "") + ("*" if r.get("reroute_reason") else "")
        qa = "PASS" if r["qa_pass"] else "FAIL: " + "; ".join(r["qa_failures"])
        action = r.get("run4_action") or r.get("run3_action")
        print(
            f"| {r['sku']} | {mode} | {r['source']['kind']} | {geo} "
            f"| {_fmt(q.get('LP16_LR_mean'))}/{_fmt(q.get('LP16_TB_mean'))} "
            f"| {_fmt(q.get('SeamRatio_LR'), 3)}/{_fmt(q.get('SeamRatio_TB'), 3)} "
            f"| {drift} | {cycle} | {tilt} | {_fmt(q.get('dE76_center'), 3)} | {qa}"
            f"{' [' + action + ']' if action else ''} |"
        )


def write_metrics(records: list[dict[str, Any]], enforce_qa: bool) -> None:
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    existing: dict[str, Any] = {}
    if METRICS_PATH.is_file():
        try:
            existing = json.loads(METRICS_PATH.read_text(encoding="utf-8")).get("skus", {})
        except (json.JSONDecodeError, OSError) as exc:
            log(f"[hub32] WARN: ignoring unreadable {METRICS_PATH}: {exc}")
    for r in records:
        existing[r["sku"]] = r
    skus = {k: existing[k] for k in ALL_SKUS if k in existing}
    payload = {
        "script": "scripts/ops/build-seamless-hub-fabrics.py",
        "version": SCRIPT_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "qa_enforced": enforce_qa,
        "gates": {
            "LP16_mean_lt": LP16_MAX,
            "SeamRatio_le": SEAM_RATIO_MAX,
            "LumDrift_pct_lt": {"default": LUM_DRIFT_DEFAULT, **LUM_DRIFT_LIMITS},
            "VerticalRowBandDrift_pct_lt": STRIPE_ROW_BAND_MAX,
            "CycleToCycleDrift_pct_lt": STRIPE_CYCLE_MAX,
            "abs_TiltDeg_lt": STRIPE_TILT_MAX,
            "dE76_center_le": DE76_MAX,
        },
        "summary": {
            "processed": len(skus),
            "qa_pass": sum(1 for r in skus.values() if r.get("qa_pass")),
            "errors": sum(1 for r in skus.values() if "error" in r),
        },
        "skus": skus,
    }
    METRICS_PATH.write_text(json.dumps(payload, indent=2, default=_json_default), encoding="utf-8")


def main() -> int:
    global DEBAND2_FINAL_STEP
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Hub 32 seamless fabric processor")
    parser.add_argument("--sku", action="append", choices=ALL_SKUS, help="process only this SKU (repeatable)")
    parser.add_argument("--skip-qa", action="store_true", help="debug only: write outputs even if QA fails")
    cohort = parser.add_mutually_exclusive_group()
    cohort.add_argument(
        "--run3",
        action="store_true",
        help="processor-run3: deterministic cohort dispatch (backup byte-copy / preserve run2 / targeted reprocess)",
    )
    cohort.add_argument(
        "--run4",
        action="store_true",
        help="processor-run4: radial-swing ring gate; never byte-copies a ring-carrying backup",
    )
    cohort.add_argument(
        "--run5",
        action="store_true",
        help="processor-run5: delta 2-axis wrap harmonic nulling of the sha8-pinned run4b tiles "
        "(DEBAND2_CUTOFFS SKUs only; every other texture and all thumbs stay byte-identical)",
    )
    parser.add_argument(
        "--deband2",
        action="store_true",
        help="from-scratch builds: run the 2-axis wrap harmonic nuller as the final post-tile step",
    )
    args = parser.parse_args()
    enforce_qa = not args.skip_qa
    if args.run5:
        skus = list(dict.fromkeys(args.sku)) if args.sku else list(DEBAND2_CUTOFFS)
        outside = [s for s in skus if s not in DEBAND2_CUTOFFS]
        if outside:
            print(f"ERROR: --run5 only handles {', '.join(DEBAND2_CUTOFFS)}; refused: {', '.join(outside)}")
            return 2
    else:
        skus = list(dict.fromkeys(args.sku)) if args.sku else list(ALL_SKUS)
    if args.deband2:
        DEBAND2_FINAL_STEP = True

    staged_before: dict[str, str] = {}
    if args.run4 or args.run5:
        tag = "run5" if args.run5 else "run4"
        freeze_before = _dkt_pwd_freeze()
        if freeze_before["ok"] != freeze_before["total"]:
            print(f"FREEZE FAIL before {tag}: DKT/PWD {freeze_before['ok']}/{freeze_before['total']}")
            return 2
    if args.run5:
        staged_before = _run5_staging_hashes()

    records: list[dict[str, Any]] = []
    for sku in skus:
        try:
            if args.run5:
                records.append(_run5_deband(sku, enforce_qa))
            elif args.run4:
                records.append(process_sku_run4(sku, enforce_qa))
            elif args.run3:
                records.append(process_sku_run3(sku, enforce_qa))
            else:
                records.append(process_sku(sku, enforce_qa))
        except Exception as exc:  # recorded per SKU and surfaced via exit code 2
            log(f"[hub32] {sku}: ERROR {exc}\n{traceback.format_exc()}")
            records.append({"sku": sku, "error": f"{type(exc).__name__}: {exc}", "qa_pass": False})
        gc.collect()

    if args.run5:
        print_run5_table(records)
    else:
        print_table(records)
    # an errored SKU keeps its previous metrics record under --run5 (the delta pass reads it back)
    write_metrics([r for r in records if "error" not in r] if args.run5 else records, enforce_qa)
    print(f"\nmetrics: {METRICS_PATH}")

    if args.run5:
        freeze = _dkt_pwd_freeze()
        manifest = write_run4_manifest(
            [r for r in records if "error" not in r], freeze, run5=_run5_summary(records)
        )
        print_run4_manifest(manifest)
        print(f"run4 manifest: {RUN4_MANIFEST_PATH}")
        churn = _run5_churn(staged_before, _run5_staging_hashes(), skus)
        print(f"run5 zero-churn fence: {len(staged_before)} staged files hashed, {len(churn)} outside the run5 SKUs changed")
        if churn:
            print(f"CHURN FAIL after run5: {', '.join(churn)}")
            return 2
        if freeze["ok"] != freeze["total"]:
            print(f"FREEZE FAIL after run5: DKT/PWD {freeze['ok']}/{freeze['total']}")
            return 2

    if args.run4:
        freeze = _dkt_pwd_freeze()
        manifest = write_run4_manifest(records, freeze)
        print_run4_manifest(manifest)
        print(f"run4 manifest: {RUN4_MANIFEST_PATH}")
        if freeze["ok"] != freeze["total"]:
            print(f"FREEZE FAIL after run4: DKT/PWD {freeze['ok']}/{freeze['total']}")
            return 2

    errors = [r["sku"] for r in records if "error" in r]
    failed = [r["sku"] for r in records if "error" not in r and not r["qa_pass"]]
    if errors:
        print(f"ERROR: {len(errors)} SKU(s) failed to process: {', '.join(errors)}")
        return 2
    if failed:
        if enforce_qa:
            print(f"QA FAIL: {len(failed)} SKU(s): {', '.join(failed)} (textures/thumbs NOT written)")
            return 1
        print(f"WARNING --skip-qa: {len(failed)} SKU(s) failed QA but outputs were written: {', '.join(failed)}")
    else:
        print(f"QA PASS: {len(records)}/{len(records)} SKU(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

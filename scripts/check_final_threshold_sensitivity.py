#!/usr/bin/env python3
"""Audit retained 2022 NDVI and report threshold sensitivity for the same 14 lots.

Requires NumPy and the GDAL Python bindings. No downloads or source mutations.
Only public/data/final-atlas/threshold-sensitivity.json is written.

Example using the installed QGIS Python on this workstation:
  env PROJ_DATA=/Applications/QGIS.app/Contents/Resources/qgis/proj \
    PYTHONHOME=/Applications/QGIS.app/Contents/Resources \
    PYTHONPATH=/Applications/QGIS.app/Contents/Resources/python3.12:/Applications/QGIS.app/Contents/Resources/python3.12/lib-dynload:/Applications/QGIS.app/Contents/Resources/python3.12/site-packages \
    /Applications/QGIS.app/Contents/MacOS/python3.12 scripts/check_final_threshold_sensitivity.py

The threshold is an analytical choice, not a biological forest definition.
All percentages describe assigned raster pixels, not exact ground area.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
from pathlib import Path

import numpy as np
from osgeo import gdal

REPO = Path(__file__).resolve().parents[1]
DEFAULT_WORKSPACE = REPO.parents[1]
THRESHOLDS = [0.10, 0.15, 0.20, 0.25, 0.30, 0.35, 0.40]
GROUPS = {
    "open_in_both": "Open in 1996 and 2018",
    "built_then_open": "Building visible in 1996, open in 2018",
}


def digest(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=DEFAULT_WORKSPACE)
    parser.add_argument("--output", type=Path, default=REPO / "public/data/final-atlas/threshold-sensitivity.json")
    args = parser.parse_args()
    workspace = args.workspace.resolve()
    sources = {
        "ndvi": workspace / "assignment03/data/processed/naip_2022_ndvi.tif",
        "labels": workspace / "assignment03/data/analysis/parcel_labels_3857.tif",
        "naip": workspace / "assignment03/data/original/naip_2022_east_new_york_4band.tif",
        "original_statistics": workspace / "assignment03/data/analysis/parcel_vegetation_stats.csv",
        "published_register": REPO / "public/data/assignment04/field_register.csv",
    }
    gdal.UseExceptions()
    datasets = {key: gdal.Open(str(sources[key])) for key in ["ndvi", "labels", "naip"]}
    reference = datasets["ndvi"]
    for key, dataset in datasets.items():
        require((dataset.RasterXSize, dataset.RasterYSize) == (reference.RasterXSize, reference.RasterYSize), f"Grid dimensions differ: {key}")
        require(dataset.GetGeoTransform() == reference.GetGeoTransform(), f"Grid transforms differ: {key}")
        require(dataset.GetProjection() == reference.GetProjection(), f"Raster CRS differs: {key}")

    ndvi = reference.GetRasterBand(1).ReadAsArray()
    labels = datasets["labels"].GetRasterBand(1).ReadAsArray()
    red = datasets["naip"].GetRasterBand(1).ReadAsArray().astype(np.float32)
    nir = datasets["naip"].GetRasterBand(4).ReadAsArray().astype(np.float32)
    valid = (red + nir) > 0
    recomputed = np.full(red.shape, -9999.0, dtype=np.float32)
    recomputed[valid] = (nir[valid] - red[valid]) / (nir[valid] + red[valid])
    require(np.array_equal(recomputed, ndvi), "Retained NDVI differs from independently recomputed red/NIR values")
    require(np.isfinite(ndvi[valid]).all(), "Valid source pixels contain non-finite NDVI")
    del red, nir, recomputed

    with sources["original_statistics"].open(newline="", encoding="utf-8") as handle:
        original = list(csv.DictReader(handle))
    with sources["published_register"].open(newline="", encoding="utf-8") as handle:
        register = {row["bbl"]: row for row in csv.DictReader(handle)}
    require(len(original) == len(register) == 14, "Expected exactly 14 comparable parcels")
    require({int(row["sample_id"]) for row in original} == set(np.unique(labels[labels > 0]).tolist()), "Raster sample IDs differ from original statistics")
    require({row["bbl"] for row in original} == set(register), "Original and published parcel IDs differ")

    parcels = []
    baseline_errors = []
    register_errors = []
    mean_errors = []
    for row in original:
        published = register[row["bbl"]]
        sample_id = int(row["sample_id"])
        values = ndvi[(labels == sample_id) & valid]
        require(values.size == int(row["pixel_count"]) == int(published["pixel_count"]), f"Original pixel count differs for {row['bbl']}")
        require(values.size > 0, f"No valid pixels for {row['bbl']}")
        responses = []
        for threshold in THRESHOLDS:
            numerator = int(np.count_nonzero(values > np.float32(threshold)))
            responses.append({
                "threshold": threshold,
                "pixels_above": numerator,
                "vegetation_pct": float(numerator / values.size * 100.0),
            })
        baseline = next(item for item in responses if item["threshold"] == 0.20)
        baseline_errors.append(abs(baseline["vegetation_pct"] - float(row["veg_pct"])))
        register_errors.append(abs(baseline["vegetation_pct"] - float(published["veg_pct"])))
        mean_errors.append(abs(float(np.mean(values)) - float(row["ndvi_mean"])))
        require(all(responses[index]["pixels_above"] >= responses[index + 1]["pixels_above"] for index in range(len(responses) - 1)), "Percentages must be non-increasing as the threshold rises")
        parcels.append({
            "bbl": row["bbl"],
            "sample_id": sample_id,
            "address": row["address"],
            "history_group": published["history_group"],
            "history_label": GROUPS[published["history_group"]],
            "valid_pixel_count": int(values.size),
            "original_vegetation_pct_at_020": float(row["veg_pct"]),
            "responses": responses,
        })
    require(max(baseline_errors + register_errors) < 1e-12, "0.20 threshold does not reproduce retained measurements")
    require(max(mean_errors) < 1e-7, "Recomputed parcel mean NDVI differs from original statistics")

    summaries = []
    for index, threshold in enumerate(THRESHOLDS):
        groups = []
        for group, label in GROUPS.items():
            values = [parcel["responses"][index]["vegetation_pct"] for parcel in parcels if parcel["history_group"] == group]
            groups.append({
                "id": group,
                "label": label,
                "count": len(values),
                "median_vegetation_pct": float(np.median(values)),
                "min_vegetation_pct": min(values),
                "max_vegetation_pct": max(values),
            })
        summaries.append({
            "threshold": threshold,
            "groups": groups,
            "median_difference_percentage_points_built_then_open_minus_open_in_both": groups[1]["median_vegetation_pct"] - groups[0]["median_vegetation_pct"],
        })
    result = {
        "schema_version": 1,
        "analysis_date": "2026-11-27",
        "imagery_year": 2022,
        "baseline_threshold": 0.20,
        "thresholds": THRESHOLDS,
        "sample_count": len(parcels),
        "method": {
            "ndvi_formula": "(near infrared - red) / (near infrared + red)",
            "source_bands": {"red": 1, "near_infrared": 4},
            "comparison": "strictly greater than the selected threshold",
            "threshold_storage": "Threshold cast to float32, matching retained float32 NDVI and original NumPy comparison",
            "denominator": "All source-valid pixels assigned to each parcel in the retained GDAL ALL_TOUCHED sample-ID raster; valid when red + near infrared > 0",
            "geometry_and_assignment": "Retained current parcel geometry and existing sample-ID raster; no re-rasterisation or reassignment",
            "summary": "Median of per-parcel percentages within each historical group; each parcel has equal weight",
            "crs": "EPSG:3857 image grid; analytical comparisons use matching retained grids",
        },
        "quality_checks": {
            "all_three_raster_grids_match": True,
            "ndvi_matches_independent_red_nir_recomputation_exactly": True,
            "sample_ids_match_original_statistics": True,
            "all_14_original_and_published_pixel_counts_match": True,
            "max_original_020_percentage_error": max(baseline_errors),
            "max_published_register_020_percentage_error": max(register_errors),
            "max_original_mean_ndvi_error": max(mean_errors),
            "all_responses_non_increasing_with_threshold": True,
            "all_checks_passed": True,
        },
        "sources": [{"id": key, "file": str(path.relative_to(workspace)), "sha256": digest(path)} for key, path in sources.items()],
        "software": {"gdal": gdal.VersionInfo("RELEASE_NAME"), "numpy": np.__version__},
        "limitations": [
            "Sensitivity describes the analytical threshold choice; thresholds are not biological definitions of vegetation or forest.",
            "These 14 purposively selected parcels are not a representative citywide or neighbourhood sample.",
            "NDVI percentages are assigned-pixel proportions, not exact ground-area or tree-canopy coverage.",
            "The two historical groups record 1996 and 2018 snapshots, not exact or continuous vacancy durations.",
            "The 2022 imagery does not establish present-day vegetation, biodiversity, habitat quality, cooling, public access or management.",
            "Small descriptive group differences do not establish statistical significance, equivalence or a causal effect.",
        ],
        "group_summaries": summaries,
        "parcels": parcels,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(args.output), "quality_checks": result["quality_checks"], "group_summaries": summaries}, indent=2))


if __name__ == "__main__":
    main()

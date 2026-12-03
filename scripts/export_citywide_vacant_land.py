#!/usr/bin/env python3
"""Prepare the two context scales used by the interactive map.

Input is PLUTO/MapPLUTO release 26v2 as GeoParquet.  The source file used for
this build is the `nyc_pluto.parquet` file distributed by the open-source
`nycpluto` package, which reproduces NYC Department of City Planning's 26v2
release and preserves the MapPLUTO lot polygons.

All tax lots with PLUTO LandUse code 11 (Vacant Land) are retained in the
source GeoJSON, including records without usable geometry. The 24,663
administrative records include 423 null geometries and no empty geometries, leaving
24,240 mapped features. prepare_assignment04_data.py applies that mapping
filter while retaining the full administrative denominator. The East New
York screening set is read directly from the original matched 254-lot GIS layer rather than
reconstructed from its bounding rectangle.
The fourteen parcels with historical and NDVI evidence are exported by the
separate `export_temporary_forest_web_data.py` script.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import geopandas as gpd
from shapely.geometry import box, shape


ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "public" / "data"

# This is the analysis window used to create the Assignment 2/3 sample, in
# NAD83 / New York Long Island (ftUS), EPSG:2263.
STUDY_BOUNDS_2263 = (
    1_013_383.05766554,
    181_589.61744812,
    1_018_923.38789672,
    186_917.06596741,
)

BOROUGH_NAMES = {
    "MN": "Manhattan",
    "BX": "Bronx",
    "BK": "Brooklyn",
    "QN": "Queens",
    "SI": "Staten Island",
}


def write_geojson(frame: gpd.GeoDataFrame, destination: Path) -> None:
    # OGR may serialize an empty polygon as JSON null. Preserve the difference
    # between a source null geometry and an explicitly empty geometry so the
    # downstream denominator/exclusion checks can be reproduced.
    empty_shapes = [
        ({"type": geometry.geom_type,
          "geometries" if geometry.geom_type == "GeometryCollection" else "coordinates": []}
         if geometry is not None and geometry.is_empty else None)
        for geometry in frame.geometry
    ]
    frame.to_file(
        destination,
        driver="GeoJSON",
        engine="pyogrio",
        coordinate_precision=8,
    )
    if any(shape is not None for shape in empty_shapes):
        payload = json.loads(destination.read_text(encoding="utf-8"))
        if len(payload["features"]) != len(empty_shapes):
            raise ValueError("GeoJSON export changed the administrative record count")
        for feature, empty_shape in zip(payload["features"], empty_shapes):
            if empty_shape is not None:
                feature["geometry"] = empty_shape
        destination.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    # Tiny cadastral slivers can disappear when longitude/latitude coordinates
    # are rounded too aggressively. Check the serialized geometry, not only
    # the in-memory GeoDataFrame, so a lower output precision cannot silently
    # shrink the mappable population again.
    payload = json.loads(destination.read_text(encoding="utf-8"))
    serialized_mapped = sum(
        feature["geometry"] is not None
        and not shape(feature["geometry"]).is_empty
        for feature in payload["features"]
    )
    expected_mapped = sum(
        geometry is not None and not geometry.is_empty
        for geometry in frame.geometry
    )
    if len(payload["features"]) != len(frame) or serialized_mapped != expected_mapped:
        raise ValueError("GeoJSON serialization lost records or nonempty source geometries")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path, help="PLUTO 26v2 GeoParquet")
    args = parser.parse_args()

    lots = gpd.read_parquet(
        args.source,
        columns=["borough", "bbl", "address", "lotarea", "landuse", "geometry"],
        filters=[("landuse", "=", "11")],
    )
    if lots.crs.to_epsg() != 2263:
        raise ValueError(f"Expected EPSG:2263, received {lots.crs}")

    lots = lots[["borough", "bbl", "address", "lotarea", "geometry"]].copy()
    lots["borough_name"] = lots["borough"].map(BOROUGH_NAMES)
    lots["map_role"] = "NYC vacant tax lot - PLUTO land-use code 11"

    # A two-foot simplification is below the line weight at citywide web-map
    # scale, while reducing the download from the full tax-lot geometry.
    # This file is the retained administrative source, not just its map layer.
    # Downstream preparation explicitly counts null/empty exclusions before
    # exporting the mappable subset.
    citywide = lots.copy()
    citywide["geometry"] = citywide.geometry.simplify(2, preserve_topology=True)
    citywide = citywide.to_crs(4326)

    study_window = box(*STUDY_BOUNDS_2263)
    original_screen = ROOT.parents[1] / "assignment03/data/original/vacant_lots_current_mappluto26v2.gpkg"
    screened = gpd.read_file(original_screen).to_crs(4326)
    screened["map_role"] = "East New York screening set"

    window = gpd.GeoDataFrame(
        {
            "name": ["East New York field-study window"],
            "description": [
                "254 current vacant lots were screened here; 14 comparable lots "
                "have historical imagery and 2022 vegetation measurements."
            ],
        },
        geometry=[study_window],
        crs=2263,
    ).to_crs(4326)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    write_geojson(citywide, OUT_DIR / "nyc_vacant_land_26v2.geojson")
    write_geojson(screened, OUT_DIR / "east_new_york_screening_lots.geojson")
    write_geojson(window, OUT_DIR / "east_new_york_study_window.geojson")

    mapped_count = int((citywide.geometry.notna() & ~citywide.geometry.is_empty).sum())
    print(f"Citywide administrative records: {len(lots):,}; mapped features: {mapped_count:,}")
    print(f"East New York screening set: {len(screened):,}")


if __name__ == "__main__":
    main()

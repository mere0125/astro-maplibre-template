#!/usr/bin/env python3
"""Independently reconcile the atlas to recovered official PLUTO 26v2 inputs.

Requires GeoPandas, PyArrow, Pyogrio, Pandas and Shapely. The three downloaded
source archives and the pinned GeoParquet are retained in the course workspace
under final_data_archive/pluto26v2. No sources or website data are modified.
An explicit --parquet/--csv/--gdb working path can avoid cloud-file timeouts.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import geopandas as gpd
import pandas as pd
import pyarrow.parquet as pq
import pyogrio
import shapely

REPO = Path(__file__).resolve().parents[1]
WORKSPACE = REPO.parents[1]
ARCHIVE = WORKSPACE / "final_data_archive/pluto26v2"


def digest(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def normalized(values: pd.Series) -> pd.Series:
    return values.fillna("").astype(str).str.strip()


def bbls(values: pd.Series) -> pd.Series:
    return pd.to_numeric(values).astype("int64").astype(str)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--parquet", type=Path, default=ARCHIVE / "nyc_pluto_26v2_full.parquet")
    parser.add_argument("--csv", type=Path, default=ARCHIVE / "nyc_pluto_26v2_csv/pluto_26v2.csv")
    parser.add_argument("--gdb", type=Path, default=ARCHIVE / "nyc_mappluto_26v2_fgdb/MapPLUTO26v2.gdb")
    parser.add_argument("--output", type=Path, default=ARCHIVE / "citywide_reconciliation.json")
    args = parser.parse_args()

    official = pd.read_csv(args.csv, usecols=["bbl", "borough", "address", "lotarea", "landuse", "version"], dtype=str, keep_default_na=False)
    official["bbl"] = bbls(official.bbl)
    full_keys = pq.read_table(args.parquet, columns=["bbl", "version"]).to_pandas()
    assert len(official) == 858284 and official.bbl.is_unique
    assert len(full_keys) == 858284 and full_keys.bbl.is_unique
    assert set(official.version) == {"26v2"} == set(full_keys.version)
    assert set(official.bbl) == set(full_keys.bbl)
    print("Complete city tables: 858284 unique BBLs and version 26v2 agree.", flush=True)

    vacant_csv = official.loc[official.landuse == "11"].set_index("bbl").sort_index()
    vacant = gpd.read_parquet(args.parquet, columns=["bbl", "borough", "address", "lotarea", "landuse", "version", "geometry"], filters=[("landuse", "=", "11")]).set_index("bbl").sort_index()
    assert len(vacant_csv) == len(vacant) == 24663
    assert set(vacant_csv.index) == set(vacant.index)
    for field in ("borough", "address"):
        assert normalized(vacant[field]).equals(normalized(vacant_csv[field])), field
    assert vacant.lotarea.astype(float).equals(pd.to_numeric(vacant_csv.lotarea).astype(float))

    official_geometry = gpd.read_file(args.gdb, layer="MapPLUTO_26v2_clipped", where="LandUse = '11'", columns=["BBL", "Borough", "Address", "LotArea", "LandUse", "Version"])
    official_geometry["bbl"] = bbls(official_geometry.BBL)
    official_geometry = official_geometry.set_index("bbl").sort_index()
    assert len(official_geometry) == 24240 and official_geometry.index.is_unique
    assert set(official_geometry.index) == set(vacant.loc[vacant.geometry.notna()].index)
    package_geometry = vacant.loc[official_geometry.index]
    assert (official_geometry.geometry.to_wkb().values == package_geometry.geometry.to_wkb().values).all()
    for first, second in [("Borough", "borough"), ("Address", "address"), ("Version", "version")]:
        assert normalized(official_geometry[first]).equals(normalized(package_geometry[second])), first
    assert official_geometry.LotArea.astype(float).equals(package_geometry.lotarea.astype(float))
    print("All 24663 vacancy records and 24240 official geometries agree.", flush=True)

    source = gpd.read_file(REPO / "public/data/nyc_vacant_land_26v2.geojson").set_index("bbl").sort_index()
    assert set(source.index) == set(vacant.index)
    assert len(source) == 24663
    assert int(source.geometry.isna().sum()) == 423
    assert int(source.geometry.is_empty.sum()) == 0
    for field in ("borough", "address"):
        assert normalized(source[field]).equals(normalized(vacant[field])), field
    assert source.lotarea.astype(float).equals(vacant.lotarea.astype(float))
    expected = package_geometry.geometry.simplify(2, preserve_topology=True)
    serialized = source.loc[official_geometry.index].to_crs(2263).geometry
    error = shapely.hausdorff_distance(expected.values, serialized.values)
    assert float(error.max()) < 0.03

    city = gpd.read_file(REPO / "public/data/assignment04/citywide.geojson").set_index("bbl").sort_index()
    sites = gpd.read_file(REPO / "public/data/assignment04/citywide_sites.geojson").set_index("bbl").sort_index()
    assert set(city.index) == set(sites.index) == set(official_geometry.index)
    assert len(city) == len(sites) == 24240
    assert not city.geometry.is_empty.any() and city.geometry.is_valid.all()
    assert not sites.geometry.is_empty.any() and sites.geometry.geom_type.eq("Point").all()
    assert (city.geometry.to_wkb().values == source.loc[city.index].geometry.to_wkb().values).all()
    assert set(city.geometry.geom_type) <= {"Polygon", "MultiPolygon"}
    assert (city.to_crs(2263).area > 0).all()
    assert shapely.within(sites.geometry.values, city.geometry.values).all()

    screen = gpd.read_file(WORKSPACE / "assignment03/data/original/vacant_lots_current_mappluto26v2.gpkg")
    screen["bbl"] = screen.bbl.astype(str)
    assert len(screen) == 254 and screen.bbl.is_unique
    assert set(screen.bbl).issubset(set(vacant.index))
    sample = gpd.read_file(WORKSPACE / "assignment03/data/processed/vacancy_vegetation_2022.gpkg")
    assert len(sample) == 14 and set(sample.bbl).issubset(set(screen.bbl))

    manifest = json.loads((REPO / "public/data/assignment04/manifest.json").read_text())
    expected_counts = {"city_records":24663,"city_mapped":24240,"city_null":423,"city_empty":0,"screening":254,"samples":14}
    assert manifest["counts"] == expected_counts
    boroughs = []
    for row in manifest["boroughs"]:
        code = row["code"]
        records = int((vacant.borough == code).sum())
        mapped = int((official_geometry.Borough == code).sum())
        assert (row["records"], row["mapped"], row["not_mapped"]) == (records, mapped, records-mapped)
        boroughs.append({"code":code,"name":row["name"],"records":records,"mapped":mapped,"not_mapped":records-mapped})
    assert manifest["lineage"]["citywide_source_sha256"] == digest(REPO / "public/data/nyc_vacant_land_26v2.geojson")

    old_file = ARCHIVE / "before_precision_repair/public/data/nyc_vacant_land_26v2.geojson"
    old = gpd.read_file(old_file).set_index("bbl")
    lost = old.index[old.geometry.is_empty].tolist()
    assert len(lost) == 27 and set(lost).issubset(set(city.index))
    result = {
        "checked_date":"2026-12-03", "release":"26v2 - August 2026", "complete_city_rows":858284,
        "checks":"Official CSV attributes and official FGDB geometry reconciled against the pinned complete GeoParquet; then the full exporter/preparation pipeline was rerun.",
        "counts":expected_counts, "boroughs":boroughs,
        "all_city_bbl_sets_equal":True, "vacant_attributes_equal_after_whitespace_normalization":True,
        "official_vacant_geometry_wkb_equal_count":24240,
        "mapped_positive_area_valid_polygon_count":24240, "locator_points_strictly_inside_web_parcels_count":24240,
        "max_web_coordinate_roundtrip_error_feet_after_2ft_simplification":float(error.max()),
        "restored_small_parcel_count":len(lost), "restored_small_parcel_bbls":lost,
        "precision_issue":"Six-decimal GeoJSON serialization collapsed 27 genuine small polygons; seven decimals still collapsed 1. Eight decimals preserve all 24240 nonempty official vacancy geometries.",
        "parquet_sha256":digest(args.parquet), "official_csv_sha256":digest(args.csv),
        "published_source_sha256":digest(REPO / "public/data/nyc_vacant_land_26v2.geojson"),
        "published_citywide_sha256":digest(REPO / "public/data/assignment04/citywide.geojson"),
        "published_citywide_sites_sha256":digest(REPO / "public/data/assignment04/citywide_sites.geojson"),
        "scope":"The 14 parcel measurements and the 2022 NDVI analysis were not altered by this citywide geometry repair. This is source and computational verification, not field validation of contemporary ecological conditions.",
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2)+"\n")
    print(json.dumps(result, indent=2), flush=True)


if __name__ == "__main__":
    main()

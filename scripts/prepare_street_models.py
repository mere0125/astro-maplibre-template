#!/usr/bin/env python3
"""Prepare a dated, real-footprint block model for each photographic context.

Uses NYC OTI BUILDING (5zhs-2jue) records downloaded without a row-limit
truncation, plus the atlas's retained image bounds and parcel geometry.
Requires GDAL/OGR. Heights are the recorded HEIGHT_ROOF in feet above ground;
no tree, terrain, facade, or missing-height reconstruction is attempted.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path

from osgeo import ogr, osr

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parents[1]


def crs(code):
    reference = osr.SpatialReference()
    reference.ImportFromEPSG(code)
    reference.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return reference


def box(bounds):
    a, b, c, d = bounds
    ring = ogr.Geometry(ogr.wkbLinearRing)
    for x, y in [(a, b), (c, b), (c, d), (a, d), (a, b)]:
        ring.AddPoint_2D(x, y)
    polygon = ogr.Geometry(ogr.wkbPolygon)
    polygon.AddGeometry(ring)
    return polygon


def polygons(geometry):
    kind = ogr.GT_Flatten(geometry.GetGeometryType())
    if kind == ogr.wkbPolygon:
        yield geometry
    elif kind in [ogr.wkbMultiPolygon, ogr.wkbGeometryCollection]:
        for index in range(geometry.GetGeometryCount()):
            yield from polygons(geometry.GetGeometryRef(index))


def normalized_rings(geometry, bounds):
    a, b, c, d = bounds
    return [
        [[round((ring.GetX(i) - a) / (c - a) * 12 - 6, 6),
          round((ring.GetY(i) - b) / (d - b) * 12 - 6, 6)]
         for i in range(ring.GetPointCount())]
        for ring in [geometry.GetGeometryRef(i) for i in range(geometry.GetGeometryCount())]
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', type=Path, default=WORKSPACE / 'outputs/final_delivery/source_data')
    parser.add_argument('--output', type=Path, default=ROOT / 'public/data/final-atlas/street-models.json')
    args = parser.parse_args()
    ogr.UseExceptions()
    raw_file = args.source_dir / 'nyc_building_footprints_dec03.json'
    rows = json.loads(raw_file.read_text())
    metadata = json.loads((args.source_dir / 'nyc_building_footprints_metadata_dec03.json').read_text())
    download = json.loads((args.source_dir / 'building_source_download.json').read_text())
    manifest = json.loads((ROOT / 'public/data/assignment04/manifest.json').read_text())
    parcels = json.loads((ROOT / 'public/data/assignment04/parcels.geojson').read_text())
    mercator = osr.CoordinateTransformation(crs(4326), crs(3857))
    feet = osr.CoordinateTransformation(crs(3857), crs(2263))
    ids = [row['doitt_id'] for row in rows]
    if len(ids) != len(set(ids)):
        raise ValueError('Source pagination contains duplicate DOITT_IDs')
    buildings = []
    excluded = {'non_building_code': 0, 'missing_or_invalid_geometry': 0}
    for row in rows:
        if str(row.get('feature_code')) not in ['2100', '5110']:
            excluded['non_building_code'] += 1
            continue
        geometry = ogr.CreateGeometryFromJson(json.dumps(row.get('the_geom')))
        if geometry is None or geometry.IsEmpty() or not geometry.IsValid():
            excluded['missing_or_invalid_geometry'] += 1
            continue
        geometry.Transform(mercator)
        value = float(row.get('height_roof') or 0)
        height = value if math.isfinite(value) and value > 0 else None
        buildings.append((row['doitt_id'], height, geometry))
    scenes = {}
    for feature in parcels['features']:
        p = feature['properties']
        bbl = p['bbl']
        bounds = manifest['image_bounds'][bbl]['epsg3857']
        extent = box(bounds)
        a, b, c, d = bounds
        left = feet.TransformPoint(a, (b+d)/2)
        right = feet.TransformPoint(c, (b+d)/2)
        bottom = feet.TransformPoint((a+c)/2, b)
        top = feet.TransformPoint((a+c)/2, d)
        width = math.hypot(right[0]-left[0], right[1]-left[1])
        depth = math.hypot(top[0]-bottom[0], top[1]-bottom[1])
        parcel = ogr.CreateGeometryFromJson(json.dumps(feature['geometry']))
        parcel.Transform(mercator)
        parcel = parcel.Intersection(extent)
        model_buildings = []
        for identifier, height, geometry in buildings:
            if not geometry.Intersects(extent):
                continue
            clipped = geometry.Intersection(extent)
            for index, polygon in enumerate(polygons(clipped)):
                if polygon.IsEmpty() or polygon.GetArea() < .02:
                    continue
                rings = normalized_rings(polygon, bounds)
                model_buildings.append({'id': f'{identifier}-{index}', 'height_ft': height, 'rings': rings})
        scenes[bbl] = {
            'ground_width_ft': width, 'ground_depth_ft': depth,
            'parcel_rings': [normalized_rings(poly, bounds) for poly in polygons(parcel)],
            'buildings': model_buildings,
            'image': manifest['images'][bbl]['2022_rgb'],
            'image_year': 2022,
        }
    output = {
        'source': {
            'url': 'https://data.cityofnewyork.us/City-Government/BUILDING/5zhs-2jue',
            'query_url': download['url'], 'retrieved_at': download['retrieved_at'],
            'dataset_updated_at': datetime.fromtimestamp(metadata['rowsUpdatedAt'], timezone.utc).isoformat(),
            'metadata_url': 'https://github.com/CityOfNewYork/nyc-geo-metadata/blob/main/Metadata/Metadata_BuildingFootprints.md',
            'description': 'NYC OTI building and garage footprints; recorded roof heights in feet above ground.',
            'raw_sha256': hashlib.sha256(raw_file.read_bytes()).hexdigest(),
            'raw_rows': len(rows), 'unique_source_ids': len(set(ids)), 'exclusions': excluded,
            'limitations': [
                'The 2026 footprint snapshot is separate from the 2022 ground photograph; this is not a reconstruction of either date.',
                'A level base is used. No terrain, vegetation height, facade, or solar exposure is inferred.',
                'Missing or zero roof height is unknown and remains a flat footprint.',
                'Building and garage geometry is clipped to the approximately 450-foot photographic frame.',
                'Lighting and shadows are presentation effects, not measured environmental conditions.',
            ],
        },
        'scenes': scenes,
    }
    if len(scenes) != 14 or any(not scene['buildings'] for scene in scenes.values()):
        raise ValueError('Expected fourteen populated geographic contexts')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, separators=(',', ':')))
    for bbl, scene in scenes.items():
        known = [b['height_ft'] for b in scene['buildings'] if b['height_ft'] is not None]
        print(bbl, 'parts', len(scene['buildings']), 'unknown heights', len(scene['buildings'])-len(known),
              'height range ft', [min(known), max(known)] if known else [], 'ground width ft', round(scene['ground_width_ft'], 3))
    print('Saved', args.output, args.output.stat().st_size, 'bytes')


if __name__ == '__main__':
    main()

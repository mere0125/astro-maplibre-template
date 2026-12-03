#!/usr/bin/env python3
"""Sample real NDVI pixel centers for an explicitly artistic plant illustration.

This writes a new display dataset only. It never changes parcel measurements,
rasters, geometry or source imagery. Placement centers and ALL_TOUCHED research
statistics are different populations and are kept separately named.

Requires NumPy and GDAL/OGR, available in the installed QGIS Python runtime.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path

import numpy as np
from osgeo import gdal, ogr, osr

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parents[1]
THRESHOLD = 0.20


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def crs(code):
    result = osr.SpatialReference()
    result.ImportFromEPSG(code)
    result.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return result


def polygons(geometry):
    kind = ogr.GT_Flatten(geometry.GetGeometryType())
    if kind == ogr.wkbPolygon:
        yield geometry
    elif kind in [ogr.wkbMultiPolygon, ogr.wkbGeometryCollection]:
        for index in range(geometry.GetGeometryCount()):
            yield from polygons(geometry.GetGeometryRef(index))


def normalize(x, y, bounds):
    a, b, c, d = bounds
    return [round((x-a)/(c-a)*12-6, 9), round((y-b)/(d-b)*12-6, 9)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace', type=Path, default=WORKSPACE)
    parser.add_argument('--max-positions', type=int, default=700)
    parser.add_argument('--output', type=Path, default=ROOT/'public/data/final-atlas/garden-signals.json')
    args = parser.parse_args()
    if not 1 <= args.max_positions <= 700:
        raise ValueError('max-positions must be between 1 and 700')
    gdal.UseExceptions()
    ogr.UseExceptions()
    inputs = {
        'ndvi': args.workspace/'assignment03/data/processed/naip_2022_ndvi.tif',
        'labels': args.workspace/'assignment03/data/analysis/parcel_labels_3857.tif',
        'parcels': ROOT/'public/data/assignment04/parcels.geojson',
        'register': ROOT/'public/data/assignment04/field_register.csv',
        'manifest': ROOT/'public/data/assignment04/manifest.json',
    }
    source = gdal.Open(str(inputs['ndvi']))
    labels = gdal.Open(str(inputs['labels']))
    assert source.GetGeoTransform() == labels.GetGeoTransform()
    assert source.GetProjection() == labels.GetProjection()
    assert (source.RasterXSize, source.RasterYSize) == (labels.RasterXSize, labels.RasterYSize)
    gt = source.GetGeoTransform()
    assert gt[1] > 0 and gt[5] < 0 and gt[2] == gt[4] == 0
    ndvi = source.GetRasterBand(1).ReadAsArray()
    label_values = labels.GetRasterBand(1).ReadAsArray()
    nodata = source.GetRasterBand(1).GetNoDataValue()
    valid = np.isfinite(ndvi) & (ndvi != nodata)
    threshold = np.float32(THRESHOLD)
    layer = json.loads(inputs['parcels'].read_text())
    manifest = json.loads(inputs['manifest'].read_text())
    with inputs['register'].open(newline='') as handle:
        register = {row['bbl']: row for row in csv.DictReader(handle)}
    transform = osr.CoordinateTransformation(crs(4326), crs(3857))
    output_parcels = {}
    for feature in layer['features']:
        properties = feature['properties']
        bbl = properties['bbl']
        bounds = manifest['image_bounds'][bbl]['epsg3857']
        geometry = ogr.CreateGeometryFromJson(json.dumps(feature['geometry']))
        geometry.Transform(transform)
        assert geometry.IsValid() and not geometry.IsEmpty()
        a, c, b, d = geometry.GetEnvelope()
        col0 = max(0, math.floor((a-gt[0])/gt[1])-1)
        col1 = min(source.RasterXSize, math.ceil((c-gt[0])/gt[1])+1)
        row0 = max(0, math.floor((d-gt[3])/gt[5])-1)
        row1 = min(source.RasterYSize, math.ceil((b-gt[3])/gt[5])+1)
        crop = ndvi[row0:row1, col0:col1]
        eligible = []
        center_valid = 0
        for local_row, local_col in zip(*np.where(valid[row0:row1, col0:col1])):
            row, col = row0+int(local_row), col0+int(local_col)
            x, y = gt[0]+(col+.5)*gt[1], gt[3]+(row+.5)*gt[5]
            point = ogr.Geometry(ogr.wkbPoint)
            point.AddPoint_2D(x, y)
            if not geometry.Contains(point):
                continue
            center_valid += 1
            value = crop[local_row, local_col]
            if value > threshold:
                eligible.append((row, col, x, y, float(value)))
        # SHA ordering scatters a deterministic subset spatially, without
        # selecting bigger NDVI values or making an ecological density model.
        ordered = sorted(eligible, key=lambda p: hashlib.sha256(f'{bbl}:{p[0]}:{p[1]}'.encode()).digest())
        sampled = ordered[:args.max_positions]
        positions = []
        for row, col, x, y, value in sampled:
            nx, ny = normalize(x, y, bounds)
            # Verify the serialized display coordinate round trip, not just
            # the original pixel center, remains strictly in the parcel.
            px = (nx+6)/12*(bounds[2]-bounds[0])+bounds[0]
            py = (ny+6)/12*(bounds[3]-bounds[1])+bounds[1]
            test = ogr.Geometry(ogr.wkbPoint)
            test.AddPoint_2D(px, py)
            assert geometry.Contains(test)
            assert -6 <= nx <= 6 and -6 <= ny <= 6 and value > threshold
            positions.append([nx, ny, value])
        outline = [
            [[normalize(ring.GetX(i), ring.GetY(i), bounds) for i in range(ring.GetPointCount())]
             for ring in [poly.GetGeometryRef(j) for j in range(poly.GetGeometryCount())]]
            for poly in polygons(geometry)
        ]
        assigned = ndvi[(label_values == int(properties['sample_id'])) & valid]
        count = int(assigned.size)
        above = int(np.count_nonzero(assigned > threshold))
        pct = above/count*100
        assert count == int(register[bbl]['pixel_count']) == properties['pixel_count']
        assert abs(pct-float(register[bbl]['veg_pct'])) < 1e-12
        assert abs(pct-properties['veg_pct']) < 1e-12
        output_parcels[bbl] = {
            'address': properties['address'],
            'positions': positions, 'outline': outline,
            'valid_pixel_count': count, 'n_above': above, 'pixel_share_pct': pct,
            'render_position_count': len(positions),
            'eligible_center_count': len(eligible), 'valid_center_count': center_valid,
            'placement_method': 'At most 700 deterministic samples of valid NDVI pixel centers strictly inside this parcel and strictly above 0.20; counts are artistic placements, not plants or the research numerator.',
            'measurement_method': 'Retained ALL_TOUCHED sample-ID raster; values reproduce the original published parcel register.',
            'source_image_year': 2022, 'image_bounds_3857': bounds,
            'coordinate_system': 'Normalized same photographic frame as street-models.json: x east positive, y north positive, frame edges -6 to +6.',
        }
        print(bbl, 'measured', above, '/', count, 'center candidates', len(eligible), 'render samples', len(positions))
    assert len(output_parcels) == 14
    result = {
        'schema_version': 1,
        'default_bbl': '3037250012',
        'source': {
            'imagery_year': 2022, 'threshold': THRESHOLD,
            'formula': '(near infrared - red) / (near infrared + red)',
            'comparison': 'strictly greater than 0.20, cast to Float32 to match the retained NDVI raster',
            'maximum_render_positions_per_parcel': args.max_positions,
            'sha': {key: digest(path) for key, path in inputs.items()},
            'limitations': [
                'An artistic illustration informed by real spectral pixel positions; it is not a reconstruction of individual vegetation.',
                'NDVI cannot distinguish trees from grass, establish plant species, height, number, canopy structure or present-day growth.',
                'Plant forms, sizes, colours, animation and lighting in the opening illustration are artistic choices.',
                'Center-in-polygon placement samples differ from the ALL_TOUCHED pixels used for published research measurements.',
                'render_position_count and eligible_center_count must never be presented as plant counts or substituted for n_above.',
                'The 2022 image is a dated observation; it does not establish contemporary site conditions.',
            ],
        },
        'quality_checks': {
            'all_fourteen_parcels_present': True,
            'all_serialized_centers_strictly_inside_their_parcel': True,
            'all_sample_values_strictly_above_threshold': True,
            'published_all_touched_counts_and_percentages_unchanged': True,
            'all_checks_passed': True,
        },
        'parcels': output_parcels,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, separators=(',', ':')))
    print('Saved', args.output, args.output.stat().st_size, 'bytes')


if __name__ == '__main__':
    main()

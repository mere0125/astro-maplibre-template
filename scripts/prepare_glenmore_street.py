"""Fetch NYC OTI sidewalks and pavement edges for the existing Glenmore image frame.

Requires Shapely, pyproj, pyogrio and geopandas. Supply the NYC MapPLUTO 26v2
FGDB ZIP to --mappluto-zip; the official download is named in MAPPLUTO_URL. Pass --cache /path/to/folder to reuse archived
Socrata query responses and metadata named glenmore-{dataset_id}[-metadata].json.
"""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from math import atan, degrees, exp, pi
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from pyproj import Transformer
from shapely.geometry import Polygon, box, shape
from pyogrio import read_dataframe
from shapely.ops import transform

ROOT = Path(__file__).resolve().parents[1]
BBL = '3037250012'
LAYERS = [('sidewalks', '52n9-sdep', 'Polygon'), ('pavement_edges', 'vs44-rznx', 'LineString')]
MAPPLUTO_URL = 'https://s-media.nyc.gov/agencies/dcp/assets/files/zip/data-tools/bytes/mappluto/nyc_mappluto_26v2_fgdb.zip'
CAPTURE_RULES = 'https://github.com/CityOfNewYork/nyc-planimetrics/blob/main/Capture_Rules.md'


def get_bytes(url, path):
    if path and path.exists():
        return path.read_bytes()
    with urlopen(Request(url, headers={'User-Agent': 'TemporaryForestAtlas/1.0'}), timeout=90) as response:
        content = response.read()
    if path:
        path.write_bytes(content)
    return content


def single_parts(geometry, kind):
    if geometry.is_empty:
        return
    if geometry.geom_type == kind:
        yield geometry
    elif hasattr(geometry, 'geoms'):
        for part in geometry.geoms:
            yield from single_parts(part, kind)


def prepare(signals, cache=None):
    frame = json.loads(signals.read_text())['parcels'][BBL]['image_bounds_3857']
    left, bottom, right, top = frame
    # The query polygon is the inverse Web Mercator of the same published rectangle.
    west, east = [degrees(x / 6378137) for x in (left, right)]
    south, north = [degrees(2 * atan(exp(y / 6378137)) - pi / 2) for y in (bottom, top)]
    corners = [(west, south), (east, south), (east, north), (west, north), (west, south)]
    wkt = 'POLYGON((' + ','.join(f'{x} {y}' for x, y in corners) + '))'
    query = urlencode({'$where': f"intersects(the_geom,'{wkt}')", '$limit': 10000, '$order': 'source_id'})
    clip = box(*frame)
    reproject = Transformer.from_crs(4326, 3857, always_xy=True).transform

    def normalized(coords):
        return [[round((x-left)*12/(right-left)-6, 8), round((y-bottom)*12/(top-bottom)-6, 8)] for x, y in coords]

    result = {'bbl': BBL, 'frame_epsg3857': frame, 'source': {},
              'coordinates': 'x east, y north in the same -6 to +6 frame as the aerial and building model',
              'interpretation': 'NYC OTI planimetric geometry from the 2022 update. Publication dates describe the source releases. These layers record horizontal mapped features. Surface materials, pavement joints and curb heights are not provided.'}
    for key, dataset, kind in LAYERS:
        url = f'https://data.cityofnewyork.us/resource/{dataset}.json?{query}'
        meta_url = f'https://data.cityofnewyork.us/api/views/{dataset}'
        raw = get_bytes(url, cache / f'glenmore-{dataset}.json' if cache else None)
        meta = json.loads(get_bytes(meta_url, cache / f'glenmore-{dataset}-metadata.json' if cache else None))
        rows = json.loads(raw)
        if not isinstance(rows, list) or not 0 < len(rows) < 10000 or len({row['source_id'] for row in rows}) != len(rows):
            raise ValueError(f'Unexpected or potentially truncated response from {dataset}')
        update = datetime.fromtimestamp(meta['rowsUpdatedAt'], timezone.utc).date().isoformat()
        result['source'][key] = {'title': meta['name'], 'steward': 'NYC Office of Technology and Innovation',
                                 'url': f'https://data.cityofnewyork.us/d/{dataset}', 'query_url': url,
                                 'metadata_url': meta_url, 'capture_rules': CAPTURE_RULES, 'data_updated_utc': update,
                                 'source_records': len(rows), 'response_sha256': sha256(raw).hexdigest()}
        pieces = []
        for row in rows:
            geom = transform(reproject, shape(row['the_geom']))
            if not geom.is_valid:
                raise ValueError(f"Invalid source geometry {row['source_id']}")
            for part_number, part in enumerate(single_parts(geom.intersection(clip), kind)):
                props = {'id': row['source_id'].removesuffix('.0'), 'part': part_number, 'subcode': int(row['sub_code'])}
                if kind == 'Polygon':
                    props['rings'] = [normalized(r.coords) for r in [part.exterior, *part.interiors]]
                else:
                    props['points'] = normalized(part.coords)
                pieces.append(props)
        result[key] = pieces
    return result


def adjoining_buildings(record, models_path, archive):
    frame = record['frame_epsg3857']
    west, south, east, north = frame
    feet = Transformer.from_crs(3857, 2263, always_xy=True)
    source = '/vsizip/' + str(archive.resolve()) + '/MapPLUTO26v2.gdb'
    parcels = read_dataframe(source, layer='MapPLUTO_26v2_clipped', bbox=feet.transform_bounds(*frame),
                             columns=['BBL', 'Address', 'NumBldgs', 'NumFloors'])
    if parcels.crs.to_epsg() != 2263:
        raise ValueError('MapPLUTO coordinate system has changed')
    parcels = {int(row.BBL): row for row in parcels.itertuples()}
    buildings = json.loads(models_path.read_text())['scenes'][BBL]['buildings']

    def lot_coordinates(ring):
        return [feet.transform(west + (x+6)*(east-west)/12, south + (y+6)*(north-south)/12) for x, y in ring]

    footprints = {}
    for building in buildings:
        outer, *holes = map(lot_coordinates, building['rings'])
        footprints[building['id']] = Polygon(outer, holes)
    result = []
    for bbl in (3037250011, 3037250014):
        lot = parcels[bbl]
        if lot.NumBldgs != 1 or parcels[int(BBL)].geometry.distance(lot.geometry) > 1:
            raise ValueError(f'Unexpected adjoining parcel condition for {bbl}')
        matches = [(key, geom.intersection(lot.geometry).area / geom.area) for key, geom in footprints.items()]
        candidates = [(key, share) for key, share in matches if share >= .95]
        if len(candidates) != 1:
            raise ValueError(f'No unique footprint match for {bbl}')
        key, share = candidates[0]
        result.append({'bbl': str(bbl), 'footprint_id': key, 'address': lot.Address.title(),
                       'floors': int(lot.NumFloors), 'footprint_area_share_on_lot': round(share, 5)})
    record['frontage_buildings'] = result
    record['source']['frontage_buildings'] = {
        'title': 'NYC Department of City Planning - MapPLUTO 26v2',
        'url': MAPPLUTO_URL, 'archive_sha256': sha256(archive.read_bytes()).hexdigest(),
        'method': 'Both adjoining tax lots have one recorded building. Each matched footprint has at least 95% of its area inside its lot in EPSG:2263. Address and floor count are lot attributes.'
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--signals', type=Path, default=ROOT / 'public/data/final-atlas/garden-signals.json')
    parser.add_argument('--street-models', type=Path, default=ROOT / 'public/data/final-atlas/street-models.json')
    parser.add_argument('--mappluto-zip', required=True, type=Path)
    parser.add_argument('--output', type=Path, default=ROOT / 'public/data/final-atlas/glenmore-sidewalks.json')
    parser.add_argument('--cache', type=Path)
    args = parser.parse_args()
    if args.cache:
        args.cache.mkdir(parents=True, exist_ok=True)
    record = prepare(args.signals, args.cache)
    adjoining_buildings(record, args.street_models, args.mappluto_zip)
    args.output.write_text(json.dumps(record, separators=(',', ':'), allow_nan=False) + '\n')
    print(f"Saved {len(record['sidewalks'])} sidewalk polygon parts and {len(record['pavement_edges'])} pavement-edge line parts")

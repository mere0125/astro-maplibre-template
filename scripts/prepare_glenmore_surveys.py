"""Build the 2014 survey geometry for 492 Glenmore's opening scene.

Usage: python prepare_glenmore_surveys.py DA_WISE_GML.zip
Pass "-" to read the uncompressed DA20 CityGML member on standard input.
Requires pyproj, lxml, numpy, and Shapely 2.1 with GEOS 3.10 or later.
"""

import argparse
import json
from pathlib import Path
import sys
import zipfile

from lxml import etree
import numpy as np
from pyproj import Transformer
from shapely import constrained_delaunay_triangles
from shapely.geometry import Polygon, shape
from shapely.ops import transform, unary_union

ROOT = Path(__file__).resolve().parents[1]
BBL = "3037250012"
MEMBER = "DA_WISE_GMLs/DA20_3D_Buildings_Merged.gml"
FEET_TO_METRES = 1200 / 3937
GML = "http://www.opengis.net/gml"
BUILDING = "http://www.opengis.net/citygml/building/1.0"
GENERICS = "http://www.opengis.net/citygml/generics/1.0"
NAMESPACES = {"g": GML, "b": BUILDING, "a": GENERICS}


def rings_for_surface(element, surface):
    result = []
    for polygon in element.findall(f".//b:{surface}//g:Polygon", NAMESPACES):
        rings = []
        for pos in polygon.findall(".//g:posList", NAMESPACES):
            points = np.array(pos.text.split(), dtype=float).reshape(-1, 3)
            if not np.array_equal(points[0], points[-1]):
                raise ValueError("Unclosed survey polygon")
            rings.append(points[:-1])
        result.append(rings)
    return result


def triangulate(rings):
    """Triangulate each planar 3D surface in its best-conditioned 2D projection."""
    outline = rings[0]
    normal = np.sum(np.cross(outline - outline[0], np.roll(outline, -1, axis=0) - outline[0]), axis=0)
    axes = np.delete(np.arange(3), np.argmax(abs(normal)))
    projected = [r[:, axes] for r in rings]
    polygon = Polygon(projected[0], projected[1:])
    lookup = {tuple(v[axes]): v for r in rings for v in r}
    if not polygon.is_valid or polygon.area < 1e-6:
        raise ValueError("Invalid survey face")
    triangles = constrained_delaunay_triangles(polygon).geoms
    if not np.isclose(sum(t.area for t in triangles), polygon.area, rtol=1e-6, atol=1e-6):
        raise ValueError("Triangulation does not match face area")
    for t in triangles:
        a, b, c = (lookup[tuple(q)] for q in list(t.exterior.coords)[:3])
        if np.dot(np.cross(b - a, c - a), normal) < 0:
            b, c = c, b
        yield a, b, c


def prepare(stream):
    public = ROOT / "public/data"
    scene = json.loads((public / "final-atlas/street-models.json").read_text())["scenes"][BBL]
    left, bottom, right, top = json.loads((public / "assignment04/manifest.json").read_text())["image_bounds"][BBL]["epsg3857"]
    with zipfile.ZipFile(public / "final-atlas/building-source-snapshot.zip") as snapshot:
        records = {row["doitt_id"]: row for row in json.loads(snapshot.read("nyc_building_footprints_dec03.json"))}
    current = {b["id"]: b for b in scene["buildings"]}
    project = Transformer.from_crs(4326, 2263, always_xy=True).transform
    view = Transformer.from_crs(2263, 3857, always_xy=True).transform
    result = {}
    for _, element in etree.iterparse(stream, tag=f"{{{BUILDING}}}Building"):
        key = element.findtext("a:stringAttribute[@name='DOITT_ID']/a:value", namespaces=NAMESPACES)
        bin_id = element.findtext("a:stringAttribute[@name='BIN']/a:value", namespaces=NAMESPACES)
        part = f"{key}-0"
        if part in current and f"{key}-1" not in current and bin_id == records[key]["bin"]:
            record = current[part]
            ground = rings_for_surface(element, "GroundSurface")
            roofs = rings_for_surface(element, "RoofSurface")
            walls = rings_for_surface(element, "WallSurface")
            if ground and len(roofs) > 1 and walls and record["height_ft"]:
                plan = unary_union([Polygon(r[0][:, :2], [h[:, :2] for h in r[1:]]) for r in ground])
                recent = transform(project, shape(records[key]["the_geom"]))
                intersection = plan.intersection(recent).area
                iou = intersection / plan.union(recent).area
                coverage = min(intersection / plan.area, intersection / recent.area)
                offset = plan.centroid.distance(recent.centroid) * FEET_TO_METRES
                ground_z = np.concatenate([r[:, 2] for p in ground for r in p])
                points = np.concatenate([r for p in roofs + walls for r in p])
                x, y = view(points[:, 0], points[:, 1])
                inside = min(x) >= left and max(x) <= right and min(y) >= bottom and max(y) <= top
                within_current_frame = all(abs(v) < 5.99999 for ring in record["rings"] for pt in ring for v in pt)
                base = float(ground_z.min())
                heights = points[:, 2] - base
                height_delta = abs(float(heights.max()) - record["height_ft"])
                multiple_elevations = max(r[0][0, 2] for r in roofs) - min(r[0][0, 2] for r in roofs) >= 1
                if (inside and within_current_frame and iou >= .85 and coverage >= .92 and offset <= 1
                        and height_delta <= 3 and np.ptp(ground_z) <= .05 and heights.min() >= -.05 and multiple_elevations):
                    # Preserve survey XY. No snapping or stretching to the later footprint.
                    vertices = []
                    indices = {}
                    def vertex(pt):
                        coord = tuple(pt)
                        if coord not in indices:
                            sx, sy = view(*coord[:2])
                            indices[coord] = len(vertices)
                            vertices.append([round((sx-left)/(right-left)*12-6, 7),
                                             round((sy-bottom)/(top-bottom)*12-6, 7),
                                             round(coord[2]-base, 3)])
                        return indices[coord]
                    def faces(surfaces):
                        return [vertex(pt) for rings in surfaces for tri in triangulate(rings) for pt in tri]
                    roof_indices = faces(roofs)
                    wall_indices = faces(walls)
                    result[part] = {"bin": bin_id, "groundFt2014": round(base, 3),
                                    "footprintIoU": round(iou, 4), "minimumDirectionalCoverage": round(coverage, 4),
                                    "centroidDifferenceM": round(offset, 3), "heightDifferenceFt": round(height_delta, 3),
                                    "roofSurfaces": len(roofs), "vertices": vertices,
                                    "roof": roof_indices, "wall": wall_indices}
        parent = element.getparent()
        element.clear()
        if parent is not None and parent.getparent() is not None:
            while parent.getprevious() is not None:
                del parent.getparent()[0]
    if len(result) == 0:
        raise ValueError("No comparable multilevel survey surfaces in DA20")
    return {"bbl": BBL, "surveyYear": 2014,
            "source": "NYC OTI 3-D Building Model, 2014 aerial survey, Delivery Area 20",
            "sourcePage": "https://data.cityofnewyork.us/d/tnru-abg2",
            "archive": "https://s-media.nyc.gov/agencies/oti/DA_WISE_GML.zip",
            "archiveMember": MEMBER, "referenceYear": 2026,
            "selection": "Matched DOITT_ID and BIN; complete models inside the frame; same flat survey ground reference. Minimum footprint IoU 0.85, bidirectional overlap 0.92, centroid shift at most 1 m, difference in highest roof at most 3 ft. Multiple roof levels at least 1 ft apart.",
            "coordinates": "X east and Y north, normalized in the image frame; Z in US survey feet above this building's own 2014 ground surface. Roof and wall triangles have the original CityGML winding.",
            "buildings": dict(sorted(result.items()))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", help="Path to DA_WISE_GML.zip or - for the DA20 member")
    parser.add_argument("--output", type=Path, default=ROOT / "public/data/final-atlas/glenmore-surveyed-buildings.json")
    args = parser.parse_args()
    if args.archive == "-":
        output = prepare(sys.stdin.buffer)
    else:
        with zipfile.ZipFile(args.archive) as archive, archive.open(MEMBER) as stream:
            output = prepare(stream)
    args.output.write_text(json.dumps(output, separators=(",", ":"))+"\n")
    print("Included", ", ".join(output["buildings"]), file=sys.stderr)

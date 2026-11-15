"""Draw the citywide atlas locator from the retained course data.

Run with GeoPandas, Matplotlib and Pillow installed. The borough context is
dissolved from NYC Planning's 2020 Neighborhood Tabulation Areas (9nt8-h7nd).
By default it uses the local proposal's saved copy of that data. Supply --nta
with an equivalent NYC Open Data GeoJSON when regenerating outside the course
workspace. The plotted points and screening bounds come from Assignment 4.
"""

import argparse
import io
import json
from pathlib import Path

import geopandas as gpd
import matplotlib

matplotlib.use("Agg")

import matplotlib.patheffects as effects
import matplotlib.pyplot as plt
from matplotlib import font_manager
from PIL import Image
from pyproj import Transformer
from shapely.geometry import box


REPO = Path(__file__).resolve().parents[1]
ASSIGNMENT_DATA = REPO / "public/data/assignment04"
PAPER = "#eef0e8"
LAND = "#dfe5d4"
COAST = "#879882"
PINE = "#244935"
INK = "#273e31"
RUST = "#944c35"


def render(nta_file: Path, destination: Path) -> None:
    manifest = json.loads((ASSIGNMENT_DATA / "manifest.json").read_text())
    sites = gpd.read_file(ASSIGNMENT_DATA / "citywide_sites.geojson")
    if len(sites) != manifest["counts"]["city_mapped"] or not sites["bbl"].is_unique:
        raise ValueError("Citywide points must match the published mapped count and unique lots")
    if sites.geometry.is_empty.any() or sites.geometry.geom_type.ne("Point").any():
        raise ValueError("Expected a valid representative point per lot")
    sites = sites.to_crs(2263)

    nta = gpd.read_file(nta_file).to_crs(2263)
    nta.geometry = nta.geometry.make_valid()
    boroughs = nta[["boroname", "geometry"]].dissolve(by="boroname")
    if set(boroughs.index) != {"Manhattan", "Bronx", "Queens", "Brooklyn", "Staten Island"}:
        raise ValueError("Expected all five NYC boroughs in the NTA dataset")
    screening = gpd.GeoSeries([box(*manifest["bounds"]["screening"])], crs=4326).to_crs(2263)
    transform = Transformer.from_crs(4326, 2263, always_xy=True)

    times = Path("/System/Library/Fonts/Supplemental/Times New Roman.ttf")
    if times.is_file():
        font_manager.fontManager.addfont(times)
        plt.rcParams["font.family"] = "Times New Roman"
    else:
        plt.rcParams["font.family"] = "DejaVu Serif"

    fig = plt.figure(figsize=(10, 8), dpi=150, facecolor=PAPER)
    ax = fig.add_axes((0, 0, 1, 1), facecolor=PAPER)
    ax.set_axis_off()
    boroughs.plot(ax=ax, color=LAND, edgecolor=COAST, linewidth=0.55)
    ax.scatter(sites.geometry.x, sites.geometry.y, s=0.75, c=PINE, alpha=0.58,
               linewidths=0, zorder=3)
    screening.boundary.plot(ax=ax, color=RUST, linewidth=1.4, zorder=4)

    for name, lng, lat in [
        ("Manhattan", -74.024, 40.794),
        ("Bronx", -73.856, 40.899),
        ("Queens", -73.767, 40.751),
        ("Brooklyn", -73.971, 40.640),
        ("Staten Island", -74.157, 40.567),
    ]:
        ax.text(*transform.transform(lng, lat), name, color=INK, fontsize=15,
                ha="center", va="center", zorder=5,
                path_effects=[effects.withStroke(linewidth=3, foreground=PAPER)])

    _, ymin, xmax, ymax = screening.total_bounds
    ax.annotate("East New York\nstudy window", xy=(xmax, (ymin + ymax) / 2),
                xytext=transform.transform(-73.790, 40.647),
                color=RUST, fontsize=14, ha="left", va="center", linespacing=1.12,
                arrowprops={"arrowstyle": "-", "color": RUST, "lw": 0.9},
                path_effects=[effects.withStroke(linewidth=3, foreground=PAPER)], zorder=6)

    xmin, ymin, xmax, ymax = boroughs.total_bounds
    xcenter, ycenter = (xmin + xmax) / 2, (ymin + ymax) / 2
    span = max((xmax - xmin) * 0.8, ymax - ymin) + 17_000
    ax.set_xlim(xcenter - span * 0.625, xcenter + span * 0.625)
    ax.set_ylim(ycenter - span * 0.5, ycenter + span * 0.5)
    ax.set_aspect("equal")

    ax.annotate("", xy=(0.087, 0.868), xytext=(0.087, 0.823), xycoords="axes fraction",
                arrowprops={"arrowstyle": "-|>", "color": INK, "lw": 1.0}, zorder=6)
    ax.text(0.087, 0.883, "N", transform=ax.transAxes, ha="center", color=INK, fontsize=13)
    ax.text(0.087, 0.797, "grid north", transform=ax.transAxes, ha="center", color=INK, fontsize=10)

    left, right = ax.get_xlim()
    bottom, top = ax.get_ylim()
    start, length = left + (right - left) * 0.065, 5 * 5280
    y = bottom + (top - bottom) * 0.043
    ax.plot([start, start + length], [y, y], color=INK, lw=1.25, zorder=6)
    for offset in [0, length]:
        ax.plot([start + offset] * 2, [y - 550, y + 550], lw=1, color=INK, zorder=6)
    ax.text(start, y - 2450, "0", color=INK, fontsize=11, ha="center", va="top")
    ax.text(start + length, y - 2450, "5 mi", color=INK, fontsize=11, ha="center", va="top")

    ax.scatter([0.64], [0.087], transform=ax.transAxes, s=18, c=PINE, linewidths=0, zorder=6)
    ax.text(0.654, 0.087, "One dot per mapped vacant tax lot", transform=ax.transAxes,
            va="center", color=INK, fontsize=13, zorder=6)
    ax.text(0.654, 0.062, "MapPLUTO 26v2, land use 11", transform=ax.transAxes,
            va="center", color=INK, fontsize=11, zorder=6)

    destination.parent.mkdir(parents=True, exist_ok=True)
    buffer = io.BytesIO()
    fig.savefig(buffer, format="png", dpi=150)
    plt.close(fig)
    buffer.seek(0)
    with Image.open(buffer) as rendered:
        rendered.convert("RGB").save(destination, "WEBP", lossless=True, method=6)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--nta", type=Path, default=REPO.parents[1] / "final_proposal/data/nta2020.geojson")
    parser.add_argument("--output", type=Path, default=REPO / "public/images/final-atlas/city-locator.webp")
    args = parser.parse_args()
    render(args.nta, args.output)

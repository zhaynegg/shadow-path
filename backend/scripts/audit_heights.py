"""List the buildings whose heights most deserve a second look.

    uv run python scripts/audit_heights.py [--cache-dir PATH] [--out PATH]

The 3D view exposed three landmarks at the wrong height by eye. This looks for
the same kinds of mistake across all 50k buildings, so they can be checked one
by one and fixed in data/landmark_heights.csv:

- `guessed_landmark`: a large building with a name, whose height is still a
  guess from its neighbours. Opera houses, arenas and palaces are exactly the
  buildings that look nothing like the blocks around them.
- `tag_vs_levels`: the `height` tag and the storey count disagree by more than
  a factor of two -- usually a spire or dome counted as solid building.

A third kind it used to find, footprints of a few square metres standing as
tall towers, is now handled in core/buildings.py (FRAGMENT_AREA).

Ranked by footprint area times height, a rough measure of how much shadow is at
stake, so the top of the file is where a correction changes the most shade.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd

from backend.config import CACHE_DIR, DATA_DIR
from backend.core.buildings import LEVEL_HEIGHT, load_buildings, parse_numeric

GUESSES = ("neighbour", "prior", "fallback")
# Below this a named building is a kiosk or a shop, where a guess is harmless.
LANDMARK_AREA = 2000.0
# Tag and storeys disagreeing by more than this factor, either way.
DISAGREEMENT = 2.0


def flag(buildings: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """The suspicious rows, with a `reason`, most shadow at stake first.

    Needs a projected CRS (metres) and the columns load_buildings gives. A
    building caught by two checks is listed once, under the first reason.
    """
    area = buildings.geometry.area
    tag = buildings["height"].map(parse_numeric)
    storeys = buildings["building:levels"].map(parse_numeric) * LEVEL_HEIGHT
    ratio = tag / storeys
    unchecked = ~buildings["height_source"].isin(["landmark", "fragment"])

    checks = {
        "tag_vs_levels": (ratio > DISAGREEMENT) | (ratio < 1 / DISAGREEMENT),
        "guessed_landmark": (
            buildings["name"].notna()
            & buildings["height_source"].isin(GUESSES)
            & (area >= LANDMARK_AREA)
        ),
    }
    reason = pd.Series(pd.NA, index=buildings.index, dtype="object")
    for name, hit in checks.items():
        reason = reason.where(reason.notna() | ~(hit & unchecked), name)

    # Every column cut to the hits before it is added: assigning a full-length
    # column to an empty frame makes pandas adopt that column's index, and an
    # audit that finds nothing would come back with every row in it.
    hit = reason.notna()
    found = buildings[hit].assign(
        reason=reason[hit], area_m2=area[hit],
        stake=(area * buildings["height_m"])[hit])
    return found.sort_values("stake", ascending=False)


def table(found: gpd.GeoDataFrame) -> pd.DataFrame:
    """The flagged rows as a CSV-ready table, with a place and a link to check."""
    points = found.geometry.representative_point().to_crs(4326)
    return pd.DataFrame({
        "reason": found["reason"].to_numpy(),
        "osm_element": found["element"].to_numpy(),
        "osm_id": found["id"].to_numpy(),
        "name": found["name"].to_numpy(),
        "building": found["building"].to_numpy(),
        "height_m": found["height_m"].round(1).to_numpy(),
        "height_source": found["height_source"].to_numpy(),
        "height_tag": found["height"].to_numpy(),
        "levels_tag": found["building:levels"].to_numpy(),
        "area_m2": found["area_m2"].round().astype(int).to_numpy(),
        "lat": np.round(points.y.to_numpy(), 5),
        "lon": np.round(points.x.to_numpy(), 5),
        "osm_url": [f"https://www.openstreetmap.org/{el}/{oid}"
                    for el, oid in zip(found["element"], found["id"])],
    })


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path, default=CACHE_DIR)
    parser.add_argument("--out", type=Path, default=DATA_DIR / "height_audit.csv")
    args = parser.parse_args()

    out = table(flag(load_buildings(args.cache_dir)))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    out.to_csv(args.out, index=False)
    print(f"wrote {len(out):,} buildings -> {args.out}")
    print(out["reason"].value_counts().to_string())


if __name__ == "__main__":
    main()

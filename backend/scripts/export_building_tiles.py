"""Export building footprints with the heights the shadows were cast from.

    uv run python scripts/export_building_tiles.py [--cache-dir PATH] [--out-file PATH]

The 3D map raises these footprints to their heights. It must use these and not
the basemap's own `height` field: the basemap knows only heights tagged in
OpenStreetMap, under 1% of the city, while 60% of the heights the shadow model
uses are estimates from similar nearby buildings (see core/buildings.py). A 3D
building at a different height from the one its shadow was computed for is the
first thing anybody looking at a 3D map would notice.

Kept small on purpose: one integer property per building and nothing below
zoom 13, where 3D blocks are too small to read anyway. Rebuild when the
building cache, data/height_overrides.csv or data/landmark_heights.csv
changes; it has no date input.

Needs tippecanoe on PATH (brew install tippecanoe).
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

import geopandas as gpd
import numpy as np

from backend.config import CACHE_DIR
from backend.core.buildings import load_buildings

LAYER = "buildings-3d"
# The property name in the tiles. One letter, because it is repeated once per
# building in every tile, and the map reads nothing else.
HEIGHT = "h"
# Below 13 the 3D layer is not drawn at all. Above 15 MapLibre overzooms the
# z15 tiles, which are exact enough for a building outline.
MIN_ZOOM, MAX_ZOOM = 13, 15
REPO = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO / "frontend" / "public" / "buildings-3d.pmtiles"


def building_frame(buildings: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Footprints in lon/lat with the height as a whole number of metres.

    Rounded because a fraction of a metre is invisible on a 3D map and an
    integer stores in fewer bytes than a float. Never below 1 m, so every
    building the shadow model knows about stands up off the ground.
    """
    if buildings.crs is None:
        raise ValueError("Buildings must have a coordinate reference system")
    polygons = buildings[buildings.geometry.geom_type.isin(("Polygon", "MultiPolygon"))
                         & ~buildings.geometry.is_empty]
    heights = np.maximum(1, np.rint(polygons["height_m"].to_numpy(dtype="float64"))).astype("int32")
    return gpd.GeoDataFrame({HEIGHT: heights}, geometry=polygons.geometry.to_crs(4326).values, crs=4326)


def export_tiles(frame: gpd.GeoDataFrame, out_file: Path) -> Path:
    """Stage outside the public directory; replace the asset only on success."""
    if frame.empty:
        raise ValueError("No buildings found; refusing to replace the 3D building asset")

    out_file.parent.mkdir(parents=True, exist_ok=True)
    # Same reason as export_tree_tiles.py: a frontend build copies everything
    # under public, so the intermediate files stay out of it.
    with tempfile.TemporaryDirectory(
        dir=out_file.parent.parent, prefix=f".{out_file.stem}-",
    ) as work:
        work_dir = Path(work)
        source = work_dir / "buildings.geojson"
        tiles = work_dir / "buildings.pmtiles"
        frame.to_file(source, driver="GeoJSON", index=False)
        subprocess.run(
            [
                "tippecanoe",
                "--output", str(tiles),
                "--layer", LAYER,
                "--minimum-zoom", str(MIN_ZOOM),
                "--maximum-zoom", str(MAX_ZOOM),
                # At z13 the densest tiles are over the size limit. Drop the
                # smallest footprints there, not random ones: a shed vanishing
                # at district zoom is invisible, a tower vanishing is not.
                "--drop-smallest-as-needed",
                # Every building is kept at the zoom it is extruded at.
                "--no-tiny-polygon-reduction",
                "--simplification", "2",
                "--force",
                "--quiet",
                str(source),
            ],
            check=True,
        )
        tiles.replace(out_file)
    return out_file


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path, default=CACHE_DIR)
    parser.add_argument("--out-file", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    if shutil.which("tippecanoe") is None:
        raise SystemExit("tippecanoe is not on PATH -- brew install tippecanoe")

    frame = building_frame(load_buildings(args.cache_dir))
    tiles = export_tiles(frame, args.out_file)
    print(f"{len(frame):,} buildings, {tiles.stat().st_size / 1e6:.1f} MB, in {tiles}")


if __name__ == "__main__":
    main()

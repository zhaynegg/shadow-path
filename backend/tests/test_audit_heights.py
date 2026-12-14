"""The height audit flags what is worth checking and leaves the rest alone."""

import importlib.util
from pathlib import Path

import geopandas as gpd
from shapely.geometry import box

from backend.config import CRS

spec = importlib.util.spec_from_file_location(
    "audit_heights", Path(__file__).resolve().parents[1] / "scripts" / "audit_heights.py")
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


def buildings(rows):
    """One box per row, `side` metres square, spread out along a line."""
    return gpd.GeoDataFrame(
        {
            "element": ["way"] * len(rows),
            "id": list(range(1, len(rows) + 1)),
            "name": [r.get("name") for r in rows],
            "building": ["yes"] * len(rows),
            "height": [r.get("height") for r in rows],
            "building:levels": [r.get("levels") for r in rows],
            "height_m": [r.get("height_m", 10.0) for r in rows],
            "height_source": [r.get("source", "neighbour") for r in rows],
        },
        geometry=[box(i * 1000, 0, i * 1000 + r.get("side", 60), r.get("side", 60))
                  for i, r in enumerate(rows)],
        crs=CRS,
    )


def reasons(rows):
    found = audit.flag(buildings(rows))
    return dict(zip(found["id"], found["reason"]))


def test_a_big_named_building_on_a_guess_is_flagged():
    assert reasons([{"name": "Opera"}]) == {1: "guessed_landmark"}


def test_small_unnamed_or_measured_buildings_are_not():
    assert reasons([
        {"name": "Kiosk", "side": 10},              # too small to matter
        {"side": 60},                                # no name
        {"name": "Hotel", "source": "levels"},       # already measured
        {"name": "Tent", "source": "landmark"},      # already researched
    ]) == {}


def test_a_tag_far_from_the_storey_count_is_flagged():
    got = reasons([
        {"height": "86", "levels": "7", "source": "tag"},   # spire counted
        {"height": "30", "levels": "9", "source": "tag"},   # agrees
    ])
    assert got == {1: "tag_vs_levels"}


def test_most_shadow_at_stake_comes_first():
    found = audit.flag(buildings([
        {"name": "Small", "side": 50, "height_m": 10.0},
        {"name": "Big", "side": 100, "height_m": 30.0},
    ]))
    assert found["name"].tolist() == ["Big", "Small"]


def test_the_table_links_every_row_to_openstreetmap():
    out = audit.table(audit.flag(buildings([{"name": "Opera"}])))
    assert out.loc[0, "osm_url"] == "https://www.openstreetmap.org/way/1"

"""Reading heights out of OSM tags, which are typed by hand and show it."""
import geopandas as gpd
import numpy as np
import pandas as pd
import pytest
from shapely.geometry import box

from backend.config import CRS, LANDMARK_HEIGHTS
from backend.core.buildings import (
    LEVEL_HEIGHT,
    load_buildings,
    load_landmarks,
    neighbour_levels,
    parse_numeric,
)


@pytest.mark.parametrize("raw, expected", [
    ("12", 12.0),
    ("12 m", 12.0),
    ("3,5", 3.5),      # comma decimal, which is how it is written locally
    ("  7.5  ", 7.5),
    ("24m", 24.0),
])
def test_reads_the_leading_number(raw, expected):
    assert parse_numeric(raw) == pytest.approx(expected)


@pytest.mark.parametrize("raw", [
    None,
    float("nan"),
    "ё",                              # a keyboard slip, twice over in Astana
    "Многофункциональный комплекс",   # a description typed into a numeric field
    "",
])
def test_unreadable_is_missing_not_zero(raw):
    """nan, so the height chain falls through to the next source.

    Returning 0.0 here would be worse than returning nothing: it is a number,
    so it wins the chain, and it means a building of no height.
    """
    assert np.isnan(parse_numeric(raw))


@pytest.mark.parametrize("raw", ["0", "0 m", "0.0", "0,0"])
def test_zero_is_missing_not_a_measurement(raw):
    """The bug this function exists to not have.

    Four Astana buildings carry `height=0` and a fifth `building:levels=0`, and
    none of the five has another tag to fall back on. Parsed as 0.0 the value
    ranks as a measurement -- above the prior, above the fallback, beaten only
    by a hand survey -- so a hotel and three apartment blocks stood 0 m tall and
    cast no shadow anywhere on the map. Nothing errored; they were simply gone.
    """
    assert np.isnan(parse_numeric(raw))


def microdistrict() -> gpd.GeoDataFrame:
    """A courtyard of nine-storey blocks with garages in between.

    The garages are deliberately the nearest things to the untagged block, and
    there are more of them, so an estimate that takes the nearest buildings of
    any kind gets dragged towards one storey. That mix is what the size
    restriction exists for -- and it is real, not contrived: this is the shape
    of every Soviet-planned microdistrict in Astana.
    """
    blocks, garages = [], []
    for i in range(8):
        x = 200 * i
        # 2,000 m2 -> the 'xl' size class.
        blocks.append(box(x, 300, x + 40, 350))
    for i in range(24):
        # 100 m2 -> 's', and sitting much closer to the untagged block below.
        x = 60 * i
        garages.append(box(x, 0, x + 10, 10))

    untagged = box(700, 295, 740, 345)  # 'xl', in among the blocks
    geometry = [*blocks, *garages, untagged]
    levels = [9.0] * len(blocks) + [1.0] * len(garages) + [np.nan]
    return gpd.GeoDataFrame({"geometry": geometry}, crs=CRS), pd.Series(levels)


def test_neighbour_reads_the_block_it_stands_in_not_the_garages():
    gdf, known = microdistrict()
    known.index = gdf.index

    answer = neighbour_levels(gdf, known)

    # The untagged building is the last row, and the only one asked about.
    assert answer.iloc[:-1].isna().all()
    assert answer.iloc[-1] == pytest.approx(9.0)


def test_every_untagged_building_gets_an_answer():
    """There is no second chance below this one in practice.

    `load_buildings` keeps the global prior beneath it in the chain, but on
    Astana's data this rung answers all 29,860 untagged buildings and the prior
    is never reached. If that ever stops being true, the prior catches it -- but
    silently, so this is the test that would notice.
    """
    gdf, known = microdistrict()
    known.index = gdf.index

    answer = neighbour_levels(gdf, known)

    assert answer[known.isna()].notna().all()


def test_a_single_tagged_building_still_answers():
    """k collapses to 1, which cKDTree returns with the k axis dropped.

    Left unhandled that shape change hands one median to every row at once, so
    a size class with a single tagged example in the whole city would quietly
    paint its neighbours with a scalar.
    """
    gdf = gpd.GeoDataFrame(
        {"geometry": [box(0, 0, 40, 50), box(100, 0, 140, 50), box(200, 0, 240, 50)]},
        crs=CRS)
    known = pd.Series([7.0, np.nan, np.nan])

    answer = neighbour_levels(gdf, known)

    assert answer.iloc[1] == pytest.approx(7.0)
    assert answer.iloc[2] == pytest.approx(7.0)


# --- researched landmark heights ---------------------------------------------


def city(tmp_path, rows):
    """A building cache of a few boxes, side by side, near nothing else."""
    frame = gpd.GeoDataFrame(
        {
            "element": ["way"] * len(rows),
            "id": [r["id"] for r in rows],
            "building": ["yes"] * len(rows),
            "height": [r.get("height") for r in rows],
            "building:levels": [r.get("levels") for r in rows],
        },
        geometry=[box(i * 30, 0, i * 30 + r.get("size", 20), r.get("size", 20))
                  for i, r in enumerate(rows)],
        crs=CRS,
    )
    frame.to_parquet(tmp_path / "astana_buildings.parquet")
    return tmp_path


def landmarks(tmp_path, text):
    path = tmp_path / "landmark_heights.csv"
    path.write_text("osm_element,osm_id,height_m,name,note\n" + text)
    return path


def heights(cache, landmark_path, tmp_path):
    gdf = load_buildings(cache, overrides_path=tmp_path / "none.csv", landmarks_path=landmark_path)
    return dict(zip(gdf["id"], zip(gdf["height_m"], gdf["height_source"])))


def test_a_landmark_outranks_a_tag_and_a_storey_count(tmp_path):
    cache = city(tmp_path, [{"id": 1, "height": "382", "levels": "75"}, {"id": 2, "levels": "5"}])
    path = landmarks(tmp_path, 'way,1,311,Tower,"downsized"\nway,2,45,Tent,"cone"\n')

    got = heights(cache, path, tmp_path)

    assert got[1] == (311.0, "landmark")
    assert got[2] == (45.0, "landmark")


def test_a_landmark_teaches_its_neighbours_nothing(tmp_path):
    rows = [{"id": 1, "levels": "5"}, {"id": 2}, {"id": 3, "levels": "5"}]
    without = heights(city(tmp_path, rows), tmp_path / "missing.csv", tmp_path)
    with_landmark = heights(city(tmp_path, rows), landmarks(tmp_path, "way,1,150,Tent,x\n"), tmp_path)

    assert with_landmark[1] == (150.0, "landmark")
    assert with_landmark[2] == without[2]


def test_no_landmark_file_is_no_landmarks(tmp_path):
    assert load_landmarks(tmp_path / "missing.csv") == {}


@pytest.mark.parametrize("rows", [
    "way,1,97,A,x\nway,1,98,A,again\n",   # the same building twice
    "way,1,,A,no height\n",
    "way,1,-5,A,negative\n",
    "way,1,tall,A,not a number\n",
])
def test_a_bad_landmark_file_is_refused(tmp_path, rows):
    with pytest.raises(ValueError):
        load_landmarks(landmarks(tmp_path, rows))


def test_a_fragment_stands_one_storey_whatever_its_tags_say(tmp_path):
    # A 1 m2 sliver tagged with 40 storeys, as one is in the real cache.
    cache = city(tmp_path, [{"id": 1, "levels": "40", "size": 1}, {"id": 2, "levels": "9"}])

    got = heights(cache, tmp_path / "missing.csv", tmp_path)

    assert got[1] == (LEVEL_HEIGHT, "fragment")
    assert got[2] == (9 * LEVEL_HEIGHT, "levels")


def test_a_researched_landmark_is_never_a_fragment(tmp_path):
    cache = city(tmp_path, [{"id": 1, "size": 1}])
    path = landmarks(tmp_path, "way,1,20,Post,checked\n")

    assert heights(cache, path, tmp_path)[1] == (20.0, "landmark")


def test_the_committed_landmarks_parse():
    assert len(load_landmarks(LANDMARK_HEIGHTS)) >= 3

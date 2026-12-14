"""The 3D building tiles carry the shadow model's heights, compactly."""

import importlib.util
from pathlib import Path

import geopandas as gpd
import pytest
import shapely

from backend.config import CRS, LAT, LON

spec = importlib.util.spec_from_file_location(
    "export_building_tiles",
    Path(__file__).resolve().parents[1] / "scripts" / "export_building_tiles.py",
)
export = importlib.util.module_from_spec(spec)
spec.loader.exec_module(export)

CENTRE = gpd.GeoSeries([shapely.Point(LON, LAT)], crs=4326).to_crs(CRS).iloc[0]


def box(dx, size=10):
    return shapely.box(CENTRE.x + dx, CENTRE.y, CENTRE.x + dx + size, CENTRE.y + size)


def buildings(geometry, heights, **extra):
    return gpd.GeoDataFrame({"height_m": heights, **extra}, geometry=geometry, crs=CRS)


def test_only_the_height_travels_and_it_is_whole_metres():
    frame = export.building_frame(buildings(
        [box(0), box(20), box(40)], [3.2, 16.0, 37.6],
        height_source=["levels", "tag", "neighbour"], name=["a", "b", "c"]))

    assert list(frame.columns) == [export.HEIGHT, "geometry"]
    assert frame[export.HEIGHT].tolist() == [3, 16, 38]
    assert frame[export.HEIGHT].dtype == "int32"


def test_footprints_arrive_in_longitude_latitude_unchanged():
    source = buildings([box(0)], [9.0])

    frame = export.building_frame(source)

    assert frame.crs.to_epsg() == 4326
    assert frame.to_crs(CRS).geometry.iloc[0].equals_exact(box(0), 1e-6)


def test_every_building_stands_at_least_a_metre_tall():
    frame = export.building_frame(buildings([box(0)], [0.2]))
    assert frame[export.HEIGHT].tolist() == [1]


def test_points_and_empty_shapes_are_not_buildings():
    frame = export.building_frame(buildings(
        [box(0), CENTRE, shapely.Polygon()], [5.0, 5.0, 5.0]))
    assert len(frame) == 1


def test_a_frame_without_a_crs_is_refused():
    with pytest.raises(ValueError, match="coordinate reference system"):
        export.building_frame(gpd.GeoDataFrame({"height_m": [3.0]}, geometry=[box(0)]))


def test_an_empty_export_does_not_replace_the_asset(tmp_path):
    out = tmp_path / "public" / "buildings-3d.pmtiles"
    with pytest.raises(ValueError, match="No buildings"):
        export.export_tiles(gpd.GeoDataFrame({"h": []}, geometry=[], crs=4326), out)
    assert not out.exists()

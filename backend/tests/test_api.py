"""The HTTP layer: what a caller is allowed to ask for, and what gets cached.

Deliberately nothing here routes. `plan` already has its own tests, and going
through the endpoint would pull the graph and the footprints off disk -- minutes
on a warm cache, a failure on a cold one. What is untested without this file is
everything around that call: the bounds on the request, and the key the scored
graph is memoised under.
"""
import datetime as dt
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from shapely.geometry import LineString

# `import ... as`, not `from backend import main`: backend/__init__.py defines a
# main() of its own for the console script, and that name shadows this module.
import backend.main as main  # noqa: PLR0402 -- the rewrite ruff suggests is the bug
from backend.config import CRS, LAT, LON, TZ, today
from backend.core import preference
from backend.core.day import across_the_day, at_one_stamp
from backend.core.solar import daylight_times
from backend.main import RouteRequest, WalkRequest, app


def valid_request(**overrides) -> dict:
    """A request that passes, so each test can spoil exactly one field.

    The date is computed, never written down. A hardcoded one drifts out of
    MAX_DATE_DRIFT on its own and fails a year from now for no reason anybody
    will remember.
    """
    return {
        "origin": (51.1605, 71.4704),
        "destination": (51.1700, 71.4300),
        "date": today(),
        "hour": 13,
        "minute": 0,
    } | overrides


def clear_caches():
    """Both lru_caches these tests fill, and why there are two of them.

    graph_edges holds the edge frame on its own now, because it depends on the
    graph alone and every stamp was rebuilding it. That also means a fake frame
    installed by monkeypatch outlives the test that installed it -- so the next
    test reads the previous test's graph, and passes or fails for reasons that
    have nothing to do with it.
    """
    for cached in (main.scored_edges, main.scored_day, main.graph_edges, main.streets):
        # Some tests replace one of these with a plain stand-in, which has no
        # cache to clear. Asking anyway is how this helper turns a monkeypatch
        # into an AttributeError three tests later.
        clear = getattr(cached, "cache_clear", None)
        if clear is not None:
            clear()


def test_valid_request_parses_without_a_caller_preference():
    """The control. A file of rejections proves nothing if everything is rejected."""
    fields = valid_request()
    request = RouteRequest(**fields)

    assert not hasattr(request, "alpha")
    assert request.date == today()
    # Parsed into a real date, not left as whatever came off the wire -- the
    # scored_edges cache key is only stable because this is a date object.
    assert isinstance(request.date, dt.date)


@pytest.mark.parametrize("drift", [400, -400])
def test_date_far_from_today_is_rejected(drift):
    """Both directions. The bound exists because every distinct date is a fresh
    shadow field over the routing footprints -- an unbounded range is an
    unbounded amount of work one caller can ask a shared process to do.
    """
    far = today() + dt.timedelta(days=drift)

    with pytest.raises(ValidationError):
        RouteRequest(**valid_request(date=far))


def test_date_just_inside_the_bound_is_accepted():
    """The other side of the same line. Without this, a validator that rejected
    every date would pass the test above and look correct.
    """
    edge = today() + dt.timedelta(days=main.MAX_DATE_DRIFT.days)

    assert RouteRequest(**valid_request(date=edge)).date == edge


@pytest.mark.parametrize("alpha", [0, 3, -6, 13, float("inf"), float("-inf"), float("nan")])
def test_caller_cannot_set_the_routing_preference(alpha):
    """Hiding the slider is insufficient: the HTTP contract must refuse overrides."""
    with pytest.raises(ValidationError):
        RouteRequest(**valid_request(alpha=alpha))


@pytest.mark.parametrize("hour", [-1, 24])
def test_hour_outside_the_day_is_rejected(hour):
    with pytest.raises(ValidationError):
        RouteRequest(**valid_request(hour=hour))


IMPOSSIBLE_POINTS = [
    (float("nan"), 71.47),
    (51.16, float("nan")),
    (float("inf"), 71.47),
    (51.16, float("-inf")),
    (95.0, 71.47),
    (-90.5, 71.47),
    (51.16, 200.0),
    (51.16, -180.5),
]


@pytest.mark.parametrize("end", ["origin", "destination"])
@pytest.mark.parametrize("point", IMPOSSIBLE_POINTS)
def test_impossible_coordinates_are_rejected(end, point):
    """NaN used to pass validation and snap to the first node in the table."""
    with pytest.raises(ValidationError):
        RouteRequest(**valid_request(**{end: point}))


def test_nan_in_the_json_body_is_a_client_error():
    """Python's JSON reader accepts the bare token NaN, so check the wire too."""
    body = ('{"origin": [NaN, NaN], "destination": [51.17, 71.43], '
            f'"date": "{today()}", "hour": 13, "minute": 0}}')
    response = TestClient(app).post(
        "/api/route", content=body, headers={"content-type": "application/json"})

    assert response.status_code == 422


@pytest.mark.parametrize("point", [(90.0, 180.0), (-90.0, -180.0)])
def test_the_edges_of_the_globe_are_still_coordinates(point):
    RouteRequest(**valid_request(origin=point))


def test_health_reports_ok():
    """Cheap, and not trivial: building the client imports main.py top to
    bottom, so a broken import or a bad decorator fails here rather than at
    whatever deploy first notices.
    """
    response = TestClient(app).get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_malformed_body_is_a_client_error():
    """422, not 500. FastAPI turns a ValidationError into the former by itself,
    and this is the test that catches it ever being handled somewhere that
    turns it into the latter.
    """
    response = TestClient(app).post("/api/route", json={"origin": [51.16, 71.47]})

    assert response.status_code == 422


# The three tests that lived here drove scored_edges' compute branch: that it
# keyed on the date, on the minute, and that the cache held. That branch is
# gone, and with it the bug class -- a wrong sun served from a stale key. The
# same risk now sits one layer down, in the filename scores.load builds, where
# test_scores.py::test_another_date_is_not_borrowed already holds it.


@pytest.mark.parametrize("minute", [1, 10, 30, 59, -1])
def test_minute_off_the_step_is_rejected(minute):
    """Only the stamps a tileset can exist for. Anything else is a scored graph
    built for a sun the map never drew, and an unbounded number of them.
    """
    with pytest.raises(ValidationError):
        RouteRequest(**valid_request(minute=minute))


@pytest.mark.parametrize("minute", [0, 20, 40])
def test_minute_on_the_step_is_accepted(minute):
    assert RouteRequest(**valid_request(minute=minute)).minute == minute


def test_minute_defaults_to_the_top_of_the_hour():
    """A caller that has not heard of sub-hour stamps still gets a valid one."""
    fields = valid_request()
    del fields["minute"]

    assert RouteRequest(**fields).minute == 0


def day_body(**overrides) -> dict:
    """A /api/day body, JSON-ready and with no stamp in it.

    The scan is the one endpoint that names no time: it asks about every stamp
    the date has, which is what "when should I leave?" means.
    """
    return {
        "origin": [51.1605, 71.4704],
        "destination": [51.1700, 71.4300],
        "date": today().isoformat(),
    } | overrides


def test_day_request_inherits_the_bounds_a_route_request_has():
    """Both endpoints take the same two ends and date, so they take
    them from the same model. Written down because the alternative -- a second
    model with the fields copied over -- is how one of them ends up a year
    later with a validator the other one grew and it did not.
    """
    assert not hasattr(WalkRequest(**day_body()), "alpha")

    for far in (today() + dt.timedelta(days=400), today() - dt.timedelta(days=400)):
        with pytest.raises(ValidationError):
            WalkRequest(**day_body(date=far))

    for rejected in (0, -6, 6, float("nan"), float("inf")):
        with pytest.raises(ValidationError):
            WalkRequest(**day_body(alpha=rejected))


def test_day_endpoint_rejects_a_body_with_no_date():
    """422, the same as /api/route. The date is what keeps the scan on the sun
    the map is drawing, and a default here would be the server guessing it.
    """
    body = day_body()
    del body["date"]

    assert TestClient(app).post("/api/day", json=body).status_code == 422


def route_body(**overrides) -> dict:
    """A /api/route body, JSON-ready.

    valid_request builds kwargs for the model, where a date object is what the
    validators want. This one crosses the wire, where it has to be a string.
    """
    return valid_request(**overrides) | {"date": valid_request()["date"].isoformat()}


def a_day(edges: int = 1):
    """The smallest thing the router will accept as a date's worth of sun."""
    return at_one_stamp(np.full(edges, 0.5, dtype="float32"), dt.time(12, 0))


def test_scored_day_covers_exactly_the_stamps_the_tiles_were_cut_for(monkeypatch):
    """daylight_times is what export_shadow_tiles.py cut the tiles and the
    scores with. Reading the window from anywhere else -- a range of hours
    written down here, the manifest, the clock -- is how a scan ends up asking
    for a stamp that has no answer on disk, in December especially.
    """
    asked: list[dt.time] = []

    def fake_load(cache, radius, date, at, index):
        asked.append(at)
        return pd.Series([0.5], index=index)

    edges = gpd.GeoDataFrame(geometry=[LineString([(0, 0), (100, 0)])], crs=CRS)
    monkeypatch.setattr(main, "graph_edges", lambda: edges)
    monkeypatch.setattr(main.scores, "missing", lambda *args: [])
    monkeypatch.setattr(main.scores, "load", fake_load)
    clear_caches()

    day = main.scored_day(today())

    assert asked == daylight_times(LAT, LON, today(), TZ)
    # Every stamp, plus the night row underneath them.
    assert day is not None
    assert len(day.shade) == len(asked) + 1

    clear_caches()


def test_scored_day_is_all_of_a_date_or_none_of_it(monkeypatch):
    """A day with a hole in it would route a walk straight through the hole,
    weighting those streets as though they were in full sun -- which is a wrong
    answer delivered confidently, and the reason scores.load is strict.
    """
    edges = gpd.GeoDataFrame(geometry=[LineString([(0, 0), (100, 0)])], crs=CRS)
    calls = {"n": 0}

    def sometimes(cache, radius, date, at, index):
        calls["n"] += 1
        return None if calls["n"] == 3 else pd.Series([0.5], index=index)

    monkeypatch.setattr(main, "graph_edges", lambda: edges)
    monkeypatch.setattr(main.scores, "missing", lambda *args: [])
    monkeypatch.setattr(main.scores, "load", sometimes)
    clear_caches()

    assert main.scored_day(today()) is None

    clear_caches()


def test_day_endpoint_declines_before_it_reaches_the_graph(monkeypatch):
    """The guard that makes a scan safe to offer at all, and it has to be the
    cheap half that runs first.

    One missing stamp is a miss /api/route can still answer around, needing
    only the stamp it departs in. Twenty-four of them is a day nobody can
    answer. Either way the check has to be the cheap half: statting the files
    costs nothing; loading 153k edges to reach the same conclusion does not.
    """
    def no_graph(*args, **kwargs):
        raise AssertionError("the scan must decline before it reaches the network")

    # Both seams: graph_edges is the cached frame, and street_tables.load is
    # every road to it, including the one streets() takes.
    monkeypatch.setattr(main, "graph_edges", no_graph)
    monkeypatch.setattr(main.street_tables, "load", no_graph)
    monkeypatch.setattr(main.scores, "missing", lambda *args: [dt.time(6, 0), dt.time(6, 20)])
    clear_caches()

    response = TestClient(app).post("/api/day", json=day_body())

    assert response.status_code == 503
    # Names the script that fixes it. A bare 503 sends a reader to the logs for
    # something a sentence can tell them.
    assert "export_shadow_tiles.py" in response.json()["detail"]

    clear_caches()


def test_day_endpoint_uses_a_server_preference_per_departure(monkeypatch):
    """A weather-changing day must not reuse noon's choice for every departure."""
    seen = {}

    def fake_departures(streets, day, origin, destination, alpha):
        seen["alpha"] = [alpha(at) for at in day.times]
        return {"baseline_distance_m": 100.0, "baseline_duration_s": 74.0,
                "departures": [{"time": "12:00"}, {"time": "13:00"}]}

    choices = {dt.time(12): preference.Preference(-4, "autumn", "weather", "cold"),
               dt.time(13): preference.Preference(4, "autumn", "weather", "warm")}

    day = across_the_day([np.array([0.5]), np.array([0.5])], [dt.time(12), dt.time(13)])
    monkeypatch.setattr(main, "scored_day", lambda date: day)
    monkeypatch.setattr(main, "streets", lambda: None)
    monkeypatch.setattr(main, "departures", fake_departures)
    monkeypatch.setattr(preference, "for_day", lambda date, times: choices)

    response = TestClient(app).post("/api/day", json=day_body())

    assert response.status_code == 200
    assert seen["alpha"] == [-4.0, 4.0]
    assert response.json()["preference"]["mode"] == "sun"
    assert response.json()["departures"][0]["preference"] == choices[dt.time(12)].public()
    assert response.json()["departures"][1]["preference"] == choices[dt.time(13)].public()


def test_route_uses_the_server_choice_and_reports_it(monkeypatch):
    chosen = preference.Preference(6, "summer", "season", "summer")
    seen = {}

    def fake_plan(streets, day, origin, destination, alpha, depart):
        seen["alpha"] = alpha
        leg = {"distance_m": 100, "duration_s": 74, "shade_fraction": 0.5,
               "geometry": LineString([(0, 0), (100, 0)])}
        return {"route": leg.copy(), "baseline": leg.copy()}

    monkeypatch.setattr(main, "sun_over", lambda date, at: a_day())
    monkeypatch.setattr(main, "streets", lambda: None)
    monkeypatch.setattr(main, "plan", fake_plan)
    monkeypatch.setattr(preference, "at_time", lambda date, at: chosen)

    response = TestClient(app).post("/api/route", json=route_body())

    assert response.status_code == 200
    assert seen["alpha"] == 6
    assert response.json()["preference"] == chosen.public()
    assert response.json()["route"]["geometry"]["type"] == "LineString"


@pytest.mark.parametrize("endpoint, body", [("/api/route", route_body), ("/api/day", day_body)])
def test_api_rejects_a_legacy_coefficient_before_loading_the_graph(monkeypatch, endpoint, body):
    def no_graph(*args, **kwargs):
        raise AssertionError("a caller override must be refused before loading data")

    monkeypatch.setattr(main, "scored_day", no_graph)
    assert TestClient(app).post(endpoint, json=body(alpha=3)).status_code == 422


def test_route_falls_back_to_one_stamp_without_a_cached_day(monkeypatch):
    """A date missing some of its stamps still routes at the one it departs in.

    The narrower of the two reads, and why /api/route declines less often than
    /api/day: a single route can be priced from a single stamp. What it no
    longer does is build that stamp when it is absent -- see the test below.
    """
    # The bare shade column, which is all scored_edges hands back now -- it used
    # to copy the whole edge frame so that this one array could be read off it.
    shade = np.array([0.4], dtype="float32")

    monkeypatch.setattr(main, "scored_day", lambda date: None)
    monkeypatch.setattr(main, "scored_edges", lambda date, hour, minute: shade)

    day = main.sun_over(today(), dt.time(13, 0))

    assert day is not None
    assert not day.crosses_stamps
    assert day.shade.tolist() == [[pytest.approx(0.4)]]


def test_route_declines_a_stamp_the_export_never_wrote(monkeypatch):
    """The cold path, closed.

    This used to compute the field itself: half a minute of one request, on a
    key -- date, hour, minute -- the caller picked, with about 52,000 of them
    reachable against a cache of 96. So the caller decided when the server
    spent half a minute, which is the whole of the problem. It now refuses and
    names the script, the way /api/day always has.

    The graph stands in as a tripwire: declining has to happen before the
    expensive half, or the refusal costs what it was meant to avoid. Note that
    scored_edges is the real one here. Stubbing it out would step straight over
    the line under test -- the stat that has to come before the load.
    """
    def no_graph(*args, **kwargs):
        raise AssertionError("a declined route must not reach the network")

    monkeypatch.setattr(main, "scored_day", lambda date: None)
    monkeypatch.setattr(main.scores, "scores_path",
                        lambda cache, radius, date, at: Path("no-such-stamp.parquet"))
    monkeypatch.setattr(main, "graph_edges", no_graph)
    monkeypatch.setattr(main.street_tables, "load", no_graph)
    monkeypatch.setattr(main.scores, "missing", lambda *args: [dt.time(6, 0)])
    clear_caches()

    response = TestClient(app).post("/api/route", json=route_body())

    assert response.status_code == 503
    assert "export_shadow_tiles.py" in response.json()["detail"]

    clear_caches()


def test_scores_on_disk_that_were_refused_are_not_called_missing(monkeypatch):
    """What the live site said the first night the export ran in CI: "no
    precomputed scores for 0 of the 22 stamps". All 22 were there, scored
    against a different network, and the sentence sent a reader to look for
    files rather than at the graph they were measured on.
    """
    monkeypatch.setattr(main.scores, "missing", lambda *args: [])

    detail = main.no_scores(today()).detail

    assert "0 of" not in detail
    assert "different street network" in detail
    assert "export_shadow_tiles.py" in detail


def test_a_date_with_no_daylight_is_told_why_rather_than_sent_to_the_script(monkeypatch):
    """Astana never sees this, but both endpoints decline through one helper
    now, and the two reasons it declines for are not the same thing. Missing
    scores is something a developer fixes by running the export. A sun that
    never rises is not, and sending them to the script would be a lie.
    """
    monkeypatch.setattr(main, "daylight_times", lambda *args: [])

    detail = main.no_scores(today()).detail

    assert "does not rise" in detail
    assert "export_shadow_tiles.py" not in detail


def ready_cache(tmp_path, monkeypatch, date, stamps="all", tables=True):
    """A cache directory with empty stand-ins for what /api/ready looks for.

    Empty files are enough: the endpoint checks existence, and anything
    more is validate_runtime_assets.py's job at build time.
    """
    monkeypatch.setattr(main, "CACHE_DIR", tmp_path)
    if tables:
        for path in (main.street_tables.edges_path(tmp_path, main.GRAPH_RADIUS),
                     main.street_tables.nodes_path(tmp_path, main.GRAPH_RADIUS),
                     main.street_tables.shapes_path(tmp_path, main.GRAPH_RADIUS)):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()

    times = daylight_times(LAT, LON, date, TZ)
    for at in (times if stamps == "all" else times[:stamps]):
        path = main.scores.scores_path(tmp_path, main.GRAPH_RADIUS, date, at)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    return times


def test_ready_with_a_full_day_on_disk(tmp_path, monkeypatch):
    times = ready_cache(tmp_path, monkeypatch, today())

    response = TestClient(app).get("/api/ready")

    assert response.status_code == 200
    assert response.json() == {"status": "ready", "date": today().isoformat(),
                               "stamps": len(times), "problems": []}


def test_ready_checks_the_newest_date_when_none_is_named(tmp_path, monkeypatch):
    ready_cache(tmp_path, monkeypatch, today() - dt.timedelta(days=1))
    ready_cache(tmp_path, monkeypatch, today(), stamps=2)

    response = TestClient(app).get("/api/ready")

    assert response.status_code == 503
    assert response.json()["date"] == today().isoformat()


def test_ready_checks_the_date_the_map_is_showing(tmp_path, monkeypatch):
    """The map and API deployed from different releases: the API has
    yesterday, the map asks about today."""
    yesterday = today() - dt.timedelta(days=1)
    ready_cache(tmp_path, monkeypatch, yesterday)

    assert TestClient(app).get(f"/api/ready?date={yesterday}").status_code == 200
    response = TestClient(app).get(f"/api/ready?date={today()}")
    assert response.status_code == 503
    assert "stamps on" in response.json()["problems"][0]


def test_not_ready_with_a_hole_in_the_day(tmp_path, monkeypatch):
    times = ready_cache(tmp_path, monkeypatch, today(), stamps=3)

    response = TestClient(app).get("/api/ready")

    assert response.status_code == 503
    assert response.json()["problems"] == [
        f"no scores for {len(times) - 3} of the {len(times)} stamps on {today()}"]


def test_not_ready_without_street_tables(tmp_path, monkeypatch):
    ready_cache(tmp_path, monkeypatch, today(), tables=False)

    response = TestClient(app).get("/api/ready")

    assert response.status_code == 503
    assert len(response.json()["problems"]) == 3


def test_not_ready_on_a_cold_checkout(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "CACHE_DIR", tmp_path)

    response = TestClient(app).get("/api/ready")

    assert response.status_code == 503
    assert response.json()["date"] is None
    assert "no scored dates on disk" in response.json()["problems"]

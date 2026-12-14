import 'maplibre-gl/dist/maplibre-gl.css'
import * as maplibregl from 'maplibre-gl'
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { useRef, useEffect, useState } from 'react'
import { Protocol } from 'pmtiles'
import PreferenceCard from './PreferenceCard'
import SearchBox from './controls/SearchBox'
import LocateButton from './controls/LocateButton'
import RouteSummary from './RouteSummary'
import DeparturePlanner from './DeparturePlanner'
import RoutePoints from './RoutePoints'
import DepartureControls from './DepartureControls'
import { loadIndex, type Place } from '../api/geocode'
import type { LatLon } from '../api/client'
import { isDaylight, prettyDate, sliderTimes } from '../lib/stamps'
import { footprintAt } from '../lib/footprint'
import { CITY, COARSE_M, outOfReach, roughly, type Fix } from '../lib/locate'
import { mapPlaces } from '../lib/mapPlaces'
import { installPlaceIcons } from '../lib/placeIcons'
import { PLACE_LAYER_IDS, PLACE_SOURCE } from '../lib/placeLayers'
import {
    THREE_D_LAYERS, THREE_D_PITCH, asFeature, buildStyle, shadowLayer, sunLight,
} from '../lib/mapStyle'
import { sunPosition } from '../lib/sun'
import { ViewControl } from '../lib/viewControl'
import { sheetLine } from '../lib/format'
import { decodeWalk, encodeWalk } from '../lib/shareLink'
import {
    DEBOUNCE_MS, useConditions, useDayScan, useDepartureTime, useManifest, useRoute,
} from '../hooks/useBackend'

// What the locate button last had to say. `point` is what it is about, and it
// is the same tagging idea once more: a note that the fix was only good to a
// kilometre is about one pin, and has to leave when that pin does. An error
// has no point to be about, and stays until the next attempt.
type Located = { tone: 'error' | 'info', text: string, point?: LatLon }

const protocol = new Protocol({ metadata: true })

const INITIAL_ZOOM = 14

// First pick starts the walk, second finishes it, third starts over. Clicking
// the map and searching for an address both go through here, so the two ways of
// setting a point cannot drift into two different rules for what a pick means.
const nextPoints = (points: LatLon[], point: LatLon): LatLon[] =>
    points.length >= 2 ? [point] : [...points, point]

// Close enough to read the street you searched for, but never a zoom out: if
// the map is already closer than this, whoever put it there meant it.
const SEARCH_ZOOM = 15

// MapLibre 6 loads its worker as a separate module. After Vite bundles the app,
// its default sibling URL points at a file that was never emitted. Bundle the
// worker and its imports explicitly, or production maps silently draw no tiles.
maplibregl.setWorkerUrl(mapWorkerUrl)
maplibregl.addProtocol('pmtiles', protocol.tile)

// Where the camera goes to show the whole walk, with room for the panels
// standing over the map. A function of the box alone, so the map can also be
// *created* already looking at a walk from a link.
function walkCamera(box: HTMLElement, picked: LatLon[]) {
    // Room for the panels standing over the map on three sides, but
    // never more than the map can spare. Asking for 330px of clearance
    // on each side of an 800px window leaves 140 for the walk, and
    // maplibre answers by zooming out to the whole oblast -- a 2 km
    // walk drawn at 5 km to the centimetre.
    const vert = Math.min(90, box.clientHeight * 0.15)
    const mobile = box.clientWidth <= 720

    // Extended rather than written as a pair. fitBounds reads a bare
    // array as [south-west, north-east], so handing it the two points
    // in the order they were picked inverts the box whenever the
    // destination lies west or south of the start -- and an inverted
    // box is one that wraps the planet, which maplibre duly fits by
    // zooming out to the whole oblast.
    const bounds = new maplibregl.LngLatBounds()
    for (const [lat, lon] of picked) bounds.extend([lon, lat])

    const options: maplibregl.FitBoundsOptions = {
        padding: mobile
            ? { top: Math.min(90, box.clientHeight * 0.15), bottom: box.clientHeight * 0.43, left: 32, right: 32 }
            : { top: vert, bottom: vert, left: Math.min(400, box.clientWidth * 0.42), right: 64 },
        maxZoom: SEARCH_ZOOM,
    }
    return { bounds, options }
}

function frameWalk(map: maplibregl.Map, picked: LatLon[]) {
    const { bounds, options } = walkCamera(map.getContainer(), picked)
    map.fitBounds(bounds, options)
}

function MapView() {
    const containerRef = useRef<HTMLDivElement>(null)
    const mapRef = useRef<maplibregl.Map | null>(null)
    const summaryRef = useRef<HTMLDivElement>(null)
    const mobileResultRef = useRef<string | null>(null)

    // A walk somebody sent, read once from the address. Read in a state
    // initialiser rather than at module load, so a test or a second mount reads
    // the address as it is then.
    const [shared] = useState(() => decodeWalk(window.location.hash))

    const { manifest, initialTime, error: manifestError } = useManifest()
    const departure = useDepartureTime(manifest, shared.at)
    const time = departure.time
    const [choosingTime, setChoosingTime] = useState(false)

    // 2D until asked. The 3D tiles, the extrusions and the lighting cost
    // nothing while it is off -- see THREE_D_LAYERS.
    const [threeD, setThreeD] = useState(false)
    const viewControlRef = useRef<ViewControl | null>(null)
    // True once the map has loaded its style. Every effect below that draws on
    // the map waits for it and runs again when it turns true: state that is
    // already set when the map arrives -- a walk opened from a link, a route
    // that came back first -- is drawn then, instead of never.
    const [mapReady, setMapReady] = useState(false)
    // The phone sheet, folded to its handle. Ignored on wider screens.
    const [sheetFolded, setSheetFolded] = useState(false)
    const [points, setPoints] = useState<LatLon[]>(shared.points)
    const [placeNames, setPlaceNames] = useState<Partial<Record<string, string>>>(shared.names)
    // Tagged with the link it is about, so it disappears by itself the moment
    // the walk changes -- the same idea as the answers in hooks/useBackend.ts.
    const [shareNote, setShareNote] = useState<{ link: string, text: string } | null>(null)

    // What the locate button last did, or null if it has nothing to say.
    const [located, setLocated] = useState<Located | null>(null)

    const route = useRoute(points, manifest, time)
    const plan = route.plan
    const drawnPlan = route.drawn
    const dayScan = useDayScan(points, manifest)
    const conditions = useConditions(manifest, time)
    const preference = plan?.preference ?? conditions.preference

    const times = sliderTimes(manifest)

    // Keep the address describing the walk on screen, so whatever is in the
    // address bar can be sent as it is. replaceState, not pushState: every
    // click is not a page the Back button should step through.
    const linkedAt = departure.mode === 'planned' ? time : null
    const link = encodeWalk({ points, at: linkedAt, names: placeNames })
    useEffect(() => {
        if (link === window.location.hash) return
        history.replaceState(null, '', link || window.location.pathname + window.location.search)
    }, [link])

    const shareWalk = () => {
        const fallback = () => setShareNote({ link, text: 'Copy the address from the address bar to share this walk.' })
        // The clipboard needs a secure page and the user's permission. Where
        // it is refused, the address bar already holds the same link.
        if (!navigator.clipboard) return fallback()
        navigator.clipboard.writeText(window.location.href)
            .then(() => setShareNote({ link, text: 'Link copied. Anyone who opens it sees this walk.' }))
            .catch(fallback)
    }

    // A route is asked for on the manifest's date, so without a manifest no
    // request is ever made -- and the summary used to show "Finding your
    // route…" forever. Say why nothing is coming instead.
    const routeError = route.error ?? (manifestError && points.length >= 2
        ? 'Routes are unavailable until the shadow data for today is published.'
        : null)

    // A point picked anywhere but on the map is one you have not seen yet, so
    // the map has to go to it -- unlike a clicked one, which is already under
    // the cursor. Both the search box and the locate button arrive here. With
    // both ends set, show the whole walk rather than only its far end.
    const pickPoint = (point: LatLon) => {
        // Plain state, not the updater form: this is called from a handler that
        // is rebuilt every render, so `points` is already current -- and moving
        // the map is a side effect, which an updater is no place for. React may
        // call one twice.
        const picked = nextPoints(points, point)
        setPoints(picked)

        const map = mapRef.current
        if (!map) return

        if (picked.length === 2) {
            frameWalk(map, picked)
        } else {
            map.flyTo({
                center: [point[1], point[0]],
                zoom: Math.max(map.getZoom(), SEARCH_ZOOM),
            })
        }
    }

    const pickPlace = (place: Place) => {
        setPlaceNames(names => ({ ...names, [JSON.stringify(place.point)]: place.label }))
        pickPoint(place.point)
    }

    // A fix is a point like any other once it is in range -- so it goes through
    // pickPoint, and becomes the start or the destination by the same rule a
    // click does. What is not like any other point is how well it is known: the
    // pin is drawn at full confidence whether the device was sure to ten metres
    // or to two kilometres, so where it was not sure, the dock says so.
    const takeFix = ({ point, accuracy }: Fix) => {
        // Checked here rather than left to the router. The backend would refuse
        // this too -- snap() in core/routing.py, beyond 300 m from a street --
        // but it would refuse it as a failed route two clicks later, and a
        // reader in Almaty would have no way to know that being in Almaty was
        // the problem.
        const problem = outOfReach(point)
        if (problem) {
            setLocated({ tone: 'error', text: problem })
            return
        }

        pickPoint(point)
        setLocated(accuracy > COARSE_M
            ? {
                tone: 'info', point,
                text: `Your device places you within about ${roughly(accuracy)}.`
                    + ' Click the map to put the pin somewhere better.',
            }
            : null)
    }

    // Bring a newly planned walk into the phone's scrollable bottom sheet.
    // Later clock changes keep the reader at the departure control they used.
    useEffect(() => {
        if (points.length < 2) { mobileResultRef.current = null; return }
        if (!plan || !matchMedia('(max-width: 720px)').matches) return
        const key = JSON.stringify(points)
        if (mobileResultRef.current === key) return
        mobileResultRef.current = key
        summaryRef.current?.scrollIntoView({ block: 'start' })
    }, [plan, points])

    // A note about how well a fix was known outlives the fix only while the pin
    // it was about is still on the map -- cleared, or pushed off by a third
    // pick, and it is a caveat about nothing. Compared by value: two points are
    // the same point, never the same array. A note with no point is an error,
    // which was never about a pin and stays until the next attempt.
    const about = located?.point
    const locateNote = located && (!about || points.some(([lat, lon]) => lat === about[0] && lon === about[1]))
        ? located
        : null

    // --- shadows follow the clock ------------------------------------------
    useEffect(() => {
        const map = mapRef.current

        // The shadow layers arrive with the manifest, and getLayer is undefined
        // until the style holding them has loaded. Until then the style is
        // already showing the stamp it was built around -- nothing to correct.
        if (!map || !mapReady || !manifest?.times.length) return
        if (!map.getLayer(shadowLayer(manifest.times[0]))) return

        const timer = setTimeout(() => {
            // At night no stamp matches, every layer hides, and the map is bare
            // -- which is the right picture when the sun is down.
            for (const candidate of manifest.times) {
                map.setLayoutProperty(shadowLayer(candidate), 'visibility',
                    candidate === time ? 'visible' : 'none')
            }
        }, DEBOUNCE_MS)

        // A drag across the slider passes through stamps nobody stops on.
        return () => clearTimeout(timer)
    }, [time, manifest, mapReady])

    // --- draw whatever came back -------------------------------------------
    useEffect(() => {
        const map = mapRef.current
        if (!map || !mapReady) return
        ;(map.getSource('route') as maplibregl.GeoJSONSource | undefined)?.setData(asFeature(drawnPlan?.route.geometry))
        ;(map.getSource('baseline') as maplibregl.GeoJSONSource | undefined)?.setData(asFeature(drawnPlan?.baseline.geometry))
    }, [drawnPlan, mapReady])

    // --- the building each end of the walk stands on -----------------------
    useEffect(() => {
        const map = mapRef.current
        if (!map || !mapReady) return

        // Only what is on screen and drawn can be asked about: this reads the
        // basemap's own building tiles rather than any data of ours, so a
        // footprint outside the viewport, or in a tile still loading, is not
        // there to be found yet. Hence the re-run on idle below.
        const underneath = () => ({
            type: 'FeatureCollection' as const,
            features: points.flatMap(([lat, lon], index) => {
                // In 3D the extruded blocks come first, because they carry the
                // height the highlight has to rise to. A hidden layer answers
                // nothing, so in 2D this is the flat basemap alone. With the
                // camera tilted a nearer tower can stand in front of the pixel
                // too, hence every hit and not only the first.
                const hits = map.queryRenderedFeatures(map.project([lon, lat]),
                    { layers: ['buildings-3d', 'buildings'] })

                for (const hit of hits) {
                    // Not hit.geometry. A feature in these tiles is not always
                    // one building -- zoomed out they arrive packed many to a
                    // MultiPolygon, and drawing the whole of what was returned
                    // tinted every footprint in the district.
                    const geometry = hit.geometry
                    const shape = footprintAt(geometry.type === 'Polygon' || geometry.type === 'MultiPolygon'
                        ? geometry : undefined, lon, lat)
                    if (!shape) continue
                    const height = hit.layer.id === 'buildings-3d' ? hit.properties.h : undefined
                    return [{
                        type: 'Feature' as const,
                        geometry: shape,
                        properties: {
                            role: index === 0 ? 'start' : 'end',
                            ...(typeof height === 'number' ? { h: height } : {}),
                        },
                    }]
                }
                return []
            }),
        })

        // What was last drawn, so that setting the same shape again can be
        // skipped. It is not an optimisation: setData re-renders, a re-render
        // fires idle, and an idle that always sets data would spin forever.
        let painted = ''

        const paint = () => {
            const data = underneath()
            const signature = JSON.stringify(data)
            if (signature === painted) return
            painted = signature
            ;(map.getSource('endpoints') as maplibregl.GeoJSONSource | undefined)?.setData(data)
        }

        paint()

        // Every settle, not just the first: the geometry a tile hands back is
        // clipped and simplified for the zoom it was asked at, so a highlight
        // queried at z12 is the wrong shape once you have zoomed to z17.
        map.on('idle', paint)
        return () => { map.off('idle', paint) }
    }, [points, mapReady])

    // --- 2D or 3D ----------------------------------------------------------
    useEffect(() => {
        const map = mapRef.current
        viewControlRef.current?.show(threeD)
        // The layers arrive with the style; until then it is already 2D.
        if (!map || !mapReady || !map.getLayer('buildings-3d')) return

        for (const id of THREE_D_LAYERS) {
            map.setLayoutProperty(id, 'visibility', threeD ? 'visible' : 'none')
        }
        // Only a camera that is not already there moves. This also runs when
        // the map first loads, in 2D, and an easeTo then would cancel the
        // animation that frames a walk opened from a link.
        const flat = map.getPitch() === 0 && map.getBearing() === 0
        if (threeD ? map.getPitch() !== THREE_D_PITCH : !flat) {
            map.easeTo(threeD ? { pitch: THREE_D_PITCH } : { pitch: 0, bearing: 0 })
        }
    }, [threeD, mapReady])

    // --- light the blocks from the sun --------------------------------------
    useEffect(() => {
        const map = mapRef.current
        // Only while 3D is on: nothing flat is lit, so in 2D this would be a
        // style change for nothing on every step of the slider.
        if (!map || !mapReady || !threeD || !map.getLayer('buildings-3d')) return
        const timer = setTimeout(() => {
            map.setLight(sunLight(manifest ? sunPosition(manifest.date, time, CITY[0], CITY[1]) : null))
        }, DEBOUNCE_MS)
        return () => clearTimeout(timer)
    }, [threeD, manifest, time, mapReady])

    // --- markers for the two clicked points --------------------------------
    useEffect(() => {
        const map = mapRef.current
        if (!map || !mapReady) return

        const markers = points.map(([lat, lon], index) => {
            // maplibre's default pin is a 27px SVG that matches nothing else on
            // screen. A custom element costs one line and lets the two ends of
            // the walk be labelled A and B, which the summary panel then names.
            const element = document.createElement('div')
            element.className = `marker ${index === 0 ? 'marker-a' : 'marker-b'}`
            element.innerHTML = `<span>${index === 0 ? 'A' : 'B'}</span>`
            element.title = index === 0 ? 'Start' : 'Destination'

            // MapLibre owns the element's transform for camera placement.
            return new maplibregl.Marker({ element, anchor: 'bottom' })
                .setLngLat([lon, lat])
                .addTo(map)
        })

        return () => markers.forEach(marker => marker.remove())
    }, [points, mapReady])

    // --- build the map once it is known what to build --------------------
    useEffect(() => {
        // The shadow sources are part of the style, and the style is built
        // once, so this waits to be told what stamps exist. Waiting costs one
        // small same-origin fetch; guessing costs a map that asks for tilesets
        // the current date has no sun for.
        //
        // It waits for an *answer*, though, not for success. A failed manifest
        // used to leave this effect returning forever, and with it the whole
        // map: no basemap, no buildings, no city -- a blank page whose only
        // content was a sentence about a missing file. That is the state a
        // failed nightly build leaves the live site in, and a map of Astana
        // with no shadows on it is worth far more than nothing.
        if (!containerRef.current || (!manifest && !manifestError)) return

        // Empty when the manifest never arrived: no shadow sources or layers,
        // and the clock finds no stamp to show -- which is the same code path
        // as a night-time hour, already handled everywhere downstream.
        // A walk from a link opens on the walk, from the first frame. Moved
        // there on 'load' instead, it showed the city centre until every
        // basemap tile had arrived -- seconds on a slow phone -- and then
        // jumped, or jumped away from wherever the reader had already panned.
        const camera = shared.points.length === 2
            ? (({ bounds, options }) => ({ bounds, fitBoundsOptions: options }))(walkCamera(containerRef.current, shared.points))
            : shared.points.length === 1
                ? { center: [shared.points[0][1], shared.points[0][0]] as [number, number], zoom: SEARCH_ZOOM }
                : { center: [71.4704, 51.1605] as [number, number], zoom: INITIAL_ZOOM }

        const map = new maplibregl.Map({
            container: containerRef.current,
            style: buildStyle(manifest?.times ?? [], manifest?.layer ?? '', initialTime),
            ...camera,
            maxBounds: [[70.37, 50.77], [72.39, 51.48]],
        })
        mapRef.current = map

        const placesController = new AbortController()
        map.once('style.load', () => {
            void Promise.all([loadIndex(), installPlaceIcons(map, placesController.signal)])
                .then(([index]) => {
                    if (placesController.signal.aborted) return
                    ;(map.getSource(PLACE_SOURCE) as maplibregl.GeoJSONSource).setData(mapPlaces(index))
                })
                .catch((error: unknown) => {
                    if (!placesController.signal.aborted) console.warn('Map places could not be loaded.', error)
                })
        })

        // Bottom right is the only corner no panel is standing in. Both are
        // restyled in index.css -- maplibre ships them square and opaque.
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right')
        // Added after the zoom buttons: bottom corners stack upwards, so this
        // sits just above them.
        const viewControl = new ViewControl(() => setThreeD(on => !on))
        map.addControl(viewControl, 'bottom-right')
        viewControlRef.current = viewControl
        map.addControl(new maplibregl.ScaleControl({ maxWidth: 92, unit: 'metric' }), 'bottom-right')

        // The updater form is essential: this handler is registered once and
        // would otherwise capture the empty array it saw at mount forever.
        map.on('click', event => {
            const [place] = map.queryRenderedFeatures(event.point, { layers: PLACE_LAYER_IDS })
            if (place?.geometry.type === 'Point' && typeof place.properties.name === 'string') {
                const [lng, lat] = place.geometry.coordinates
                const point: LatLon = [lat, lng]
                setPlaceNames(names => ({ ...names, [JSON.stringify(point)]: place.properties.name }))
                setPoints(previous => nextPoints(previous, point))
                return
            }
            const { lat, lng } = event.lngLat
            setPoints(previous => nextPoints(previous, [lat, lng]))
        })
        map.getCanvas().style.cursor = 'crosshair'

        const tooltip = new maplibregl.Popup({
            closeButton: false, closeOnClick: false, anchor: 'bottom', offset: 20,
            className: 'place-tooltip',
        })
        map.on('mousemove', PLACE_LAYER_IDS, event => {
            const place = event.features?.[0]
            if (place?.geometry.type !== 'Point') return
            map.getCanvas().style.cursor = 'pointer'
            const label = document.createElement('div')
            const name = document.createElement('strong')
            name.textContent = place.properties.name
            const detail = document.createElement('span')
            detail.textContent = place.properties.detail
            label.append(name, detail)
            tooltip.setLngLat(place.geometry.coordinates as [number, number]).setDOMContent(label).addTo(map)
        })
        map.on('mouseleave', PLACE_LAYER_IDS, () => {
            map.getCanvas().style.cursor = 'crosshair'
            tooltip.remove()
        })

        // The container gets its height from CSS, which can resolve after the
        // map is constructed -- maplibre then keeps its 400x300 fallback canvas
        // inside a full-size box. Watching the element makes it catch up.
        const observer = new ResizeObserver(() => map.resize())
        observer.observe(containerRef.current)

        // The observer only fires on a *change*. If the box was already correct
        // when maplibre measured it wrong, nothing would ever wake it up.
        map.once('load', () => {
            map.resize()
            setMapReady(true)
        })

        return () => {
            placesController.abort()
            tooltip.remove()
            observer.disconnect()
            map.remove()
            mapRef.current = null
            viewControlRef.current = null
            setMapReady(false)
        }
    // Runs once: the manifest is fetched once, and neither outcome changes after.
    }, [manifest, manifestError, initialTime, shared])

    return (
        <div className={`app${sheetFolded ? ' sheet-folded' : ''}`}>
            <div className="map-canvas" ref={containerRef} />

            <header className="panel brand">
                <span className="brand-mark" aria-hidden="true">
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M5 19V5h6a4 4 0 0 1 0 8H5m6 0 8 6M17 4l2-2m1 6h2" />
                    </svg>
                </span>
                <div>
                    <div className="brand-title">Shadow Path</div>
                    {/* The date is the tiles' date, not today's. They are the
                        same until a rebuild fails, and that is exactly when a
                        reader deserves to be told which day they are looking
                        at. */}
                    <div className="brand-sub">Astana{manifest && ` · ${prettyDate(manifest.date)}`}</div>
                </div>
            </header>

            <div className="panel workspace-note">Astana <span>/</span> Walking map</div>

            <aside className="panel planner" aria-label="Walking route planner">
                {/* Phones only (index.css): the planner is a bottom sheet
                    there, and this folds it down to one line so the map gets
                    the screen back. The line keeps the walk's result in view. */}
                <button className="sheet-handle" aria-expanded={!sheetFolded} aria-controls="planner-body"
                    onClick={() => setSheetFolded(folded => !folded)}>
                    <span className="sheet-grip" aria-hidden="true" />
                    <span className="sheet-line">
                        {sheetLine({ plan, pointCount: points.length, loading: route.loading, error: routeError })}
                    </span>
                    <span className="sheet-toggle">{sheetFolded ? 'Show' : 'Hide'}</span>
                </button>
                <div className="planner-body" id="planner-body">
                <div className="planner-heading">
                    <h1>Plan a walk</h1>
                    <p>Pick two places. We’ll find the way.</p>
                </div>
                <RoutePoints points={points} names={placeNames} />
                <div className="search-section">
                    <SearchBox onPick={pickPlace} next={points.length === 1 ? 'destination' : 'start'} />
                </div>
                <div className="planner-actions">
                    <LocateButton showLabel onFix={takeFix}
                        onFail={text => setLocated({ tone: 'error', text })}
                        next={points.length === 1 ? 'destination' : 'start'} />
                    <button className="btn" onClick={() => { setPoints([]); setPlaceNames({}); setLocated(null) }}
                        disabled={points.length === 0 && !locateNote}>Clear</button>
                </div>
                {locateNote && <div className={`note note-${locateNote.tone}`} role="status">{locateNote.text}</div>}
                <DepartureControls time={time} times={times} mode={departure.mode} open={choosingTime}
                    onToggle={() => setChoosingTime(open => !open)} onPick={departure.pick}
                    onUseNow={() => { departure.followNow(); setChoosingTime(false) }} />
                {!isDaylight(time, manifest) && <div className="note note-night">
                    The sun is down. There are no shadows at this hour.
                </div>}
                {manifestError && <div className="note note-error" role="status">
                    Shadow data is unavailable. The map still works.
                </div>}
                <PreferenceCard preference={preference} unavailable={conditions.unavailable} />
                <div ref={summaryRef}>
                    <RouteSummary plan={plan} loading={route.loading} error={routeError}
                        pointCount={points.length} preference={preference} time={time}
                        stamps={manifest?.times ?? []}>
                        {choosingTime && <DeparturePlanner day={dayScan.day} loading={dayScan.scanning}
                            error={dayScan.error} time={time}
                            onScan={dayScan.scan} onPick={departure.pick} />}
                    </RouteSummary>
                </div>
                {points.length === 2 && <div className="share">
                    <button className="btn" onClick={shareWalk}>Share this walk</button>
                    {shareNote?.link === link && <div className="note note-info" role="status">{shareNote.text}</div>}
                </div>}
                </div>
            </aside>
        </div>
    )
}

export default MapView

// What the map draws and in what order: colours, sources and layers. Plain data
// with no map instance and no React, so the whole style can be built and
// checked in a test -- see mapStyle.test.ts.
import type * as maplibregl from 'maplibre-gl'
import { layers, GRAYSCALE, type Flavor } from '@protomaps/basemaps'
import type { LineGeometry } from '../api/client'
import type { SunPosition } from './sun'
import { PLACE_SOURCE, placeLayers } from './placeLayers'
import { TREE_SOURCE, treeLayers } from './treeLayers'

// Map colours match the route and shade accents in index.css.
export type Palette = {
    basemap: Flavor,
    route: string,
    baseline: string,
    shadow: string,
    canopy: string,
    building: string,
    buildingOutline: string,
    water: string,
    waterLine: string,
}

export const MAP_PALETTE: Palette = {
    basemap: GRAYSCALE,
    route: '#4262ff',
    baseline: '#9ca3af',
    shadow: '#525378',
    canopy: '#2f6e46',
    building: '#f4f1ea',
    buildingOutline: '#b3a897',
    water: '#a6c6da',
    waterLine: '#8cb0c6',
}

// The two ends of the walk, and the same two colours the A and B pins are drawn
// in -- --start and --end in index.css. Deliberately not the route's blue: the
// building you are leaving from is not part of the line you walk along, and
// giving them one colour would say that it was. The pins carry a white letter,
// and a lighter green would lose it.
const START_COLOUR = '#26784b'
const END_COLOUR = '#b84441'

export const EMPTY = { type: 'FeatureCollection' as const, features: [] }

// A licence term, not a courtesy. The canopy in these tiles is cut from Meta
// and WRI's 1 m canopy height map, which is CC-BY-4.0 and requires the credit
// wherever the derived work is shown. MapLibre de-duplicates identical strings,
// so the permanent crowns and each shadow source share one attribution.
export const CANOPY_CREDIT =
    'Canopy <a href="https://registry.opendata.aws/dataforgood-fb-forests/" '
    + 'target="_blank" rel="noreferrer">Meta/WRI</a> CC BY 4.0, imagery © Maxar'

// Every stamp gets its own source and layer, and changing the clock only flips
// which one is visible. Pointing one source at a new file means asking maplibre
// to reload it -- which raced itself when the slider was dragged and left the
// wrong stamp on screen. A visibility flip is local and cannot race.
const stem = (time: string) => time.replace(':', '')
const shadowTiles = (time: string) => `pmtiles:///shadows/${stem(time)}.pmtiles`
const shadowSource = (time: string) => `shadows-${stem(time)}`
export const shadowLayer = (time: string) => `shadow-${stem(time)}`

// How much shade, whichever colour it is drawn in.
const SHADOW_OPACITY = 0.38

// A crown is not a wall. Shadow tiles tag each blob 'solid' or 'canopy', and
// canopy shade uses the same factor the router weights it by -- CANOPY_OPACITY in
// core/trees.py. If you change one, change the other: a map that shades a
// tree-lined street darker than the route thinks it is, is lying to the reader.
// The permanent crown layer shows where trees stand and uses its own styling.
const CANOPY_OPACITY = 0.7
const FILL_OPACITY: maplibregl.ExpressionSpecification = [
    'case', ['==', ['get', 'kind'], 'canopy'],
    SHADOW_OPACITY * CANOPY_OPACITY,
    SHADOW_OPACITY,
]
const fillColour = (palette: Palette): maplibregl.ExpressionSpecification => [
    'case', ['==', ['get', 'kind'], 'canopy'],
    palette.canopy,
    palette.shadow,
]

const BUILDING_FILTER: maplibregl.ExpressionSpecification =
    ['in', ['get', 'kind'], ['literal', ['building', 'building_part']]]

const WATER_LAYERS = new Set(['water', 'water_stream', 'water_river'])

const blueWater = (palette: Palette) =>
    (layer: maplibregl.LayerSpecification): maplibregl.LayerSpecification => {
        if (!WATER_LAYERS.has(layer.id)) return layer
        if (layer.type === 'line') return { ...layer, paint: { ...layer.paint, 'line-color': palette.waterLine } }
        if (layer.type === 'fill') return { ...layer, paint: { ...layer.paint, 'fill-color': palette.water } }
        return layer
    }

// The basemap under the shadows. Its buildings layer is dropped
// and redrawn above the shadows instead -- see buildingLayers.
const basemapLayers = (palette: Palette) =>
    layers('protomaps', palette.basemap)
        .filter(layer => layer.id !== 'buildings')
        .map(blueWater(palette))

// Street and place names, over everything including the route.
const labelLayers = (palette: Palette) =>
    layers('protomaps', palette.basemap, { labelsOnly: true, lang: 'en' })

// Buildings are drawn after the shadows, not before, and that is the whole
// reason a building used to be the same colour as one. cast_shadow unions the
// footprint with its translated copy, so every blob contains the building that
// threw it -- draw the field on top and every building in the city is filled
// with shadow colour by its own shadow. It is also the wrong claim to make:
// this is a ground-plane model, and shade on a roof is not somewhere anybody
// walks. Shadows now land on the streets, which is the only place they are
// about.
const buildingLayers = (palette: Palette) => [
    {
        id: 'buildings',
        type: 'fill' as const,
        source: 'protomaps',
        'source-layer': 'buildings',
        filter: BUILDING_FILTER,
        paint: { 'fill-color': palette.building },
    },
    {
        // An outline only once footprints are big enough to have a shape worth
        // seeing. Below that it is a grey haze over the whole city.
        id: 'buildings-outline',
        type: 'line' as const,
        source: 'protomaps',
        'source-layer': 'buildings',
        filter: BUILDING_FILTER,
        minzoom: 15,
        paint: {
            'line-color': palette.buildingOutline,
            'line-width': ['interpolate', ['linear'], ['zoom'], 15, 0.3, 18, 1] as maplibregl.ExpressionSpecification,
        },
    },
]

// --- 3D -------------------------------------------------------------------

// Footprints with the heights the shadows were cast from, exported by
// backend/scripts/export_building_tiles.py. Not the basemap's buildings: their
// heights are OpenStreetMap tags only, which cover under 1% of the city.
export const BUILDINGS_3D_SOURCE = 'buildings-3d'
// The one property in those tiles: height in whole metres.
const HEIGHT = 'h'

// Layers that exist only in 3D. Hidden in 2D -- and a source whose layers are
// all hidden is never fetched, so a reader who stays in 2D downloads none of
// the 3D tiles.
export const THREE_D_LAYERS = ['buildings-3d', 'endpoint-extrusion']

// How far the camera tilts when 3D is switched on. Under MapLibre's 60 limit,
// and low enough that the route on the street stays mostly in view.
export const THREE_D_PITCH = 55

const visibility = (shown: boolean) => (shown ? 'visible' : 'none') as 'visible' | 'none'

// Buildings rise from flat as the map zooms in past 13, rather than popping up
// at full height the moment the tiles arrive.
const rising = (height: maplibregl.ExpressionSpecification): maplibregl.ExpressionSpecification =>
    ['interpolate', ['linear'], ['zoom'], 13, 0, 14, height]

const ROLE_COLOUR: maplibregl.ExpressionSpecification =
    ['case', ['==', ['get', 'role'], 'start'], START_COLOUR, END_COLOUR]

const threeDLayers = (palette: Palette, shown: boolean): maplibregl.LayerSpecification[] => [
    {
        id: 'buildings-3d',
        type: 'fill-extrusion',
        source: BUILDINGS_3D_SOURCE,
        'source-layer': BUILDINGS_3D_SOURCE,
        minzoom: 13,
        layout: { visibility: visibility(shown) },
        paint: {
            'fill-extrusion-color': palette.building,
            'fill-extrusion-height': rising(['get', HEIGHT]),
            // Slightly see-through, so a route behind a tower is still there.
            'fill-extrusion-opacity': 0.9,
            'fill-extrusion-vertical-gradient': true,
        },
    },
    // The building at each end of the walk, in its pin's colour and a hair
    // taller than the plain block, so it wins where the two overlap.
    {
        id: 'endpoint-extrusion',
        type: 'fill-extrusion',
        source: 'endpoints',
        filter: ['has', HEIGHT],
        layout: { visibility: visibility(shown) },
        paint: {
            'fill-extrusion-color': ROLE_COLOUR,
            'fill-extrusion-height': ['+', ['get', HEIGHT], 0.3],
            'fill-extrusion-opacity': 0.9,
        },
    },
]

/**
 * Light the 3D blocks from where the sun is, so the lit faces turn towards it
 * and away from the shadows on the ground. With the sun down, a soft light
 * from overhead: the map shows no shadows then either.
 */
export function sunLight(sun: SunPosition | null): maplibregl.LightSpecification {
    if (!sun || sun.altitude <= 0) {
        return { anchor: 'map', position: [1.15, 210, 30], color: '#ffffff', intensity: 0.3 }
    }
    // MapLibre's polar angle counts down from overhead: 0 is a noon sun on the
    // equator, 90 is on the horizon. Kept off both ends, where every face of a
    // block would read the same.
    const polar = Math.min(85, Math.max(10, 90 - sun.altitude))
    return { anchor: 'map', position: [1.15, sun.azimuth, polar], color: '#fff6e5', intensity: 0.5 }
}

// A source wants a FeatureCollection; a route is a bare geometry until wrapped.
export const asFeature = (geometry: LineGeometry | undefined) =>
    geometry
        ? { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const, geometry, properties: {} }] }
        : EMPTY

/**
 * The whole style, built once the manifest has answered.
 *
 * `stamps` is empty when the manifest never arrived: no shadow sources or
 * layers, which is the same picture as a night-time hour. `tileLayer` is the
 * layer name inside the shadow tilesets, set by --layer in the export script
 * that also wrote the manifest. `visible` is the one stamp shown at first.
 * `threeD` says whether the 3D layers start switched on.
 */
export function buildStyle(
    stamps: string[], tileLayer: string, visible: string | null, colours: Palette = MAP_PALETTE,
    threeD = false,
): maplibregl.StyleSpecification {
    return {
        version: 8,
        light: sunLight(null),
        sources: {
            protomaps: {
                type: 'vector',
                url: 'pmtiles:///my_area.pmtiles',
            },
            // Crown geometry is static, independent of the daily shade
            // manifest and the clock. Trees remain visible out of leaf
            // season and when all shadow layers are hidden at night.
            [TREE_SOURCE]: {
                type: 'vector',
                url: 'pmtiles:///tree-canopy.pmtiles',
                attribution: CANOPY_CREDIT,
            },
            // Shadows are tiles like the basemap, not a query: the
            // browser pulls only the ones on screen, and they are
            // already drawn when you arrive.
            ...Object.fromEntries(stamps.map(stamp => [
                shadowSource(stamp),
                {
                    type: 'vector' as const,
                    url: shadowTiles(stamp),
                    attribution: CANOPY_CREDIT,
                },
            ])),
            [BUILDINGS_3D_SOURCE]: {
                type: 'vector',
                url: 'pmtiles:///buildings-3d.pmtiles',
            },
            baseline: { type: 'geojson', data: EMPTY },
            route: { type: 'geojson', data: EMPTY },
            endpoints: { type: 'geojson', data: EMPTY },
            [PLACE_SOURCE]: { type: 'geojson', data: EMPTY },
        },
        layers: [
            ...basemapLayers(colours),
            ...stamps.map(stamp => ({
                id: shadowLayer(stamp),
                type: 'fill' as const,
                source: shadowSource(stamp),
                'source-layer': tileLayer,
                layout: {
                    visibility: (stamp === visible ? 'visible' : 'none') as 'visible' | 'none',
                },
                paint: {
                    'fill-color': fillColour(colours),
                    'fill-opacity': FILL_OPACITY,
                },
            })),
            // Keep roofs above the measured crowns: canopy imagery
            // and building footprints can overlap at their edges.
            ...treeLayers(),
            ...buildingLayers(colours),
            ...threeDLayers(colours, threeD),
            // Over the buildings, under the route. A pin says where you
            // are to within a few metres; tinting the footprint it
            // stands on says which door, which is the thing somebody
            // walking actually has to recognise.
            {
                id: 'endpoint-fill',
                type: 'fill',
                source: 'endpoints',
                paint: {
                    'fill-color': ['case', ['==', ['get', 'role'], 'start'],
                        START_COLOUR, END_COLOUR] as maplibregl.ExpressionSpecification,
                    // Enough to read as deliberate, little enough that
                    // the footprint underneath is still a building and
                    // not a swatch.
                    'fill-opacity': 0.45,
                },
            },
            {
                id: 'endpoint-outline',
                type: 'line',
                source: 'endpoints',
                paint: {
                    'line-color': ['case', ['==', ['get', 'role'], 'start'],
                        START_COLOUR, END_COLOUR] as maplibregl.ExpressionSpecification,
                    'line-width': 1.5,
                },
            },
            // Baseline under the route: where they overlap, the shaded
            // route should be the one you see.
            {
                id: 'baseline-line',
                type: 'line',
                source: 'baseline',
                paint: {
                    'line-color': colours.baseline,
                    'line-width': 3,
                    'line-dasharray': [2, 2],
                },
            },
            {
                id: 'route-line',
                type: 'line',
                source: 'route',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: {
                    'line-color': colours.route,
                    'line-width': 5,
                    'line-opacity': 0.9,
                },
            },
            ...labelLayers(colours),
            ...placeLayers(),
        ],
        glyphs: 'https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf',
    }
}

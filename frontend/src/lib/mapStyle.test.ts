import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import { describe, expect, it } from 'vitest'
import type { LineGeometry } from '../api/client'
import {
    CANOPY_CREDIT, EMPTY, THREE_D_LAYERS, asFeature, buildStyle, shadowLayer, sunLight,
} from './mapStyle'

const STAMPS = ['08:00', '12:00', '16:20']

const ids = (style: ReturnType<typeof buildStyle>) => style.layers.map(layer => layer.id)

describe('buildStyle', () => {
    it('is a valid MapLibre style, with and without shadows', () => {
        expect(validateStyleMin(buildStyle(STAMPS, 'shadows', '12:00'))).toEqual([])
        expect(validateStyleMin(buildStyle([], '', null))).toEqual([])
        expect(validateStyleMin(buildStyle(STAMPS, 'shadows', '12:00', undefined, true))).toEqual([])
    })

    it('shows only the stamp it was built around', () => {
        const style = buildStyle(STAMPS, 'shadows', '12:00')
        const visibility = Object.fromEntries(STAMPS.map(stamp => {
            const layer = style.layers.find(candidate => candidate.id === shadowLayer(stamp))
            return [stamp, layer?.layout && 'visibility' in layer.layout ? layer.layout.visibility : undefined]
        }))
        expect(visibility).toEqual({ '08:00': 'none', '12:00': 'visible', '16:20': 'none' })
    })

    it('hides every shadow at night, when no stamp matches', () => {
        const style = buildStyle(STAMPS, 'shadows', '22:00')
        const shown = style.layers.filter(layer =>
            layer.id.startsWith('shadow-') && layer.layout && 'visibility' in layer.layout
            && layer.layout.visibility === 'visible')
        expect(shown).toEqual([])
    })

    it('draws shadows on the ground: under buildings, under the route', () => {
        // A shadow blob contains the building that cast it, so drawing it over
        // the buildings would fill every roof with shadow colour.
        const order = ids(buildStyle(STAMPS, 'shadows', '12:00'))
        const at = (id: string) => order.indexOf(id)
        expect(at(shadowLayer('16:20'))).toBeLessThan(at('buildings'))
        expect(at('buildings')).toBeLessThan(at('endpoint-fill'))
        expect(at('baseline-line')).toBeLessThan(at('route-line'))
    })

    it('credits the canopy data on every shadow source', () => {
        const { sources } = buildStyle(STAMPS, 'shadows', '12:00')
        const shadowSources = Object.entries(sources).filter(([id]) => id.startsWith('shadows-'))
        expect(shadowSources).toHaveLength(STAMPS.length)
        for (const [, source] of shadowSources) {
            expect('attribution' in source && source.attribution).toBe(CANOPY_CREDIT)
        }
    })
})

describe('3D', () => {
    const shown = (style: ReturnType<typeof buildStyle>) => THREE_D_LAYERS.map(id => {
        const layer = style.layers.find(candidate => candidate.id === id)
        return layer?.layout && 'visibility' in layer.layout ? layer.layout.visibility : undefined
    })

    it('starts hidden, so a 2D reader never downloads the 3D tiles', () => {
        expect(shown(buildStyle(STAMPS, 'shadows', '12:00'))).toEqual(['none', 'none'])
        expect(shown(buildStyle(STAMPS, 'shadows', '12:00', undefined, true))).toEqual(['visible', 'visible'])
    })

    it('raises blocks above the flat buildings and below the route', () => {
        const order = ids(buildStyle(STAMPS, 'shadows', '12:00'))
        expect(order.indexOf('buildings')).toBeLessThan(order.indexOf('buildings-3d'))
        expect(order.indexOf('buildings-3d')).toBeLessThan(order.indexOf('route-line'))
    })

    it('lights the blocks from the sun', () => {
        const light = sunLight({ azimuth: 200, altitude: 30 })
        expect(light.position).toEqual([1.15, 200, 60])
    })

    it('keeps a low sun off the horizon and uses a soft light at night', () => {
        expect(sunLight({ azimuth: 265, altitude: 2 }).position).toEqual([1.15, 265, 85])
        expect(sunLight({ azimuth: 0, altitude: -10 }).intensity).toBeLessThan(0.5)
        expect(sunLight(null)).toEqual(sunLight({ azimuth: 0, altitude: -10 }))
    })
})

describe('asFeature', () => {
    it('wraps a line, and clears the source when there is none', () => {
        const line: LineGeometry = { type: 'LineString', coordinates: [[71.4, 51.1], [71.5, 51.2]] }
        expect(asFeature(line).features).toHaveLength(1)
        expect(asFeature(undefined)).toBe(EMPTY)
    })
})

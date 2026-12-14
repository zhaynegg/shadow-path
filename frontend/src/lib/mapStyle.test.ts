import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import { describe, expect, it } from 'vitest'
import type { LineGeometry } from '../api/client'
import { CANOPY_CREDIT, EMPTY, asFeature, buildStyle, shadowLayer } from './mapStyle'

const STAMPS = ['08:00', '12:00', '16:20']

const ids = (style: ReturnType<typeof buildStyle>) => style.layers.map(layer => layer.id)

describe('buildStyle', () => {
    it('is a valid MapLibre style, with and without shadows', () => {
        expect(validateStyleMin(buildStyle(STAMPS, 'shadows', '12:00'))).toEqual([])
        expect(validateStyleMin(buildStyle([], '', null))).toEqual([])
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

describe('asFeature', () => {
    it('wraps a line, and clears the source when there is none', () => {
        const line: LineGeometry = { type: 'LineString', coordinates: [[71.4, 51.1], [71.5, 51.2]] }
        expect(asFeature(line).features).toHaveLength(1)
        expect(asFeature(undefined)).toBe(EMPTY)
    })
})

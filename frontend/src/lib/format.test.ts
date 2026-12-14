import { describe, expect, it } from 'vitest'
import { sheetLine } from './format'
import type { RoutePlan } from '../api/client'

const line = { type: 'LineString' as const, coordinates: [] }
const plan = (mode: 'sun' | 'shade' | 'balanced'): RoutePlan => ({
    route: { distance_m: 2350, duration_s: 29 * 60, shade_fraction: 0.14, geometry: line },
    baseline: { distance_m: 2070, duration_s: 26 * 60, shade_fraction: 0.46, geometry: line },
    preference: { mode } as RoutePlan['preference'],
})

describe('the folded sheet line', () => {
    it('says what to do next before there is a walk', () => {
        expect(sheetLine({ plan: null, pointCount: 0, loading: false, error: null })).toBe('Plan a walk')
        expect(sheetLine({ plan: null, pointCount: 1, loading: false, error: null })).toBe('Pick a destination')
        expect(sheetLine({ plan: null, pointCount: 2, loading: true, error: null })).toBe('Finding your route…')
        expect(sheetLine({ plan: null, pointCount: 2, loading: false, error: 'down' })).toBe('No route')
    })

    it('sums up the walk in the terms the route was chosen for', () => {
        const state = { pointCount: 2, loading: false, error: null }
        expect(sheetLine({ ...state, plan: plan('sun') })).toBe('29 min · 2.35 km · 86% sun')
        expect(sheetLine({ ...state, plan: plan('shade') })).toBe('29 min · 2.35 km · 14% shade')
        expect(sheetLine({ ...state, plan: plan('balanced') })).toBe('29 min · 2.35 km')
    })
})

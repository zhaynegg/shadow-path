import { describe, expect, it } from 'vitest'
import { decodeWalk, encodeWalk, nameKey } from './shareLink'
import type { LatLon } from '../api/client'

const baiterek: LatLon = [51.128301, 71.430502]
const khanShatyr: LatLon = [51.132398, 71.406099]

describe('share links', () => {
    it('round-trips a whole walk with names and a chosen time', () => {
        const hash = encodeWalk({
            points: [baiterek, khanShatyr], at: '14:00',
            names: { [nameKey(baiterek)]: 'Baiterek', [nameKey(khanShatyr)]: 'Khan Shatyr' },
        })

        expect(hash).toBe('#from=51.12830,71.43050&fromName=Baiterek'
            + '&to=51.13240,71.40610&toName=Khan+Shatyr&at=14:00')

        const walk = decodeWalk(hash)
        expect(walk.points).toEqual([[51.1283, 71.4305], [51.1324, 71.4061]])
        expect(walk.at).toBe('14:00')
        // Names follow their points through the rounding.
        expect(walk.names[nameKey(walk.points[1])]).toBe('Khan Shatyr')
    })

    it('writes nothing for no points, and leaves out a time that is "now"', () => {
        expect(encodeWalk({ points: [], at: '14:00', names: {} })).toBe('')
        expect(encodeWalk({ points: [baiterek], at: null, names: {} })).toBe('#from=51.12830,71.43050')
    })

    it('keeps non-Latin names readable after the round trip', () => {
        const hash = encodeWalk({ points: [baiterek], at: null, names: { [nameKey(baiterek)]: 'Бәйтерек' } })
        expect(decodeWalk(hash).names[nameKey([51.1283, 71.4305])]).toBe('Бәйтерек')
    })

    it.each([
        ['', []],
        ['#from=abc,71', []],
        ['#from=51.1', []],
        ['#from=91,71', []],
        ['#from=51,181', []],
        ['#from=51,', []],
        ['#from=NaN,71', []],
        // A destination with no start is dropped with it.
        ['#to=51.1,71.4', []],
        ['#from=51.1,71.4&to=nonsense', [[51.1, 71.4]]],
    ])('drops what it cannot read in %j', (hash, points) => {
        expect(decodeWalk(hash).points).toEqual(points)
    })

    it.each(['25:00', '9:00', '14:0', 'noon', '14:00x'])('ignores the time %j', at => {
        expect(decodeWalk(`#from=51.1,71.4&at=${at}`).at).toBeNull()
    })

    it('cuts an overlong name', () => {
        const walk = decodeWalk(`#from=51.1,71.4&fromName=${'x'.repeat(500)}`)
        expect(walk.names[nameKey([51.1, 71.4])]).toHaveLength(80)
    })
})

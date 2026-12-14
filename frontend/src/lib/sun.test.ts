import { describe, expect, it } from 'vitest'
import { CITY } from './locate'
import { sunPosition } from './sun'

// From the backend's PySolar, which cast the shadows on the map:
// get_altitude / get_azimuth at the city centre, Astana time (UTC+5).
const PYSOLAR = [
    { date: '2026-06-21', time: '12:00', altitude: 62.12, azimuth: 172.2 },
    { date: '2026-06-21', time: '07:00', altitude: 24.87, azimuth: 82.88 },
    { date: '2026-12-14', time: '13:00', altitude: 14.83, azimuth: 192.19 },
    { date: '2026-09-22', time: '17:40', altitude: 4.52, azimuth: 264.89 },
    { date: '2026-03-20', time: '09:20', altitude: 26.01, azimuth: 127.62 },
]

describe('sunPosition', () => {
    it.each(PYSOLAR)('agrees with the shadow model on $date at $time', ({ date, time, altitude, azimuth }) => {
        const sun = sunPosition(date, time, CITY[0], CITY[1])
        expect(Math.abs(sun.altitude - altitude)).toBeLessThan(0.5)
        expect(Math.abs(sun.azimuth - azimuth)).toBeLessThan(0.5)
    })

    it('is below the horizon at midnight', () => {
        expect(sunPosition('2026-06-21', '00:00', CITY[0], CITY[1]).altitude).toBeLessThan(0)
    })

    it('does not depend on the timezone of the computer it runs on', () => {
        // vitest.config.ts runs the suite in New York, so a Date built from
        // local fields instead of UTC would land five plus five hours out.
        const sun = sunPosition('2026-06-21', '12:00', CITY[0], CITY[1])
        expect(sun.azimuth).toBeGreaterThan(150)
        expect(sun.azimuth).toBeLessThan(200)
    })
})

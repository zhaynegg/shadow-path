// Where the sun is in Astana's sky at a given date and clock time, so the 3D
// buildings can be lit from the same direction their shadows fall away from.
//
// Computed here rather than asked of the server: it is a few dozen floating
// point operations, and a request per slider step would cost more than the
// answer. The formulas are NOAA's solar calculator (Meeus, simplified), which
// agrees with the backend's PySolar to well under a degree -- see sun.test.ts.
// A lighting direction does not need more.

// Astana has been UTC+5 all year since March 2024; backend/config.py uses the
// same fixed offset for the shadows themselves.
const UTC_OFFSET_H = 5

const rad = (deg: number) => deg * Math.PI / 180
const deg = (r: number) => r * 180 / Math.PI

export type SunPosition = {
    /** Degrees clockwise from north, the way a compass reads. */
    azimuth: number
    /** Degrees above the horizon, with atmospheric refraction. Negative at night. */
    altitude: number
}

/** Atmospheric refraction in degrees, for a geometric elevation in degrees. */
const refraction = (elevation: number) => {
    if (elevation > 85) return 0
    const t = Math.tan(rad(elevation))
    const seconds = elevation > 5 ? 58.1 / t - 0.07 / t ** 3 + 0.000086 / t ** 5
        : elevation > -0.575
            ? 1735 + elevation * (-518.2 + elevation * (103.4 + elevation * (-12.79 + elevation * 0.711)))
            : -20.772 / t
    return seconds / 3600
}

/**
 * The sun's position for an Astana date ("YYYY-MM-DD") and clock time ("HH:MM").
 */
export function sunPosition(date: string, time: string, lat: number, lon: number): SunPosition {
    const [year, month, day] = date.split('-').map(Number)
    const [hour, minute] = time.split(':').map(Number)
    const utcMs = Date.UTC(year, month - 1, day, hour - UTC_OFFSET_H, minute)

    const julianCentury = (utcMs / 86_400_000 + 2440587.5 - 2451545) / 36525
    const T = julianCentury

    const meanLong = ((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360 + 360) % 360
    const meanAnomaly = 357.52911 + T * (35999.05029 - 0.0001537 * T)
    const eccentricity = 0.016708634 - T * (0.000042037 + 0.0000001267 * T)
    const centre = Math.sin(rad(meanAnomaly)) * (1.914602 - T * (0.004817 + 0.000014 * T))
        + Math.sin(rad(2 * meanAnomaly)) * (0.019993 - 0.000101 * T)
        + Math.sin(rad(3 * meanAnomaly)) * 0.000289
    const omega = 125.04 - 1934.136 * T
    const apparentLong = meanLong + centre - 0.00569 - 0.00478 * Math.sin(rad(omega))
    const meanObliquity = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60
    const obliquity = meanObliquity + 0.00256 * Math.cos(rad(omega))
    const declination = Math.asin(Math.sin(rad(obliquity)) * Math.sin(rad(apparentLong)))

    // The equation of time, in minutes: how far the sundial runs from the clock.
    const y = Math.tan(rad(obliquity / 2)) ** 2
    const L = rad(meanLong), M = rad(meanAnomaly), e = eccentricity
    const equationOfTime = 4 * deg(y * Math.sin(2 * L) - 2 * e * Math.sin(M)
        + 4 * e * y * Math.sin(M) * Math.cos(2 * L)
        - 0.5 * y * y * Math.sin(4 * L) - 1.25 * e * e * Math.sin(2 * M))

    const utcMinutes = ((hour - UTC_OFFSET_H) * 60 + minute + 1440) % 1440
    const solarMinutes = ((utcMinutes + equationOfTime + 4 * lon) % 1440 + 1440) % 1440
    const hourAngle = rad(solarMinutes / 4 < 0 ? solarMinutes / 4 + 180 : solarMinutes / 4 - 180)

    const phi = rad(lat)
    const cosZenith = Math.sin(phi) * Math.sin(declination)
        + Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle)
    const zenith = Math.acos(Math.min(1, Math.max(-1, cosZenith)))

    const cosAz = (Math.sin(phi) * Math.cos(zenith) - Math.sin(declination)) / (Math.cos(phi) * Math.sin(zenith))
    const az = deg(Math.acos(Math.min(1, Math.max(-1, cosAz))))
    const azimuth = hourAngle > 0 ? (az + 180) % 360 : (540 - az) % 360

    const elevation = 90 - deg(zenith)
    return { azimuth, altitude: elevation + refraction(elevation) }
}

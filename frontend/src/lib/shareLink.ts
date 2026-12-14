// A walk written into the page address, so it can be sent to someone.
//
//   #from=51.12830,71.43050&to=51.13240,71.40610&at=14:00&fromName=Baiterek
//
// In the hash, not the query string: the site is static files, the hash never
// reaches a server, and changing it does not reload the page. Pure string work
// with no React or maplibre, so every rule here is tested in shareLink.test.ts.

import type { LatLon } from '../api/client'

export type Walk = {
    points: LatLon[]
    // A departure the reader chose. Absent means "now", which is what anybody
    // opening the link later should see unless a time was picked on purpose.
    at: string | null
    // Names for the points that have one, keyed like RoutePoints' names.
    names: Partial<Record<string, string>>
}

// Five decimals is about a metre on the ground: as exact as a click, and
// short enough to send in a message.
const DECIMALS = 5
const KEYS = ['from', 'to'] as const
const NAME_KEYS = ['fromName', 'toName'] as const
// Names come from the place index and are short. A long one in a link is not
// a place name, and it is shown in the panel, so it is cut.
const MAX_NAME = 80
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

const round = (value: number) => Number(value.toFixed(DECIMALS))

export const nameKey = (point: LatLon) => JSON.stringify(point)

// Rounded the same way the link rounds, so a name still finds its point after
// the round trip.
export const roundPoint = ([lat, lon]: LatLon): LatLon => [round(lat), round(lon)]

export function encodeWalk({ points, at, names }: Walk): string {
    if (points.length === 0) return ''
    const params = new URLSearchParams()
    points.slice(0, 2).forEach((point, index) => {
        const [lat, lon] = roundPoint(point)
        params.set(KEYS[index], `${lat.toFixed(DECIMALS)},${lon.toFixed(DECIMALS)}`)
        const name = names[nameKey(point)]
        if (name) params.set(NAME_KEYS[index], name.slice(0, MAX_NAME))
    })
    if (at) params.set('at', at)
    // URLSearchParams writes commas and colons as %2C and %3A. Both are legal
    // in a hash, and a link a person can read is a link a person trusts.
    return '#' + params.toString().replace(/%2C/g, ',').replace(/%3A/g, ':')
}

// Anything wrong in the address is dropped, never thrown: a link is typed and
// pasted by people, and a broken one should open the plain map, not an error.
export function decodeWalk(hash: string): Walk {
    const params = new URLSearchParams(hash.replace(/^#/, ''))
    const points: LatLon[] = []
    const names: Partial<Record<string, string>> = {}

    for (const [index, key] of KEYS.entries()) {
        const point = parsePoint(params.get(key))
        // A destination without a start is not a walk anyone can follow: the
        // first pick is always the start.
        if (!point) break
        points.push(point)
        const name = params.get(NAME_KEYS[index])?.trim()
        if (name) names[nameKey(point)] = name.slice(0, MAX_NAME)
    }

    const at = params.get('at')
    return { points, names, at: at && TIME.test(at) ? at : null }
}

function parsePoint(text: string | null): LatLon | null {
    if (!text) return null
    const parts = text.split(',')
    if (parts.length !== 2 || parts.some(part => part.trim() === '')) return null
    const [lat, lon] = parts.map(Number)
    // The same globe check the backend makes; whether the point is in Astana
    // is the router's question, and it answers it with a message.
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
    return roundPoint([lat, lon])
}

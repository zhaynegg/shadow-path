import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchRoute, type RouteRequest } from './client'

const REQUEST: RouteRequest = {
    origin: [51.1605, 71.4704], destination: [51.17, 71.43], date: '2026-12-14', hour: 13, minute: 0,
}

const answer = (status: number, body: string) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })))

afterEach(() => vi.unstubAllGlobals())

describe('fetchRoute failures', () => {
    it('never fails with an empty message', async () => {
        // A 502 from a proxy has no body. An empty message is falsy, and the
        // summary read it as "no error yet" and kept spinning.
        answer(502, '')
        await expect(fetchRoute(REQUEST)).rejects.toThrow('unavailable (HTTP 502)')
    })

    it('passes on the reason FastAPI gives', async () => {
        answer(400, JSON.stringify({ detail: 'That point is 4.2 km from the nearest mapped street.' }))
        await expect(fetchRoute(REQUEST)).rejects.toThrow('4.2 km from the nearest mapped street')
    })

    it('explains missing scores in plain words', async () => {
        answer(503, JSON.stringify({ detail: 'No precomputed scores. Run backend/scripts/export_shadow_tiles.py.' }))
        await expect(fetchRoute(REQUEST)).rejects.toThrow('Routes are unavailable for this map date')
    })

    it('keeps a short non-JSON body as it is', async () => {
        answer(500, 'Internal Server Error')
        await expect(fetchRoute(REQUEST)).rejects.toThrow('Internal Server Error')
    })
})

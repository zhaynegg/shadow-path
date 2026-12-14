// Everything the planner asks the backend, one hook per question. Each answer
// is tagged with the question it was an answer to, and only shown while that
// is still the question on screen -- see useRoute for why that matters.
import { useEffect, useState } from 'react'
import {
    fetchDayScan, fetchPreference, fetchRoute, fetchShadowManifest,
    type DayPlan, type LatLon, type Preference, type RoutePlan, type ShadowManifest,
} from '../api/client'
import { WHOLE_HOURS, cityMinutes, nearestStamp, sliderTimes, toMinutes } from '../lib/stamps'

// Dragging a slider crosses many values on the way to the one you want. Each
// would re-plan a route on the server and re-point the shadow layer. Wait for
// the drag to settle.
export const DEBOUNCE_MS = 150

// What the backend last said, and which request it was saying it about. Either
// a plan or a message, never both -- a failed request has no route to draw.
type Answer<Plan> = { key: string, plan?: Plan, error?: string }

/**
 * What the tiles are, before any of them can be drawn.
 *
 * `initialTime` is the stamp the style is built around. It is chosen once, when
 * the manifest lands, rather than recomputed later -- a clock that ticked over
 * in between would leave the slider and the map disagreeing.
 */
export function useManifest() {
    const [loaded, setLoaded] = useState<{ manifest: ShadowManifest, initialTime: string } | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        const controller = new AbortController()

        fetchShadowManifest(controller.signal)
            .then(manifest => {
                // Every stop the slider has, not only the lit ones, so the map
                // opens on the hour it actually is. After dusk that means no
                // shadow layer matches and the map opens bare -- which is the
                // true picture of Astana at 21:00, and the panel says so.
                setLoaded({ manifest, initialTime: nearestStamp(cityMinutes(), sliderTimes(manifest)) })
            })
            .catch((err: Error) => {
                // An abort is us cancelling on purpose, not a failure.
                if (err.name !== 'AbortError') setError(err.message)
            })

        return () => controller.abort()
    }, [])

    return { manifest: loaded?.manifest ?? null, initialTime: loaded?.initialTime ?? null, error }
}

/**
 * The departure clock. "Now" follows the city's clock minute by minute; a
 * picked time stays put until the reader goes back to now.
 */
// `planned` is a departure fixed in advance, from a shared link. Without one the
// clock follows the city's.
export function useDepartureTime(manifest: ShadowManifest | null, planned: string | null = null) {
    const [time, setTime] = useState(() => planned ?? nearestStamp(cityMinutes(), WHOLE_HOURS))
    const [mode, setMode] = useState<'now' | 'planned'>(planned ? 'planned' : 'now')


    useEffect(() => {
        if (mode !== 'now') return
        const update = () => setTime(nearestStamp(cityMinutes(), sliderTimes(manifest)))
        update()
        const timer = setInterval(update, 60_000)
        return () => clearInterval(timer)
    }, [mode, manifest])

    const pick = (chosen: string) => {
        setMode('planned')
        setTime(chosen)
    }

    // A linked time may be one this date has no stamp for: stamps are twenty
    // minutes apart at dawn and an hour apart at noon, and the link may be from
    // another season. Read it as the nearest stop the slider has. Derived, not
    // stored, so it needs no effect; a stamp the slider has maps to itself.
    const shown = manifest ? nearestStamp(toMinutes(time), sliderTimes(manifest)) : time

    return { time: shown, mode, pick, followNow: () => setMode('now') }
}

/** The routing preference for this date and time, before any points are picked. */
export function useConditions(manifest: ShadowManifest | null, time: string) {
    const [conditions, setConditions] = useState<{ key: string, preference?: Preference, error?: boolean } | null>(null)
    const key = manifest ? JSON.stringify([manifest.date, time]) : null

    useEffect(() => {
        if (!manifest || !key) return
        const controller = new AbortController()
        const timer = setTimeout(() => {
            fetchPreference(manifest.date, time, controller.signal)
                .then(result => setConditions({ key, preference: result }))
                .catch((err: Error) => {
                    if (err.name !== 'AbortError') setConditions({ key, error: true })
                })
        }, DEBOUNCE_MS)
        return () => { clearTimeout(timer); controller.abort() }
    }, [manifest, key, time])

    const current = conditions?.key === key ? conditions : null
    return { preference: current?.preference ?? null, unavailable: current?.error ?? false }
}

/**
 * The route for the two points at this departure time.
 *
 * One slot for whatever the backend last said, tagged with the request it was
 * an answer to. Tagging is the whole mechanism: it lets the plan, the error and
 * the spinner all be worked out during render, instead of being three states
 * that an effect has to remember to null out every time the clicks or the
 * clock move underneath them.
 */
export function useRoute(points: LatLon[], manifest: ShadowManifest | null, time: string) {
    const [answer, setAnswer] = useState<Answer<RoutePlan> | null>(null)

    // What the controls currently describe. Two points and a clock make a
    // request; anything less makes none.
    const key = manifest && points.length >= 2
        ? JSON.stringify([points[0], points[1], manifest.date, time])
        : null

    useEffect(() => {
        // key is null in exactly the cases these guards cover; they are spelled
        // out again so TypeScript can narrow manifest and the points.
        if (!key || !manifest || points.length < 2) return

        const controller = new AbortController()
        const timer = setTimeout(() => {
            fetchRoute(
                {
                    origin: points[0], destination: points[1], date: manifest.date,
                    // Split here rather than sent as a string: the backend keys
                    // its scored graph on the pair, and this is the one place
                    // that knows the stamp the map is actually showing.
                    hour: Number(time.slice(0, 2)), minute: Number(time.slice(3)),
                },
                controller.signal)
                // Tagged with the question it answers. A slow answer for an
                // old stamp can still land here, and is then simply not the
                // answer to what is on screen -- the render below drops it.
                .then(result => setAnswer({ key, plan: result }))
                .catch((err: Error) => {
                    if (err.name !== 'AbortError') setAnswer({ key, error: err.message })
                })
        }, DEBOUNCE_MS)

        // abort() cancels a request already in flight, so a slow answer for an
        // old stamp can never arrive after a fast answer for the current one.
        return () => {
            clearTimeout(timer)
            controller.abort()
        }
    }, [key, points, time, manifest])

    // An answer to some earlier question is not an answer to this one.
    const answered = answer?.key === key ? answer : null

    return {
        plan: answered?.plan ?? null,
        error: answered?.error ?? null,
        // A question with nothing answering it yet. True from the moment the
        // second point lands rather than from the moment the fetch starts, so
        // the debounce is part of the wait the panel admits to.
        loading: key !== null && answered === null,
        // The map is the exception: it keeps the line it last drew while the
        // next one is computed, because blanking it on every step of the time
        // slider would flicker. It clears only when no walk is being asked about.
        drawn: key ? answer?.plan ?? null : null,
    }
}

/**
 * The same walk at every departure of the day, when asked for.
 *
 * Two slots rather than one: a scan is two dozen searches, so it runs when it
 * is asked for and not when the inputs happen to change. The key leaves out
 * the clock -- moving the time slider does not invalidate a scan, which is the
 * point: the chart is what the reader moves the slider *by*.
 */
export function useDayScan(points: LatLon[], manifest: ShadowManifest | null) {
    const [answer, setAnswer] = useState<Answer<DayPlan> | null>(null)
    const [asked, setAsked] = useState<string | null>(null)

    const key = manifest && points.length >= 2
        ? JSON.stringify([points[0], points[1], manifest.date])
        : null

    useEffect(() => {
        // Only for the walk currently on screen. A scan started before the pins
        // moved is an answer to a question nobody is asking any more.
        if (!asked || asked !== key || !manifest || points.length < 2) return

        const controller = new AbortController()

        // No debounce: this runs because a button was pressed, not because a
        // slider passed through a value on its way somewhere.
        fetchDayScan({ origin: points[0], destination: points[1], date: manifest.date }, controller.signal)
            .then(result => setAnswer({ key: asked, plan: result }))
            .catch((err: Error) => {
                if (err.name !== 'AbortError') setAnswer({ key: asked, error: err.message })
            })

        return () => controller.abort()
    }, [asked, key, points, manifest])

    const answered = answer?.key === key ? answer : null
    return {
        day: answered?.plan ?? null,
        error: answered?.error ?? null,
        scanning: asked !== null && asked === key && answered === null,
        scan: () => setAsked(key),
    }
}

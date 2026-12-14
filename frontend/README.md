# Shadow Path frontend

The map and route planner, built with React, TypeScript, Vite and MapLibre GL JS. For what the project does, how to get the data and how to run the backend, see the [main README](../README.md).

## Commands

Run these from this folder:

| Command | What it does |
| --- | --- |
| `npm ci` | Install exactly the versions in `package-lock.json` |
| `npm run dev` | Dev server on [localhost:5173](http://localhost:5173); `/api` is proxied to the backend on port 8000 |
| `npm test` | Unit tests with Vitest |
| `npm run lint` | ESLint |
| `npm run build` | Typecheck, then a production bundle in `dist/` |
| `npm run preview` | Serve `dist/` the way production does. Check map changes here too: MapLibre's worker is bundled separately and can break only in a production build |

Without the nightly shadow bundle in `public/shadows/`, the map still draws but shows no shadows, and routes are unavailable. Without the backend running, the panel says the routing service is offline.

## Where things are

```text
src/
  App.tsx                 Checks the backend is up, then shows the map
  components/
    MapView.tsx           Owns the MapLibre map: points, markers, highlights, layout
    RoutePoints.tsx       The From / To rows
    DepartureControls.tsx "Leaving now" and the time slider
    RouteSummary.tsx      The suggested route against the shortest one
    DeparturePlanner.tsx  Chart comparing departures across the day
    PreferenceCard.tsx    Why the walk favours sun, shade or neither
    controls/             Search box, locate button, time slider
  hooks/
    useBackend.ts         One hook per backend question: manifest, clock, preference, route, day scan
  api/
    client.ts             Typed requests to the API and the shadow manifest
    geocode.ts            Place search over public/search-index.json
  lib/
    mapStyle.ts           Every map source and layer, and their drawing order
    shareLink.ts          A walk written into the page address and read back
    sun.ts                The sun's position, for lighting the 3D view
    viewControl.ts        The 2D / 3D button
    stamps.ts             Shadow times and Astana's clock
    treeLayers.ts         Permanent tree crowns
    placeLayers.ts, placeIcons.ts, mapPlaces.ts   Place icons and labels
    footprint.ts          Picks one building out of a vector tile
    locate.ts             Device location and how far it can be trusted
    departures.ts, format.ts   Numbers and chart arithmetic for the panel
public/
  my_area.pmtiles         Basemap
  tree-canopy.pmtiles     Tree crowns, rebuilt by backend/scripts/export_tree_tiles.py
  buildings-3d.pmtiles    Buildings and modelled heights for 3D, rebuilt by backend/scripts/export_building_tiles.py
  search-index.json       Place names for search
  shadows/                Nightly shadow tiles and index.json (not committed)
```

## Things to know before changing code

- **Answers are tagged with their question.** Every backend answer is stored with a key built from the points, date and time it was asked about, and is shown only while that key still matches. A slow answer for an old question then can't replace a newer one. See `useRoute` in `hooks/useBackend.ts`.
- **Shadows are drawn under buildings.** A shadow polygon contains the building that cast it, so the order in `lib/mapStyle.ts` matters. `mapStyle.test.ts` checks it.
- **Canopy opacity must match the backend.** `CANOPY_OPACITY` in `lib/mapStyle.ts` is the same factor as in `backend/src/backend/core/trees.py`. Change both or neither.
- **The canopy credit is a licence requirement.** The Meta/WRI data is CC BY 4.0, so every source built from it carries `CANOPY_CREDIT`.
- **The address is the walk.** `MapView` writes the walk into the URL hash with `history.replaceState`, so the Back button does not step through every click. Effects that draw on the map wait for `mapReady`, because a walk from a link is in state before the map exists.
- **On phones the planner is a bottom sheet.** Below 720 px wide it sits at the bottom, and its handle folds it to one line (`sheetLine` in `lib/format.ts`) so the map gets the screen back. The sheet's body scrolls; the sheet itself does not.
- **3D costs nothing until it is switched on.** The 3D layers start hidden, and MapLibre never fetches tiles for a source whose layers are all hidden. Keep new 3D-only layers in `THREE_D_LAYERS` so they follow the same rule.
- **Bundling:** `vite.config.ts` puts MapLibre, React and other libraries in their own files, so a deploy that changes only app code doesn't make returning visitors download the map library again.

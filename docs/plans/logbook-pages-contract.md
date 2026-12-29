# Logbook tracks and cars pages: contract

Shared by the [UI plan](logbook-pages-ui-plan.md) and the [backend plan](logbook-pages-backend-plan.md).

ADR: [Decision record](../adr/0026-driving-history-first-track-and-car-pages.md)

Status: approved.

## Visual source of truth

Tab **4a. Filmstrip** in the approved mockup `tracks-cars-logbook-variants.html` (6 MB, not committed), Tracks and Cars. The app must match it 1:1: layout, sizes, spacing, type, colors, copy and order. Excluded: the mockup tab bar, its simplified sidebar and the "sample data" note.

## API

### `GET /api/logbook`

Header `X-Game-Id` is required. A missing or invalid value returns 400 with `{ "error": string }`. No game fallback.

Types: `packages/shared/racing/laps/logbook.ts`.

```ts
interface LogbookResponse { visits: LogbookVisit[] } // newest first: createdAt desc, then sessionId desc
interface LogbookVisit {
  sessionId: number;
  trackId: string;
  carId: string;
  createdAt: string;                                  // ISO 8601, UTC
  laps: { id: number; time: number; valid: boolean }[]; // seconds, in lapNumber order
}
```

Rules:

- Only sessions with `ownership = "mine"`, a track and a car.
- Only laps with `time > 0`. A visit with none is omitted.
- Laps linked to a time attack or sprint run are omitted: they are not circuit laps.
- No history returns `200` with `{ "visits": [] }`.

### `GET /api/tracks`, added field

`cornerCount: number | null` on every track. `null` means corners are not mapped; never `0` for unknown. A combined corner such as `10-11` counts as two.

Corner positions and directions for the large map come from the existing `/api/track-outline/:trackId` and `/api/track-sectors/:trackId`.

### `GET /api/cars`, added fields for Forza

`year: number`, `make: string` and `model: string` on every `fm-2023` row, so cars group by maker without splitting `name`. `name` is unchanged.

## Derived values (client, one pure module)

| Value | Definition |
|---|---|
| Best lap | Lowest `time` with `valid: true` |
| Lap count | All returned laps, valid or not |
| Distance | Lap count x track length |
| Featured car on Tracks | Car of the newest visit to that track |
| "Faster than before" | Best visit's best lap against the best of earlier visits, same track and car |
| "First visit in this car" | No earlier visit with a valid lap, same track and car |
| "If you like" | Three undriven venues nearest in log length plus 0.35 x corners per km, as in the mockup |

## Integration acceptance

- C1: Seeded sessions appear in the page with the same counts and times the API returns.
- C2: Changing game never shows another game's visits.

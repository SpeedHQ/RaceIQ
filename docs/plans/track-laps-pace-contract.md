# Track laps pace and tyre filter contract

Status: agreed; implementation in progress.

Plans: [Backend](track-laps-pace-backend-plan.md), [UI](track-laps-pace-ui-plan.md).

## Outcome

The track **Laps** tab shows pace over time per session, and every stat, chart and table row follows the car, division, race/qualifying and tyre filters. The tyre filter needs one new field on the existing track laps response; everything else is derived in the client from fields that response already carries.

## Boundary

One operation changes: `GET /api/tracks/:trackId/all-laps` (game context unchanged). Each lap object gains one field.

| Field | Type | Meaning |
| --- | --- | --- |
| `tyreCompound` | `string \| null` | Compound the game reported on the first frame of the lap that carries one, verbatim. `null` when the game reports no compound, or the lap has not been derived yet. |

Rules:

- The value is the source's own string (F1 25 `soft`, `medium`, `hard`, `inter`, `wet`; ACC and AC Evo e.g. `dry_compound`, `wet_compound`; LMU the compound name, or `front / rear` when the axles differ). The server never maps one game's value onto another's. The client may only change presentation (underscores to spaces, leading capital).
- F1 25 `unknown` and empty strings are treated as not reported.
- Games without a compound channel (FM 2023, iRacing) always return `null`.
- No other field, status code, ordering or error shape of the response changes. No request parameter is added; filtering is client-side.

Example:

```json
{ "lapId": 412, "lapNumber": 5, "lapTime": 137.384, "sessionId": 31, "sectorTimes": [42.046, 58.908, 36.43], "tyreCompound": "soft" }
```

### Laps recorded before this change

`tyreCompound` is filled by a background job at server start, for every stored lap, so it reaches both the track `all-laps` response and the session lap lists (`LapMeta.tyreCompound`). Laps not yet derived return `null`. A lap is derived once; laps from games with no compound channel are marked without decoding telemetry. Laps whose telemetry is unavailable stay `null` and are retried at the next start.

## Client behaviour that depends on the field

- The **Tyres** filter is offered when the loaded laps contain at least two distinct options, where laps with `null` count as one option, **Unknown**, only when at least one lap has a compound.
- A response without the field (older server) behaves as all `null`: no filter is offered.

## Integration acceptance criteria

- IC1: a lap recorded from a source that reports a compound returns that compound from `all-laps` without any later derivation.
- IC2: a lap stored before this change with compound-bearing telemetry returns `null` until the startup derivation reaches it, then its compound, from `all-laps` and from session lap lists.
- IC3: a lap from a game with no compound channel returns `null` and is not derived again.
- IC4: with two or more tyre options loaded, choosing one in the UI narrows the lap table and every stat to laps on that compound.

# 100-lap replay: contract

Shared by the [backend plan](sliced-replay-backend-plan.md) and the [UI plan](sliced-replay-ui-plan.md). Built on [track-sliced recordings](track-sliced-recordings-plan.md). ADR: [0028](../adr/0028-track-sliced-recordings.md).

Status: approved, in progress.

## Behaviour

The replay shows up to 100 laps at the cursor. Laps A and B keep their full replay. The other laps, called the field, are loaded one window at a time around the cursor.

The existing position lock sets where the field appears:

- **Off:** every car is where it was at the same time into its lap.
- **On:** every car is at the same track position as lap A.

## Endpoint

`POST /api/laps/replay-window`

```ts
interface ReplayWindowRequest {
  ids: number[];              // 1 to 100, unique, same game and track
  axis: "time" | "position";
  start: number;              // time: seconds from lap start; position: fraction of the lap's driven distance, 0 to 1
  end: number;                // greater than start; time: at most 30 s after start; position: at most 0.25 after start
}

interface ReplayWindowResponse {
  axis: "time" | "position";
  start: number;
  end: number;
  laps: ReplayWindowLap[];    // same order as ids
}

type ReplayWindowLap =
  | { lapId: number; status: "unavailable"; reason: "not-found" | "no-telemetry" | "no-position" | "unreadable" }
  | {
      lapId: number;
      status: "ready";
      lapTime: number;        // seconds
      count: number;          // samples; 0 when the lap has nothing in this window
      channels: ReplayWindowChannels;
    };

interface ReplayWindowChannels {  // base64 of little-endian typed arrays, `count` values each
  timeS: string;              // Float32, seconds from lap start, never decreasing
  fraction: string;           // Float32, fraction of the lap's driven distance
  x: string;                  // Float32, canonical world position
  y: string;                  // Float32
  z: string;                  // Float32
  yaw: string;                // Float32, radians, canonical
  speed: string;              // Float32, m/s
  throttle: string;           // Uint8, 0 to 255
  brake: string;              // Uint8, 0 to 255
}
```

## Rules

- Samples are recorded packets, thinned to at most 20 per second. They are never averaged or invented. The client interpolates between them.
- Each lap includes one sample on each side of the window when the lap has one, so the client can interpolate at both ends.
- An unavailable value is `NaN` in Float32 channels. A lap without any world position is `unavailable` with `no-position`.
- A lap that ended before the window returns `ready` with `count: 0`.
- A stretch driven twice in position mode returns every pass in time order. The client uses the first pass, matching how position lock reads lap B.
- One unavailable lap never fails the request.
- Errors: 400 for invalid input or laps from different games or tracks. The error body is `{ error: string }`. Access rules match `POST /api/laps/aligned-telemetry`.
- Aborting the request stops queued work on the server.

Example for two laps, the second deleted:

```json
{
  "axis": "time", "start": 40, "end": 45,
  "laps": [
    { "lapId": 12, "status": "ready", "lapTime": 91.204, "count": 102, "channels": { "timeS": "…", "fraction": "…", "x": "…", "y": "…", "z": "…", "yaw": "…", "speed": "…", "throttle": "…", "brake": "…" } },
    { "lapId": 13, "status": "unavailable", "reason": "not-found" }
  ]
}
```

## Integration acceptance

- **RI1:** with 100 laps selected, the real page requests windows from the real server, and every available lap is drawn at the position its recording gives for the cursor, in both modes.
- **RI2:** opening the replay never loads a whole field lap, in the browser or, for sliced laps, on the server.
- **RI3:** playing across window edges shows no gap, jump or blank frame.
- **RI4:** jumping keeps the last drawn frame until the new window arrives.
- **RI5:** a deleted or unreadable lap is left out and counted; the others keep playing.

### Shared E2E scenarios

| ID | Setup | Action | Expected | Covers |
|---|---|---|---|---|
| X1 | 100 laps on one track and car, sliced by the real compressor | Open the replay with the field on | 100 laps shown; only window requests for the field | RI1, RI2 |
| X2 | X1 | Play across two window edges | Car count stays the same and positions keep moving | RI3 |
| X3 | X1, window response delayed | Jump to another part of the lap | The last frame stays, then the new positions appear | RI4 |
| X4 | X1 | Switch position lock | Every car moves to lap A's track position, and back | RI1 |
| X5 | One lap deleted and one damaged | Open and play | 98 laps play; 2 reported as unavailable | RI5 |

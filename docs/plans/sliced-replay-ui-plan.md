# 100-lap replay: UI plan

[Contract](sliced-replay-contract.md) · [Backend plan](sliced-replay-backend-plan.md) · ADR: [0028](../adr/0028-track-sliced-recordings.md)

Status: approved, in progress. Same PR as [track-sliced recordings](track-sliced-recordings-plan.md).

## Scope

In: showing up to 100 laps in the existing Compare replay. Out: a new page, detailed car models for the field, telemetry panels for field laps, charts, and Session Analyse's 10-lap limit.

Owned files: `packages/lap-replay/ui/`, the lap comparison screen where laps are chosen, client messages, and their tests.

## Behaviour

- The replay toolbar gets a **More laps** control: off, 10, 25, 50 or 98. It adds your fastest valid laps with the same game, track and car as lap A. Laps A and B are never repeated. The choice is remembered like other replay preferences and starts off.
- Field cars are simple shapes in one neutral colour in the 3D scene and small dots on the track map. A and B stay as they are and are drawn on top.
- The existing position lock also controls the field.
- The control shows how many laps are drawn and how many could not be loaded.

## Approach

1. A field store, separate from the playback controller, holds the window around the cursor and the next one. It drops older windows.
2. Windows have fixed edges, so the same request is reused. The next window is requested when half of the current one is left, or earlier at higher playback speeds.
3. The scene reads positions from typed arrays every frame, without React renders and without allocating. One instanced mesh draws the whole 3D field; one layer draws the map dots.
4. After a jump, the last positions stay until the new window arrives. Out-of-date requests are aborted.

## Acceptance criteria

- **RU1:** any choice up to 98 adds the right laps and draws each at its recorded position in both modes.
- **RU2:** no gap or blank frame at window edges; a jump keeps the last frame.
- **RU3:** at most two windows are kept, and nothing else of a field lap.
- **RU4:** 98 field cars keep the replay within 2 ms per frame of the same replay without a field, on the CPU side, measured on a desktop; slower CI runners get 8 ms.
- **RU5:** with the field off, the replay behaves and requests exactly as before.
- **RU6:** the control works by keyboard, has a label, and is translated in every locale.

## Edge cases

| ID | Case | Handling | Criteria |
|---|---|---|---|
| U1 | Fewer laps than chosen | Add all there are and show that number | RU1 |
| U2 | Lap already finished at the cursor | Car disappears at its finish; it returns when scrubbing back | RU1 |
| U3 | Playback faster than loading | Cars hold their last position, A and B keep playing, and the field catches up | RU2 |
| U4 | Quick scrubbing | Only the newest position is requested | RU2, RU3 |
| U5 | Request fails | The field keeps its last frame, says it could not load, and retries on the next window or by button | RU2 |
| U6 | Some laps unavailable | Counted in the control | RU1 |
| U7 | Game without world positions | Control is disabled with the reason | RU1 |
| U8 | Lap A changes to another track or car | The field is rebuilt | RU1 |
| U9 | Lap B is an opponent lap, or missing | The field still works from lap A | RU1 |
| U10 | Position lock not available for A | The field uses time | RU1 |

## Validation

Playwright specs in `packages/lap-replay/test/e2e/compare/` run shared scenarios X1 to X5 against the real server, plus U1 to U10 where the server state can be seeded. Delayed and failed responses (X3, U3 to U5) are created by intercepting the network around the real server. A frame-time measurement covers RU4. The responsive screenshot list gets one case with the field on. Contract-shaped fixtures may be used during development, but not as final proof.

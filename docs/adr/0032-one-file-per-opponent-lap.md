---
status: accepted
---
# Give every retained opponent lap its own file

## Context

A Le Mans Ultimate recording keeps the other cars in one companion file for the whole session. The opponent index split them into blocks that mixed many cars and laps, so reading one opponent lap meant reading blocks full of other cars. Opening an ordinary player lap could also join the whole companion, although no saved-lap view uses other cars. The recording itself must stay readable by the current format and must not lose or change a sample.

## Decision

1. The companion stays the only authority. It is still written, and nothing rewrites it.
2. The background index build writes one immutable `.bin` file per opponent lap, and one file with the player's scoring rows per player lap. Both kinds are derived and can be rebuilt at any time.
3. An opponent lap file decodes alone. It names its source revision, car and range, and it holds every recorded sample of the lap and no other car's readings.
4. The set of files is published as a whole, in one directory rename. Each file is listed in the manifest with its length and SHA-256. A mismatch is reported as unavailable and queues a rebuild; no other source stands in for it.
5. A saved player lap is loaded from the player recording alone. Its context has no other cars.

## Consequences

- One opponent lap costs one file read, however long the session or large the grid.
- Session-wide readings and boundary frames are repeated in every lap file that needs them, so the index is somewhat larger than the shared blocks were.
- Indexes in the earlier format are rebuilt once in the background. Recordings and database rows do not change.
- A saved-lap feature that needs other cars must use the opponent routes, not the player lap.

## Alternatives

- Keep shared blocks and add finer locators: smaller on disk, but a lap still depends on data it shares with other cars.
- Replace the companion with lap files: saves disk, but makes a derived format the authority and risks existing recordings.
- Write lap files while recording: adds work to the live path, where delivery of frames comes first.

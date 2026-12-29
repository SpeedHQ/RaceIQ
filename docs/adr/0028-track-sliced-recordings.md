---
status: accepted
---
# Slice compressed recordings by track position

The encoding and the number of cuts changed in [ADR 0036](0036-zstd-recordings-in-pieces.md): slices are now zstd frames instead of gzip members, cut about every 250 metres instead of every 5% of the track. The slice index and its checks still apply.

Reading one corner of a lap currently unpacks and decodes the whole lap, so questions about one corner over many laps are slow.

Decision: compress each live-recorded lap as several gzip members in one file, cut at full frames the recorder already writes, about every 5% of the track. A disposable SQLite index stores where each slice starts, the positions it covers and the parser state it needs. A lap is indexed only after every slice decodes to the same values as the whole lap. Everything else falls back to a whole-lap load.

Rationale: every recorded value becomes quick to reach, with one copy of the data and no second database. Existing readers still see one ordinary gzip stream.

Alternatives:

- DuckDB copy of decoded telemetry: fastest across many laps, but roughly doubles storage and adds a second database to keep in step.
- Corner table or compact laps in SQLite: faster for the values chosen in advance, but unable to answer questions about other values. Either can be added later.
- Slices at corner boundaries: corner data gets corrected, which would mean rewriting recordings.

Consequences: requests over many laps can run in parallel, but workers must return selected values, because copying decoded packets between threads can cost more than decoding them. Most features that read whole laps do not get faster. RaceIQ versions that take a file's length from its gzip trailer cannot open sliced files.

Plan: [track-sliced recordings](../plans/track-sliced-recordings-plan.md)

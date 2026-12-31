---
status: accepted
---
# Store recordings as zstd in pieces

## Context

RaceIQ compressed finished recordings with gzip. Gzip looks back only 32 KB for repeated bytes. One LMU frame with opponents averages about 143 KB in a sample, so gzip never sees the frame before it, which is nearly the same.

[ADR 0028](0028-track-sliced-recordings.md) also cut each lap into twentieths, whatever the length of the track. On a 20.8 km lap one slice covered more than 1 km.

## Decision

Files of a live recording bundle are stored as standard zstd, level 3, under the same `.bin` name:

|Part|Content|
|---|---|
|Leading skippable frame|Tag, format version, decoded length as 64 bits|
|One zstd frame per piece|Decodes on its own and has a content checksum|
|Trailing skippable frame|Stored and decoded length of every piece, guarded by `checksum` ([ADR 0035](0035-xxh3-for-checksums.md))|

- Any zstd reader decodes the whole file. Without the piece table, a file cut off exactly between two frames would look complete.
- A lap is cut about every 250 metres, into 20 to 120 slices. A lap of unknown length gets 20. Other files are cut every 4 MiB.
- The file is written next to the original, read back and compared, and only then takes its place. A file that zstd does not shrink stays as it is.
- Bundle files that older versions stored as gzip are converted in the background, under the same rules as new recordings. A damaged one is left alone.
- Single-file recordings outside bundles keep their `.bin.gz` step, and exports stay gzip. The exception is the single file that downsampling makes from a bundle: it is zstd under a `.bin` name and stays that way.

Sizes, estimated from samples of one user's recordings:

|Recordings|Raw|Gzip|Zstd|
|---|---|---|---|
|LMU|49.5 GB|4.1 GB|1.9 GB|
|AC Evo||6.2 GB|5.8 GB|

## Alternatives

- **The compact format that F1 uses:** no smaller than gzip for the LMU opponents of one session, and 11 times slower.
- **Zstd level 9:** 3 to 11 percent smaller, but 3 to 4 times slower.

## Consequences

- LMU recordings take about half the space. Other games gain less.
- Older versions of RaceIQ cannot open converted files. Laps exported from them can still be imported there.
- Readers must detect the encoding from the leading bytes through `@raceiq/capture-formats/session/stored-file`. Plain, gzip, zstd and compact files can sit in one bundle.
- A lap that is waiting for a worker stays as it is until it can be sliced, so that it is only written once.
- A lap whose slicing job breaks is stored in 4 MiB pieces and loads whole. After a restart RaceIQ tries once more, and cuts the file again where its frames start. The new file may be slightly larger. Laps that already have slices are never cut again.

---
status: accepted
---
# Use XXH3 for checksums

## Context

RaceIQ hashes whole recordings to find damaged or changed bytes. LMU companions already used XXH3 for this, but the F1 storage pass used SHA-256 and hashed every packet four times. Each place picked its own algorithm.

## Decision

`packages/shared/platform/runtime/checksum.ts` is the one place for checksums. It uses XXH3 with 64 bits.

|Need|Use|
|---|---|
|Find damaged or changed bytes|`checksum(bytes)`|
|The same for a list of records|`RunningChecksum`|
|Downloads, files from others, or anything a person could forge|SHA-256|
|An identity that is stored or shared, such as a content hash or a source revision|SHA-256|
|A file format that defines its own checksum, such as CRC-32 in gzip and compact recordings|The one of the format|

Never change the algorithm of a stored value without a new format version, because older files would look damaged. LMU recordings store the result of `checksum`, so its output must stay the same.

Bun uses only 32 bits of an XXH3 seed. Do not chain checksums through the seed; `RunningChecksum` keeps all 64 bits.

## Alternatives

- **SHA-256 everywhere:** about six times slower on packets of F1 size (13.5 ms against 2.2 ms for one 30 MB lap), and forgery does not matter for a file that RaceIQ has just written itself.
- **CRC-32:** as fast, but with 32 bits a damaged file is missed about once in 4 billion times, against once in 18 quintillion.

## Consequences

- Converting a 5-lap F1 race took 6 to 13 percent less time in our tests. Decoding and compressing take most of the rest.
- The function needs Bun, so browser code cannot use it.

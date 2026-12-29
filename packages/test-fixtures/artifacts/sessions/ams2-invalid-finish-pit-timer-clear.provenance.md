# AMS2 invalid finish and pit timer clear

Captured by the user on 2026-11-28 using the PR #510 isolated dump launcher.
HEAD 7fffc58eb42102e307c43ec5b976a8f9320e52c0, staged tree 16359e3f94f6757221866c5c240131355c233f58.
Original ams2-2026-11-28T17-58-34-887Z-c55a646e.bin is preserved.
Original SHA-256 bc1e799e123aa15e9afa9b765c0cb5e96b6db610719e183f30ddfada974c1d35.
Stored as a sparse split fixture in `ams2-invalid-finish-pit-timer-clear/`
(`fixture.json`, prepared by `apps/backend/scripts/data/prepare-recording-fixture.ts`).
`materializeRawFixture` restores the sanitized raw dump; its SHA-256 is the
fixture's `rawSha256`.
29,428 source frames, finalized framing verified by the strict native dump reader.

Practice: two valid finishes at 53.88128662109375 and 53.681549072265625 seconds,
then a native-invalid completed lap at 54.957366943359375 seconds.
The next inlap timer clears from 52.9088134765625 to -1 on frame 27422.
Pit mode turns on at frame 27424. The corrected detector retains 52.9088134765625.
Regression: apps/backend/test/recording/lap-analysis/lap-export-import-roundtrip.test.ts,
AMS2 native invalid finish and pit timer clear preserve saved timing and replay.

Candidate only. Native evidence and production persistence/replay/ZIP regression passed.
Video F:/Documents/OBS Videos/2026-11-28 10-00-59.mkv located but not decoded yet.
Independent HUD timing, game build and privacy review remain pending.
Raw snapshots can contain participant names and padding. Review before publishing.

Privacy preparation: the proposed fixture zeros all 64 participant name fields
and all mapped bytes beyond the supported 7,388-byte prefix. Original captures
remain local. Timing, positions, frame lengths, order and acquisition timestamps
are preserved. The sanitized fixture passes the same persistence/replay/ZIP test.
HUD stills confirm Audi V8 quattro DTM at Brands Hatch Indy, best 53.682,
last result 54.957, and pit-lane HUD freeze at 52.919. HUD and native timer
samples have different update times. Native inlap elapsed remains 52.9088134765625.
The stills reviewed do not independently confirm every clean split or the exact
invalidation message. Raw native validity is asserted by the regression.

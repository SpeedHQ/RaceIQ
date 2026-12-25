# F1 practice reference laps

The backend and F1 dashboard share the typed `PracticeReferenceCatalog` from `@raceiq/shared/racing/practice/reference`. The local catalog endpoint `GET /api/practice/references` requires `X-Game-Id` and exact car and track IDs.

- A candidate needs valid pace classification, a ready recording, retained telemetry, and a positive finite lap time.
- Personal best includes driver-owned laps only. The next-step target is 0.4% faster than that time; the selector shows a real, faster candidate near the target, or no candidate. Fastest means fastest eligible **local** lap.
- The dashboard stores selection mode or a lap ID per car and track. Missing or ineligible selection is not presented as a usable lap. It shows source, time and date, and leaves conditions/inputs unverified.
- The existing lap archive transfer path handles shared data. Imports are marked as others' laps and do not replace the driver's personal best. Reference selection does not modify recordings.

This feature adds no online sources, audio, schema migration, or inferred control recommendations. The selected lap may be passed to a later coaching consumer, which must verify data and timing before any live cue.

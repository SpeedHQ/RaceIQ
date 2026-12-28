# GT7 support contract

## Experimental rollout

GT7 is off by default in development and release builds. Set
`RACEIQ_ENABLE_GT7=1` in the backend process environment and restart to opt in.
This enables the dashboard catalog, server capture adapter, and UDP transport.
With the flag off, GT7 does not open its UDP port or send heartbeats, and
interrupted GT7 recordings are left untouched until the next opt-in startup.

## Scope

Initial GT7 support means live packet capture, normalized live telemetry, and lap/session recording through the existing RaceIQ pipeline. Shared lap analysis remains the consumer of recorded samples.

## Input and transport

- Listen on UDP 33740 by default. With GT7 enabled, Settings → Games → Gran Turismo 7 persists the receive port for the next server start. `GT7_UDP_PORT` remains a higher-priority development/relay override and disables editing in the UI. It does not change the general UDP port.
- In direct mode, send one-byte heartbeats to the console on UDP 33739 every 1.6 seconds.
- In relay mode, do not send heartbeats; an upstream relay owns the PS5 heartbeat.
- Default mode is relay, matching the SimHub Windows relay setup.
- Start with heartbeat format `C`; accept and parse all known packet lengths: 296, 316, 344, and 368 bytes.
- Decrypt Salsa20 with the documented GT7 key and packet-size IV mask, then require decrypted `G7S0` magic before parsing.
- Preserve raw source datagrams in recordings; normalize decoded values into the existing `TelemetryPacket` contract.

## Normalized semantics

- Map directly available speed, inputs, RPM, fuel, position, orientation, temperatures, suspension travel, wheel speed, lap times, lap count, car ID, race state, and car category when packet format `C` is present.
- Resolve car IDs to bundled GT7 display names and identify circuits from completed lap signatures. The seven circuit layouts in the supplied weekly-events image have signatures.
- Map GT7 gear nibbles to RaceIQ gear values; retain unavailable fields as unavailable in the adapter capability model.
- Derive unsigned wheel surface-speed / car-speed slip ratio only above 1 m/s. It is a proxy, not signed SAE slip ratio.
- GT7's packet reports total laps as zero in time trials. Use this for the coarse session type (`time-trial` or `race`); do not infer Race A/B/C, Daily Race, or World Series identity from telemetry.
- Race Engineer receives the native scheduled lap count, field size and coarse session type, and derives remaining laps including the current lap. An estimated time to finish is available only after at least two clean laps and is distinct from a simulator countdown. It does not assume a race countdown, pit status, flags, or competitor gaps from GT7 packets.
- Event name, event class restriction, and weekly schedule are not in telemetry. Packet format `C` includes the car's category, which does not identify the event's restrictions. Keep event labels unset until an explicit event catalog or user annotation exists.

## Shared consumption

- Store GT7's coarse `race` / `time-trial` session type through the common session API. The adapter uses the existing server game registry, lap detector, live pipeline, recording codec, WebSocket broadcast, and common session/lap APIs.
- Format C can hold the lap number constant during the untimed outlap. An observed native lap-clock start opens the timed lap window in live capture and reprocessing; earlier datagrams remain available as auxiliary capture data.
- GT7 does not provide a native session UID. Session continuity derives from car, track, lap progression, and timing through the common detector.
- No GT7-specific analysis or live UI is required in this first slice; common components render channels declared by its capability model.

## Acceptance

- Valid supported GT7 packets decode to `gameId: "gt7"` and invalid, malformed, or unsupported datagrams are ignored.
- Decoded GT7 frames enter existing live broadcast and lap/session recording paths.
- The first slice preserves source semantics and labels sessions only with evidence present in the packet.

## Verification limits

The committed format-C fixture is a single datagram. It exercises decoding and
field mapping, with synthetic mutations for category and checkpoint tests.
It cannot establish real-lap behavior by itself. An archived PS5 recording
was replayed locally to confirm the timed start and track identity for one
completed lap. That recording is not distributed as a fixture. Reverse-layout
discrimination, live network behavior, and orientation against a known driving
line still require console validation.

Track matching uses bundled signatures and leaves ambiguous or unsupported
layouts unknown. A completed lap is needed before attribution can be resolved.
The weekly-event layouts are only part of the catalog. No event identity or
class restriction is inferred from the car category.

## Track geometry and estimated zones

GT7 track IDs are inferred from completed laps. Each known layout maps to its
own catalog slug; curated game-specific fractions, if later added, take priority.
The server geometry provider reuses the pinned public signature paths, retaining
their lap origin and reversing traversal for reverse layouts. This is a
reference driving path, not a surveyed centreline or track edge. Missing,
incomplete or non-closing paths are not substituted with a similar layout.

The shared detector generates estimated corner complexes (no official turn
number) and uses the same fractions for catalogue routes, static lap metrics
and live segment timing. The real-time detector and lap metrics use distance
progress, so segment times remain estimates; do not infer track limits,
official sectors, braking markers, or an optimal racing line from these paths.
Autumn Ring West has 18 estimated zones, distinct from the published 32 turns.
Future curated per-layout geometry should be checked against the published map
and recorded world coordinates before replacing any estimated zones.

# Tracks

## Purpose

Resolve a game and track ordinal into shared track metadata and expose track information to server callers.

## Structure

- `info.ts` is the track-resolution entry point. `resolveTrack` returns names, facts, game geometry, labelled segments, sectors, and lazy outline/length accessors.
- `packages/game-sdk/src/tracks/calibration.ts` contains stateless lap-fit math used by MoTeC import. No game fits live telemetry to bundled geometry at runtime.

## Boundaries and invariants

- Track slugs come from server game adapters; facts, geometry, sectors, outlines, and names remain owned by shared track-data and car-data modules.
- Resolution preserves the fallback chain: game-specific geometry, ordinal sectors, then thirds; display names fall back to the game roster name.
- Track limits come from game-native `<slug>.track.svg` assets (`packages/game-*/assets/tracks/`) in game world coordinates and are never transformed to fit recorded laps. The generated minimum-curvature line is stored in the same SVG as a `raceiq-racing-line` path (AC Evo free-roam: one per route in the map SVG, selected by `data-route`).

## Testing

Cover track resolution with known and unknown game/ordinal combinations, including lazy outline access. Use fixed position, outline, and boundary fixtures so regressions fail deterministically.

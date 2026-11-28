### Features

### Fixes
- Start a new ACC recording and show the correct live track when switching circuits without closing the game.
- In Lap Replay, align ACC and AC Evo lap paths with track outlines and boundaries, including partial ACC laps.
- In ACC Lap Replay, show steering inputs in the same direction as the driver's wheel.
- In ACC Lap Replay, place 3D traction history on the correct side of both axles.
- In F1 Lap Replay, show wheel telemetry, suspension movement, and traction history on the correct side of the car.

### Internal
- Reduce rendering work during Lap Replay playback by updating overview car markers independently and skipping offscreen 3D line segments.
- Serialize Paraglide generation and update generated files in place to avoid Windows directory replacement failures. Use relative archive paths for affected CI verification.

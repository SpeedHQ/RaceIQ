### Features
- In AC EVO 3D Replay, turn on the installed track scene to see trackside trees, pit buildings, braking references, and track edges and racing lines that follow the elevation. Zoom out to see the whole selected layout without switching to a schematic.
  Replay and Spectate remember whether you last left the AC EVO track scene on or off.
- In close-up Replay and Compare without scenery, virtual track and lap lines now stop near the cars instead of showing distant sections through the foreground.

### Fixes
- Start a new ACC recording and show the correct live track when switching circuits without closing the game.
- In Lap Replay, align ACC and AC Evo lap paths with track outlines and boundaries, including partial ACC laps.
- In ACC Lap Replay, show steering inputs in the same direction as the driver's wheel.
- In ACC Lap Replay, place 3D traction history on the correct side of both axles.
- In F1 Lap Replay, show wheel telemetry, suspension movement, and traction history on the correct side of the car.

### Internal
- Reduce rendering work during Lap Replay playback by updating overview car markers independently and skipping offscreen 3D line segments.
- Serialize Paraglide generation and update generated files in place to avoid Windows directory replacement failures. Use relative archive paths for affected CI verification.

### Features
- In AC EVO 3D Replay, turn on the installed track scene to see trackside trees, pit buildings, braking references, and track edges and racing lines that follow the elevation. Zoom out to see the whole selected layout without switching to a schematic.
  Replay and Spectate remember whether you last left the AC EVO track scene on or off.
  Replay and Spectate skip off-track mesh geometry when loading the selected EVO layout.
- In AC EVO Replay and Compare's Spectate view, matched cars use their installed chassis with telemetry-driven virtual wheels. The previous model remains available when the installed chassis cannot load.
  Virtual wheels and traction trails use installed tire sizes and wheel positions when available.
- In F1 25 Replay and Compare's Spectate view, turn on the track scene to see the recorded lap on the installed 3D circuit. Asphalt and apex kerbs load first, followed by scenery in view. Zoom out to see the whole circuit without loading the distant city backdrop.
  With scenery enabled, Replay and Spectate start fetching road meshes before lap telemetry finishes. Nearby scenery streams as the first road meshes appear.
- In F1 25 Replay and Compare's Spectate view, use the installed McLaren chassis with telemetry-driven virtual wheels. The bundled car remains available when the game asset cannot load.
- In close-up Replay and Compare without scenery, virtual track and lap lines now stop near the cars instead of showing distant sections through the foreground.
- In Settings → Games, see which games RaceIQ found and view or change each install folder in its game row. Replay and Spectate use these folders for Assetto Corsa EVO and F1 25.
  The Windows shortcut opens the local dashboard at `127.0.0.1` so these settings are available immediately.
- In single-lap Replay, see how closely your driving line matches the track's racing line when one is available.
- In Replay and Compare’s Spectate view, cycle Tire trails between off, short trails, and grip-colored tracks for the full lap.
- In Replay and Compare’s Spectate view, color driving lines by recorded energy telemetry: F1 25 ERS mode, AC EVO KERS battery charge, or LMU battery charge, state of charge, and virtual energy. Controls appear only when a lap supplies the signal. Open the car layout from its panel tab.

### Fixes
- AC EVO front wheels steer in the recorded direction in 3D views and the Car layout panel.
- F1 25 Replay and Spectate no longer draw DRS and speed-measurement zones as gray rectangles over the asphalt. Track boundary lines follow recorded elevation like the replay line.
- Replay and Compare use neutral car bodies so virtual tire and brake indicators stand out. A/B markers keep their comparison colors.

- Open recorded laps faster and use less memory on the session replay page. Existing recordings need no conversion.
- Spectate loads recorded motion for both laps before detailed telemetry. Seeking and playback keep their position as detail arrives. Existing recordings need no conversion.
- Defer comparison charts until Focus View opens. Production builds load route components on demand.

### Internal
- F1 25 and AC EVO share one dedicated Bun worker for installed scene loading and resource streaming. The dashboard HTTP thread no longer decodes scene assets.
- Replay and Compare's Spectate view run scene loading and 3D rendering in a dedicated browser worker. The page keeps control of input and accessible controls.

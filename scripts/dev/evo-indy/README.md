# Brands Hatch Indy scene POC

From the RaceIQ checkout, with dependencies installed and EVO closed:

```powershell
bun scripts/dev/evo-indy/serve.ts 'D:\SteamLibrary\steamapps\common\Assetto Corsa EVO\content.kspkg' 'C:\Users\acoop\orca\workspaces\extractions\mojarra\src\games\ac-evo\kspkg.ts'
```

Use the path to your installed game package and your local SpeedHQ archive reader. Open **http://127.0.0.1:4398/**. Hold W/S to move forward/back and A/D to strafe relative to the view. Drag to orbit and scroll to zoom. Stop the local server with Ctrl+C.

The server selects the newest timestamped capture in `~/Videos/RaceIQ Splats` with a Brands Hatch Indy `session.json` and populated `poses.csv`. Use **Play recording** or scrub the timeline. The pink marker tip follows recorded car XYZ at acquisition time, not video frame time. Gaps over 250 ms hold the last sample. Only relative times and positions are served; video, training data, and source files are not served.

The viewer streams textured track geometry and selected driving references, including authored braking markers. The track stays resident; nearby detail loads within one 64 m cell of the orbit target on each axis. Zooming out does not request the entire venue.

The viewer does not download a native asset inventory. To reclaim disk space from older builds, clear site data for `127.0.0.1:4398`. The preview uses original base-color and cutout textures, not EVO's layered shaders or lighting. People and individual grass shoots are excluded.

With the scene server running, check lap coverage independently:

```powershell
bun scripts/dev/evo-indy/check-lap.ts 'D:\SteamLibrary\steamapps\common\Assetto Corsa EVO\content.kspkg' 'C:\Users\acoop\orca\workspaces\extractions\mojarra\src\games\ac-evo'
```

The check projects the game's Indy ideal-line samples onto textured road and kerb triangles received from the server. It fails on missing coverage; the spline is never rendered.

Run `bun scripts/dev/evo-indy/check-venue.ts` against the running preview to check every packed placement, mesh section, and material response.

With Chrome installed, run `bun scripts/dev/evo-indy/check-browser.ts` from the repository root to exercise navigation, bounded streaming, braking-reference loading, and recording playback. The check reports the live renderer's frame rate during movement.

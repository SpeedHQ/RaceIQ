# Spectate View behaviour

Detailed behaviour, estimates and rendering rules. The user guide is [Spectate View](../../user-docs/guides/spectate-view.md).

Open **Compare** and select two different laps on the same track. **Spectate** opens by default; select the **Compare** tab for charts. The existing selectors choose the track, cars, and laps. Links with `view=compare` open charts directly; `view=spectate` links remain supported.

## Replay and alignment

- Play or pause both cars with the playback button or **Space** anywhere on the page, including when a button has focus. Holding Space toggles playback only once; text fields, selectors, and dialogs keep their normal keyboard behavior. Use the slider to scrub and the speed selector to change playback speed.
- The bottom time bar marks lap A's recorded sector boundaries as **S1**, **S2**, and so on. Hover a marker for its cumulative split time; select it to seek there immediately. Markers use lap A's clock in both alignment modes and are omitted when sector timing is unavailable.
- Beneath the time bar, **Balance** shows the canonical Neutral, Understeer, or Oversteer classification when recorded speed, lateral acceleration and yaw rate are valid; estimated per-wheel Slip Angles may refine it. Missing required signals remain unavailable.

- **Per-wheel Slip Angle** in AMS2 Replay is estimated from adjacent recorded vehicle positions and yaw, selected car geometry, and front-wheel steering input. Estimate is unavailable when geometry or required signals are missing, speed is below 1 m/s, timing is invalid, or adjacent samples cross a run boundary or replay gap. It is a history-derived kinematic estimate, not a direct tire measurement; other replay modes retain source telemetry behavior. AMS2 does not output this channel. For AMS2 Volkswagen Polo ID `325487790`, missing exact dimensions use a clearly marked estimate based on road-going Polo proxy dimensions (wheelbase 2.552 m, front track 1.500 m, rear track 1.483 m; [Volkswagen spec sheet](https://www.vw.com.na/wp-content/uploads/2024/09/2024-polo-spec-sheet-1-2.pdf)); these values are not verified for the AMS2 TSI Cup car or its game physics. Exact car geometry takes precedence.
- **Lock cars to same track position** samples each recording at the same physical progress, using each lap's own elapsed time. Turn it off to compare both cars at the same elapsed lap time. Changing alignment does not reset the clock.
- Select a numbered segment to seek to its start. Forward and rewind segment seeks ease in and out over 1.2 seconds, or happen immediately when reduced motion is enabled.
- Returning to Compare preserves the physical cursor location. Returning to Spectate remains paused. Selecting another pair starts a new replay.
- Both tabs share cached comparison data. Switching tabs during loading keeps the original background fetch running; the destination waits for that result instead of starting another request. Recorded replay data also remains cached briefly after leaving the page.
- Car bodies use a neutral finish so virtual tire and brake indicators stand out. Position markers retain A/B identity colors; lap lines use the selected focus mode.

The scene samples recorded positions and headings at paint time from the same replay clock. A/B position icons identify cars when zoomed out and fade away when the models become large enough to read. Both cars use the same virtual-wheel rendering and telemetry interpretation as Analyse's 3D view, replacing the model's native wheels. Tire colours follow the game's temperature channel and operating thresholds, including surface bands, carcass, or core readings when recorded; missing readings retain the unavailable colour. Front wheels follow the recorded steering input, while per-wheel metric cards are not added. A representative model is labeled rather than presented as the exact selected car. Missing positions, models, or rendering support are reported explicitly.

AC EVO cars also use recorded pitch and roll, so the car tilts on slopes and banked corners even with the installed track scene off.

Suspension springs appear beside all four wheels when you zoom in to the 3D car in Replay or Spectate. Recorded travel animates the springs and chassis; missing or invalid travel hides the springs. Native normalized travel and specified game ranges take precedence. Otherwise, each lap's finite minimum and maximum travel define a shared display scale for its four wheels. This scale is not a physical suspension limit or a wheel-load measurement, and constant travel remains centered.

Drag the scene to tilt the camera and see the spring coils in profile; an overhead view shows their circular tops.

When the replay contract omits vertical position, the scene uses a flat plane; it does not reconstruct elevation. The circuit path can come from the recorded racing line when a curated outline has no validated transform into the recording's coordinate system.

Available track edges use the authoritative game-world coordinates supplied by the track geometry API, with the same axis conversion as recorded telemetry. Spectate does not refit native track geometry to either car's racing line, so taking a tighter line or driving off-track cannot move or resize the circuit. LMU's native outline is also preserved when track limits are unavailable. Unregistered geometry still requires a validated coordinate transform. Missing track edges are not replaced with invented boundaries.

Without installed scenery, the close-up view clips virtual track and lap lines to a local window extending 100 metres beyond the cars on each horizontal axis. The window expands as you zoom out to the full schematic.

### Installed AC EVO track scene

In an AC EVO replay or comparison, turn on **AC EVO track scene** to display the installed layout at any zoom. The switch defaults to off and remembers your last choice in this browser. RaceIQ uses the track and layout from the recording; there is no manual track selection. Switch the scene off to return to the standard replay and its zoomed-out schematic.

Use the local dashboard on the computer running RaceIQ and AC EVO. RaceIQ reads the installed `content.kspkg` on demand; you do not need to extract files or install a separate reader. For a nonstandard installation, set `AC_EVO_KSPKG` to the full archive path before starting RaceIQ. If the installation or recorded layout is unavailable, the standard replay still works.

Replay and Compare load the recorded car's installed chassis when it can be matched and decoded, even with the track scene off. The body uses the same neutral finish as bundled models instead of installed paint or liveries. If the installed chassis is unavailable, replay uses its previous car model.

Virtual wheels use installed wheel positions and default tire sizes when available. These sizes may differ from the recorded setup. Suspension overlays and traction trails follow the same wheel positions; missing data keeps the estimated placement.

The 3D view uses the same orientation for the track, recorded lap, car, and tire trails. The road stays loaded. Close up, RaceIQ streams nearby scenery, including pit buildings, grandstands, and trackside trees. Trees use the game's lower-detail assets at their authored placements. Zoom out to load all indexed scenery for the selected layout. Zoom back in to release distant detail. This is not the game's full renderer. Some road materials lack a usable base-color texture and appear untextured; RaceIQ does not substitute another circuit's texture.

### Installed F1 25 track scene

In an F1 25 replay or comparison, enable **F1 25 track scene** on the local dashboard. RaceIQ uses the recording’s UDP track ID to select the installed circuit, including its reverse layout where available. It reads the game’s ERP files without modifying them. For a nonstandard installation, set `F1_25_DIR` to the game directory before starting RaceIQ.

F1 25 replay uses the McLaren chassis from the local installation when available. It remains a representative body for other teams, not their exact car. If the chassis cannot load, replay uses the bundled McLaren instead. Neither source requires the track scene. The virtual road wheels and steering display use recorded telemetry, not animation from the car asset.

Zooming out shows the full circuit without the distant city backdrop. Terrain and scenery are limited to a band roughly 100 metres around the authored driving surface, not a rectangle around the entire venue.

The driving surface and supported apex kerbs load together and stay visible while nearby scenery streams. RaceIQ prioritizes their installed textures over trackside detail. Unsupported materials use a flat color; unsupported debris and skid overlays are omitted rather than covering the asphalt. The replay does not reproduce the game's full lighting or layered shaders. Unsupported layouts and missing or unreadable circuit files leave the standard replay available. The scenery switch shares its saved preference with AC EVO.

### Installed Le Mans Ultimate track scene

The LMU scene is the collision mesh from the installed layout, tinted by surface: LMU protects its detailed meshes, textures and cars, and RaceIQ does not open those files. Barriers are cut to a normal height because the game's collision walls rise far above them. Set `LMU_DIR` for a nonstandard installation. Bundled LMU track maps carry road heights from the same mesh; after replacing the maps, run `bun run --cwd packages/lap-replay scene:lmu-heights`. `scene:lmu-audit` decodes every installed layout.

### Shared track scene engine

AC EVO, F1 25, Forza Motorsport and LMU scenes run on one engine, so another game joins by supplying only what is specific to its installed files.

| Part | Location | Owns |
|---|---|---|
| Wire contract | `packages/lap-replay/server/scene-engine/packet.ts` | Manifest directory, `cell`/`mesh`/`material` packet layout, response headers and errors (`SceneResources`). |
| Venue lifecycle | `packages/lap-replay/server/scene-engine/venues.ts` | One open installation per game, token-addressed venue generations, least-recently-used eviction, and expiry when installed files change (`createSceneVenues`). |
| Scene asset jobs | `packages/lap-replay/server/scene-engine/decoders.ts`, `server/scene-worker-jobs.ts` | A game's CPU-bound decoders, run as `scene-asset` jobs on the backend worker pool (`decodeSceneOnPool`). The scene worker submits them through `scene-host.ts`. |
| Viewer | `packages/scene-3d/src/rendering/venue-stream.ts` | Loads the manifest and streams cells, meshes and materials into the 3D scene for every game. |

To add a game's track scene:

1. Describe its installation with `createSceneVenues({ name, prefix, maxScenes, open })`. `open` returns the installed content with a `current()` check, or nothing when the game is not installed.
2. In its venue route, validate the request, then call `venues.serve(install => ({ key, build, buildError }))`. `build` returns the venue's `SceneResources` and any extra manifest fields. Mount `venues.routes` for the asset requests.
3. Register CPU-bound decoding as a `SceneDecoder` in `scene-engine/decoders.ts` and call it with `decodeSceneOnPool`. Decoders must not keep state the scene worker depends on; any pool worker may run any job.
4. Mount the game's routes in `packages/lap-replay/server/scene-worker.ts` under an `/api/replay/<name>-scene` prefix.
5. Add the game's prefix to `sceneApis` in `packages/scene-3d/src/rendering/venue-source.ts`.

The viewer needs no per-game code while the game serves the shared packet layout.

## Focus modes

The separate vertical **Focus** toolbar on the right side of the scene changes the meaning of both cars' lines in the scene and circuit overview. Its icon buttons match the compact left-side toolbar; hover a button for its mode label. It does not change replay timing, alignment, or the recorded telemetry.

- **Inputs** is the default: red for braking, green for throttle, gray for coasting or unavailable inputs. Braking takes precedence.
- **ERS mode** uses recorded deployment modes: None, Medium, Hotlap, and Overtake. This shows the selected deployment mode, not measured electrical power.
- **Balance** uses the same physics-derived Understeer, Neutral, and Oversteer classification as the instruments. Unsupported or missing balance is gray, not neutral.
- **Speed** divides the maximum recorded speed across both laps into three equal bands: Low, Mid, and High. Both laps use the same scale.

Hover the Focus toolbar or focus one of its buttons to reveal the active color legend beside it. Missing or invalid readings remain gray; recording gaps are not connected. In the circuit overview, A is solid and B is dashed. Numbered section badges retain their A − B split colors and click-to-seek behavior.

Zooming out smoothly morphs the recorded racing lines into a schematic strip following the calibrated track centerline. **A is on the left and B on the right**, relative to driving direction. Path positions and widths blend across the zoom range while physical track edges fade out. The fully zoomed-out strip is 48 CSS pixels wide, with 12-pixel colored lanes separated by 28 pixels, so it remains readable instead of shrinking to physical track width. Tire trails and the dotted reference line are removed from the schematic view. If no calibrated centerline is available, Spectate keeps the native view rather than inventing one.

The transition cannot remain halfway finished. After zoom input pauses for 140 milliseconds, Spectate eases to the corresponding stable zoom endpoint over 280 milliseconds: outward to the schematic, inward to the recorded scene. Further zoom input interrupts and retargets the animation. Resizing also settles back to a stable representation; if both separated cars cannot fit the close-up endpoint, Spectate retains the schematic.

Cars and fully opaque A/B badges swap at the transition midpoint without overlapping. Each upright badge stays centered on its own morphing lane at that lap's replay position. Available recorded distance drives progress; interpolated native motion prevents held F1 packets from making badges stop and jump. Genuine stops remain stationary and recording gaps remain disconnected. The schematic camera follows lane progress rather than lateral car movement, and preserves its viewing heading instead of rotating with car yaw, even when **Follow car A direction** is enabled. Manual orbit still works; zooming in smoothly restores car-direction following. The track backbone stays behind both colored lanes throughout.

## Camera and instruments

The scene opens overhead. Scroll or pinch to zoom without changing the camera angle; drag to orbit. Zooming in or out preserves your chosen orientation.

Enable **Follow car A direction** in the left-side vertical toolbar to keep the view aligned behind car A as it turns. If A has no recorded position, the camera follows B's direction instead; if neither car has a position, it keeps its last orientation. Zoom and vertical orbit remain available. Disable the toggle to keep the current world-facing orientation and orbit freely.

Enable **Tire trails** in the same toolbar to show short, traction-colored trails behind all four wheels of both cars. Trails start hidden, follow each car's own replay time, and disappear when recorded positions are unavailable. Toggle them off to clear the view without changing playback or racing lines.

Spectate shares Analyse's real-world car dimensions and 50° camera perspective. The native scene uses 3-pixel track edges and 6-pixel recorded paths. The zoomed-out replacement uses 6-pixel focus lanes with a clear gap inside a wider schematic track strip. These are CSS-pixel widths, independent of physical track width and display pixel density. Multisample antialiasing smooths edges, and rendering follows display pixel density up to 2× resolution.

The compact input overlay contains a live cumulative **A − B** time delta in seconds, a shared A/B speed dial, a centered steering-input scale, individual gears, and paired brake/throttle bars. The delta follows lap A's current physical progress in both alignment modes: green means A is faster, red means A is slower, and equal times are neutral at millisecond precision. Missing timing stays unavailable. Orange and blue identify laps A and B. Steering uses the source's input units; it is not presented as a physical angle unless recorded that way. Unavailable values remain unavailable.

F1 also shows one compact ERS row with each car's recorded deployment mode: **None**, **Medium**, **Hotlap**, or **Overtake**. Mode text uses its mode-specific color; adjacent A/B markers retain the car colors, including when both cars use the same mode. This is a replay indicator, not a control that changes the recording. Missing, stale or unknown modes remain unavailable.

## Telemetry and circuit overview

- The right panel contains numeric channels from either recording, including distinct wheel channels and supported derived metrics. In AMS2 Replay, the **Angle** row shows history-derived per-wheel Slip Angle estimates, **Balance** uses the existing physics-derived status classification, and **Traction** uses recorded wheel rotation with those estimated angles. **Ratio** shows the same estimated longitudinal slip ratio used by Grip Ask and Traction, as a percentage; it uses recorded wheel rotation and vehicle speed, with tire radius inferred when unavailable. **Grip Ask** remains a percentage derived from wheel rotation and estimated angles. Yellow info icons disclose the Ratio and Angle estimates and their methods; none of these estimates represents direct tire measurement. Missing required inputs remain unavailable. It opens on **Inputs**; category tabs filter the inventory, without an All view. Choose **±5 s** or **±10 s** around the fixed center cursor; the browser remembers this choice. Unrecorded portions and invalid or stale samples remain blank. When position lock maps B to a different native lap time, the chart identifies B’s sampled time.

Drag the panel separator or focus it and use Left/Right arrows to resize. Its width is saved separately from Compare's map width. Collapse the panel to expand the scene; reopen it from the right edge. On narrow screens, the panel overlays the scene.

The enlarged circuit overview shows both laps in the selected focus colors. Smaller, sequentially numbered markers sit outside the track with leader lines and spacing to avoid overlaps. Their **A − B** section split colors remain separate: green means A is faster, red means A is slower, and neutral means equal at millisecond precision or timing is unavailable. These are section indices, not corner numbers. Hover a section for its split in seconds, or focus it to hear the split with a screen reader. Splits use elapsed times at each section's physical start and end, not the cumulative lap delta. Select a numbered section to seek to its start.

The gain/loss bar beside the time delta compares the current delta with one replay second earlier. It remains unavailable during the first replay second or when either sample is unavailable.

## Dock widgets

Dock widgets come in four kinds. **Basics** widgets show the car and driver as pictures for a quick read. **Current packet** widgets show the recorded values at the replay position. **Segment** plots and traces show every sample in the section under lap A's cursor. **Section stats** summarise that section. When comparing, lap A and lap B are shown side by side.

| Basics widget | What it shows |
|---|---|
| Corner coach | Which lap is faster through the section under the cursor and what it did differently, each with both laps' values and the size of the difference: braked later or earlier, more or less apex speed, back on full throttle sooner or later, coasted less or more. Compare only |
| Pedals & wheel | Throttle, brake, and steering over the last four seconds before the cursor, with the current values beside each trace. Steering is drawn in proportion to the largest steering input of the lap, not as a measured wheel angle |
| Gain and loss by section | One bar per section, sized by the time gap: green up where lap A is faster, red down where it is slower, with the current section and the biggest gain and loss. Compare only |
| Grip gauge | Share of the lap's peak grip in use through the section and right now: grip to spare, near the limit (70% and above), or on the limit (95% and above) |
| Tires & balance | A car per lap with each tire coloured cold, optimal, or hot from its surface temperature and the game's thresholds, the sliding axle outlined while cornering (front for understeer, rear for oversteer), and the balance in words |

The corner coach reports a difference only above 3 m of brake point, 0.5 m/s of apex speed, or 0.05 s of throttle pickup or coasting; smaller differences are within recording noise.

| Current packet widget | What it shows |
|---|---|
| G-force circle | Lateral and longitudinal g at the cursor, with the last second as a trail |
| Driver inputs | Throttle, brake, and clutch as a share of travel, and the recorded steering value |
| Gear & RPM | Gear, engine RPM against the recorded limit, and speed |
| Tire temperatures | Surface and core temperature per wheel |
| Suspension travel | Travel per wheel, in mm or as the game's normalised value |
| Slip ratio & angle | Slip ratio and slip angle per wheel |

| Segment widget | What it shows |
|---|---|
| G-G plot | Lateral against longitudinal g for every sample in the section |
| Steering vs lateral G | How much steering each level of cornering load took |
| RPM vs speed | Engine speed against road speed, showing the gears used |
| Brake vs longitudinal G | Brake pressure against deceleration |
| Slip angle vs lateral G | Each wheel's slip angle against cornering load |
| Speed & input traces | Speed, throttle, brake, and steering across the section |
| Input distribution | Share of section time at each throttle, brake, steering, and speed level |

Segment plots use the same axes for the whole lap, so sections can be compared. Inside a section the points stay still and only the cursor marker moves; they change when the cursor enters the next section.

Section stats analyse the section under lap A's cursor, or the whole lap when the track has no sections or the lap has no recorded distance. When comparing, they show A, B, and **A − B** for the same section. Each value comes from the recorded samples inside that section; recording gaps add no time.

| Section stat | What it shows |
|---|---|
| Grip | Peak combined g and the average share of the lap's peak used while above 0.3 g |
| Braking | Brake point from section start (first sample above 10% brake), peak pressure, and time from peak to release below 5% |
| Throttle | Time from minimum speed to 95% throttle, and share of section time on 10–95% throttle |
| Corner phases | Time before, within, and after the band within 5% of minimum speed |
| Apex | Minimum speed and its position from section start |
| Delta movement | Change in the A − B time delta over the last 100 m, and the difference in section time; negative means A gained |
| Coasting | Time and distance with both pedals below 5% above 9 m/s |
| Shifts | Upshifts, average shift RPM as a share of the recorded limit, shifts below 90%, and shifts at 99% or above |
| Handling | Share of samples above 0.3 g lateral classified as understeer, neutral, or oversteer |
| Wheel slip | Lock-ups (slip ratio below −0.15 while braking) and wheelspin (above 0.15 on throttle), with recorded brake bias |
| ERS | Energy deployed and harvested in the section, and battery change |
| Tires | Average surface temperature per axle and inner − outer spread |

Widgets whose recorded channels are missing for both laps are not offered; a missing value for one lap shows **—**. These are recorded-sample summaries, not game-reported measurements. Widgets in a column share its height, so a column fills the dock from top to bottom and no widget scrolls on its own. On a screen too short for a column, that column scrolls as a whole.

## Edit the dock

On desktop, select **Edit dock** in the panel header to choose which panels the dock shows. A catalog lists panels that are not docked, grouped by category (**Basics**, **Current packet**, **Segment plots**, **Segment traces**, **Section stats**, **Panels**), each with a live preview of the current laps. Select a category to show only that group, or type in the search field to find a widget by name. Select **Add** or drag a card onto the dock to place it. Select **X** on a panel's title bar to remove it. Panels are added and removed only this way. Every docked panel is always shown with a title bar; in edit mode, drag title bars to reorder or stack panels. The **AI Analysis** button is always at the right of the header and cannot be removed; the AI panel takes no room while closed.

Docked section stats show **Now** (values at the current position) and **So far** (the section up to that position); hover a row for the section total. A header above the columns names the section under the cursor, with the lap colors and its **A − B** time. The dock has pages: use the page buttons, **Alt+1** to **Alt+9**, or **Alt+0** for the tenth page. Page 1 is **Overview**, the classic layout. Each premade page after it answers one question, with its widgets stacked in two columns: **Time loss** shows the corner coach, gain and loss by section, pedal traces, and grip, **Car now** the car at the replay position, **Corner phases** the phases and traces with braking and apex numbers, **Balance** handling with the G-G plot, springs and tires, and grip, **Braking** the stop, and **Traction** throttle pickup and wheel slip. F1 25 adds an **Energy** page for ERS, with deployment by section. **Time loss** compares two laps, so Replay of a single lap leaves it out. A new Compare layout opens on **Time loss**; Replay opens on **Overview**. Widgets only appear when the game records their data. AI Analysis is not part of any page: it always sits at the right of the dock. In edit mode, select **New page** to add a page or the delete button to remove one. The dock holds up to ten pages, so delete one before adding another when it is full. The first page cannot be deleted.

Select **Done** to save the dock. Press **Esc** or **Cancel** to discard your changes. Narrow screens do not offer dock editing. On phones, the page's panels stack vertically, each with its title bar, and a page switcher at the top changes pages.

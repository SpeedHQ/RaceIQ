# Stream overlays in OBS

Add live RaceIQ widgets, such as speed, inputs, timing and standings, to your stream. Each widget is a transparent browser source for OBS or Streamlabs.

## Before you start

- RaceIQ is running and receiving telemetry from your game. See [Getting started](../getting-started.md#2-connect-your-sim).
- OBS Studio or Streamlabs Desktop is installed.

## Add a widget

1. In RaceIQ, click **Overlays** in the sidebar, then **Streaming**.
2. Pick **Speed units**: **Metric (km/h)** or **Imperial (mph)**.
3. Find the widget you want and select **Copy URL**.
4. In OBS, add a **Browser** source and paste the URL.
5. Set the width and height shown on the widget's card, and set the frame rate to **30 FPS**.

Repeat for each widget you want. When you aren't driving, the previews in RaceIQ show **Sample data** so you can see how each widget looks.

## Widgets

| Widget | Shows | Size (px) | Games |
| --- | --- | --- | --- |
| Driving | Speed, gear, RPM, throttle and brake | 640 × 200 | All |
| Inputs | The last 10 seconds of throttle and brake, plus live bars | 640 × 260 | All |
| Steering | Ten seconds of steering history with a live left–right bar | 640 × 260 | All |
| Timing | Current lap, lap time, race position and delta to your best lap | 640 × 120 | All |
| Laps | Current, predicted, last and best lap times | 420 × 200 | All |
| Pace | Recent lap times with optimum and rolling-average pace lines | 420 × 260 | All |
| Sectors | Sector splits for the current lap, with current, last and best lap times. Supports up to 8 sectors | 640 × 150 | All |
| Standings | Race order. F1 25 adds gaps to the leader | 420 × 900 | F1 25, ACC, iRacing, Le Mans Ultimate |
| Nearby in race order | You plus up to two cars ahead and behind in race order | 420 × 260 | F1 25, ACC, iRacing, Le Mans Ultimate |
| Tires | Per-wheel temperature, pressure, wear and brake temperature. Core and carcass temperatures show when the game reports them, and pressure follows your **Speed units** (kPa or psi) | 420 × 320 | All, but each game shows only what it reports |
| Fuel | Fuel level, tank capacity, use per lap and laps remaining. Litres show as gallons with imperial units | 420 × 200 | All |
| Car damage | Damage per part of the car, when the game provides it | 420 × 360 | Games that report damage |
| ERS | Battery charge. F1 25 adds deploy mode, energy used and recovered, and DRS state; Le Mans Ultimate adds virtual energy and regenerative power | 420 × 200 | F1 25, Le Mans Ultimate |
| Track map | Track outline with your position. Set **Map zoom** to **Proximity** to follow your car, and use the slider to zoom in or out. iRacing places your car by lap fraction | 420 × 420 | All |
| G-force | Friction circle for cornering and braking load | 300 × 340 | All |
| Weather | Air and track temperature with rain chance | 420 × 160 | All |
| Distance driven | Distance covered while the widget is open | 420 × 160 | All |
| Recap | Full-screen breakdown of your latest finished session | 1920 × 1080 | All |
| Relative | Nearest cars on track with the gap in seconds | 420 × 260 | F1 25, AC Evo, iRacing, Le Mans Ultimate |
| Delta | Live delta bar against your best lap | 640 × 80 | All |
| Session | Session type with time or laps remaining | 420 × 120 | F1 25, ACC, AC Evo, iRacing |
| Flags | The flag the game is showing. In Le Mans Ultimate, local yellows show only in the sector you are in | 420 × 120 | F1 25, ACC, AC Evo, iRacing, Le Mans Ultimate |
| Brake points | Countdown to the next braking point of a reference lap, its entry speed and peak brake, then how much earlier or later and faster or slower you braked | 420 × 160 | F1 25, AC Evo, iRacing |
| Throttle pickup | Countdown to where a reference lap gets back on the throttle, then how much earlier or later and faster or slower you did | 420 × 160 | F1 25, AC Evo, iRacing |
| Pit estimate | Laps until your pit stop, the lap it falls on, and whether fuel or tires limit the stint | 420 × 200 | All |

"All" means Forza Motorsport 2023, F1 25, Assetto Corsa Competizione (ACC), Assetto Corsa Evo (AC Evo) and iRacing. Forza Motorsport 2023 does not report other cars' timing, session time or flags, so Standings, Nearby in race order, Relative, Session and Flags are not available there. AC Evo does not report the race order, so Standings and Nearby in race order are not available there. ACC does not report gaps to other cars, so Relative is not available there. Each widget card on the **Streaming** page lists the games it works for.

A value the game doesn't send shows `—`. A widget the game can't support says it is unavailable.

### Choose the reference lap

**Brake points** and **Throttle pickup** compare you against a reference lap. Pick it per widget under **Reference**: **Last lap** (your last completed lap this session), **Session best** or **All-time best** (your fastest lap stored for this game, track and car). The widget shows a countdown once the next point is within 300 m, and it waits until the chosen reference lap exists. A green result means you braked later, or got on the throttle earlier, without losing speed; red means the opposite.

For an OBS browser source, pick **Reference** on the widget's card on the **Streaming** page, or add `&reference=session-best` or `&reference=all-time-best` to the URL. Without it, or with any other value, the widget uses your last lap.

## Choose a layout for each game

Each game has its own on-screen layout. When you start a game, RaceIQ switches to that game's active layout by itself. **Race starter** is active until you pick another.

1. Open **Overlays**, then **Game overlay**. Under **Layouts**, pick the **Game**.
2. Pick a **Layout**: **Race starter**, **Practice starter** or one you saved. The active one is marked **Active**.
3. Select **Use for** followed by the game's name to make it active.

If you used overlays before layouts were per game, your old layout is active in every game as **My layout**.

### Change a layout

The **Overlay layout** section shows the picked layout on a preview of each of your screens. Each widget is a box on it.

1. Select a widget's box, or its name, to edit it. Drag the box to move it. Drag its bottom-right corner to resize it. Arrow keys nudge a selected box by a little; hold **Shift** for bigger steps.
2. Set **Opacity** between 20% and 100% to make a widget see-through. Pick options such as **Reference** in the same panel.
3. Turn **Enabled** off to hide a widget without deleting it. Select **Remove** to delete it.
4. To add a widget, select **Edit on screen** (overlays must be running) and use **Add widget** in the editor panel. You can place up to 24, and the same widget more than once.
5. Select **Save layout**. Select **Discard changes** to go back to the last saved layout.

The starters never change. When you save changes to one, RaceIQ creates a copy and makes it active for that game.

If you pick another game or layout with unsaved changes, RaceIQ asks whether to save or discard them. If you change the layout on another device while you edit, RaceIQ keeps your edits and tells you. Saving replaces the saved layout.

### Save or delete layouts

- Select **Save as…**, type a name and select **Save copy** to keep the layout under a new name. Each game holds up to 16 saved layouts, and names can't repeat within a game.
- Select **Delete** to remove a saved layout. If it was active, **Race starter** becomes active again.

### What the starters contain

The starters only contain widgets that work for that game. Both include a menu button that opens the fuel calculator in the middle of the screen. Select **Edit layout** in that menu to move and resize the widgets over your game.

The **Race starter** is made for each game and replaces the game's own on-screen display, so turn that display off in the game's settings. The widgets sit along the bottom of the screen so the road stays clear, with a zoomed map of the road around your car just above them, left of centre, and the radar in the centre in games that support it. It scales to fit your main monitor and sits in the centre of an ultrawide.

In Forza Motorsport, AC Evo, Automobilista 2 and Gran Turismo 7, RaceIQ can't show the full standings, so leave the game's own leaderboard on. The layout keeps its spot free: bottom left in AC Evo, top left in the others.

## Overlays on top of your game

Overlays can draw widgets directly over your game, without OBS. This needs RaceIQ on Windows. See [Install on Windows](../installation/windows.md).

1. Open RaceIQ Desktop and click **Overlays** in the sidebar, then **Game overlay**.
2. Under **On-screen overlays**, select **Start overlays**. The status changes to **Running**.
3. Set your game to **borderless** or **windowed** mode. Overlays can't show over exclusive fullscreen.
4. Switch to your game. Overlays show only while the game is in front, and hide when you alt-tab out.
5. Select **Stop overlays** to close them.

### Edit overlays on screen

1. Turn on **Edit layout** on the **Game overlay** page, or press **Ctrl+Shift+O**. The screen dims and your overlays show even when the game isn't in front. The editor panel names the game and layout you are editing. To edit another game's active layout, pick the game and select **Edit on screen**.
2. Drag a widget to move it. Drag its corner to resize it.
3. Hold **Ctrl** and click widgets to select several, then drag one to move them all together. Press **Esc** or click an empty spot to clear the selection.
4. To add a widget, select **Add widget** in the editor panel and pick one from the list.
5. Turn a widget's switch off to hide it, or select the bin icon to remove it.
6. Select **Save layout** to keep your changes. Select **Discard changes** to go back to the last saved layout.
7. Select **Done**, or press **Ctrl+Shift+O** or **Alt+F4**, to lock the widgets. **Done** also saves unsaved changes.

### Hide overlays while you use a menu

Press **Alt+1** in your game to hide all overlays. Use it when the overlays cover a game menu. Each press moves to the next step:

1. First press hides the overlays.
2. Second press opens edit layout.
3. Third press locks the layout and shows the overlays again.

To use a different hotkey:

1. Open the **Game overlay** page and find **Overlay hotkey**.
2. Select **Change**, then press the keys you want. Use Ctrl, Alt, Shift or Win with a letter, number or F-key. Press **Esc** to cancel.
3. Select **Reset** to go back to **Alt+1**.

Things to know:

- Overlays don't appear in OBS **Game Capture**. To stream them, use **Display Capture**, or add the widgets as browser sources instead.
- If you open the RaceIQ dashboard on another device, the overlay controls still act on the PC that runs RaceIQ, not on that device.
- If the overlays fail to open, you see **Overlay windows failed to open**. Select **Retry**.
- The **Game overlay** page works only in RaceIQ Desktop on Windows. Anywhere else it asks you to install RaceIQ Desktop and links to the release page.

## Streaming from a second PC

If OBS runs on a different computer from RaceIQ, open the RaceIQ dashboard on the streaming PC using RaceIQ's network address, then copy the URLs there. URLs copied on the RaceIQ PC start with `localhost` or `127.0.0.1`, which only work on that PC. See [Can't open the dashboard from another device](../troubleshooting/other-device.md) if it won't connect.

## If you use a dashboard password

Widget URLs work without signing in, so OBS needs no extra setup. The on-screen overlay editor in RaceIQ Desktop still needs you to be signed in.

Anyone who can reach RaceIQ can open a widget URL. Widgets can show your live telemetry, your overlay layout, your session list and session recaps, and track maps. They can't change anything.

## If something goes wrong

- **The widget is empty or says it's waiting for telemetry.** Check that RaceIQ is running and your game is sending telemetry. See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).
- **Standings or Nearby are empty.** They only work in F1 25 races.
- **Overlays don't show over the game.** Switch the game to borderless or windowed mode, and click into the game so it is in front. Overlays hide while another app is in front.
- **You see "Another app is using this hotkey".** Another program already uses that hotkey, so the overlays can't hide with it. Select **Change** under **Overlay hotkey** and pick a different one.
- **The widget has a background or is cut off.** Use the exact size from the table, and don't add custom CSS to the source.

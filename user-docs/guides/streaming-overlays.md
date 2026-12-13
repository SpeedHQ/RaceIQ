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
| Standings | Race order with gaps to the leader | 420 × 900 | F1 25 |
| Nearby in race order | You plus up to two cars ahead and behind in race order | 420 × 260 | F1 25 |
| Tires | Per-wheel temperature, pressure, wear and brake temperature. Core and carcass temperatures show when the game reports them, and pressure follows your **Speed units** (kPa or psi) | 420 × 320 | All, but each game shows only what it reports |
| Fuel | Fuel level, tank capacity, use per lap and laps remaining. Litres show as gallons with imperial units | 420 × 200 | All |
| Car damage | Damage per part of the car, when the game provides it | 420 × 360 | Games that report damage |
| ERS | Battery charge, deploy mode, energy used and recovered, and DRS state | 420 × 200 | F1 25 |
| Track map | Track outline with your position. iRacing places your car by lap fraction | 420 × 420 | All |
| G-force | Friction circle for cornering and braking load | 300 × 340 | All |
| Weather | Air and track temperature with rain chance | 420 × 160 | All |
| Distance driven | Distance covered while the widget is open | 420 × 160 | All |
| Recap | Full-screen breakdown of your latest finished session | 1920 × 1080 | All |
| Relative | Nearest cars on track with the gap in seconds | 420 × 260 | F1 25, AC Evo, iRacing |
| Delta | Live delta bar against your best lap | 640 × 80 | All |
| Session | Session type with time or laps remaining | 420 × 120 | F1 25, ACC, AC Evo, iRacing |
| Flags | The flag the game is showing | 420 × 120 | F1 25, ACC, AC Evo, iRacing |

"All" means Forza Motorsport 2023, F1 25, Assetto Corsa Competizione (ACC), Assetto Corsa Evo (AC Evo) and iRacing. Forza Motorsport 2023 does not report other cars' timing, session time or flags, so Relative, Session and Flags are not available there. ACC does not report other cars' timing, so Relative is not available there either. Each widget card on the **Streaming** page lists the games it works for.

A value the game doesn't send shows `—`. A widget the game can't support says it is unavailable.

## Arrange a saved layout

The **Overlay layout** section on the **Game overlay** page holds one layout for all games. Browser sources and on-screen overlays use it.

1. Under **Widget**, pick a widget and select **Add widget**. You can place up to 24, and the same widget more than once.
2. Set **X**, **Y**, **Width** and **Height**. If you have several screens, pick the **Monitor**.
3. Set **Opacity** between 20% and 100% to make a widget see-through.
4. Turn **Enabled** off to hide a widget without deleting it. Select **Remove** to delete it.
5. Select **Save layout**. Select **Discard changes** to go back to the last saved layout.

If you change the layout on another device while you edit, RaceIQ keeps your edits and tells you. Saving replaces the saved layout.

## Overlays on top of your game

Overlays can draw widgets directly over your game, without OBS. This needs **RaceIQ Desktop** on Windows. It is a separate download from the standalone server. See [Install on Windows](../installation/windows.md).

1. Open RaceIQ Desktop and click **Overlays** in the sidebar, then **Game overlay**.
2. Under **On-screen overlays**, select **Start overlays**. The status changes to **Running**.
3. Set your game to **borderless** or **windowed** mode. Overlays can't show over exclusive fullscreen.
4. Switch to your game. Overlays show only while the game is in front, and hide when you alt-tab out.
5. Select **Stop overlays** to close them.

### Edit overlays on screen

1. Turn on **Edit layout** on the **Game overlay** page, or press **Ctrl+Shift+O**. The screen dims and your overlays show even when the game isn't in front.
2. Drag a widget to move it. Drag its corner to resize it.
3. To add a widget, select **Add widget** in the editor panel and pick one from the list.
4. Turn a widget's switch off to hide it, or select the bin icon to remove it.
5. Select **Save** to keep your changes. Select **Discard** to go back to the last saved layout.
6. Select **Done**, or press **Ctrl+Shift+O** or **Alt+F4**, to lock the widgets. **Done** also saves unsaved changes.

Things to know:

- Overlays don't appear in OBS **Game Capture**. To stream them, use **Display Capture**, or add the widgets as browser sources instead.
- If you open the RaceIQ dashboard on another device, the overlay controls still act on the PC that runs RaceIQ, not on that device.
- If the overlays fail to open, you see **Overlay windows failed to open**. Select **Retry**.
- The **Game overlay** page appears only in RaceIQ Desktop on Windows. In a normal browser or the standalone server, the sidebar shows only **Dashboards** and **Streaming** under **Overlays**.

## Streaming from a second PC

If OBS runs on a different computer from RaceIQ, open the RaceIQ dashboard on the streaming PC using RaceIQ's network address, then copy the URLs there. URLs copied on the RaceIQ PC start with `localhost` or `127.0.0.1`, which only work on that PC. See [Can't open the dashboard from another device](../troubleshooting/other-device.md) if it won't connect.

## If you use a dashboard password

Widget URLs work without signing in, so OBS needs no extra setup. The on-screen overlay editor in RaceIQ Desktop still needs you to be signed in.

Anyone who can reach RaceIQ can open a widget URL. Widgets can show your live telemetry, your overlay layout, your session list and session recaps, and track maps. They can't change anything.

## If something goes wrong

- **The widget is empty or says it's waiting for telemetry.** Check that RaceIQ is running and your game is sending telemetry. See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).
- **Standings or Nearby are empty.** They only work in F1 25 races.
- **Overlays don't show over the game.** Switch the game to borderless or windowed mode, and click into the game so it is in front. Overlays hide while another app is in front.
- **The widget has a background or is cut off.** Use the exact size from the table, and don't add custom CSS to the source.

# Stream overlays in OBS

Add live RaceIQ widgets, such as speed, inputs, timing and standings, to your stream. Each widget is a transparent browser source for OBS or Streamlabs.

> The **Streaming** tab is hidden for now, so you can't add new widgets. Widgets already in OBS keep working.

## Before you start

- RaceIQ is running and receiving telemetry from your game. See [Getting started](../getting-started.md#2-connect-your-sim).
- OBS Studio or Streamlabs Desktop is installed.

## Add a widget

1. In RaceIQ, open **Portable** in the sidebar, then the **Streaming** tab.
2. Pick **Speed units**: **Metric (km/h)** or **Imperial (mph)**.
3. Find the widget you want and select **Copy URL**.
4. In OBS, add a **Browser** source and paste the URL.
5. Set the width and height shown on the widget's card, and set the frame rate to **30 FPS**.

Repeat for each widget you want. When you aren't driving, the previews in RaceIQ show **Sample data** so you can see how each widget looks.

## Widgets

| Widget | Shows | Size (px) |
| --- | --- | --- |
| Driving | Speed, gear, RPM, throttle and brake | 640 × 200 |
| Inputs | The last 10 seconds of throttle and brake, plus live bars | 640 × 260 |
| Timing | Current lap, lap time, race position and delta to your best lap | 640 × 120 |
| Standings | Race order with gaps to the leader (F1 25 only) | 420 × 900 |
| Nearby in race order | You plus up to two cars ahead and behind in race order (F1 25 only) | 420 × 220 |
| Car damage | Damage per part of the car, when the game provides it | 420 × 360 |
| Distance driven | Distance covered while the widget is open | 420 × 160 |

A value the game doesn't send shows `—`.

## Streaming from a second PC

If OBS runs on a different computer from RaceIQ, open the RaceIQ dashboard on the streaming PC using RaceIQ's network address, then copy the URLs there. URLs copied on the RaceIQ PC start with `localhost` or `127.0.0.1`, which only work on that PC. See [Can't open the dashboard from another device](../troubleshooting/other-device.md) if it won't connect.

## If you use a dashboard password

OBS needs to sign in once:

1. Temporarily set the browser source URL to the RaceIQ sign-in page, for example `http://127.0.0.1:3117/login`.
2. Right-click the source, choose **Interact**, and enter your dashboard password.
3. Set the URL back to the widget URL.

The sign-in lasts 30 days, or until you change the password.

## If something goes wrong

- **The widget is empty or says it's waiting for telemetry.** Check that RaceIQ is running and your game is sending telemetry. See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).
- **Standings or Nearby are empty.** They only work in F1 25 races.
- **The widget has a background or is cut off.** Use the exact size from the table, and don't add custom CSS to the source.

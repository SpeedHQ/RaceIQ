# No telemetry in RaceIQ

RaceIQ only records while you are on track. Start a driving session, not a menu or replay, then check the steps for your game.

## Forza Motorsport and F1 25 (UDP)

UDP telemetry works on Windows, macOS, Linux and Docker. Both games only send data during an active session, not from menus or replays.

### Forza Motorsport

1. Open **Settings → Gameplay & HUD**.
2. In **UDP Race Telemetry**, set **Data Out** to **On**.
3. Set **Data Out IP Address**:
   - Same PC as RaceIQ: `127.0.0.1`
   - Console, another PC, or Docker: the **local network IP** of the machine running RaceIQ, for example `192.168.1.20`
4. Set **Data Out IP Port** to `5301`.
5. Set **Data Out Packet Format** to **Car Dash**.
6. Allow UDP port `5301` through the firewall on the machine running RaceIQ.

### F1 25

1. Open **Settings → Telemetry Settings**.
2. Set **UDP Telemetry** to **On**.
3. Set **UDP Broadcast Mode** to **Off** (unicast).
4. Set **UDP IP Address**:
   - Same PC as RaceIQ: `127.0.0.1`
   - Console, another PC, or Docker: the **local network IP** of the machine running RaceIQ, for example `192.168.1.20`
5. Set **UDP Port** to `5301`.
6. Set **UDP Send Rate** to **60 Hz**.
7. Set **UDP Format** to **2025**, or **2026** when playing the F1 2026 Season Pack.
8. Allow UDP port `5301` through the firewall on the machine running RaceIQ.

RaceIQ detects F1 automatically, so the same port works for both games. F1 25 sends telemetry during Practice, Qualifying, Sprint and Race sessions.

Is another app already using that telemetry, such as a wheel base or dashboard? Only one app can listen on a port. Use [UDP Forwarder](https://github.com/SpeedHQ/udp-forwarder) to send it to both.

On a console, use a wired connection for both devices if you see gaps.

## ACC, AC EVO, iRacing, Le Mans Ultimate, Automobilista 2

These games share telemetry only with apps on the same Windows PC.

1. Run RaceIQ on the **same Windows PC** as the game. Docker and macOS can't capture these games live.
2. Le Mans Ultimate: turn on **Gameplay → Enable Plugins**.
3. Automobilista 2: set **Shared Memory** to **Project CARS 2**.
4. Get on track. RaceIQ detects the game when you start driving.

### ACC shows no opponents

ACC sends opponents through its broadcasting connection, which can be turned off. Your own driving data works without it.

1. Close ACC.
2. Open `Documents\Assetto Corsa Competizione\Config\broadcasting.json` in a text editor.
3. Set `updListenerPort` to `9000`. The name is spelled this way in the file.
4. Leave `connectionPassword` empty.
5. Save the file, then start ACC and get on track.

Do you need a password for another app? Set the Windows environment variable `ACC_BROADCAST_PASSWORD` to the same password, then restart RaceIQ.

## Still nothing?

- Check that only one copy of RaceIQ is running.
- [Get help](get-help.md). Tell us your game, platform, and how it is connected.

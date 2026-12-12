# No telemetry in RaceIQ

RaceIQ only records while you are on track. Start a driving session, not a menu or replay, then check the steps for your game.

## Forza Motorsport and F1 25 (UDP)

1. In the game's telemetry settings, turn UDP output **on**.
2. Set the IP address:
   - Same PC as RaceIQ: `127.0.0.1`
   - Console, another PC, or Docker: the **local network IP** of the machine running RaceIQ, for example `192.168.1.20`
3. Set the port to `5301`.
4. Allow UDP port `5301` through the firewall on the machine running RaceIQ.

Is another app already using that telemetry, such as a wheel base or dashboard? Only one app can listen on a port. Use [UDP Forwarder](https://github.com/SpeedHQ/udp-forwarder) to send it to both.

On a console, use a wired connection for both devices if you see gaps.

## ACC, AC EVO, iRacing, Le Mans Ultimate, Automobilista 2

These games share telemetry only with apps on the same Windows PC.

1. Run RaceIQ on the **same Windows PC** as the game. Docker and macOS can't capture these games live.
2. Le Mans Ultimate: turn on **Gameplay → Enable Plugins**.
3. Automobilista 2: set **Shared Memory** to **Project CARS 2**.
4. Get on track. RaceIQ detects the game when you start driving.

## Still nothing?

- Check that only one copy of RaceIQ is running.
- [Get help](get-help.md). Tell us your game, platform, and how it is connected.

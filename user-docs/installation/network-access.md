# Dashboard access and security

Choose who can open your RaceIQ dashboard: only this PC, other devices on your network, or devices on your Tailscale network.

New installs are only reachable from the PC running RaceIQ. Telemetry recording keeps working whatever you choose here.

## Protect the dashboard with a password

When the dashboard is reachable from other devices, anyone who can open it can read and change your data and settings and use your AI chat. Turn on a password before you share it.

1. Open **Settings → Access & security**.
2. Turn on password protection and enter a password (at least 8 characters).
3. Save.

To sign in, enter the password. There is no username. You stay signed in for up to 30 days. Changing the password signs out every device.

Stream overlay widgets don't need the password. Anyone who can reach RaceIQ can view live telemetry, your session list and session recaps, and track maps through them. See [Stream overlays in OBS](../guides/streaming-overlays.md#if-you-use-a-dashboard-password).

## Open the dashboard on a phone, tablet or another PC

1. Open **Settings → Access & security**.
2. Under the listening addresses, select your PC's **LAN** address.
3. Save and restart RaceIQ.
4. On the other device, either scan the QR code under **Open on another device** or open the copied link, for example `http://192.168.1.20:3117`.

Both devices must be on the same network. If the page does not load, see [Can't open the dashboard from another device](../troubleshooting/other-device.md).

The HUD catalogue uses the same addresses. If your PC has several, choose the one the viewing device can reach.

## Use Tailscale

Select your PC's **Tailscale** address in **Settings → Access & security**, save and restart. Any device already in your tailnet can then open the dashboard at that address.

## Use a custom domain or tunnel

To reach RaceIQ from outside your home, put a tunnel in front of it, such as [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/):

1. Point the tunnel at RaceIQ on this PC (`http://localhost:3117`) and allow WebSockets.
2. Turn on password protection.
3. If the browser-origin whitelist is on, add the tunnel's public address (see below).

Always use HTTPS or an encrypted tunnel on networks you do not trust.

## Browser-origin whitelist (optional)

The whitelist limits which web addresses browsers can use to reach RaceIQ. It is off by default, and most people can leave it off. It does not replace a password.

To turn it on:

1. Open **Settings → Access & security** and turn on **Browser-origin whitelist**.
2. Under **Browser origins for MagicDNS or Cloudflare Tunnel**, add each extra address you use, one per line, for example `https://raceiq.example.com` or `http://my-pc.tailnet.ts.net:3117`. Include `http://` or `https://` and any port, but no path.
3. Save and restart RaceIQ.

Addresses you selected as listening addresses are allowed automatically.

## Settings that are locked

If a setting shows it is controlled by an environment variable, such as `SERVER_PASSWORD`, `SERVER_HOST`, `SERVER_PORT` or `SERVER_ALLOWED_ORIGINS`, RaceIQ was started with that override. Remove the variable and restart RaceIQ to change the setting here.

## Forgot your password?

See [Forgot dashboard password](../troubleshooting/forgot-password.md).

# Can't open the dashboard from another device

Work through these in order. Each one fixes a common cause.

1. **Is a LAN address selected?** New installs only listen on the PC itself. Open **Settings → Access & security**, select your LAN address, save, and **restart RaceIQ**. Changes only apply after a restart.
2. **Are you using the right address?** Copy the link or scan the QR code under **Open on another device**. Don't type `localhost` or `127.0.0.1` on the other device, because those addresses point to that device itself.
3. **Are both devices on the same network?** Phones on mobile data or a guest Wi-Fi network can't reach your PC.
4. **Is the firewall blocking it?** Allow RaceIQ (TCP port `3117`) through Windows Firewall on the PC running RaceIQ.
5. **Does the page load but you can't sign in?** Enter the dashboard password. There is no username. If you forgot it, see [Forgot dashboard password](forgot-password.md).
6. **Did you turn on the browser-origin whitelist?** Add the exact address you use, such as `https://raceiq.example.com`, in **Settings → Access & security**, then restart.

On Docker, the dashboard port must be published on the host's LAN address, not `127.0.0.1`. See [Run with Docker](../installation/docker.md#open-the-dashboard-from-other-devices).

Still stuck? [Get help](get-help.md).

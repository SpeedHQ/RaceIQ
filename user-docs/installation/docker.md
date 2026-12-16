# Run with Docker on Linux

Run RaceIQ as a container on a Linux machine or home server. You get the full dashboard, imports and analysis.

> **The Docker container only records UDP telemetry, on both Windows and Linux hosts.** It can record games that send UDP packets over the network, such as Forza Motorsport and F1 25. Live capture from ACC, AC EVO, iRacing, Le Mans Ultimate and Automobilista 2 reads Windows shared memory and needs the [Windows app](windows.md).

## Before you start

- Docker Engine that can run `linux/amd64` images.

## Install

1. Pull the image and start the container:

   ```bash
   docker pull ghcr.io/speedhq/raceiq:latest
   docker run --detach --name raceiq --restart unless-stopped \
     --publish 127.0.0.1:3117:3117/tcp \
     --publish 5301:5301/udp \
     --volume raceiq-data:/data \
     ghcr.io/speedhq/raceiq:latest
   ```

2. Open <http://localhost:3117> on the same machine.
3. Choose whether to protect the dashboard with a password.

The dashboard is only reachable from the machine itself until you finish step 3. Someone else who opens an unconfigured dashboard could claim it.

Your recordings and settings live in the `raceiq-data` volume. Keep it when you replace the container. You do not need `--privileged`, `--user root` or `sudo`.

## Connect your sim

In Forza Motorsport or F1 25, send UDP telemetry to the **Docker host's IP address**, port `5301`. Do not use `127.0.0.1` unless the game runs on that same machine.

## Open the dashboard from other devices

Recreate the container with the dashboard port published on your LAN address instead of `127.0.0.1`, for example `--publish 192.168.1.20:3117:3117/tcp`. Keep the same `--volume`. Turn on password protection first. See [Dashboard access and security](network-access.md).

## Update

Pull the new image and recreate the container with the same volume:

```bash
docker pull ghcr.io/speedhq/raceiq:latest
docker rm --force raceiq
docker run --detach --name raceiq --restart unless-stopped \
  --publish 127.0.0.1:3117:3117/tcp \
  --publish 5301:5301/udp \
  --volume raceiq-data:/data \
  ghcr.io/speedhq/raceiq:latest
```

To stay on one version, use a version tag instead of `latest`, for example `ghcr.io/speedhq/raceiq:0.17.1`.

## Change ports

Change only the host side of each mapping. This serves the dashboard on `8080` and listens for telemetry on `6301`:

```bash
docker run --detach --name raceiq \
  --publish 8080:3117/tcp \
  --publish 6301:5301/udp \
  --volume raceiq-data:/data \
  ghcr.io/speedhq/raceiq:latest
```

Point your game at the new UDP port. If you use an `--env-file`, keep it when you recreate the container.

## Forgot your password?

See [Forgot dashboard password](../troubleshooting/forgot-password.md#docker).

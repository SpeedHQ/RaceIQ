# Docker image publishing

Maintainer workflows for the `ghcr.io/speedhq/raceiq` image. Users install with the [Docker guide](../../user-docs/installation/docker.md).

## Roll back `latest`

Open **Actions → Roll Back Docker Image → Run workflow** and enter either the version (`0.17.0`) or release tag (`v0.17.0`). The workflow retargets `latest` to the existing immutable version image; it does not rebuild the image or change the version tag.

Users then recreate their container with the normal update commands. The named volume remains intact.

## Publish a branch image

Open **Actions → Publish Docker Image → Run workflow** and set:

- **Image version tag:** for example `0.0.1`
- **Branch or ref:** the branch to build, for example `Snazzie/docker`
- **Also move latest tag:** disabled for isolated testing

The workflow publishes `ghcr.io/speedhq/raceiq:<tag>` from the selected ref. Enable `latest` only when intentionally promoting a test image.

## Image defaults

The image runs as unprivileged user `bun`, stores state in `/data`, and sets `SERVER_HOST=0.0.0.0`, `SERVER_PORT=3117`, `UDP_PORT=5301` and `DATA_DIR=/data`. The bind override controls interfaces inside the container; Docker's published address controls host exposure. The health check probes the public login/setup shell and does not require a browser session.

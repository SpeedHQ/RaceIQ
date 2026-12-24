# AMS2 car thumbnails

RaceIQ includes one WebP thumbnail per AMS2 car at `cars/<catalogue-car-id>.webp` in this directory. The numeric ID comes from `packages/game-ams2-metadata/src/cars.json`.

The 264 committed thumbnails cover all 260 cars in the current catalogue plus four reviewed AMS2 1.7 cars pending in PR #666:

- `347681398` — McLaren MP4/16
- `683675063` — McLaren MP4/20
- `700452682` — McLaren MP4/23
- `1735450360` — McLaren MP4/5

Those four files are ready for their catalogue entries when PR #666 merges.

The car catalogue shows a car's thumbnail when its file exists and falls back to the existing text-only card when it is missing. Images are served through `/api/ams2-assets/cars/<id>`; arbitrary file paths are rejected.

Production builds copy these images to `dist/data/games/ams2/cars/` with the existing asset-copy step, and the Windows installer, Linux AppImage, and desktop bundles include that packaged data. Keep the original game files untouched.

## Licensing

The thumbnails are extracted from official Automobilista 2 game files and remain the property of Reiza Studios and their respective rights holders. They are included in RaceIQ with maintainer approval and are not covered by RaceIQ's AGPL-3.0 license.

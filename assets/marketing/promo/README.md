# RaceIQ promo video

Everything needed to render both videos is in this folder. Output goes to the gitignored `tmp/promo/`.

## Render

```bash
node assets/marketing/promo/render.mjs
```

Needs `ffmpeg` and Node 22.15 or newer. Works on macOS and Windows. Writes `raceiq-promo.mp4` (Heart on Red) and `raceiq-promo-redline.mp4`, each with a `-1080p`, a `-3mb` and a `-discord` (AV1, under 10 MB) copy.

| Path | Contents |
| --- | --- |
| `STORYBOARD.md` | Scenes, times and captions. Change this first |
| `cut.mjs` | Shots, times, captions and camera moves. Edit this to change the cut |
| `build.mjs` | Encodes the shots and writes the page |
| `mix.mjs` | Music and voice mix |
| `clips/` | Recorded app footage |
| `music/`, `voices/` | Songs, Redline's separated vocals, spoken lines |
| `art/`, `static/` | Illustrations, font, animation library |
| `record/`, `demo-data/` | Scripts and data for filming new clips |

## Film a clip again

```bash
node assets/marketing/promo/record/start.mjs
node assets/marketing/promo/record/replay3d.mjs full h7
```

New clips land in `tmp/promo/work/clips80/`. Copy the ones you want into `clips/`. A re-filmed clip looks the same but is not byte-identical, because it records a live browser.

| Script | Clips |
| --- | --- |
| `replay3d.mjs full <names>` | 3D car shots |
| `compare.mjs full` | `cq1` to `cq6` |
| `insights.mjs full` | `ins97` |
| `suspension.mjs full`, `data-panel.mjs full` | `susE`, `dspinM` |
| `app-pages.mjs <name>` | Home, tracks, pace, sessions, driver, cars |
| `experiments.mjs` | `apply1`, `apply2` |
| `voice-chat.mjs full` | `voice96` |
| `overlays.mjs` | `ov80-*` |

Both songs were made with Suno. Confirm the commercial rights before publishing.

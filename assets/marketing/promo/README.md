# RaceIQ promo video

Everything needed to render both videos is in this folder. Output goes to the gitignored `tmp/promo/`.

## Render

```bash
bash assets/marketing/promo/render.sh
```

Needs `ffmpeg`, `uv` and `npx`. On Windows, run it in Git Bash. Writes `raceiq-promo.mp4` (Heart on Red) and `raceiq-promo-redline.mp4`, each with a `-1080p` and a `-3mb` copy.

| Path | Contents |
| --- | --- |
| `STORYBOARD.md` | Scenes, times and captions. Change this first |
| `build.py` | Timeline, cuts, captions and camera moves |
| `mix.py` | Music and voice mix |
| `clips/` | Recorded app footage |
| `music/`, `voices/` | Songs, Redline's separated vocals, spoken lines |
| `art/`, `static/` | Illustrations, font, animation library |
| `record/`, `demo-data/` | Scripts and data for filming new clips |

## Film a clip again

```bash
bash assets/marketing/promo/record/start.sh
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

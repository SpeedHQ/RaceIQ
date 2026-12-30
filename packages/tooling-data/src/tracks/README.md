# Track scripts

Track curation, migration, and coverage commands. These scripts write track facts, per-game segment geometry and track SVGs. That data belongs to [raceiq-game-packs](https://github.com/SpeedHQ/raceiq-game-packs): set `RACEIQ_GAME_PACKS_DIR` to a clone before you write; without it, every writing command except `tracks:birds-eye` stops.

## Commands

| Command | Purpose | Main output |
|---|---|---|
| `bun run tracks:segments --track <slug> [--game <id>] [--write]` | Detect and align curated corner segments | `packages/game-<id>-metadata/assets/catalog/tracks/<slug>-segments.json` and track meta when `--write` |
| `bun run tracks:birds-eye --game <id> [--track <picture name>] [--out <raceiq-game-packs checkout>] [--url <dev client>]` | Photograph each track of an installed game from above. AC EVO circuits are drawn with everything the game places, in 4 × 4 parts. Needs the game installed and `bun run dev` running | `<id>/public/track-birds-eye/<id>/*.webp` and `index.json` in the `--out` checkout; without `--out`, the same files below `packages/game-<id>/assets` |
| `bun run tracks:coverage [--write]` | Render curation ledger; `--verify` records human verification | `docs/contributing/track-curation.md` when `--write` |
| `bun run packages/tooling-data/src/tracks/migrate-track-meta.ts [--track <slug>] [--write]` | Convert legacy per-game meta into facts and geometry | `packages/shared/data/tracks/meta/*.json`, per-game `*-segments.json` |
| `bun run packages/tooling-data/src/tracks/migrate-variant-corner-names.ts [--write]` | Copy conservative parent-layout corner names to unnamed variants | Updated `packages/shared/data/tracks/meta/*.json` with `--write` |
| `bun run packages/tooling-data/src/tracks/snapshot-track-guides.ts` | Capture guide API golden output | JSON on stdout |
| `bun run apps/backend/scripts/tracks/verify-unknown-track-fix.ts` | Inspect one local AC Evo unknown-track capture | Diagnostic stdout; reads fixed local download path |

## Input/output boundaries

- Read legacy metadata, curated facts, game roster CSVs, and guide modules.
- Write only track curation artifacts and explicitly requested migration outputs.
- `migrate-track-meta.ts` defaults dry-run; migration helpers split input/merge, identity, segment voting, TrackFacts layout, and file orchestration responsibilities.
- `track-coverage.ts` keeps importable helpers (`parseVerifyTarget`, marker constants, and splice functions) separate from CLI execution.
Curated game data and external imports belong in game domains. Shared normalization belongs in `packages/shared/`, not ad hoc script aliases.

## Focused verification

- Run `bun run tracks:segments --track <slug>` and inspect dry-run alignment output before `--write`.
- Run `bun run tracks:coverage` and confirm ledger tables render; use `--write` only after review.
- Run migration commands without `--write` first; inspect conflict and dormant-layout reports.

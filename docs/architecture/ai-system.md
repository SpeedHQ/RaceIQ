# AI system

The AI system uses Mastra agents backed by configured Gemini, OpenAI, or local-compatible providers with streaming and prompt caching.

**Agents** (`apps/backend/src/ai/agents.ts`):
- Lap Analyst — single-lap breakdown with corner-by-corner analysis
- Compare Engineer — head-to-head lap comparison (inputs-focused)
- Chat Agent — interactive Q&A about laps and comparisons
- Race Engineer (`packages/assistant/src/mastra/agents/setup-engineer.ts`, id `setup-engineer`) — owns the CAR in an experiment; the only agent with `apply_changes`
- Driver Coach (`packages/assistant/src/mastra/agents/driver-coach.ts`, id `driver-coach`) — owns the DRIVER in an experiment; the only agent with `record_drill`

The experiment chat picks between the last two by `experiments.focus` via
`sessionAgentForFocus()` — a switch over a column the driver set, not a
coordinator agent inferring a route. Both share one session thread
(`tune-session-<id>`) so switching focus mid-conversation keeps its history,
and neither can do the other's job because the tool is simply not on it.
There is deliberately no agent-to-agent consult: handover is the driver
flipping focus. See [Experiment focus](#experiment-focus).

**Prompt files** (`packages/backend-core/ai/`): `analyst-prompt.ts`, `chat-prompt.ts`, `compare-engineer.ts`, `compare-chat-prompt.ts`, `inputs-compare-prompt.ts`, `corner-data.ts`, `format-tune.ts`

**Mastra directories** (`packages/assistant/src/mastra/` agent definitions and evals; `apps/backend/src/mastra/` tool wiring + the `mastra` instance) (LibSQL default store + DuckDB observability). In dev it is mounted **in-process** onto the RaceIQ Hono app under `/studio-api` (see `apps/backend/src/runtime/dev-studio.ts`), so the server is the sole DuckDB writer and `bun run mastra:studio` reads its real traces over HTTP — no second `mastra dev` process, no DuckDB file lock. Excluded from the prod binary via `NODE_ENV` gating.

## Experiment focus

An experiment has a **focus** — what it is currently varying — and the driver
switches it mid-session from the workspace header (fix the balance, then work
on braking, same experiment).

| Level | Column / field | Values | Mutable? |
|-------|----------------|--------|----------|
| Experiment mode | `experiments.focus` | `car` \| `driver` | **Yes** — switchable any time |
| Arm | `experiment_versions.kind` | `setup` \| `drill` | No — fixed at creation |
| One change inside an arm | `TestChange.kind` (`packages/shared/racing/experiments/types.ts`) | `setup` \| `drill` | No |

⚠️ **The three levels deliberately do NOT share a vocabulary.** Keep mode as
`car`/`driver`; source of truth is `packages/shared/racing/experiments/focus.ts`
(`versionKindForFocus`, `focusForVersionKind`, `headlineMetricForVersionKind`).

**Focus decides the NEXT arm; it never rewrites arms already recorded.**
Switching to `driver` does not turn prior versions into drills. Each arm is
judged on its own metric: setup arm → best lap, drill → lap-time spread.

**Focus ledger** — every switch is appended to `experiment_focus_events`
(append-only; a no-op re-select writes nothing) with `from_version_id`, the head
at the moment of the switch, so the version tree can mark where each era began.
Surfaced by `FocusTimeline` in the History panel and an era badge in
`VersionGraph`.

Migrations: **v39** adds the column + ledger, **v40** normalises databases that
ran v39 before the `car`/`driver` rename.

**Caching**: Analysis results cached in DB (`lapAnalyses` for single laps, `compareAnalyses` for lap pairs with a `kind` discriminator).

## Evaluators

Lap Analyst and Compare Engineer outputs are gated by deterministic scorers under `packages/assistant/src/mastra/evals/scorers/`. The eval harness runs real fixture laps through an eval-only agent (pinned to `google/gemini-3-flash`), scores the output, and fails the build if any score drops below its threshold in `packages/assistant/src/mastra/evals/index.ts::SCORER_THRESHOLDS`.

**Scorers (all deterministic, no LLM judge):**
- `output-shape` — analyst output parses against `AnalystOutputSchema` (`packages/game-sdk/src/ai/schemas.ts`). Threshold 1.0.
- `corner-coverage` — fraction of the fixture's expected slowest corners mentioned. Threshold 0.7.
- `numeric-grounding` — fraction of `tuning[]` entries citing a concrete number-with-unit. Threshold 0.8.
- `unit-consistency` — metric fixtures must not leak imperial units, and vice versa. Threshold 1.0.
- `compare-directionality` — compare output correctly names the faster lap. Threshold 0.9.
- `chat-freeform-shape` — chat output is non-empty, cites real corners, no hallucinated corner names. Threshold 0.8.
- `drill-quality` — a Driver Coach drill is LOCATED (0.3), ACTIONABLE (0.3), SINGULAR (0.3), and CONCRETE (0.1). Threshold 0.75.

**Schema source of truth:** every game adapter prompt (FM, F1, ACC, AC Evo) renders its JSON output shape via `renderAnalystSchemaForPrompt()` from `packages/game-sdk/src/ai/schemas.ts`, so the scorer and the model's instructions stay in lockstep. Per-game prompts still own their own category guidelines and domain rules, but the shape is centralised.

**Running evals:**
```
bun run test:ai                  # runs test/ai-quality.test.ts
bun run ai:baseline              # snapshots scores to packages/test-fixtures/ai-fixtures/baselines/<sha>-<model>.json
```

Both commands require `GEMINI_API_KEY` (or `GOOGLE_GENERATIVE_AI_API_KEY`); they skip cleanly when absent so forks and fresh clones don't flake.

**Adding a fixture:** see `packages/test-fixtures/ai-fixtures/README.md`. In short: export a real lap via `bun run laps:export --ids <id> -o packages/test-fixtures/ai-fixtures/packets/<id>.zip`, then add a matching JSON under `packages/test-fixtures/ai-fixtures/laps/` with an `expected` block pinning _signals_ (corner names, faster lap, setup direction) — not a reference answer. Signals survive prompt iteration; reference answers do not.

**CI:** AI evals are local-dev only. Not gated in CI and not required before shipping.

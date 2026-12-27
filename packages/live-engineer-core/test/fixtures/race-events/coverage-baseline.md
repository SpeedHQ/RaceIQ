# Race Engineer trigger coverage baseline

Line coverage of the pre-refactor trigger files (`0ee5a840e`) under
`bun test --coverage packages/live-engineer-core/test apps/backend/test/integration/routes/engineer-recording-presets.test.ts`.

| File | Lines | Uncovered |
|---|---|---|
| `race-events/detectors/{session,car-health,conditions,race-control,strategy}.ts` (formerly `race-engineer-triggers/player/*.ts`) | 100% | none |
| `race-events/detectors/opponents.ts`, `race-events/games/*/opponents.ts` (formerly `race-engineer-triggers/opponents/*.ts`) | 100% | none |
| `race-events/frame.ts`, `contracts.ts`, `status.ts`, `detectors/strategy.ts` (formerly `race-engineer-triggers/*`) | 100% | none |
| `race-events/detector.ts` (formerly `race-engineer-triggers/catalog.ts`) | 97.22% | 203: membership-mismatch throw, unreachable while the catalog matches the event list; 273: `accParity === "unavailable"` branch, no catalog entry sets it |
| `race-events/common.ts` | 66.67% | 11-13: object-value branch of `equal`, no trigger compares object values |

Bun reports line and function coverage only; branches are pinned by the fire/silent
fixture pairs in `*.fixtures.test.ts`.

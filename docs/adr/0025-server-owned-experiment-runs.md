---
status: accepted
---
# The server owns experiment runs and stores each version's setup

An open workspace page currently decides whether laps join an experiment. Closing the page stops recording, and laps are not checked against the experiment's game, car or track. Versions refer to a setup file by path, so overwriting that file changes what an old result appears to describe.

Decision: the server stores one explicit run and applies its state when each lap is saved. A lap joins only when game, car and exact track layout match. The page, overlay and Race Engineer read the same run state. Each setup version also keeps a copy of its file. Because the loaded setup cannot be read from the game, the driver confirms it before laps count toward a version.

Rationale: a run must continue while the driver is in the game, and several surfaces must show the same count. Stored copies keep old comparisons true.

Alternatives: keeping page activation and adding lap checks would still lose laps when the page closes. Starting runs automatically could collect laps the driver did not mean to test. Storing only a file hash would reveal a changed file but could not restore it.

Consequences: page activation is removed for every game with experiments, a database migration is required, and drivers take one extra step after loading a setup.

Plan: [Contract](../plans/ac-evo-experiments-contract.md), [backend](../plans/ac-evo-experiments-backend-plan.md), [UI](../plans/ac-evo-experiments-ui-plan.md)

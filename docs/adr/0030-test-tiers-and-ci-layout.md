---
status: accepted
---
# Keep one test layout, one way to select tests and one CI result

## Context

Pull request CI took a median of 44.5 minutes and `main` was often red. The causes were structural: tests in the wrong suite, test files that no job ran, several hand-written lists that decided which tests to run, browser tests for things that need no page, and failures caused by slow machines. The [test speed plan](../plans/test-iteration-speed-plan.md) fixed these one by one. Nothing in a single change shows that it brings one of them back, so the rules need one place.

## Decision

### Where a test lives

1. A test lives in the workspace of the code it checks. Its folder decides its tier and its job: `test/unit`, `test/integration`, `test/recording` or `test/e2e`. The [tier rules](../contributing/testing.md) decide which folder.
2. A check goes in the cheapest tier that can catch the fault. A browser test covers only the happy path of a main user journey. Regressions, edge cases and error paths are unit tests, or integration tests when the fault needs real parts connected.
3. The smoke suite has at most 12 scenarios and runs against the compiled app.
4. A new feature is a workspace with its own `test/e2e`. `apps/e2e` gets no new feature specs.

### What decides which tests run

5. Turbo's package graph and task inputs decide. A package that needs another package declares it in `package.json`.
6. No code or list picks single test files, for CI or for local runs. Turbo's cache keeps repeated runs short.
7. No browser test task lists files of other workspaces. Feature specs depend on their package, and app specs depend on the whole app. The remaining `*:impact` tasks decide only whether the build, desktop and screenshot jobs run.
8. When the comparison is impossible, everything runs.

### How CI is laid out

9. The plan job selects the work once. Fast checks, integration jobs, smoke and browser jobs then start as early as their real inputs allow.
10. Integration work is split by recorded time. Browser features are packed onto runners by recorded time, and each feature keeps its own process, server and database.
11. `CI result` compares every job with the plan. A selected job that did not run counts as a failure. It is the one check that must be required on `main`.
12. Recording tests run on `main`. Desktop jobs run when desktop code or packaging changes.
13. Every Linux CPU type needs its own saved package cache, so at least one job that runs on each type has to save it.

### How a test may behave

14. No retry, skip or longer time limit to make a red test green. Find the cause first.
15. A test waits for a state, not for a time. A limit covers only the step it names; process startup has its own limit.
16. Before a test is removed or merged, the fault it protects against is put into the product and another test must catch it. The result goes into the [verdicts](../plans/test-e2e-verdicts.csv).

## What enforces it

|Rule|Enforced by|
|---|---|
|1|`bun run test:shards`, before every commit and in CI, fails for a test or spec that no suite runs|
|1, 2|The unit guard fails a unit test that opens a database, socket, process or file|
|7|`bun run test:shards` fails for a new `*:impact` task, and for a browser test task that lists files of other workspaces|
|8, 11|The tests of the CI plan and of `CI result`|
|2, 3, 4, 5, 6, 9, 10, 12 to 16|Review. No check covers these|

Rule 11 does not block a merge until an admin makes `CI result` a required check.

## Consequences

- Changing a widely used package runs many suites. The answer is a smaller or better placed dependency, not a new selection list.
- The first local integration run after such a change takes longer than with file selection. Repeated runs come from the cache.
- Any change to the app itself runs every browser project. Over 40 `main` commits, replacing the lists added 2.5% browser time.
- Speed depends on free runners. Time targets and measurements stay in the plan, not here.

## Relation to earlier decisions

- [0015](0015-e2e-aware-package-extraction.md) still explains feature workspaces. Rules 5 and 7 replace its separate impact selection tasks.
- [0016](0016-task-level-affected-verification.md) still explains selection before provisioning. This record replaces its hand-written ownership of browser projects.

Plan: [Test tiers, CI critical path and test audit](../plans/test-iteration-speed-plan.md) and its [steps](../plans/test-iteration-speed-steps.md)

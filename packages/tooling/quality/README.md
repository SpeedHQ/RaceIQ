# Quality Scripts

Capture and compare quality/performance measurements and exercise update installation.

| Command                                                                                                                                                                                                          | Purpose                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `bun apps/backend/scripts/quality/ai-baseline.ts`                                                                                                                                                                             | Run AI evaluation fixtures and write a SHA/model baseline under `packages/test-fixtures/ai-fixtures/baselines`. Requires Gemini API credentials. |
| `bun apps/backend/scripts/quality/bench-compare.ts <base-1.json> <current-1.json> ... [--median-threshold=10] [--retained-heap-threshold=10] [--max-cpu-error=3] [--max-retained-heap-error=5] [--bootstrap-samples=10000] [--expect-suites=replay,pipeline] [--title=<heading>] [--fail-on-regression]` | Compare the metrics of paired reports with deterministic hierarchical confidence intervals. Metrics the base does not have show as `NEW`, and metrics the base failed to collect as `NO BASE`; metrics and suites that were not collected are named in a warning. |
| `bun packages/tooling/quality/run-bench-ci.ts --base=<path> --current=<path> --reports=<path>` | Run local/CI counterbalanced replay and pipeline benchmark rounds and write paired JSON/Markdown artifacts. |
| `bun run bench:replay-io [--output=<path>]`                                                                                                                                                                      | Run isolated end-to-end replay I/O benchmark with temporary SQLite state and report Mitata samples.                            |
| `bun packages/tooling/quality/test-updater.ts`                                                                                                                                                                            | Build/reuse local installer and start dev server with forced-update variables.                                                 |

Inputs: AI credentials and fixtures, same-machine Mitata JSON result files, two RaceIQ checkouts for counterbalanced replay runs, or local package/installer state. Outputs: baseline JSON, paired benchmark JSON/Markdown, markdown on stdout, or update-test process logs/status.

Install dependencies in both checkouts before counterbalanced replay runs. The runner stages the same harness in each checkout's layout and translates imports only in a legacy base copy, so base measurements continue to execute base-local production modules. Current workspace imports remain unchanged.

Boundary: measurement and local verification workflows only. Scripts do not own production builds, test fixtures, benchmark generation, or release publication.

Focused verification: run benchmark comparison with representative JSON pairs and threshold/failure flags; run AI baseline only with configured credentials; run updater with Inno Setup available.

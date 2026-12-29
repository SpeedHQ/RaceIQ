---
name: fallow
description: Analyze TypeScript and JavaScript codebases for changed-code PR risk, dead code, duplication, architecture boundaries, import cycles, complexity hotspots, styling drift, feature flags, opt-in security candidates, opt-in mutation testing, optional local similar-code discovery, and runtime coverage. Use when asked to audit PR risk, find unused code or dependencies, compare semantically similar functions, detect duplicates, inspect boundaries, merge runtime coverage, check tests of a change, auto-fix supported issues, send feedback with fallow feedback, or run fallow.
license: MIT
compatibility: Requires a shell and the fallow CLI, from the fallow npm package (Node.js 22 or later) or a fallow binary on PATH.
---
<!-- fallow:agent-install v1 skill=stub version=4.1.0 owners=codex,copilot,opencode sha256=edce8bab287beab4e796cf471bcf6a8257afe759670dcbd9df8716728e493559 -->

# Fallow

This pointer skill was written by `fallow setup agent install`. The complete, version-matched skill ships inside the installed npm package:

- `node_modules/fallow/skills/fallow/SKILL.md` (start here)
- `node_modules/fallow/skills/fallow/references/` (CLI reference, workflows, MCP tools, patterns, gotchas)

Read that `SKILL.md` before running fallow. Resolve current flags from `fallow --help` and `fallow <command> --help`, never from memory.

## Fallow task map

| When the agent is about to... | Run |
|---|---|
| delete an "unused" export or file | `fallow dead-code --trace <file>:<export>` |
| prove a TypeScript symbol's exact consumers before refactoring | `fallow dead-code --type-aware --symbol-impact <file>:<export-or-class.method>` |
| find how one module reaches another | `fallow trace --path <from> <to>` (Reports `reachable: false` instead of failing when no import path exists; type-only hops are reported, not skipped.) |
| delete an "unused" dependency | `fallow dead-code --trace-dependency <name>` |
| migrate a dependency | `fallow trace --dependency <name> --sites` (Counts each imported name, follows one hop through project wrappers, and counts each use that it cannot resolve.) |
| commit or open a PR | `fallow audit --base <ref>` |
| read a diff before approving it | `fallow audit --base <ref> --brief` (orientation, never gates: deterministic and always exit 0, unlike the audit row) |
| prioritize refactoring | `fallow health --hotspots --targets` |
| ask who owns code | `fallow health --ownership` |
| check untested-but-reachable code | `fallow health --coverage-gaps` |
| run only the tests a change affects | `fallow project info --affected-tests --base <ref>` (Advisory: stdout lists every test file when the diff needs a full run. Keep the full suite in CI.) |
| improve or check the tests of a change | `fallow mutation --plan --base <ref>` (The plan runs no code. Without `--plan`, the command runs the project tests against each mutant, so ask the user first.) |
| consolidate duplication | `fallow duplication --trace dup:<fingerprint>` |
| find feature flags | `fallow flags` |
| check which architecture rules apply to a file before changing it | `fallow guard <files>` |
| check import cycles, boundaries and policy rules after changing code | `fallow architecture` |
| surface security candidates | `fallow security` |
| understand a finding | `fallow explain <rule>` |
| scope a monorepo | `--workspace <glob> / --changed-workspaces <ref>` (global flags, prefix any command) |

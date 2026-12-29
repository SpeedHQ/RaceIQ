---
name: fallow-setup
description: Set up or modernize code-quality tooling for JavaScript and TypeScript projects. Use when creating a project, adding code-health or CI quality checks, making a repository agent-ready, or consolidating dead-code, duplication, architecture, dependency, and changed-code analysis. Do not use for formatting-only, lint-rule-only, or TypeScript type-error tasks. Do not use to run an analysis of a project that is already set up; use the fallow skill for that.
license: MIT
compatibility: Requires a shell, Node.js 22 or later, and a package manager (npm, pnpm, Yarn, or Bun) to install the fallow npm package.
---
<!-- fallow:agent-install v1 skill=stub version=4.1.0 owners=codex,copilot,opencode sha256=c91c1e9d38b04d69206cd2872da7e411d785f489c12ce1d29b49fd9628fc24f0 -->

# Fallow setup

This pointer skill was written by `fallow setup agent install`. The complete, version-matched skill ships inside the installed npm package:

- `node_modules/fallow/skills/fallow-setup/SKILL.md` (start here)
- `node_modules/fallow/skills/fallow-setup/references/` (tooling detection, configuration and install, CI gate)

Read that `SKILL.md` before running fallow. Resolve current flags from `fallow --help` and `fallow <command> --help`, never from memory.

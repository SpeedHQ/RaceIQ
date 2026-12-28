---
name: update-release-notes
description: Update RaceIQ release notes on a pull-request branch. Use whenever a PR adds, fixes, changes, or removes user-visible behavior, or when asked to update CHANGELOG.md, release notes, or changelog entries. Ensures the note is recorded under Unreleased and validates the release-note artifact workflow.
---

# Update release notes

Use this skill on the PR branch before opening or updating a pull request.

## Workflow

1. Read `UNRELEASED.md` and compare the final PR changes with the PR's actual target base branch, not individual commits or earlier PR revisions.
2. Update `UNRELEASED.md` with the fewest bullets that cover distinct outcomes, under the matching categories:
   - `Breaking`: migration, compatibility, default, route, or user-config changes that prevent clean rollback.
   - `Features`: new user-facing capability.
   - `Fixes`: corrected user-visible behavior.
   - `Internal`: implementation, CI, tooling, or maintenance work invisible to users.
3. Preserve the section order `Breaking`, `Features`, `Fixes`, `Internal`. Create a missing subsection only when needed.
4. Keep `### Fixes` and `### Internal` headings even when they have no bullets. Do not add an `## Unreleased` heading; the filename identifies ongoing notes.
5. Keep `CHANGELOG.md` for released versions only. Do not edit a released version section or duplicate an existing bullet. Release finalization moves ongoing notes into a versioned changelog entry and resets `UNRELEASED.md`.
6. Run `bun test packages/tooling-release/test/unit/changelog.test.ts --timeout 60000` and report the changed files.

## Writing rules

- Describe only the net behavior change relative to the base branch. PR development history is not a release note.
- Add a `Fixes` note only when the incorrect behavior exists in the base branch. Omit fixes for bugs introduced and resolved within this PR; describe the final feature or change once instead.
- Write `Breaking`, `Features`, and `Fixes` notes for the user, describing what they can now do or what behavior changed.
- Name the exact affected page and feature or control when the change appears in the app (for example, "On the Compare page, ..."). For app-wide changes, say they apply across the app and identify the affected behavior; for non-page changes, name the affected user workflow. Avoid vague notes such as "Improve the UI" or "Fix charts".
- Do not mention files, functions, implementation details, CI, or internal process in user-facing sections.
- For performance improvements, give measured numbers before and after, or the speedup, and say what was measured (for example "F1 25: 0.8 instead of 1.9 seconds in our tests"). Use a repeatable benchmark against the target branch; never estimate.
- Use one short sentence per outcome. Revise an existing PR bullet when related work lands instead of adding a bullet per commit, game, or implementation step.
- Omit minor polish and routine internals. Put internal changes worth recording under `Internal`; published release notes exclude that section.

## Pull-request checklist

Before requesting review, confirm:

- `UNRELEASED.md` describes the final net changes versus the target base branch, with related work grouped and no separate notes for PR-only regressions.
- Each bullet is in the correct category.
- Every user-facing bullet identifies where the change is visible and its user impact; implementation-only details appear only under `Internal`.
- The release workflow generates `releasenote.md` from `UNRELEASED.md`, excluding Internal notes, and moves all ongoing notes into `CHANGELOG.md` during finalization.
- Changelog tests pass.

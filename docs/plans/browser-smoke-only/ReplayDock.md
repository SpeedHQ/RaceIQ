# ReplayDock checklist

One line per browser test. Tick a line only when the old test is gone or kept, and name the result:
`unit`, `integration`, `covered`, `dropped` or `journey`, then the path and test name.

## `packages/lap-replay/test/e2e/analyse/dock-edit.spec.ts`

- [ ] 88: Edit dock adds, removes, saves on Done and discards on Esc →
- [ ] 224: Dock pages: add, persist, switch, delete and discard →
- [ ] 293: Built-in pages cannot be renamed; copies are renamed, edited alone, and deleted built-ins restored →
- [ ] 353: Page-delete undo notice times out after 10 s, pauses while hovered, and the deletion persists →
- [ ] 393: Pages API keeps at most 19 pages beside the first and keeps legacy layouts unchanged →
- [ ] 408: Docked widget shows live Now values and running So far values →
- [ ] 438: Segment plots hold still inside a segment while live widgets follow the cursor →
- [ ] 476: Catalog groups widgets by category, filters by category and searches by name →
- [ ] 508: Edit dock is disabled with the widen-the-window reason on narrow viewports →
- [ ] 520: E6a: Forza strip has Overview and the six shared pages, and no ERS widget →
- [ ] 533: E6b: F1 strip adds Hybrid, which docks the ERS widget →
- [ ] 544: E6c: a saved Hybrid page is hidden on Forza but survives a save →
- [ ] 566: E7: AI toggle is the rightmost header control, closed AI adds no width, open AI sits at the right edge →
- [ ] 596: Hiding the dock gives the scene the full width and survives reload →
- [ ] 622: E8-1: Edit dock on a built-in page edits a copy; Cancel leaves the layout, Done keeps the copy →
- [ ] 667: E8-2: Esc or Cancel asks before discarding changes; a new page exists only after Done →
- [ ] 722: E8-3: page names stay stable and renamed or moved pages keep their order across reloads →
- [ ] 786: E8-4: a deleted page can be undone from a floating notice and restored from the menu →
- [ ] 823: E8-5: at 20 pages creating is disabled with the limit reason and More pages reaches clipped tabs →
- [ ] 866: E8-6: an empty page offers Add widgets on desktop and the widen-the-window reason on a narrow window →
- [ ] 910: E8-7: the drawer keeps the scene visible at a fixed width, announces and focuses on Add, and filters counts →

## `packages/lap-replay/test/e2e/analyse/workspace.spec.ts`

- [ ] 16: Replay workspace panels preserve playback and insight seeks at ${viewport.width}px →
- [ ] 260: Replay and Spectate resize the right panel section and neighboring panels at ${viewport.width}px →
- [ ] 452: Replay arrow shortcuts step native frames without stealing control keys →
- [ ] 496: Replay segment timings retain position-based fallback without native distance →
- [ ] 533: AMS2 reduced-rate Polo replay keeps the car and telemetry visible between recorded frames →

## `packages/lap-replay/test/e2e/analyse/panel-stack.spec.ts`

- [ ] 40: Spectate title bars stack above and below panels to share a column →

## `packages/lap-replay/test/e2e/analyse/tab-order.spec.ts`

- [ ] 20: ${single ? "Replay" : "Spectate"} title bars retain drag order across Done and reload at ${width}px →

## `packages/lap-replay/test/e2e/analyse/mobile.spec.ts`

- [ ] 9: Replay keeps mobile controls and compact dashboard usable for ${gameId} →

## `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts`

- [ ] 68: Spectate panel headers stay aligned and remember opened panels →
- [ ] 155: Spectate Data switches one recorded lap at a time and follows seeks →
- [ ] 221: Spectate remembers vertical toolbar toggles across view changes and reloads →
- [ ] 297: Compare toolbar controls telemetry and AI across both views →
- [ ] 403: Spectate categories filter channels and browser remembers the selected time window →
- [ ] 445: F1 scenery stays off unless selected, then starts before lap telemetry in Replay and Spectate →
- [ ] 518: F1 Spectate displays recorded string enum modes and keeps locked B motion registered →
- [ ] 603: 3D toggle preferences persist across reloads and Replay/Spectate navigation →
- [ ] 675: AMS2 Spectate renders animated suspension for both cars →

# LMU setups and shared setup editor contract

Plans: [UI](lmu-setup-live-ui-plan.md), [backend](lmu-setup-live-backend-plan.md).

## Shared editor boundary

`SetupEditor` in `packages/setups/ui/setup-tune/` contains no game id, game package import or game check. Each game supplies an adapter:

```ts
interface SetupEditorAdapter {
  groups: readonly SetupEditorGroup[];
  initialKnob?: string;
  formatValue(row: SetupContentRow, value: unknown): string;
  carSource: SetupCarSource;
}
type SetupCarSource =
  | { kind: "installed"; url: (carId: string) => string }
  | { kind: "generic" };
```

- `SetupEditorGroup` is the exported form of today's `SETUP_EDITOR_GROUPS` element: title, rows, knobs, parts, help. Knob ids belong to the game.
- `SetupStageProps` gains `carSource`. The app's `SetupCarStage` is one component for all games. `generic` loads the bundled car directly and is not reported as a failure.
- `SetupEditor` receives `adapter`, `sections`, `settings: Record<string, unknown>`, `originalKnobs`, `carId`, `stage`, `onChange` and the existing `SetupEditorFrame`. The frame gains optional `actions?: ReactNode` in the header and `notice?: ReactNode` under it.
- Settings without a mapped part stay editable in the "more" list. Fixed settings stay read-only.
- Rows without `min`/`max` step without a bound, and no bound is displayed.
- AC Evo behaviour does not change, except that Less/More are disabled at a limit and long fixed values wrap instead of being cut off.
- Narrow front/rear columns may use the adapter's shorter `formatNarrowValue`; the full value stays in the tooltip and detail panel.

## LMU adapter

- Knob id: SVM setting id, `SECTION.Key`. Value: click index (integer, never below 0). Step 1. No invented maximum, unit or display value.
- Unchanged value: the display label from the file. Changed value: the click index and its signed change, because the new label is unknown until the game reads it.
- Editability comes from `getSvmFieldAccess`. Refused fields are fixed and show the reason.
- Uses the generic car.

## API

`apps/backend/src/routes/games/lmu-setups.ts` keeps guarded paths, original-byte import, exclusive creation, stale-source rejection and existing errors. After a successful save the server broadcasts `{ "type": "lmu-setups-updated" }`. A failed save broadcasts nothing. Clients invalidate `["lmu-setup-files"]` on that message and on every socket open.

Pages: `/lmu/setups` (list, compare, import), `/lmu/setups/edit?path=<encoded relative path>`, `/lmu/setups/guides`. Experiments accept `lmu`.

## Acceptance and E2E

- AC1/E1: an import in one tab appears in a second tab without refresh.
- AC2/E2: reconnect picks up a file missed while disconnected; a duplicate name shows an error and adds no row.
- AC3/E3: opening a row, or loading the editor URL directly, shows that file; a missing or invalid path shows an error and no stale setup.
- AC4/E4: a notification keeps pending edits; reset, save as new, download and the leave prompt work; saved bytes contain the new index.
- AC5/E5: LMU opens in the shared editor with the 3D car; pointing at a mapped setting highlights its part; an unavailable field cannot be changed.
- AC6/E6: AC Evo edit, new and import flows pass their existing E2E and unit tests unchanged in intent.

Edge cases: index 0 cannot step down (AC5); source file changed on disk before save is rejected and edits are kept (AC4); setup folder missing disables save but not download (AC4); newer selection wins over a slower earlier response (AC3).

E2E runs the real application and backend with an isolated setup directory. Integration owner: main session.

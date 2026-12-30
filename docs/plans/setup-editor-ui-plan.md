# Setup editor: UI plan

Approved design: Setup editor 1, Soft. One shared editor for Assetto Corsa EVO and Le Mans Ultimate. UI only: no route, API or file format change.

## Behaviour

- **E1 Layout.** Wide: settings card left (390px), car stage in the middle on the bare page, part card under the stage, Changes and Lap time cards bottom right. `bg-app-card`, `rounded-app-card`, 14px gaps. The page fills the height; only the settings card scrolls. Narrower: one column (settings, stage and part, changes, lap time) without sideways scroll at 390px.
- **E2 Header.** Back, setup name, then the actions of today (settings or save dialog, Save). Save stays disabled until something can be saved.
- **E3 Settings.** Grouped rows with front and rear columns; each value is a soft pill with − and +, direct entry as today. Keyboard use and accessible names stay.
- **E4 Pointed setting.** Pointing at or focusing a setting shows its part, value in dot digits and its explanation, and highlights the part on the car. Same content as today.
- **E5 Changes and lap time.** Same content, reset and undo as today.
- **E6 Steps outside the range.** A stored value beyond the assumed range never jumps across it. Away from the range the button is disabled; toward the range it moves one step. Example: maximum 6, value 8: + is disabled, − gives 7.

The car stage, part drawings and their colours do not change, only their size and place.

## Edge cases

| Case | Handling | Id |
|---|---|---|
| New AC EVO setup without values | Same form and required fields as today, in the new cards | E2, E3 |
| Car not installed, stage loading or failed | Notice above the stage as today | E1 |
| Read-only or fixed settings | Shown without buttons as today | E3 |
| Value below the minimum | Mirrors E6 | E6 |
| Unsaved changes when leaving | Unchanged behaviour | E2 |
| Very long setup name | One line, cut off, full name in the title | E2 |

## Tests

Extend `setup-editor-rows.test.ts` for E6 (above, below, inside, exactly at the limit) and the existing component tests for E2 to E5. The main session checks E1 in the running app at 1440, 1100 and 390 with a real AC EVO setup and an LMU setup file, and runs the affected browser journeys, which cover opening, editing and saving.

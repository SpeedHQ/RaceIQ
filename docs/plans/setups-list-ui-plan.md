# Setups list: UI plan

Approved design: Setups list 2 (cars, setups, details, with compare). Contract: [setups-list-contract.md](setups-list-contract.md). Backend: [setups-list-backend-plan.md](setups-list-backend-plan.md).

## Scope

The Setups list of Forza Motorsport, F1 25, ACC, Assetto Corsa EVO and Le Mans Ultimate. Not in scope: the setup editor, import pages, guides, and the setup lists on track pages.

## Behaviour

- **U1 Layout.** From 1000px workspace width: cars 232px, setups 340px, details take the rest; 14px gaps, `bg-app-card`, `rounded-app-card`; the page fills the height and each card scrolls. Below that, one column in the same order, cars as a sideways strip. No sideways page scroll at 390px.
- **U2 Cars.** Picture when the app has one, short name, setup count. Only cars with setups that match the filters; the count follows the filters. Selected car: `bg-app-selected`, `aria-pressed`.
- **U3 Setups.** Name, track or "Any track", then author, category or lap time, and laps. A small track outline on the right when the setup names a track that has one. No large car or track picture.
- **U4 Details.** Name, car, author and the facts the row has. Your fastest lap in dot digits with its sectors and lap count; further tracks one line each. Then description, the settings in columns, and the actions of today (clone, edit, duplicate, delete with its usage check, ACC install status and action, LMU open and edit). The Forza gear chart stays unchanged.
- **U5 Filters.** Source, search, track and car filters, refresh, import and new setup keep working. Search matches setup name or author. With a track chosen, the fastest setup comes first as today.
- **U6 Compare.** A toggle above the setups list, disabled when the car has fewer than two setups. Pick two to four setups of the selected car; changing car clears the picks. Letters A to D mark rows and columns. One small card per setup without a picture, number of differences, "Differences only", settings grouped in columns. Values equal to A are dimmed. Two setups also show B − A on the same baseline as the values. Units sit beside the setting name.
- **U7 LMU.** Uses the same layout. Its two-setup compare dialog is replaced by U6 and deleted.
- **U8 Units.** Forza tire pressure is shown in the unit of the stored setup, not always "bar".

## Edge cases

| Case | Handling | Id |
|---|---|---|
| No setups, or none match | Existing empty text; no details card content | U2 |
| Selected setup is filtered out, deleted or refreshed away | Select the first visible setup of the car, else the first car | U4 |
| Car without picture, track without outline | Text only, no empty box | U2, U3 |
| Hundreds of setups for one car | Page the list by 50 with the existing pager | U3 |
| Settings load on demand (ACC, LMU) | Load only for the selected or picked setups; show loading and a retryable error per setup | U4, U6 |
| A setting missing in one setup | "—", counts as a difference, no B − A | U6 |
| Values that are text | Compared as text, no B − A | U6 |
| Sectors not recorded | Leave the sectors out | U4 |

## Tests

Component tests in the owning package cover U2 to U8 and the edge cases; extend the existing setups tests. The existing browser journey for setups stays one happy path and is only adapted. The main session checks U1 in the running app at 1440, 1000 and 390 and runs I1 and I2 of the contract.

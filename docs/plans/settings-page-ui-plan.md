# Settings page: UI plan

Approved design: 1A Grouped list. Settings move from a dialog to a page. UI only: no server, data or setting changes, so there is no shared contract.

## Behaviour

- **G1 Page.** `/settings/$section` shows one section; `/settings` opens General. Reload, back and forward keep the section. An unknown section opens General. The dialog and its open state in the UI store are removed, and every button that opened it links to its section instead.
- **G2 List.** Left card with search and three groups. App: General, Units, Sound, Wheel. Racing: Games, Connection, Recording, Race Engineer, AI Analysis. This PC: Access & security, Diagnostics, Updates, About. Each row has an icon. The current one uses `bg-app-selected` and `aria-current`. Sections that are hidden today stay hidden.
- **G3 Section.** One card up to 720px wide: title, then name and help on the left and the control on the right. Destructive actions sit last, apart from the rest.
- **G4 Related.** A card on the right lists nearby sections with their current value and links to them. Values come only from data the app already has.
- **G5 Search.** Filters by setting name, help text and section name in the current language. A result opens the section and moves focus to the setting. No match shows a short message. Escape clears.
- **G6 Setup Wizard** is a button in the page header.
- **G7 Every setting works as before**, including save, error, pending and per game states.
- **G8 Fit.** No page scroll from 1280x800 up; a long section scrolls in its card with the title pinned. Below 1000px workspace width: one column without the Related card. Phone: the list first, then the section with a way back. No sideways scroll at 390px.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Unsaved text when leaving a section | Same as today when switching sections | G7 |
| Link to a section behind a feature flag that is off | General | G1 |
| Opened from a page with a live session or open chat | Session keeps running; back returns to that page | G1 |
| Sign-in needed | Existing login flow, then back to the same section | G1 |
| Migration or update notice open | Still shown above the page, same order as today | G7 |
| Search for a setting that is hidden for this device | Not listed | G5 |

## Tasks

- **S1** Route, page shell, list, search, Related, header, sidebar link, all callers, removal of the dialog and its store fields.
- **S2** Section content in the new look: `packages/settings/ui` sections and the Race Engineer section.
- **S3** Languages, stories, `DESIGN.md`, user guides that describe the dialog, `UNRELEASED.md`, `RESPONSIVE_PAGES`.

## Verification

Component tests in `packages/settings/test/unit` for G1 to G7, extending the existing files. The browser journeys that open settings today are updated, not extended. G8 is checked in the running app at 1671x1306, 1440x900, 1280x800, 1000 and 390.

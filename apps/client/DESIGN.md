---
name: RaceIQ
description: Multi-game racing telemetry dashboard with AI-powered lap coaching
colors:
  app-bg: "var(--app-bg)"
  app-surface: "var(--app-surface)"
  app-surface-alt: "var(--app-surface-alt)"
  app-surface-hover: "var(--app-surface-hover)"
  app-card: "var(--app-card)"
  app-card-raised: "var(--app-card-raised)"
  app-selected: "var(--app-selected)"
  app-progress-track: "var(--app-progress-track)"
  app-dropdown: "var(--app-dropdown)"
  app-border: "var(--app-border)"
  app-border-input: "var(--app-border-input)"
  app-border-hover: "var(--app-border-hover)"
  app-text: "var(--app-text)"
  app-text-secondary: "var(--app-text-secondary)"
  app-text-muted: "var(--app-text-muted)"
  app-text-dim: "var(--app-text-dim)"
  app-on-filled: "var(--app-on-filled)"
  app-accent: "var(--app-accent)"
  app-accent-hover: "var(--app-accent-hover)"
  app-highlight: "var(--app-highlight)"
  status-success: "var(--status-success)"
  status-success-hover: "var(--status-success-hover)"
  status-warning: "var(--status-warning)"
  status-danger: "var(--status-danger)"
  status-danger-hover: "var(--status-danger-hover)"
  status-info: "var(--status-info)"
  status-unavailable: "var(--status-unavailable)"
  severity-nominal: "var(--severity-nominal)"
  severity-caution: "var(--severity-caution)"
  severity-warning: "var(--severity-warning)"
  severity-critical: "var(--severity-critical)"
  operating-cold: "var(--operating-cold)"
typography:
  title:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-title)"
  heading:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-heading)"
  body:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-body)"
  subtext:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-subtext)"
  detail:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-detail)"
  label:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-label)"
  compact:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-compact)"
  caption:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-caption)"
  micro:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-micro)"
  nano:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-nano)"
  glyph:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-glyph)"
  visualization-value:
    fontFamily: "var(--font-mono)"
    fontSize: "var(--text-app-visualization-value)"
  visualization-emphasis:
    fontFamily: "var(--font-mono)"
    fontSize: "var(--text-app-visualization-emphasis)"
  instrument-value:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-instrument-value)"
  instrument-secondary:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-instrument-secondary)"
  instrument-primary:
    fontFamily: "var(--font-sans)"
    fontSize: "var(--text-app-instrument-primary)"
rounded:
  sm: "6px"
  md: "8px"
  card: "22px"
  pill: "999px"
components:
  page-card:
    backgroundColor: "{colors.app-card}"
    rounded: "{rounded.card}"
    padding: "20px 22px 24px"
  page-card-nested:
    backgroundColor: "{colors.app-card-raised}"
    rounded: "14px"
  button-app-primary:
    backgroundColor: "{colors.app-accent}"
    textColor: "{colors.app-on-filled}"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
  button-app-primary-hover:
    backgroundColor: "{colors.app-accent-hover}"
  button-app-outline:
    backgroundColor: "transparent"
    textColor: "{colors.app-text-secondary}"
    rounded: "{rounded.sm}"
  button-app-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.app-text-secondary}"
    rounded: "{rounded.sm}"
---

# Design System: RaceIQ

> The CSS contracts are the source of truth: `src/styles/theme.css` owns every theme-controlled app, status, telemetry, and visualization role, while `src/styles/branding.css` owns product, manufacturer, and team identity that must not change with the app theme. Tooling metadata references those CSS variables instead of copying their palette values.

### Imperative rendering boundary

DOM and SVG code consume theme variables directly. Main-thread renderers that require concrete browser values use `@raceiq/scene-3d/rendering/css-values`, which resolves the CSS contract with native `getComputedStyle()`. HTML Canvas drawing uses the focused proxy in `@raceiq/scene-3d/rendering/css-canvas`; uPlot, Three.js, and image export use the value bridge directly. Both bridges belong to the shared 3D scene package; neither is a Tailwind theme layer or a general color library.

Replay and Spectate send computed theme properties to their renderer workers on startup and theme changes. Worker canvases resolve colors and fonts from this snapshot; they never read the document.

## 1. Overview

**Creative North Star: "The Race Engineer"**

RaceIQ reads like a race engineer's screen, not a startup dashboard: black canvas, large quiet cards, and the few numbers that matter drawn in dots like a pit board. The `app-bg`, `app-card`, and `app-card-raised` tokens provide the tonal steps of a page; `app-accent` marks what's live, active, or actionable, the way a dash needle catches your eye against dark bezel. Depth comes from tonal stepping between surface levels, never from drop shadows — the same physical logic as a real cockpit panel, where layers sit flush and legibility comes from contrast, not lift.

This system explicitly rejects the generic SaaS look — no gradient hero-metric tiles, no glassmorphism, no grids of identical cards that could belong to any startup — and it rejects the opposite failure mode too: a raw, ungoverned sim-racing overlay (MoTeC-style) that's dense but uncalibrated and ugly. Density here is deliberate: every pixel of surface either shows a value or frames one.

**Key Characteristics:**

- Black base with a single cyan signal color, not a rainbow of accents
- One card color and one corner size on every page, separated by space instead of borders
- Dot-matrix headline numbers; everything else stays in the sans family
- One selected thing shown large and kept in view, with the detail beside it
- Flat, tonally-layered surfaces — no shadows, no glass
- A semantic severity scale (`severity-nominal` → `severity-critical`) plus `operating-cold` for telemetry state encoding — never used for UI chrome
- Compact, shared type scale built for data density, with sub-11px roles reserved for constrained telemetry and visualization labels
- Tactile, confident interactive states: visible hover shifts, no timid opacity fades

### Where it applies

Home, the per-game home, Live, Driver, the Experiments list, version page, test screen and review, Sessions, Session Debrief, Coaching, Consistency, session and single-lap Analyse, Cars, Tracks, the Info and Laps tabs of a track, the Setups lists, the shared setup editor, Settings, the setup wizard, Chat Sessions and Compare's own-lap views use the page language described here. Screens that still use `app-surface` panels with an `app-border` hairline (Compare's opponent views, setup import and guides, the other Track tabs) are older, not a second style: convert a whole screen at a time, and never mix both kinds of panel on one screen.

Home and the per-game home open with the latest session across the full width of the page, without a card: its track name, car and map. Everything below is in ordinary cards. Keep their order: latest session, totals, games, sector gaps, then the charts and lists. Do not carry the full-width opening to working pages.

## 2. Colors

A near-black instrument-panel base with one cyan accent doing all the signaling; a separate telemetry-only palette exists purely to encode data values, kept out of the interface chrome.

### Primary

- **App Accent Cyan** (`app-accent`): The only accent in the interface. Used for active states, live indicators, primary CTAs (`app-primary` button), links, and anything the driver needs to notice first. `app-accent-hover` handles hover emphasis and `app-highlight` handles emphasis without a full accent block.

### Neutral

- **App Background** (`app-bg`): The base canvas — near-black, the "cockpit bezel."
- **App Card** (`app-card`): Every top-level card on a page. One gray for all of them; a card never gets its own tint.
- **App Card Raised** (`app-card-raised`): A panel, chip or hovered row inside a card.
- **App Selected** (`app-selected`): The fill of anything selected: list row, tab, segment or navigation item.
- **App Surface** (`app-surface`): Panel background on screens not yet converted, and dense tool surfaces.
- **App Surface Alt** (`app-surface-alt`): Nested or inset content, including input wells and secondary panels.
- **App Surface Hover** (`app-surface-hover`): Neutral interactive hover feedback. It is a state role, not another elevation level.
- **App Dropdown / App Progress Track** (`app-dropdown` / `app-progress-track`): Specialized utility surfaces that a theme may tune independently from nested content.
- **App Border / App Border Input / App Border Hover** (`app-border` / `app-border-input` / `app-border-hover`): Hairline dividers, input strokes, and neutral interactive border feedback.
- **App Text** (`app-text`): Primary reading text, near-white.
- **App Text Secondary** (`app-text-secondary`): Secondary copy, labels with real content.
- **App Text Muted** (`app-text-muted`): De-emphasized supporting text.
- **App Text Dim** (`app-text-dim`): Fine print, units, the lowest-priority readable tier.
- **App On Filled** (`app-on-filled`): Contrast text/icons placed on solid accent or status fills; it is independent of the page background.

### Telemetry Encoding Palette (data only, never UI chrome)

- **Severity scale** (`severity-nominal` → `severity-critical`): An ordered telemetry ramp for tire health, slip, brake temperature, damage, and similar measurements. Runtime code selects a semantic level, never a hue.
- **Operating Cold** (`operating-cold`): The low/cold endpoint for operating-range measurements. Optimal, caution, and critical reuse the ordered severity levels.
- **Unavailable telemetry** uses `app-text-dim`; it is absence of data, not another severity.

### UI Status Palette

- **Success / Warning / Danger / Info / Unavailable** (`status-*`): Semantic application state such as connection health, operation outcome, and unavailable data. Solid success and danger controls use their corresponding `*-hover` roles; these describe UI state and do not encode measured telemetry.

### Branding Palette

- Product colors are editable in `src/styles/branding.css`. Components select identity with `data-game-brand`; React and game adapters do not own brand color values.

### Named Rules

**The One Signal Rule.** The interface itself has exactly one accent color: cyan. If a UI element needs a second color to stand out, it's competing with the accent — fix the hierarchy, don't add a color. The telemetry severity scale exists solely to encode measured values and must never leak into buttons, nav, or chrome.

## 3. Typography

**Display/Body Font:** `var(--font-sans)` (Geist Variable by default)
**Data/Mono Font:** `var(--font-mono)` (the shared system monospace stack by default)

**Character:** A variable sans family carries interface hierarchy while the monospace role aligns telemetry values. Readable UI uses the compact 11px–18px range; smaller shared roles are reserved for dense telemetry, diagrams, and single-character glyphs. Larger visualization and instrument roles are reserved for primary driving data.

**Dot numbers:** `DotNumber` (`@raceiq/client-ui/dot-number`) draws the digits of a formatted value as dots. Font size sets the digit height and text color sets the dots. Units and values without digits stay plain text, and the full value stays readable to screen readers and copyable.

**Label Tracking:** `var(--tracking-app-label)` provides the shared wide tracking for compact uppercase labels.

### Hierarchy

- **Title** (18px / `--text-app-title`): Page and section titles.
- **Headline** (16px / `--text-app-heading`): Card headings.
- **Body** (15px / `--text-app-body`): Primary body copy and telemetry values.
- **Subtext** (14px / `--text-app-subtext`): Descriptions and secondary content.
- **Detail** (13px / `--text-app-detail`): Compact table and control content.
- **Label** (12px / `--text-app-label`): Caps labels, badges, and timestamps.
- **Compact** (11px / `--text-app-compact`): Dense controls, units, and fine print; pair with `font-mono` for telemetry values.
- **Caption** (10px / `--text-app-caption`): Dense telemetry annotations.
- **Micro** (9px / `--text-app-micro`): Compact visualization labels and badges.
- **Nano** (8px / `--text-app-nano`): Diagram labels with constrained geometry.
- **Glyph** (7px / `--text-app-glyph`): Single-character indicators only.
- **Visualization Value** (22px / `--text-app-visualization-value`): Secondary values rendered into visualization textures.
- **Visualization Emphasis** (28px / `--text-app-visualization-emphasis`): Primary values rendered into visualization textures.
- **Instrument Value** (40px / `--text-app-instrument-value`): Fixed-size cockpit readouts.
- **Instrument Secondary** (`clamp(40px, 13vh, 112px)` / `--text-app-instrument-secondary`): Responsive speed and lap readouts.
- **Instrument Primary** (`clamp(48px, 14vh, 128px)` / `--text-app-instrument-primary`): Responsive primary gear readout.

### Named Rules

**The Dot Number Rule.** Dots are for headline figures and lap times: the number a driver opened the page for. Dates, counts in a sentence, table fillers, chart axes and labels stay in sans. Never use dots, cells or a matrix as decoration, icons or a background.

**The Charts Stay Rule.** Charts keep their own colors, lines, bars and hatching. A page layout may change a chart's size and position, never how it draws.

**The Compact Scale Rule.** Use the shared `text-app-*` roles instead of one-off pixel sizes. Caption, micro, nano, and glyph are for constrained telemetry or visualization contexts, not general body copy. Sizes above 18px are for page titles (28px), the name of the selected thing (32–40px) and headline figures (30–44px), plus the explicit visualization or instrument roles.

## 4. Elevation

RaceIQ is flat by design. Depth is conveyed entirely through tonal layering: background → card → card-raised, each one step lighter. A panel doesn't lift off the page; it sits on a shelf one shade brighter than what's behind it.

### Named Rules

**The Flat-By-Default Rule.** No drop shadows, no glassmorphism, no blur. If a component needs to read as "above" another, move it one step up the ramp (bg → card → card-raised); don't reach for a shadow.

## 5. Components

Tactile and confident: interactive elements shift color decisively on hover/active rather than fading, and default sizing stays compact and utilitarian to fit dense telemetry layouts.

### Page layout

- **Spacing:** 28px page padding (16px on phones) and 14px between cards.
- **Split:** Pages about one selected thing put it in a large card on the left that stays in view (`sticky`, sized with `100cqh`) while the rest scrolls on the right. Used by Sessions, Session Debrief, Cars, Tracks and Track Info. Track Laps keeps its key figures there instead of a selected thing.
- **Picker:** Cars and Tracks add a list left of the selected card, ordered by time driven. Without room for three columns it becomes a strip above them.
- **Live:** One page for every game. The first screen holds delta and map, sectors, inputs, laps, pit call and race timeline; from 1180px it fits the visible height and only the lap list scrolls. Figures sit in fixed-width places and no card changes size or position while driving. Values that only one game sends go in cards below the first screen.
- **Experiments:** The version page puts the branches in a small left column, the selected version large beside it and the chat on the right. The test screen has three columns: progress, runs and tires; current lap and map; figures and laps. It is the same for every run and state, and only its progress card and header hold test controls. From 1000px both fit the visible height and cards scroll inside; below that they become one column.
- **Update notice:** one corner card per version, then a quiet sidebar tile. Both read one state, and long text opens in a centered dialog.
- **Dialogs:** `DialogContent` is a borderless card over a dimmed page, with a sentence-case heading and pill buttons in `DialogFooter`. Set only size and layout on it; use `bg-app-card-raised` for blocks inside. A dialog docked in a corner uses the raised surface.
- **Breakpoints:** Use the width of the `workspace` container, never the window. Below about 900–980px a split becomes one column in reading order, and nothing may scroll sideways except a strip, table or tab row.

### Buttons

- **Shape:** Small rounded corners (6-8px, `rounded-sm`/`rounded` via `--radius-md`), consistent across all app-* variants.
- **Primary (`app-primary`):** Solid `app-accent` background with `app-on-filled` contrast text; hover moves to `app-accent-hover`, while disabled uses a reduced-strength accent.
- **Outline (`app-outline`):** Transparent background, `app-border-input` stroke, and secondary text; neutral hover feedback uses `app-border-hover`.
- **Ghost (`app-ghost`):** Transparent, no border, text-only with the same secondary-to-full-text hover shift.
- **Danger (`app-danger`):** Solid `status-danger` with `app-on-filled` contrast text, reserved for destructive actions only.
- **Page actions:** The one or two main actions of a card, search fields and page tabs are pills (`rounded-full`, about 38px high). Compact toolbar buttons keep the small radius.
- **Sizing:** Compact, padding-driven (`app-sm` 8px/2px, `app-md` 12px/6px, `app-lg` 16px/8px) rather than fixed heights — built to sit inline in dense header/toolbar rows.
- **Active state:** `translate-y-px` on press — a physical "button depressed" micro-shift instead of an opacity or color change.

### Cards / Containers

- **Corner Style:** `rounded-app-card` (22px) on cards; 14–16px on panels inside a card.
- **Background:** `bg-app-card`, stepping to `bg-app-card-raised` for panels inside a card and for hovered rows.
- **Padding:** 20px 22px 24px; 26px 28px for the large selected card.
- **Shadow Strategy:** None — see Elevation. Separation comes from the black gap between cards.
- **Border:** None around a card. `app-border` hairlines only divide rows inside one; inputs use `app-border-input`, while neutral interactive feedback uses `app-border-hover`.

### Overlay widgets

- **Surface:** `bg-app-card` to every edge of the widget window, square corners, no border, shadow or outer gap, so widgets placed against each other read as one panel. One hairline on top of a widget that sits under another.
- **Figures:** One dot-matrix headline figure per widget (Driving has gear and speed); all other values are plain tabular figures.

### Inputs / Fields

- **Style:** `app-surface-alt` background, 1px `app-border-input` stroke, matching button radius.
- **Focus:** Border brightens; no glow or ring beyond the shadcn-token `ring` variants used on the base `Input` component.

### Navigation

- **Sidebar:** A 52px icon rail on black. Pointing at it or moving keyboard focus into it uncovers the names over the page; the page and the icons never move. The current item has a neutral rounded fill and a filled white icon.
- **Tabs:** Page tabs sit in one pill with a neutral fill behind the current tab.
- **Selection:** A selected card has a 2px cyan ring; a selected row, tab, segment or navigation item is filled with `bg-app-selected`. Both expose their state (`aria-current` or `aria-pressed`).

### Background operations

For work that needs confirmation before running in the background, use the documented [confirmation dialog → background progress pattern](../../docs/contributing/background-operation-flow.md). Compose the existing dialog primitives: centered modal for the decision, non-modal bottom-right panel for progress and results, and an inline maintenance surface for recovery. Keep job state and transport feature-owned; the guide distinguishes sparse conversion's current behavior from reusable policy.

## 6. Do's and Don'ts

### Do:

- **Do** keep `app-accent` as the only interface accent — telemetry data can use the semantic severity scale, chrome cannot.
- **Do** convey elevation with the bg → card → card-raised tonal steps, never a shadow.
- **Do** give the selected car, track or session the most space, and keep it in view.
- **Do** use the shared `text-app-*` scale; this is a cockpit, not a marketing page.
- **Do** use the `translate-y-px` active-press shift on interactive elements to keep the "tactile and confident" feel.
- **Do** fill cards with real data. Space goes around the headline number, not into empty cards.

### Don't:

- **Don't** use gradient hero-metric tiles, glassmorphism, or rows of identical metric cards — the generic SaaS look this system explicitly rejects.
- **Don't** let the raw sim-racing-overlay failure mode in either — dense is fine, uncalibrated and ugly is not.
- **Don't** use dots or matrix patterns for anything but numbers, and don't restyle a chart to match the page.
- **Don't** outline cards or tint them; one gray, no border.
- **Don't** add decorative `box-shadow`; use the tonal surface scale for elevation.
- **Don't** use telemetry severity colors on buttons, nav, or any UI chrome — they're reserved for measured values only.
- **Don't** introduce a second accent color to solve a hierarchy problem — fix the hierarchy instead.

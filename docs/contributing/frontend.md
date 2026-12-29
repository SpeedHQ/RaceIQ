# Frontend Development

RaceIQ frontend uses React, TanStack Router, TanStack Query, Zustand, Tailwind CSS, and shared Base UI/shadcn primitives in `apps/client/src/components/ui/`.

## State and data boundaries

Server owns telemetry-domain computation and authoritative session state: lap detection, sector timing, pit estimates, fuel and tire projections, corner processing, and race results. Live UI receives those results through `packages/client-platform/src/stores/telemetry.ts` and renders them.

Component-local state is valid for presentation behavior such as dialogs, tabs, temporary selection, animation history, and responsive layout. Query-derived display metadata is also valid. Do not open component-owned WebSocket connections or reimplement server telemetry calculations in React.

Use typed Hono RPC for API calls: `apps/client/src/lib/rpc.ts` in the app, or `createRpcClient<Routes>()` from `@raceiq/client-platform/rpc/client` in a package. Both share one CSRF token and session. Shared hooks use `platform-client.ts`; the few routes they call are listed in `platform-routes.ts`, and the client typecheck fails when that list and the backend differ. Use TanStack Query for server state and Zustand for live telemetry/client-wide presentation state.

## Feature modules and imports

Feature pages and their local presentation, hooks, helpers, and types live together under `apps/client/src/components/<feature>/`. Cross-feature hooks, stores, request code, formatters, and translations belong in `packages/client-platform`, only after they have multiple real consumers. It must not depend on a feature or an app; `bunx turbo boundaries` checks this.

- Import directly from the owning module. Do not add barrel files, compatibility exports, or old-path shims.
- Use `@/` imports across feature boundaries and relative imports within one feature.
- Split page orchestration from cohesive tables, panels, dialogs, canvas renderers, state hooks, and pure helpers before a module becomes a mega file.
- Keep route files thin: URL validation and capability guards belong in `apps/client/src/routes/`; rendered behavior belongs in feature modules.
- Follow package boundaries in [`apps/client/README.md`](../../apps/client/README.md), [`apps/client/src/components/README.md`](../../apps/client/src/components/README.md), and [`apps/client/src/routes/README.md`](../../apps/client/src/routes/README.md).

## Shared UI primitives

Start with an existing primitive in `apps/client/src/components/ui/`. Add or extend a primitive only when at least two consumers share a stable interaction or visual contract.

- Prefer composition over feature-specific wrappers.
- Keep domain behavior in feature components.
- Keep charts, telemetry diagrams, and genuinely one-off layouts feature-owned.
- New tables use shared table primitives unless virtualization or canvas rendering requires another implementation.
- Icon-only actions require accessible labels.
- Preserve keyboard behavior, focus styles, localization, and responsive layout.
- Complete migrations cleanly; do not leave compatibility aliases or parallel primitives.

### Background operation flow

Use the [confirmation dialog → background progress pattern](background-operation-flow.md) when an operation needs an informed decision, then runs while the user continues using the app. Sparse recording conversion is the reference: centered modal confirmation → non-modal bottom-right progress → explicit result dismissal or retry, with an inline maintenance entry point. The guide records state ownership, visibility rules, accessibility, operation precedence, and reuse through existing dialog primitives.

## Styling ownership

Shared primitives own their reusable appearance through semantic variants and sizes. Variant names describe intent, not Tailwind fragments.

Primitive-owned styling includes color, border, radius, padding, typography, fixed control geometry, focus/hover behavior, and component state. Consumer `className` remains for composition: outer spacing, width imposed by a parent layout, grid/flex placement, responsive arrangement, positioning, and feature-specific CSS-variable styling.

Do not add a one-off variant to hide one consumer's incidental layout. A new variant must represent a stable component-wide contract or have multiple consumers.

## Button contract

`Button` defaults to `type="button"`. Omit `type` for normal actions; preserve explicit `type="submit"` and `type="reset"` for form semantics.

Use `variant` and `size` for reusable appearance. Use `className` only for surrounding layout or feature-specific state not owned by the primitive. Repeated visual treatments become semantic variants instead of copied class strings.

## Routing contract

Shared page families use dynamic `/$gameid` routes where behavior differs only by game identity, route prefix, search validation, or a thin wrapper. Keep explicit routes where implementation differs materially, including live dashboards, car details, game index/layout routes, AC Evo raw data, and game-specific setup flows.

Resolve identity through registered game adapters. Valid public prefixes are `/fm23`, `/f125`, `/acc`, `/ac-evo`, and `/iracing`; unknown prefixes are rejected and never fall back to Forza. `packages/client-platform/src/routes/game-routes.ts` owns navigation support for Driver, Experiments, Raw, and Setups; shared Driver and Experiments routes enforce that same table. See [game feature coverage](../reference/game-feature-coverage.md) for current cross-game gaps.

Shared search validators accept only finite numeric values and preserve established query keys.

## New pages

Add every new page or routed view to `RESPONSIVE_PAGES` in `packages/e2e-support/src/support/responsive/cases.ts` in the same change. Pull request CI then shows it in the "App UI changes" comment.

- A page that needs seeded IDs or loads its data later also needs a path and a readiness check in `apps/e2e/ui-screenshots/responsive.spec.ts`.
- Check parts that the base revision does not have through `expectBranchFeature`; otherwise its capture fails.
- Run `bun run screenshots --grep <case-name>` and look at the PNG.
- Pages that only redirect or only add a layout need no entry.

## Custom Steering Wheels

The steering wheel displayed during live telemetry is file-driven. To add a custom wheel:

1. Place an image in `apps/client/public/wheels/`
2. Supported formats: `.svg`, `.webp`, `.png`, `.jpg`
3. The filename (minus extension) becomes the display name

Example: `apps/client/public/wheels/Logitech G Pro.png` → shows as "Logitech G Pro"

The wheel picker in Settings and Setup Wizard automatically discovers all images in that directory.

## Review checklist

- Reused existing shared primitive or justified a new stable contract.
- Kept appearance in primitive variants and composition in consumers.
- Preserved explicit form button semantics.
- Kept server telemetry logic out of React components.
- Resolved game and feature support through adapter metadata.
- Preserved accessibility, localization, responsive behavior, and public URLs.

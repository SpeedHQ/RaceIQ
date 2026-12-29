# Client

`apps/client/` contains RaceIQ browser UI: React views, TanStack Router route definitions, TanStack Query server state, TanStack Store client state, shared UI primitives, and Storybook fixtures. Keep browser presentation here; server telemetry computation and authoritative session state stay outside this package.

## Boundaries

- Feature folders under `src/components/` own page views, containers, domain interactions, and feature-specific rendering. Move behavior with its feature instead of growing a cross-feature utility.
- Shared primitives live in `packages/client-ui`; shared hooks, helpers, stores, and data live in their owning `src/hooks/`, `src/lib/`, `src/stores/`, or `src/data/` module. Shared code must not import feature code.
- Use direct `@/` imports across feature boundaries and relative imports within one feature. Do not add barrel `index` files, compatibility exports, or deprecated path shims.
- Route files under `src/routes/` own URL matching, params/search validation, capability guards, and route composition. Feature pages own rendered behavior; see [`src/routes/README.md`](src/routes/README.md).
- `src/routeTree.gen.ts` and `../../packages/client-platform/src/paraglide/` are generated and ignored by Git. Never edit them by hand; the client scripts regenerate them when their sources change.

Keep CSS tokens and visual contracts aligned with [`DESIGN.md`](DESIGN.md). Frontend state, routing, accessibility, and UI composition guidance lives in [`docs/contributing/frontend.md`](../../docs/contributing/frontend.md). Repository test boundaries and fixture policy live in [`packages/test-fixtures/README.md`](../../packages/test-fixtures/README.md); browser evidence and Storybook snapshot boundaries live in [`docs/contributing/e2e-testing.md`](../../docs/contributing/e2e-testing.md).

## Commands

Run from `apps/client/` unless command says otherwise:

```sh
bun run dev          # Vite development server
bun run build        # Vite production build (no typecheck)
bun run typecheck    # TypeScript project build plus Storybook typecheck
bun run lint         # Oxc lint
bun run test         # Explicitly runs ./test; root bunfig otherwise discovers root test/
bun run storybook    # Storybook development server on port 6006, or a free port when taken
bun run snapshot:test       # Render ignored snapshots; no visual comparison
bun run snapshot:compare    # Compare current stories against origin/main
bun run snapshot:test:docker
```

`bun run test` is the client package entry point and compiles messages, generates the route tree, then runs `bun test ./test`, so it does not depend on root `bunfig.toml` discovery. `snapshot:compare` renders base and current Storybook in the same environment, then writes differences to `.ui-diff/report/index.html` without committing baseline images. `snapshot:test` only captures local images. Direct `playwright test` without `--update-snapshots` requires baselines and will fail on a fresh checkout; CI compares base and PR renders dynamically. `snapshot:test:docker` renders in pinned Docker.

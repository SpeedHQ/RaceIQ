# LMU setup UI plan

Authoritative [shared contract](lmu-setup-live-contract.md); backend may proceed independently under that boundary.

## Scope and ownership
UI implementer owns LMU workspace/editor components and LMU routes; websocket implementer owns `useWebSocket.ts` and setup query invalidation. Preserve existing shared controls, store, import and save APIs. No replacement generic setup framework.

## Tasks
1. Separate listing/comparison/import from editor using existing LMU logic rather than duplication.
2. Add `/lmu/setups/edit` with path search validation, source loading, visible errors and reload support. Row/import navigate there; retain back navigation and dirty-state confirmation.
3. Preserve reset, click capabilities, original-byte protections, preview, save-new and download behavior. Regenerate route tree through existing tooling.
4. Consume notification and reconnect invalidation per contract without replacing dirty editor state.

## Acceptance and edge handling
AC1–AC4 from contract. Missing path/file and malformed source: visible error, never stale previous setup (E3). Async older load: cannot replace newer selection (E3). Pending edits plus notification/navigation: retain or confirm, never silently discard (E4). Failed/colliding save: retain edits and display existing error (E2/E4). Browser comparisons and guides remain available.

## Verification
Reuse existing relevant LMU UI tests where available, focused typecheck after integration. Parent executes shared E1–E4 against actual UI/backend; passing integration evidence is completion dependency, isolated tests insufficient.

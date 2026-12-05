# LMU setup backend plan

Authoritative [shared contract](lmu-setup-live-contract.md); [UI plan](lmu-setup-live-ui-plan.md) proceeds independently.

## Scope and ownership
Notification implementer owns backend save notification seam, websocket UI handler/reconnect invalidation, and focused notification regression coverage. Existing setup API and guards remain authoritative. Parent owns shared plans and final integration verification.

## Tasks
1. Locate successful save boundary used by imports and setup engineer writes; broadcast contract event only after committed success using existing websocket manager.
2. Invalidate LMU list on event and reconnect in existing client websocket lifecycle. Do not reload editor source or mutate pending edits.
3. Reuse relevant existing tests for failed-save exclusion where consumer-visible behavior warrants coverage; skip builds/tests mid-flight, run focused gate after integration.

## Acceptance and edge handling
AC1: committed imports/saves notify all clients (E1). AC2: disconnected clients refresh on reconnect; duplicate/stale/invalid save errors emit no success and preserve existing file (E2). AC4: list invalidation never overwrites editor state (E4). No filesystem watcher or polling introduced; arbitrary out-of-process file edits remain explicit refresh, outside requested application-add path.

## Verification
Parent executes E1–E4 from shared contract with real application/backend and records outcomes. Supplement with nearest affected tests/typecheck; these do not substitute for integration proof.

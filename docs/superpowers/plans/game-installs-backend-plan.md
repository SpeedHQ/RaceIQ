# Game installation settings backend plan

[Shared contract and E2E scenarios](./game-installs-contract.md)

Own `packages/lap-replay/server` installation resolution, worker dispatch and persisted configuration. Extend local-request middleware and development proxy proof to the per-game endpoint. Keep existing EVO/F1 Steam and environment resolution plus persisted keys, and share those selections with Replay. Add bounded probes for known Steam and local executable locations for other games. Validate before atomic saves. Do not move asset decoding to the HTTP thread. Reuse the existing native picker unchanged.

Acceptance: GI1 (automatic and absent installations), GI2 (reject invalid paths; persist and use correct folder), GI3 (stale directory and clear), GI4 (existing picker contract), GI5 (local authorization and no path leaks), GI6 (all known games have independent settings). Verify shared Playwright scenarios and supplement with focused worker/discovery checks. UI integration only gates final verification. Feature implementer owns shared fixture setup and final result recording.

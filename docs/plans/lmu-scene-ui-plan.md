# Le Mans Ultimate scene: UI plan

Contract: [lmu-scene-contract.md](lmu-scene-contract.md). Backend plan: [lmu-scene-backend-plan.md](lmu-scene-backend-plan.md).

No new page or control: LMU joins the scene toggle, style choice, status copy and fallbacks the other games already use.

## Tasks

1. `packages/lap-replay/ui/replay-scenery-source.ts`: add `lmu` to `sceneApis`.
2. `packages/lap-replay/ui/SpectateScene.tsx`: add "Le Mans Ultimate" to `sceneGameLabels`.
3. `packages/lap-replay/ui/SpectateSceneRuntime.ts`: confirm a `204` car response selects the bundled LMU class model; change it only if it does not.
4. `packages/lap-replay/ui/SpectateSceneRuntime.ts`: lower LMU cars and tire trails onto a road drawn at its own height, as for AC EVO (C2, C9).
5. `packages/lap-replay/test/e2e/compare/lmu-scene.spec.ts`: scenarios S1 to S4, extending the `fm-scene.spec.ts` helpers.
6. `user-docs/guides/spectate-view.md` and `UNRELEASED.md`: LMU scene, simplified scenery and the folder setting.

Work can start on contract-shaped responses, but S1 to S4 must run against the real server.

## Verification

- S1 to S4 pass, covering C3 to C7.
- S5 screenshots reviewed for C4 and E5.
- Existing AC EVO, F1 25 and Forza scene tests still pass.

Done when C2 to C7 and C9 pass with the real backend.

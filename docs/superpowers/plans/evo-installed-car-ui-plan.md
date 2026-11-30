# Installed AC EVO chassis UI plan

[Shared contract](evo-installed-car-contract.md)

Own `SpectateSceneRuntime.ts`, the seeded browser verification, and release notes. Resolve installed geometry before the existing fallback for each recorded AC EVO car in Replay and Compare. Accept wheel metadata only with a successfully decoded chassis. Keep load generation guards and dispose stale clones. Fetch independently of the scenery switch and preserve virtual-wheel animation and mode behavior. F1 stays on its existing selection path. UI development can use contract examples independently; completion depends on live backend integration.

Verify EVO-C1 using real Replay and Compare routes with a known match; inspect asset paths, wheels, and close view. Verify EVO-C2 using the same lap with the archive unavailable and assert original behavior. Verify EVO-C3 in the existing cross-game replay test. Record actual browser outcomes; no mock-only result counts as integration proof.

For EVO-N1, use the existing neutral chassis material for installed and bundled models. Ignore GLB material colors and textures in Replay and Compare so the virtual indicators remain readable. Leave wheel, brake, marker, and lap-line colors unchanged. Verify close-up Solid, Wire, and Hidden against the real dashboard with and without an installed archive.

For EVO-W1/W2, consume validated wheel centers and axle tire dimensions in Replay and Compare. Use the same centers for virtual tires, spring anchors, and traction contacts. Leave fallback models unchanged. Verify close-up Replay and cover banked contact endpoints with the existing trail regression tests.

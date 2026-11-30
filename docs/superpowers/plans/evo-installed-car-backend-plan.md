# Installed AC EVO chassis backend plan

[Shared contract](evo-installed-car-contract.md)

Own `packages/lap-replay/server/evo-scene-routes.ts` and the EVO chassis encoder. Reuse scene source invalidation, archive reader, catalog, and mesh decoder. Index wheel-free exteriors by exact asset folder; resolve the authored axle data referenced by the corresponding car data, validate dimensions, transform the mesh and package GLB extras. Invalid IDs never become archive paths. Missing and unsupported assets return contract errors instead of representative geometry. Scene worker host already forwards the new route. Backend owns GLB schema and the real-archive route checks; UI can work against the contract independently.

Verify EVO-C1 through authenticated dashboard Replay and Compare against installed data. Verify EVO-C2 through dashboard error cases and Replay with archive disabled. Verify EVO-C3 by running the shared cross-game scenario after UI integration. Record failures and unreadable asset formats separately from missing IDs.

For EVO-T1 and EVO-T2, preserve mesh sections and the selected UV channel per base-color map. Decode with the existing EVO material reader, embed deduplicated sRGB PNGs, and keep untextured primitives when textures are unsupported or missing. Verify the delivered GLB through real Replay and Compare and inspect its mapped and unmapped primitives.

For EVO-T3, request the additional map types only for cars and pack compatible linear scalar maps into glTF channels. Preserve independent UV bindings for normal, occlusion, and emissive. Use the installed Porsche and dashboard to verify actual texture bindings and decode every embedded image.

For EVO-P1 and EVO-P2, follow the actor's ordered visual-preset references and use the first preset's recognized body paint binding. Emit its replacement material and linear RGB paint factor in the existing GLB. Ignore missing or malformed optional preset assets without rejecting geometry. Verify the white Porsche and blue GR86 factors through the real dashboard route.

For EVO-W1/W2, decode the exterior's wheel bind hierarchy and the physics record's default tire dimensions. Emit optional calibration on the existing GLB and retain its legacy geometry when bind data is unavailable. Verify Porsche and GR86 through the dashboard worker; report unsupported archive variants.

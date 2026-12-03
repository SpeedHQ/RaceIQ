# Game installation settings UI plan

[Shared contract and E2E scenarios](./game-installs-contract.md)

Own `client/src/components/settings/GamesSection.tsx`, install controls, English source messages, and the Settings release note. Keep one row per known game, with install controls and the visibility switch when its adapter is enabled. Render a Found or Not found badge next to the name and prefill the folder input with the current path. Keep Save disabled for an unchanged path. Reuse shared Button, Input, Switch, Badge, authenticated fetch, and native folder picker. Distinguish loading and unavailable states from a missing installation. Keep typed input available if Browse fails. Only Save commits a changed folder; reset restores automatic detection. Keep current status on rejected saves.

Acceptance: GI1 (detection and visibility), GI2 (validation and reload), GI3 (stale and reset), GI4 (native selection, cancel, unavailable fallback), GI5 (no remote disclosure or editing), GI6 (folder settings include every game). Use fixtures against the contract during independent work if needed, but verify using the real application and shared scenarios. Localized copy follows the existing Paraglide fallback. Backend integration only gates final verification.

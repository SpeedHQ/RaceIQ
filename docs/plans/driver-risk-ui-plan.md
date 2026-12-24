# Driver risk levels: UI plan

Contract: [driver-risk-contract.md](driver-risk-contract.md).

## Scope

Overlay relative widget (also used in the live dashboard) and radar widget in `packages/overlays/ui/`, colour tokens, copy. Uses contract fixtures until backend lands.

## Tasks

1. `--risk-clean|low|medium|high` colour tokens.
2. Relative rows: risk marker coloured by level with an accessible label; nothing when risk is unknown.
3. Radar: outline ring on car markers coloured by level; proximity fill unchanged.
4. Sample/fixture data covering each level.

## Acceptance

RISK-1, RISK-4, RISK-5 visible in the relative widget and radar; Playwright E2E through the overlay page with seeded live frames.

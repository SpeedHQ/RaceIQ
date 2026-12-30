# Game packs and v1 setup: UI plan

Contract: [game pack repository and v1 setup](game-pack-repository-contract.md). Server work: [server and packaging plan](game-pack-repository-backend-plan.md). Decision: [ADR 0037](../adr/0037-game-packs-in-their-own-repository.md).

## Scope

The setup wizard, the redirect to it, and download progress. No change to the look of other pages, and no server work. The UI can be built against contract-conforming responses before the server is ready.

## Owned files

- `packages/settings/ui/onboarding/` and its tests
- `apps/client/src/lib/auth-redirect.ts`, `apps/client/src/routes/onboarding.tsx`
- `packages/session-analyse/ui/time-loss/TrackPhoto.tsx`
- `packages/client-platform/src/rpc/platform-routes.ts`, `dashboard-auth.ts`
- English messages in `packages/client-platform/messages/en.json`; other languages through one translation pass

## Tasks

1. Redirect to `/onboarding` on `setupDue` instead of `onboardingComplete`. (P3, E2, E6)
2. For a returning driver, open with a short "RaceIQ 1.0" step that says why setup is shown and that laps and settings are kept. Fill in every step from saved settings. There is no close button until the end; every step can be continued without changes. (P3)
3. Save `gamesChosen: true` together with the games. (P1)
4. After the games step, show one quiet line with the download progress of the chosen games in every later step. It never blocks **Continue**. On failure it says maps arrive later and that RaceIQ retries. (P1, P4, E3, E4)
5. Add user-facing release notes and update the setup page in `user-docs/`.

6. Read the ground each birds-eye picture covers from the pack's `index.json` instead of a file built into the app. A missing file shows the plain map. (P8, P4)

## Verification

- Component tests: filled-in choices for a returning driver, and progress states.
- Browser: S1, S3, S4, S6 and S9 from the contract, at desktop and phone width.
- Complete when P1, P3, P4 and P6 pass against the real server, not only against fixed responses.

### Features

- In Settings, automatic iRacing capture now lives on the iRacing entry under Games.

### Fixes

- In Settings, the Connection page now explains that Forza Motorsport and F1 25 share the same UDP port.

### Internal

- Local dev worktrees share one Turbo cache in the OS temp directory (CI unchanged); `bun run turbo:clean` deletes it.
- Faster CI: every workflow restores one Bun package cache saved once per platform, browser E2E shards skip full-history checkout and upload smaller artifacts; API-only and pure-logic E2E checks moved to Bun unit/integration tests, and recording suites parse each recording once.

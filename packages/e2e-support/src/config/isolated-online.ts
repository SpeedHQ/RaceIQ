/** Environment for spawned test servers whose Online worker must start without reaching any platform. */
export const ISOLATED_ONLINE_ENV = {
  NODE_ENV: "test",
  RACEIQ_E2E: "1",
  RACEIQ_E2E_ONLINE_ORIGIN: "http://127.0.0.1:1",
  RACEIQ_E2E_AUTH_ORIGIN: "https://127.0.0.1:1",
  RACEIQ_E2E_AUTH_PUBLISHABLE_KEY: "e2e-loopback-only",
} as const;

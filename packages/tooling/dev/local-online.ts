import { startOnlineE2EPlatform } from "@raceiq/online/test-support/online-e2e-platform";

/** Development uses a fake RaceIQ Online server on this computer, unless RACEIQ_DEV_ONLINE_ORIGIN names another one. It forgets everything when it stops. */
export async function localOnlineEnvironment(): Promise<Record<string, string>> {
  const chosen = process.env.RACEIQ_DEV_ONLINE_ORIGIN;
  const origin = chosen || (await startOnlineE2EPlatform()).origin;
  console.log(`[Dev] RaceIQ Online: ${origin}${chosen ? "" : " (fake)"}`);
  return { RACEIQ_DEV_ONLINE_ORIGIN: origin, RACEIQ_BOARDS_URL: process.env.RACEIQ_BOARDS_URL ?? origin };
}

import type { GuardedSetup, SetupsServerServices } from "../services";

/** The guard failure for an LMU setup path; null for other games, no path, or a valid setup. */
export async function lmuSetupFailure(
  resolveGuardedSetupFile: SetupsServerServices["resolveGuardedSetupFile"],
  gameId: string,
  setupPath: string | null | undefined,
): Promise<Extract<GuardedSetup, { ok: false }> | null> {
  if (gameId !== "lmu" || !setupPath) return null;
  const guarded = await resolveGuardedSetupFile("lmu", setupPath);
  return guarded.ok ? null : guarded;
}

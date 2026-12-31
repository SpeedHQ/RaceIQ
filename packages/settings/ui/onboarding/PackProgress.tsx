import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { getGame } from "@raceiq/shared/games/registry";
import type { GamePackStatus } from "@raceiq/shared/platform/runtime/version-info";

function summary(packs: readonly GamePackStatus[]): string {
  if (packs.some(({ state }) => state === "queued" || state === "downloading")) {
    return m.ob_packs_downloading({ ready: packs.filter(({ state }) => state === "ready").length, total: packs.length });
  }
  return packs.some(({ state }) => state === "failed") ? m.ob_packs_failed() : m.ob_packs_ready();
}

/** One line about the files of the chosen games; nothing without games to download. */
export function PackProgress() {
  const packs = useTelemetryStore((state) => state.versionInfo?.packs);
  if (!packs?.length) return null;
  const active = packs.find(({ progress }) => progress);
  const percent = active?.progress?.totalBytes ? Math.min(100, Math.floor((active.progress.receivedBytes / active.progress.totalBytes) * 100)) : 0;
  return (
    <p className="mt-4.5 shrink-0 text-app-subtext text-app-text-secondary @min-[1000px]/onboarding:mt-0">
      <span role="status">{summary(packs)}</span>
      {active && <span className="tabular-nums"> {getGame(active.gameId).displayName}: {percent}%</span>}
    </p>
  );
}

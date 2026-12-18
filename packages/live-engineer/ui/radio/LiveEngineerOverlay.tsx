import { useLiveEngineerStore } from "../store";
import { useMessages, useSettings } from "../bindings";
import { renderOpponentPaceText } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { resolveCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
export function LiveEngineerOverlay({ enabled = true }: { enabled?: boolean }) {
  const { displaySettings } = useSettings();
  const m = useMessages();
  const callout = useLiveEngineerStore((s) => s.current);
  const dismiss = useLiveEngineerStore((s) => s.dismiss);
  const enqueueControl = useLiveEngineerStore((s) => s.enqueueControl);
  if (!enabled || !callout) return null;
  if (callout.family !== "opponent-pace") return null;
  const p = callout.render.parameters;
  return <aside role="status" aria-live="polite" className="w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-app-border bg-app-bg/95 p-4 shadow-xl">
    <p className="text-sm font-semibold">{renderOpponentPaceText(p, "exact-response", undefined, resolveCalloutLanguage(displaySettings.liveEngineerCalloutLanguage, displaySettings.language ?? "en"))}</p>
    <p className="mt-2 text-xs text-app-text-secondary">{m.live_engineer_overlay_lap_summary({ lap: p.playerLapNumber, time: (p.playerLapTimeMs / 1000).toFixed(3), benchmark: (p.benchmarkLapTimeMs / 1000).toFixed(3) })}</p>
    {p.benchmarkDriverName && <p className="text-xs text-app-text-secondary">{p.benchmarkDriverName}{p.className ? ` · ${p.className}` : ""}</p>}
    <div className="mt-3 flex gap-2">
      <button type="button" disabled={!displaySettings.radioRaceEngineerEnabled} className="rounded border border-app-border px-2 py-1 text-xs disabled:opacity-50" onClick={() => enqueueControl({ type: "live-engineer-voice-request", protocolVersion: 3, action: "exact-pace", requestId: crypto.randomUUID(), decisionId: callout.decisionId })}>{m.live_engineer_overlay_speak_exact_pace()}</button>
      <button type="button" className="rounded border border-app-border px-2 py-1 text-xs" onClick={dismiss}>{m.live_engineer_overlay_dismiss()}</button>
    </div>
  </aside>;
}

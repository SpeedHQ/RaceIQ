import { severityRangeColor } from "@raceiq/scene-3d/colors";
import type { ReplayLineSpread as LineSpreadTrace } from "../contracts/host"
import { useMessages } from "./host"
import { useSyncExternalStore } from "react";
import type { SpectateController, ReplaySession } from "@raceiq/lap-replay-contracts";
import { meanLineSpread, windowLineSpread, type RaceLineSpread } from "./spectate-line-spread";

type LineScoreProps = { pair: ReplaySession; controller: SpectateController } & (
  | { trace: LineSpreadTrace | null | undefined; raceLine?: never }
  | { trace?: never; raceLine: RaceLineSpread }
);

export function SpectateLineScore({ trace, raceLine, pair, controller }: LineScoreProps) { const m = useMessages(); const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
const startTime = Math.max(0, snapshot.time - 1);
const start = raceLine ? null : controller.sample(startTime).a?.distance;
const end = snapshot.a?.distance;
const spread = raceLine
  ? meanLineSpread(raceLine.times, raceLine.spreadM, Math.max(startTime, raceLine.times[0]!), snapshot.time)
  : start == null || end == null || !(pair.a.distance > 0) || !pair.a.hasProgress || snapshot.time > pair.a.duration
    ? null
    : windowLineSpread(trace, start / pair.a.distance, end / pair.a.distance);
// Match the whole-lap score's five-metre full scale.
const score = spread === null ? null : Math.max(0, Math.min(100, Math.round(100 - spread * 20)));
const color = score === null ? undefined : severityRangeColor(100 - score, [20, 40]);
const label = raceLine ? `${m.spectate_line_similarity()} · ${m.overlay_racing_line()}` : m.spectate_line_similarity();
return (
  <section className={`absolute right-3 z-20 w-40 rounded-md border border-app-border bg-app-bg/90 px-3 py-2 shadow-sm backdrop-blur-sm ${raceLine ? "bottom-3 sm:bottom-auto sm:top-3" : "top-3 max-sm:left-[3.75rem] max-sm:right-auto"}`} aria-label={label}>
    <div className="text-app-caption font-medium text-app-text-muted">{label} <span className="text-app-text-dim">· 1 s</span></div>
    {score !== null && spread !== null ? (
      <>
        <div className="font-mono tabular-nums text-lg font-semibold leading-tight" style={{ color }}>{score}%</div>
        <div className="text-app-micro tabular-nums text-app-text-dim">{m.spectate_mean_spread({ spread: spread.toFixed(2) })}</div>
      </>
    ) : (
      <>
        <div className="font-mono tabular-nums text-lg font-semibold leading-tight text-app-text-dim">—</div>
        <div className="text-app-micro tabular-nums text-app-text-dim">{m.spectate_mean_spread({ spread: "—" })}</div>
      </>
    )}
  </section>
); }

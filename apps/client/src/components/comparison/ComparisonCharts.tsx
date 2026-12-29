import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ChartRange } from "@/lib/chart-range";
import { useEffect, useMemo, useState } from "react";
import { TelemetryChart } from "@/components/TelemetryChart";
import { TimeDelta } from "@/components/TimeDelta";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import { COLOR_A, COLOR_B } from "@/lib/comparison-utils";
import { replayPartsLap, sampleLapValues } from "@raceiq/lap-replay/ui"
import type { LapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import type { ReplayPartsSource } from "@raceiq/lap-replay-contracts";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { buildSpectateChannels, channelValue } from "@raceiq/lap-replay/ui"
import { CATEGORY_LABELS, classify, type Category } from "@raceiq/lap-replay/ui"
import { m } from "@raceiq/client-platform/messages";

type ChartSource = Pick<ReplayPartsSource, "list" | "parts">;

function chartLap({ list, parts }: ChartSource, gameId: GameId, comparison: ComparisonData, side: "a" | "b") {
  return replayPartsLap({ list, parts, summary: null }, { gameId, comparison, side });
}

export function ComparisonCharts({
  comparison,
  replays,
  units,
  onCursorMove,
  onRangeSelect,
  visibleRange,
  refining = false,
  onZoomOut,
}: {
  comparison: ComparisonData;
  replays: { a: LapReplayParts; b: LapReplayParts };
  units: ReturnType<typeof useUnits>;
  onCursorMove: (distance: number | null) => void;
  onRangeSelect?: (start: number, end: number) => void;
  visibleRange: ChartRange | null;
  refining?: boolean;
  onZoomOut?: () => void;
}) {
  const gameId = useGameId();
  // The insights over the whole lap arrive after its parts; the charts do not show them.
  const listA = replays.a.source?.list, partsA = replays.a.source?.parts;
  const listB = replays.b.source?.list, partsB = replays.b.source?.parts;
  const [category, setCategory] = useState<Category>("inputs");
  const pair = useMemo(() => {
    if (!gameId || !listA || !listB || !partsA?.every(Boolean) || !partsB?.every(Boolean)) return null;
    return {
      gameId, comparison,
      a: chartLap({ list: listA, parts: partsA }, gameId, comparison, "a"),
      b: chartLap({ list: listB, parts: partsB }, gameId, comparison, "b"),
    };
  }, [gameId, comparison, listA, partsA, listB, partsB]);
  const channels = useMemo(() => pair ? buildSpectateChannels(pair)
    .filter((channel) => channel.derived !== "delta")
    .flatMap((channel) => channel.components.map((component) => ({ channel, component })))
    .filter(({ channel, component }) => [pair.a, pair.b].some((lap, index) => lap.samples.some((sample) =>
      channelValue({ ...sample, pose: null }, channel, component.key, index === 0 ? "a" : "b") !== null,
    ))) : [], [pair]);
  const categories = useMemo(() => (Object.keys(CATEGORY_LABELS) as Category[])
    .filter((item) => channels.some(({ channel }) => classify(channel) === item)), [channels]);
  const selectedCategory = categories.includes(category) ? category : categories[0];
  useEffect(() => setCategory("inputs"), [comparison.lapA.id, comparison.lapB.id]);
  const readings = useMemo(() => pair ? {
    a: comparison.traces.elapsedTimeA.map((time) => Number.isFinite(time) ? sampleLapValues(pair.a, time) : null),
    b: comparison.traces.elapsedTimeB.map((time) => Number.isFinite(time) ? sampleLapValues(pair.b, time) : null),
  } : null, [pair, comparison]);
  const charts = useMemo(() => {
    if (!readings) return [];
    return channels.filter(({ channel }) => classify(channel) === selectedCategory).map(({ channel, component }) => {
      const unit = channel.id === "motion.speed" ? units.speedLabel : channel.unit === "°C" || channel.unit === "C" ? units.tempLabel : channel.unit;
      const convert = (value: number | null) => value === null ? NaN : channel.id === "motion.speed" ? units.speed(value) : channel.unit === "°C" || channel.unit === "C" ? units.temp(value) : value;
      const label = channel.derived === "g-force" ? m.spectate_g_force()
        : channel.derived === "balance" ? m.spectate_balance()
        : channel.derived === "grip" ? m.spectate_grip_demand()
        : channel.derived === "compression-bias" ? m.analyse_suspension_compression_bias()
        : channel.derived === "wear-rate" ? m.analyse_wheels_wear_s() : channel.label;
      const componentLabel = channel.derived === "compression-bias" ? (component.key === "front" ? m.analyse_suspension_front() : m.analyse_suspension_left()) : component.label;
      const title = [label, componentLabel, unit ? `(${unit})` : ""].filter(Boolean).join(" ");
      return {
        key: `${channel.id}:${component.key}`, title,
        data: {
          distance: comparison.traces.distance,
          values: [readings.a.map((reading) => convert(channelValue(reading, channel, component.key, "a"))), readings.b.map((reading) => convert(channelValue(reading, channel, component.key, "b")))],
          labels: [`A — ${title}`, `B — ${title}`], colors: [COLOR_A, COLOR_B],
        },
      };
    });
  }, [readings, channels, selectedCategory, units, comparison.traces.distance]);
  const timeDelta = useMemo(() => comparison.timeDelta.map((delta) => -delta), [comparison.timeDelta]);
  const error = pair ? null : replays.a.wholeLapError ?? replays.b.wholeLapError;
  const chartProps = { syncKey: "lap-compare", onCursorMove, onRangeSelect, visibleRange, onZoomOut };
  return (
    <div className="flex min-w-0 flex-none flex-col gap-[14px] @5xl/workspace:min-h-0 @5xl/workspace:flex-1 @5xl/workspace:overflow-hidden">
        {categories.length > 0 && <div role="tablist" aria-label={m.label_category()} className="flex max-w-full shrink-0 self-start overflow-x-auto rounded-full bg-app-card p-[3px]">
          {categories.map((item, index) => <button key={item} type="button" role="tab"
            id={`compare-category-${item}`} aria-controls="compare-telemetry-channels"
            aria-selected={selectedCategory === item} tabIndex={selectedCategory === item ? 0 : -1}
            onClick={() => setCategory(item)}
            onKeyDown={(event) => {
              const next = event.key === "ArrowRight" ? (index + 1) % categories.length
                : event.key === "ArrowLeft" ? (index + categories.length - 1) % categories.length
                : event.key === "Home" ? 0 : event.key === "End" ? categories.length - 1 : -1;
              if (next < 0) return;
              event.preventDefault();
              setCategory(categories[next]!);
              document.getElementById(`compare-category-${categories[next]}`)?.focus();
            }}
            className={`h-8 shrink-0 cursor-pointer rounded-full px-3.5 text-app-detail font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent ${selectedCategory === item ? "bg-app-surface-hover text-app-text" : "text-app-text-secondary hover:text-app-text"}`}>
            {m[CATEGORY_LABELS[item]]()}
          </button>)}
        </div>}
      <div data-testid="compare-chart-column" aria-busy={refining} className="@5xl/workspace:min-h-0 @5xl/workspace:flex-1 @5xl/workspace:overflow-y-auto">
        <div data-testid="compare-time-delta" className="bg-app-bg pb-[14px] @5xl/workspace:sticky @5xl/workspace:top-0 @5xl/workspace:z-20">
          <div className="rounded-app-card bg-app-card px-5 py-4">
            <TimeDelta distances={comparison.traces.distance} timeDelta={timeDelta} height={140} title={m.compare_time_delta()} {...chartProps} />
          </div>
        </div>
      {error ? <div role="alert" className="text-status-danger text-app-detail">
        <p>{m.spectate_replay_failed()} {error.message}</p>
        <button type="button" onClick={() => { for (const replay of [replays.a, replays.b]) if (replay.wholeLapError) replay.loading.retry(); }} className="underline">{m.spectate_retry()}</button>
      </div> : !pair ? <LoadingIndicator label={m.compare_loading()} /> : <>
        <div id="compare-telemetry-channels" role="tabpanel" aria-labelledby={selectedCategory ? `compare-category-${selectedCategory}` : undefined} data-testid="compare-telemetry-channels">
          <div className="flex flex-col gap-[14px]">
            {charts.map(({ key, title, data }) => <div key={key} data-channel={key} className="rounded-app-card bg-app-card px-5 py-4">
              <TelemetryChart data={data} height={180} title={title} {...chartProps} />
            </div>)}
            {!channels.length && <p className="text-app-detail text-status-unavailable">{m.compare_telemetry_unavailable()}</p>}
          </div>
        </div>
      </>}
      </div>
    </div>
  );
}

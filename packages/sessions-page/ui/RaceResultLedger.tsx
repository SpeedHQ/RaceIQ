import type { GameId } from "@raceiq/shared/games/ids";
import type { RaceResult } from "@raceiq/shared/racing/results/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { isPracticeSession } from "@raceiq/shared/racing/sessions/session-type";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useSessionResult } from "@raceiq/client-platform/hooks/session-queries";
import { cn } from "@raceiq/frontend-pure/class-names";
import { m } from "@raceiq/client-platform/messages";

type RaceResultTimelineNode =
  | { kind: "qualifying"; position: number }
  | { kind: "start"; position: number | null }
  | {
      kind: "pit";
      sequence: number;
      lapNumber: number | null;
      durationSeconds: number | null;
      service: RaceResult["events"][number]["service"];
      tyreChange: unknown;
      fuelAdded: number | null;
    }
  | {
      kind: "penalty";
      sequence: number;
      lapNumber: number | null;
      /** As the game or the screen reader names it; null when unknown. */
      penaltyType: string | null;
      penaltyTime: number;
      distance: { value: number; unit: string } | null;
    }
  | {
      kind: "position";
      sequence: number;
      lapNumber: number | null;
      direction: "up" | "down";
      position: number | null;
    }
  | {
      kind: "finish";
      classification: RaceResult["classification"];
      finishingPosition: number | null;
    };

const RESULT_PRESENTATION: Record<RaceResult["classification"], { label: string; surfaceClassName: string; accentClassName: string }> = {
  finished: {
    label: m.race_result_finish(),
    surfaceClassName: "border-status-success/50 bg-status-success/10",
    accentClassName: "text-status-success",
  },
  dnf: {
    label: m.race_result_dnf(),
    surfaceClassName: "border-status-danger/50 bg-status-danger/10",
    accentClassName: "text-status-danger",
  },
  retired: {
    label: m.race_result_retired(),
    surfaceClassName: "border-status-danger/50 bg-status-danger/10",
    accentClassName: "text-status-danger",
  },
  disqualified: {
    label: m.race_result_disqualified(),
    surfaceClassName: "border-status-danger/50 bg-status-danger/10",
    accentClassName: "text-status-danger",
  },
  "not-classified": {
    label: m.race_result_not_classified(),
    surfaceClassName: "border-status-warning/50 bg-status-warning/10",
    accentClassName: "text-status-warning",
  },
  qualifying: {
    label: m.race_result_qualifying(),
    surfaceClassName: "border-status-info/50 bg-status-info/10",
    accentClassName: "text-status-info",
  },
  unknown: {
    label: m.race_result_unavailable(),
    surfaceClassName: "border-transparent bg-app-text/10",
    accentClassName: "text-app-text-secondary",
  },
};

type PenaltyNode = Extract<RaceResultTimelineNode, { kind: "penalty" }>;

const hasAmount = ({ penaltyTime, distance }: PenaltyNode): boolean => penaltyTime > 0 || distance !== null;

const PENALTY_LABELS: Readonly<Record<string, () => string>> = {
  time: m.race_result_penalty_type_time,
  distance: m.race_result_penalty_type_distance,
  "drive-through": m.settings_standings_penalty_drive_through,
  "drive-through-cutting": m.race_result_penalty_type_drive_through_cutting,
  "stop-and-go-10-cutting": () => m.race_result_penalty_type_stop_go_cutting({ seconds: 10 }),
  "stop-and-go-20-cutting": () => m.race_result_penalty_type_stop_go_cutting({ seconds: 20 }),
  "stop-and-go-30-cutting": () => m.race_result_penalty_type_stop_go_cutting({ seconds: 30 }),
  "disqualified-cutting": m.race_result_penalty_type_disqualified_cutting,
  "remove-best-lap-time-cutting": m.race_result_penalty_type_best_lap_cutting,
  "drive-through-pit-speeding": m.race_result_penalty_type_drive_through_pit_speeding,
  "stop-and-go-10-pit-speeding": () => m.race_result_penalty_type_stop_go_pit_speeding({ seconds: 10 }),
  "stop-and-go-20-pit-speeding": () => m.race_result_penalty_type_stop_go_pit_speeding({ seconds: 20 }),
  "stop-and-go-30-pit-speeding": () => m.race_result_penalty_type_stop_go_pit_speeding({ seconds: 30 }),
  "disqualified-pit-speeding": m.race_result_penalty_type_disqualified_pit_speeding,
  "remove-best-lap-time-pit-speeding": m.race_result_penalty_type_best_lap_pit_speeding,
  "disqualified-ignored-mandatory-pit": m.race_result_penalty_type_disqualified_mandatory_pit,
  "post-race-time": m.race_result_penalty_type_post_race_time,
  "disqualified-trolling": m.race_result_penalty_type_disqualified_trolling,
  "disqualified-pit-entry": m.race_result_penalty_type_disqualified_pit_entry,
  "disqualified-pit-exit": m.race_result_penalty_type_disqualified_pit_exit,
  "disqualified-wrong-way-old": m.race_result_penalty_type_disqualified_wrong_way,
  "drive-through-ignored-driver-stint": m.race_result_penalty_type_drive_through_driver_stint,
  "disqualified-ignored-driver-stint": m.race_result_penalty_type_disqualified_driver_stint,
  "disqualified-exceeded-driver-stint-limit": m.race_result_penalty_type_disqualified_driver_stint_limit,
  "disqualified-wrong-way": m.race_result_penalty_type_disqualified_wrong_way,
};

const penaltyLabel = ({ penaltyType }: PenaltyNode): string | null => penaltyType === null ? null : PENALTY_LABELS[penaltyType]?.() ?? null;

interface PenaltySource { channel?: unknown; penaltyType?: unknown; penaltyTime?: unknown; penaltyAdded?: unknown; penaltyDistance?: unknown; penaltyDistanceUnit?: unknown }

function penaltySeconds({ penaltyAdded, penaltyTime }: PenaltySource): number {
  if (typeof penaltyAdded === "number") return penaltyAdded;
  return typeof penaltyTime === "number" ? penaltyTime : 0;
}

/** Amounts of the same kind on one lap become one mark with what was added on that lap. */
function addPenalty(nodes: RaceResultTimelineNode[], penalty: PenaltyNode, isRunningTotal: boolean): void {
  const sameLap = penalty.lapNumber === null || !hasAmount(penalty) ? undefined : nodes.find((node): node is PenaltyNode =>
    node.kind === "penalty" && node.lapNumber === penalty.lapNumber && node.penaltyType === penalty.penaltyType && hasAmount(node));
  if (!sameLap) {
    nodes.push(penalty);
    return;
  }
  sameLap.penaltyTime = isRunningTotal ? Math.max(sameLap.penaltyTime, penalty.penaltyTime) : sameLap.penaltyTime + penalty.penaltyTime;
  if (sameLap.distance && penalty.distance) sameLap.distance.value += penalty.distance.value;
}

export function buildRaceResultTimeline(
  result: RaceResult | null | undefined,
  laps: readonly Pick<LapMeta, "id" | "lapNumber" | "classification">[] = [],
): RaceResultTimelineNode[] {
  const practice = result ? isPracticeSession(result.sessionType) : false;
  const qualifyingPosition = practice ? null : result?.qualifyingPosition ?? null;
  let currentPosition = qualifyingPosition;
  const eventNodes: RaceResultTimelineNode[] = [];
  for (const event of result?.events.slice().sort((a, b) => a.sequence - b.sequence) ?? []) {
    if (event.eventType === "penalty") {
      const source: PenaltySource = event.source ?? {};
      // Older ACC events hold only the game's running total.
      const isRunningTotal = typeof source.penaltyAdded !== "number" && source.channel !== "screen.penalty";
      addPenalty(eventNodes, {
        kind: "penalty",
        sequence: event.sequence,
        lapNumber: event.lapNumber,
        penaltyType: typeof source.penaltyType === "string" ? source.penaltyType : null,
        penaltyTime: penaltySeconds(source),
        distance: typeof source.penaltyDistance === "number" && typeof source.penaltyDistanceUnit === "string"
          ? { value: source.penaltyDistance, unit: source.penaltyDistanceUnit }
          : null,
      }, isRunningTotal);
      continue;
    }
    if (event.eventType === "position-change") {
      if (practice) continue;
      const position = event.positionAfter ?? null;
      if (position == null) continue;
      if (currentPosition != null && position === currentPosition) continue;
      eventNodes.push({
        kind: "position",
        sequence: event.sequence,
        lapNumber: event.lapNumber,
        direction: currentPosition == null || position > currentPosition ? "down" : "up",
        position,
      });
      currentPosition = position;
      continue;
    }
    eventNodes.push({
      kind: "pit",
      sequence: event.sequence,
      lapNumber: event.lapNumber,
      durationSeconds: event.durationSeconds,
      service: event.service,
      tyreChange: event.tyreChange,
      fuelAdded: event.fuelAdded,
    });
  }
  const pitLaps = new Set(eventNodes.filter((node) => node.kind === "pit").map((node) => node.lapNumber));
  for (const lap of laps.filter((lap) => lap.classification === "in_lap").sort((a, b) => a.lapNumber - b.lapNumber || a.id - b.id)) {
    if (pitLaps.has(lap.lapNumber)) continue;
    const pit: RaceResultTimelineNode = {
      kind: "pit",
      sequence: -lap.id,
      lapNumber: lap.lapNumber,
      durationSeconds: null,
      service: "unknown",
      tyreChange: null,
      fuelAdded: null,
    };
    const nextEvent = eventNodes.findIndex((node) => "lapNumber" in node && node.lapNumber != null && node.lapNumber >= lap.lapNumber);
    eventNodes.splice(nextEvent === -1 ? eventNodes.length : nextEvent, 0, pit);
    pitLaps.add(lap.lapNumber);
  }
  if (!result && eventNodes.length === 0) return [];
  return [
    ...(qualifyingPosition != null ? [{ kind: "qualifying" as const, position: qualifyingPosition }] : []),
    { kind: "start", position: qualifyingPosition },
    ...eventNodes,
    ...(result ? [{
      kind: "finish" as const,
      classification: result.classification,
      finishingPosition: practice ? null : result.finishingPosition,
    }] : []),
  ];
}

export function formatService(service: RaceResult["events"][number]["service"]): string {
  return service === "unknown" ? m.race_result_pit() : service[0].toUpperCase() + service.slice(1);
}

function tyreChangeLabel(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const change = value as { from?: unknown; to?: unknown };
  if (typeof change.from === "string" && typeof change.to === "string") return `${change.from} → ${change.to}`;
  if (typeof change.to === "string") return `→ ${change.to}`;
  return null;
}

function ResultFlag({ className }: { className: string }) {
  return (
    <svg aria-label={m.race_result_flag_aria()} className={cn("size-5", className)} viewBox="0 0 24 24" fill="none" role="img">
      <path d="M6 21V4m0 1h11l-2 3 2 3H6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 5h2v2H8zm4 0h2v2h-2zM8 9h2v2H8zm4 0h2v2h-2z" fill="currentColor" />
    </svg>
  );
}

/** Null for a penalty without an amount, such as a drive-through. */
function penaltyAmount({ penaltyTime, distance }: PenaltyNode): string | null {
  if (penaltyTime > 0) return `+${Number(penaltyTime.toFixed(2))}s`;
  return distance && `+${Number(distance.value.toFixed(3))} ${distance.unit}`;
}

/** What was added on each lap of a session, by lap number. */
export function lapPenalties(result: RaceResult): ReadonlyMap<number, string> {
  const labels = new Map<number, string>();
  for (const node of buildRaceResultTimeline(result)) {
    if (node.kind !== "penalty" || node.lapNumber === null) continue;
    const label = penaltyAmount(node) ?? penaltyLabel(node) ?? m.race_result_penalty();
    labels.set(node.lapNumber, [labels.get(node.lapNumber), label].filter(Boolean).join(", "));
  }
  return labels;
}

function TimelineNode({ node }: { node: RaceResultTimelineNode }) {
  const circleClassName = "flex size-16 shrink-0 items-center justify-center gap-1 rounded-full border text-app-compact font-semibold";

  if (node.kind === "qualifying" || node.kind === "start") {
    const qualifying = node.kind === "qualifying";
    const label = qualifying ? m.race_result_qualified() : m.race_result_start();
    const detail = node.position != null
      ? qualifying ? m.race_result_qualified_position({ position: node.position }) : m.race_result_grid_position({ position: node.position })
      : m.race_result_session_begins();
    return (
      <div
        role="img"
        className={cn(circleClassName, qualifying ? "border-status-info/50 bg-status-info/10 text-status-info" : "border-transparent bg-app-text/10 text-app-text")}
        title={`${label}: ${detail}`}
        aria-label={`${label}: ${detail}`}
      >
        <span className="flex flex-col items-center gap-0.5">
          <span>{label}</span>
          {node.position != null && <span className="font-mono text-app-detail tabular-nums">P{node.position}</span>}
        </span>
      </div>
    );
  }

  if (node.kind === "position") {
    const gained = node.direction === "up";
    const Arrow = gained ? ArrowUp : ArrowDown;
    const detail = [
      gained ? m.race_result_gained() : m.race_result_lost(),
      node.position != null ? m.race_result_to_position({ position: node.position }) : null,
      node.lapNumber != null ? m.race_result_end_lap({ lap: node.lapNumber }) : null,
    ].filter(Boolean).join(" · ");
    return (
      <div
        role="img"
        className={cn(circleClassName, gained ? "border-status-success/50 bg-status-success/10 text-status-success" : "border-status-danger/50 bg-status-danger/10 text-status-danger")}
        title={detail}
        aria-label={detail}
      >
        <Arrow aria-hidden="true" className="size-4" />
        <span aria-hidden="true" className="font-mono text-app-detail tabular-nums">{node.position}</span>
      </div>
    );
  }

  if (node.kind === "penalty") {
    const amount = penaltyAmount(node);
    const detail = [
      m.race_result_penalty(),
      node.lapNumber != null ? m.race_result_lap({ lap: node.lapNumber }) : null,
      penaltyLabel(node),
      node.penaltyTime > 0 ? m.race_result_penalty_time({ duration: Number(node.penaltyTime.toFixed(2)) }) : node.distance && amount,
    ].filter(Boolean).join(" · ");
    return (
      <div role="img" className={cn(circleClassName, "flex-col gap-0 border-status-danger/50 bg-status-danger/10 text-status-danger")} title={detail} aria-label={detail}>
        {m.race_result_penalty()}
        {amount && <span aria-hidden="true" className="font-mono text-app-detail tabular-nums">{amount}</span>}
      </div>
    );
  }

  if (node.kind === "finish") {
    const presentation = RESULT_PRESENTATION[node.classification];
    const detail = node.classification !== "qualifying" && node.finishingPosition != null
      ? `${presentation.label} · ${m.race_result_finish_position({ position: node.finishingPosition })}`
      : presentation.label;
    return (
      <div role="img" className={cn(circleClassName, presentation.surfaceClassName, presentation.accentClassName)} title={detail} aria-label={detail}>
        <span aria-hidden="true"><ResultFlag className={presentation.accentClassName} /></span>
        {node.classification !== "qualifying" && node.finishingPosition != null && <span aria-hidden="true" className="font-mono tabular-nums">{node.finishingPosition}</span>}
      </div>
    );
  }

  const detail = [
    formatService(node.service),
    node.lapNumber != null ? m.race_result_lap({ lap: node.lapNumber }) : null,
    node.durationSeconds != null ? m.race_result_stop_duration({ duration: node.durationSeconds.toFixed(1) }) : null,
    tyreChangeLabel(node.tyreChange),
    node.fuelAdded != null ? m.race_result_fuel_added({ fuel: node.fuelAdded.toFixed(1) }) : null,
  ].filter(Boolean).join(" · ");
  return (
    <div role="img" className={cn(circleClassName, "border-app-accent/50 bg-app-accent/10 text-app-accent")} title={detail} aria-label={detail}>
      {m.race_result_pit()}
    </div>
  );
}

export function RaceResultLedger({ sessionId, gameId, enabled, laps }: { sessionId: number; gameId: GameId; enabled: boolean; laps: readonly LapMeta[] }) {
  const resultQuery = useSessionResult(sessionId, gameId, enabled);
  const nodes = buildRaceResultTimeline(resultQuery.data, laps);

  if (nodes.length === 0) {
    if (resultQuery.isLoading) return <div className="ses-result text-sm text-app-text-secondary">{m.race_result_loading_timeline()}</div>;
    if (resultQuery.isError) return <div className="ses-result text-sm text-app-text-secondary">{m.race_result_timeline_unavailable()}</div>;
    return <div className="ses-result text-sm text-app-text-secondary">{m.race_result_no_timeline()}</div>;
  }
  return (
    <section aria-label={m.race_result_timeline()} className="ses-result">
      <div className="mb-3 text-base font-bold">{m.race_result_timeline()}</div>
      <div className="overflow-x-auto pb-1">
        <div className="flex min-w-max items-center">
          {nodes.map((node, index) => (
            <div key={"sequence" in node ? `${node.kind}-${node.sequence}` : node.kind} className="flex items-center">
              <div className="flex flex-col items-center gap-1">
                <TimelineNode node={node} />
                <span aria-hidden="true" className="h-4 whitespace-nowrap text-app-detail text-app-text-secondary">
                  {"lapNumber" in node && node.lapNumber != null && m.race_result_lap({ lap: node.lapNumber })}
                </span>
              </div>
              {index < nodes.length - 1 && <div aria-hidden="true" className="mb-5 h-px w-6 bg-app-text/25" />}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

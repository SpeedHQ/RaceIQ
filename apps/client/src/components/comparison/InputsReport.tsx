import { CornerActionText, OutdatedReportNotice } from "@raceiq/assistant-ui/ui";
import { m } from "@raceiq/client-platform/messages";
import { localizeChatGptRecovery } from "@raceiq/client-platform/settings/chatgpt-recovery";
import { useCornerFocusController } from "@raceiq/client-platform/stores/corner-focus";
import { Button } from "@raceiq/client-ui/button";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { cn } from "@raceiq/frontend-pure/class-names";
import { cornerReferences, parseCornerActions } from "@raceiq/lap-replay-contracts";
import { formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";
import { LoaderCircle, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { type ReactNode, useId, useMemo } from "react";
import type { InputsAnalysis } from "./compare-ai-types";

const PANEL = "min-w-0 rounded-app-card bg-app-card px-[22px]";
const ICON_BUTTON = "size-9 !rounded-full text-app-text-muted hover:bg-app-selected hover:text-app-text pointer-coarse:size-11";

type InlineText = (text: string, path: string) => ReactNode;
type TrackSegment = { name: string; startFrac: number; endFrac: number };

function findTrackSegment(segments: readonly TrackSegment[] | undefined, name: string): TrackSegment | undefined {
  const wanted = name.toLowerCase();
  return segments?.find((segment) => {
    const known = segment.name.toLowerCase();
    return known === wanted || known.includes(wanted) || wanted.includes(known);
  });
}

function timeColor(seconds: number): string {
  if (Math.abs(seconds) < 0.005) return "text-app-text";
  return seconds < 0 ? "text-(--delta-gain)" : "text-(--delta-loss)";
}

/** Takes the report's place while it is written. */
export function InputsReportRunning() {
  return (
    <div className={`${PANEL} flex items-center gap-4 pt-[18px] pb-5`}>
      <LoaderCircle aria-hidden="true" className="size-[22px] shrink-0 text-app-text motion-safe:animate-spin" />
      <div className="min-w-0 text-app-subtext">
        <p className="relative inline-block font-semibold text-app-text">
          {m.compare_inputs_comparing()}
          <span aria-hidden="true" className="shimmer absolute inset-0 motion-reduce:hidden">{m.compare_inputs_comparing()}</span>
        </p>
        <p className="text-app-text-muted">{m.compare_ai_keep_using()}</p>
      </div>
    </div>
  );
}

export interface InputsReportProps {
  analysis: InputsAnalysis;
  outdated: { reason?: AnalysisStaleReason } | null;
  error: string | null;
  disabled: boolean;
  /** True right after a run, so only a new report slides in. */
  isNew: boolean;
  trackSegments?: readonly TrackSegment[];
  onJumpToFrac?: (frac: number) => void;
  onRegenerate: () => void;
  onDelete: () => void;
}

/** The AI report on both laps' inputs: the verdict, a card per segment, and the coaching. */
export function InputsReport({ analysis, outdated, error, disabled, isNew, trackSegments, onJumpToFrac, onRegenerate, onDelete }: InputsReportProps) {
  const title = useId();
  const actions = useMemo(() => parseCornerActions(analysis.actions), [analysis.actions]);
  const cornerFocus = useCornerFocusController();
  const jumpTo = ({ startFrac, endFrac }: TrackSegment) => onJumpToFrac?.((startFrac + endFrac) / 2);
  // Without a replay on the page a corner link moves the chart cursor instead.
  const jumpToCorner = cornerFocus.enabled ? undefined : ({ label }: { label: string }) => {
    const corner = findTrackSegment(trackSegments, label);
    if (corner) jumpTo(corner);
  };
  const inline: InlineText = (text, path) => {
    const matching = actions.filter((action) => action.path === path);
    return <CornerActionText onFocus={jumpToCorner} text={text} actions={matching.length > 0 ? matching : cornerReferences(text, cornerFocus.turns, "linked")} />;
  };
  const focusSegment = (name: string) => {
    const segment = findTrackSegment(trackSegments, name);
    if (!segment || !(cornerFocus.enabled || onJumpToFrac)) return undefined;
    return () => {
      if (cornerFocus.enabled) cornerFocus.focus({ id: `inputs:${segment.name}`, cornerKey: segment.name, label: segment.name, target: "linked", span: { start: 0, end: 1 } }, { loop: false });
      else jumpTo(segment);
    };
  };

  return (
    <section aria-labelledby={title} data-slot="compare-ai-report" className={cn(PANEL, "pt-4 pb-[22px] text-app-subtext text-app-text", isNew && "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-300")}>
      <header className="flex min-h-10 items-center gap-1">
        <h2 id={title} className="flex min-w-0 flex-1 items-center gap-2 text-app-heading font-semibold">
          <Sparkles aria-hidden="true" className="size-[17px] shrink-0" />
          {m.compare_ai_report()}
        </h2>
        <Button type="button" variant="app-ghost" size="icon" className={ICON_BUTTON} disabled={disabled} aria-label={m.label_regenerate()} title={m.label_regenerate()} onClick={onRegenerate}><RefreshCw /></Button>
        <Button type="button" variant="app-ghost" size="icon" className={ICON_BUTTON} disabled={disabled} aria-label={m.common_delete()} title={m.common_delete()} onClick={onDelete}><Trash2 /></Button>
      </header>
      {error && (
        <div role="alert" className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-status-danger">
          <span className="min-w-0 wrap-anywhere">{localizeChatGptRecovery(error) ?? error}</span>
          <Button type="button" variant="app-outline" size="app-sm" disabled={disabled} onClick={onRegenerate}>{m.label_retry()}</Button>
        </div>
      )}
      {outdated && <OutdatedReportNotice reason={outdated.reason} onRegenerate={onRegenerate} disabled={disabled} className="mt-1 max-w-[34em]" />}
      {analysis.verdict && <p className="max-w-[36em] pt-1.5 text-app-visualization-value leading-snug text-pretty wrap-anywhere">{inline(analysis.verdict, "verdict")}</p>}
      <div className="mt-[22px] grid grid-cols-1 gap-[14px] @[640px]/report:grid-cols-2 @[1180px]/report:grid-cols-4">
        {analysis.segments?.map((segment, index) => (
          <SegmentCard key={`${index}-${segment.name}`} segment={segment} path={`segments[${index}]`} inline={inline} onFocus={focusSegment(segment.name)} />
        ))}
        {analysis.coaching?.length > 0 && <Coaching tips={analysis.coaching} inline={inline} />}
      </div>
    </section>
  );
}

function SegmentCard({ segment: { name, deltaSeconds, throttle, brake, steering, action }, path, inline, onFocus }: {
  segment: InputsAnalysis["segments"][number];
  path: string;
  inline: InlineText;
  /** Shows the segment on the map. Missing when the track has no such segment. */
  onFocus?: () => void;
}) {
  const title = useId();
  const inputs = [
    { label: m.chart_throttle(), text: throttle, field: "throttle" },
    { label: m.chart_brake(), text: brake, field: "brake" },
    { label: m.analyse_chart_steering(), text: steering, field: "steering" },
  ].filter(({ text }) => text);
  // The name button has no handler of its own: its click reaches the card.
  return (
    <article aria-labelledby={title} className={cn("min-w-0 rounded-[16px] bg-app-card-raised px-[22px] pt-[18px] pb-5", onFocus && "cursor-pointer")} onClick={onFocus}>
      <header className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 id={title} className="min-w-0 text-app-title font-semibold wrap-anywhere">
          {onFocus ? <button type="button" className="cursor-pointer rounded-md text-left hover:underline hover:underline-offset-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{name}</button> : name}
        </h3>
        {typeof deltaSeconds === "number" && <span className={timeColor(deltaSeconds)}><DotNumber value={formatSignedSeconds(deltaSeconds, 2)} className="text-app-visualization-value" /></span>}
      </header>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-[5px]">
        {inputs.map(({ label, text, field }) => (
          <div key={field} className="col-span-2 grid grid-cols-subgrid">
            <dt className="text-app-text-muted">{label}</dt>
            <dd className="min-w-0 text-app-text-secondary wrap-anywhere">{inline(text, `${path}.${field}`)}</dd>
          </div>
        ))}
      </dl>
      {action && <p className="mt-3.5 rounded-[14px] bg-app-card px-3.5 py-2.5 font-medium wrap-anywhere">{inline(action, `${path}.action`)}</p>}
    </article>
  );
}

function Coaching({ tips, inline }: { tips: InputsAnalysis["coaching"]; inline: InlineText }) {
  const title = useId();
  return (
    <section aria-labelledby={title} className="col-span-full min-w-0 pt-2">
      <h3 id={title} className="text-app-heading font-semibold">{m.compare_coaching_for_lap_a()}</h3>
      <p className="text-app-text-muted">{m.compare_lap_b_target()}</p>
      <ul className="mt-3.5 grid grid-cols-1 gap-x-7 gap-y-3.5 @[640px]/report:grid-cols-3">
        {tips.map(({ tip, detail }, index) => (
          <li key={`${index}-${tip}`} className="min-w-0 wrap-anywhere">
            <p className="font-semibold">{tip}</p>
            {detail && <p className="text-app-text-muted">{inline(detail, `coaching[${index}].detail`)}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

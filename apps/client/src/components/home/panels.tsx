import type { DashboardConsistency, DashboardFavourite, DashboardResponse } from "@raceiq/shared/racing/sessions/dashboard";
import { Link } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { Skeleton } from "@raceiq/client-ui/skeleton";
import { useDashboardCar } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useCarImageSource } from "@raceiq/client-platform/hooks/game-packs";
import { useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";
import { trackRoutePath } from "@raceiq/client-platform/routes/track-routes";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { CarArt } from "./CarArt";
import { cleanLapTrend } from "./dashboard-insights";
import { formatCount, formatDistance, formatDriven, formatPercent, lapsLabel, NO_VALUE, sessionsLabel, tracksLabel } from "./dashboard-format";
import { trackPath, trackShape } from "./dashboard-track";
import type { DashboardState, HomeDashboardProps } from "./types";
import type { PeriodKey } from "@raceiq/client-platform/hooks/dashboard";
import "./home-dashboard.css";

type Span = 3 | 4 | 5 | 6 | 7 | 8 | 12;
interface PanelData { response: DashboardResponse | null; state: DashboardState }

/** One cell of the dashboard grid; `span` is its width out of twelve columns. */
export function Panel({ span, className = "", label, children }: { span: Span; className?: string; label?: string; children: ReactNode }) {
  return <section aria-label={label} className={`dash-panel rounded-app-card ${className}`} data-span={span} style={{ "--dash-span": span } as CSSProperties}>{children}</section>;
}

export function PanelTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return <h2>{children}{aside != null && <span>{aside}</span>}</h2>;
}

export function PanelEmpty({ children = m.home_insights_no_data() }: { children?: ReactNode }) {
  return <p className="dash-empty">{children}</p>;
}

export function PeriodSwitch({ period, onPeriodChange }: Pick<HomeDashboardProps, "period" | "onPeriodChange">) {
  const options: readonly (readonly [PeriodKey, string])[] = [
    ["today", m.home_period_today()], ["week", m.home_period_week()], ["month", m.home_period_month()], ["year", m.home_period_year()],
  ];
  return <div className="dash-period" role="group" aria-label={m.home_dash_period()}>
    {options.map(([value, label]) => <button key={value} type="button" aria-pressed={value === period} onClick={() => onPeriodChange(value)}>{label}</button>)}
  </div>;
}

/** Small "value over label" pairs. */
export function Facts({ items }: { items: readonly (readonly [label: string, value: ReactNode])[] }) {
  return <dl className="dash-facts">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function TotalsStrip({ response, state, imperial }: PanelData & { imperial: boolean }) {
  const totals = response?.totals;
  const cleanRate = totals && totals.positiveLaps > 0 ? totals.validLaps / totals.positiveLaps : null;
  const deviation = response?.consistency.averageStandardDeviation;
  const items: (readonly [string, string])[] = [
    [m.home_dash_time_driven(), totals ? formatDriven(totals.drivenSeconds) : NO_VALUE],
    [m.label_laps(), totals ? formatCount(totals.laps) : NO_VALUE],
    [m.recap_distance(), formatDistance(totals?.distanceMeters, imperial)],
    [m.label_sessions(), totals ? formatCount(totals.sessions) : NO_VALUE],
    [m.label_tracks(), totals ? formatCount(totals.tracks) : NO_VALUE],
    [m.label_cars(), totals ? formatCount(totals.cars) : NO_VALUE],
    [m.home_insights_clean_title(), formatPercent(cleanRate)],
    [m.home_insights_consistency_title(), deviation == null ? NO_VALUE : `±${deviation.toFixed(2)} s`],
    [m.home_insights_podiums_title(), response?.podiums.available ? formatCount(response.podiums.total) : NO_VALUE],
    [m.home_dash_new_pbs(), totals ? formatCount(totals.newPersonalBests) : NO_VALUE],
  ];
  return <dl className="dash-totals" aria-busy={state === "loading"}>
    {items.map(([label, value]) => <div key={label} className="rounded-app-card"><dt>{label}</dt><dd><Skeleton loading={state === "loading"}><DotNumber value={value} /></Skeleton></dd></div>)}
  </dl>;
}

const CLEAN_WIDTH = 330;
/** Clean lap rate through the period. The vertical range fits the rates; a flat line sits at its rate from 0 to 100%. */
export function CleanLapsPanel({ response, span, filled = false }: PanelData & { span: Span; filled?: boolean }) {
  const totals = response?.totals;
  const rates = response ? cleanLapTrend(response.calendar) : [];
  const height = filled ? 96 : 84;
  const isFlat = Math.max(...rates) - Math.min(...rates) < 0.05;
  const lowest = isFlat ? 0 : Math.min(...rates);
  const range = isFlat ? 1 : Math.max(...rates) - lowest;
  const y = (rate: number) => height - 8 - (rate - lowest) / range * (height - 16);
  const line = rates.length === 1
    ? `M0 ${y(rates[0]!)}H${CLEAN_WIDTH}`
    : `M${rates.map((rate, index) => `${(index / (rates.length - 1) * CLEAN_WIDTH).toFixed(1)} ${y(rate).toFixed(1)}`).join("L")}`;
  return <Panel span={span}>
    <PanelTitle aside={totals != null && totals.positiveLaps > 0 && <><b>{formatPercent(totals.validLaps / totals.positiveLaps)}</b> {m.home_dash_count_of({ count: formatCount(totals.validLaps), total: formatCount(totals.positiveLaps) })}</>}>{m.home_insights_clean_title()}</PanelTitle>
    <svg className="dash-clean" viewBox={`0 0 ${CLEAN_WIDTH} ${height}`} preserveAspectRatio="none" style={{ height: filled ? 104 : 100 }} aria-hidden="true">
      {!filled && <path d={`M0 0H${CLEAN_WIDTH}M0 42H${CLEAN_WIDTH}M0 84H${CLEAN_WIDTH}`} stroke="var(--dash-line)" vectorEffect="non-scaling-stroke" />}
      {rates.length > 0 && filled && <path d={`${line}L${CLEAN_WIDTH} ${height}L0 ${height}Z`} fill="var(--app-accent)" fillOpacity={0.09} />}
      {rates.length > 0 && <path className="dash-track" d={line} stroke="var(--app-accent)" strokeWidth={2} />}
    </svg>
    {response && rates.length === 0 && <PanelEmpty />}
  </Panel>;
}

const DEVIATION_BINS = [
  { label: "<0.1", range: "<0.1 s", below: 0.1 },
  { label: "0.1", range: "0.1–<0.2 s", below: 0.2 },
  { label: "0.2", range: "0.2–<0.5 s", below: 0.5 },
  { label: "0.5", range: "0.5–<1 s", below: 1 },
  { label: "1", range: "1–<2 s", below: 2 },
  { label: "2", range: "2–5 s", below: 5 },
  { label: ">5", range: ">5 s", below: Infinity },
] as const;

/** Sessions by lap-time spread; the bar holding the average is highlighted. */
export function ConsistencyPanel({ response, span }: PanelData & { span: Span }) {
  const consistency: DashboardConsistency | undefined = response?.consistency;
  const average = consistency?.averageStandardDeviation ?? null;
  const most = Math.max(1, ...(consistency?.deviations ?? []));
  const averageBin = average == null ? -1 : DEVIATION_BINS.findIndex((bin) => average < bin.below);
  return <Panel span={span}>
    <PanelTitle aside={average != null && <><b>±{average.toFixed(2)} s</b> {m.home_dash_lap_to_lap()}</>}>{m.home_insights_consistency_title()}</PanelTitle>
    <div className="dash-columns" role="group" aria-label={m.home_insights_deviation_bins_label()}>
      {DEVIATION_BINS.map((bin, index) => {
        const count = consistency?.deviations[index] ?? 0;
        return <div key={bin.label} role="img" aria-label={`${bin.range}: ${count}`} title={`${bin.range}: ${count}`} data-highlight={index === averageBin || undefined}><i style={{ height: count / most * 76 }} />{bin.label}</div>;
      })}
    </div>
    {response && average == null && <PanelEmpty />}
  </Panel>;
}

export function PodiumPanel({ response, span }: PanelData & { span: Span }) {
  const podiums = response?.podiums;
  const steps = [
    { label: m.home_insights_podiums_second(), count: podiums?.second, medal: "var(--app-podium-silver)", height: 82 },
    { label: m.home_insights_podiums_first(), count: podiums?.first, medal: "var(--app-podium-gold)", height: 108 },
    { label: m.home_insights_podiums_third(), count: podiums?.third, medal: "var(--dash-bronze)", height: 62 },
  ];
  return <Panel span={span}>
    <PanelTitle aside={podiums && (podiums.total > 0 ? <><b>{podiums.total}</b> {m.home_dash_total()}</> : m.home_dash_none_yet())}>{m.home_insights_podiums_title()}</PanelTitle>
    <div className="dash-podiums">
      {steps.map((step) => <div key={step.label} style={{ "--dash-medal": step.medal, height: step.height } as CSSProperties}>{podiums?.available ? step.count : podiums ? 0 : NO_VALUE}<small>{step.label}</small></div>)}
    </div>
  </Panel>;
}

function BarsPanel({ span, title, aside, rows, empty, note }: { span: Span; title: string; aside?: ReactNode; rows: readonly { key: string; label: string; seconds: number; share: number }[]; empty: boolean; note?: string }) {
  const longest = Math.max(0, ...rows.map((row) => row.share));
  return <Panel span={span}>
    <PanelTitle aside={aside}>{title}</PanelTitle>
    <ul className="dash-bars">
      {rows.map((row) => <li key={row.key}><span title={row.label}>{row.label}</span><i style={{ width: `${longest > 0 ? row.share / longest * 100 : 0}%` }} /><span>{formatDriven(row.seconds)}</span><span>{formatPercent(row.share)}</span></li>)}
    </ul>
    {(note || empty) && <p className="dash-note">{note ?? m.home_insights_no_data()}</p>}
  </Panel>;
}

export function TrackTimePanel({ response, span, title, trackName }: PanelData & { span: Span; title: string; trackName: HomeDashboardProps["trackName"] }) {
  const distribution = response?.trackDistribution;
  const top = distribution?.topFive ?? [];
  // Five rows at most: the fifth is a track of its own only when nothing is left over.
  const shown = distribution && distribution.othersCount > 0 ? top.slice(0, 4) : top;
  const folded = top.slice(shown.length);
  const rows = shown.map((track) => ({ key: `${track.gameId}:${track.identity}:${track.route?.routeId ?? ""}`, label: trackName(track.gameId, track.identity, track.route), seconds: track.seconds, share: track.share }));
  if (distribution && distribution.othersCount > 0) rows.push({
    key: "others",
    label: m.home_insights_other_tracks({ count: distribution.othersCount + folded.length }),
    seconds: folded.reduce((sum, track) => sum + track.seconds, distribution.othersSeconds),
    share: folded.reduce((sum, track) => sum + track.share, distribution.othersShare),
  });
  return <BarsPanel span={span} title={title} rows={rows} empty={response != null && rows.length === 0} aside={response && <><b>{response.totals.tracks}</b> {tracksLabel(response.totals.tracks)}</>} />;
}

export function SessionTimePanel({ response, span }: PanelData & { span: Span }) {
  const labels = { practice: m.home_insights_session_practice(), qualifying: m.home_insights_session_qualifying(), race: m.home_insights_session_race(), unknown: m.home_insights_session_unclassified() };
  const rows = (response?.sessionTypes.shares ?? []).flatMap(({ kind, seconds, share }) => kind === "unknown" || seconds <= 0 ? [] : [{ key: kind as string, label: labels[kind], seconds, share }])
    .sort((a, b) => b.seconds - a.seconds);
  if (response && response.sessionTypes.unknownSeconds > 0) rows.push({ key: "unknown", label: labels.unknown, seconds: response.sessionTypes.unknownSeconds, share: response.sessionTypes.unknownShare });
  const coverage = response && response.totals.sessions > 0 ? response.sessionTypes.durationCoverage : null;
  const note = coverage === "unavailable" ? m.online_summary_duration_unavailable() : coverage === "partial" ? m.online_summary_duration_partial() : undefined;
  return <BarsPanel span={span} title={m.home_dash_session_time()} rows={rows} note={note} empty={response != null && rows.length === 0} aside={response && <><b>{response.totals.sessions}</b> {sessionsLabel(response.totals.sessions)}</>} />;
}

function favouriteFacts(favourite: DashboardFavourite, imperial: boolean) {
  return [
    [m.home_dash_fact_driven(), formatDriven(favourite.seconds)],
    [m.home_dash_fact_distance(), formatDistance(favourite.distanceMeters, imperial)],
    [lapsLabel(favourite.laps), formatCount(favourite.laps)],
    [sessionsLabel(favourite.sessions), formatCount(favourite.sessions)],
    ...(favourite.podiums == null ? [] : [[m.home_dash_fact_podiums(), formatCount(favourite.podiums)] as const]),
  ] as const;
}

export function FavouriteTrackPanel({ response, span, imperial, trackName, turnAbove = 1.6 }: PanelData & Pick<HomeDashboardProps, "imperial" | "trackName"> & { span: Span; turnAbove?: number }) {
  const favourite = response?.favouriteTrack ?? null;
  const { data: outline } = useTrackOutline(favourite?.identity, favourite?.gameId, favourite?.route?.routeId);
  const shape = trackShape(outline, turnAbove);
  return <Panel span={span} className="dash-favourite">
    <div>
      <PanelTitle>{m.home_insights_favourite_track_title()}</PanelTitle>
      <h3>{favourite ? <Link to={trackRoutePath(favourite.gameId, favourite.nativeId, favourite.route ? `${favourite.route.kind}/${favourite.route.routeId}` : undefined) as never}>{trackName(favourite.gameId, favourite.identity, favourite.route)}</Link> : NO_VALUE}</h3>
      {favourite && <Facts items={favouriteFacts(favourite, imperial)} />}
    </div>
    {shape && <svg viewBox={`-20 -20 ${shape.width + 40} ${shape.height + 40}`} aria-hidden="true"><path className="dash-track" d={trackPath(shape.points, shape.closed)} stroke="var(--dash-track)" strokeWidth={2} /></svg>}
    {response && !favourite && <PanelEmpty />}
  </Panel>;
}

export function FavouriteCarPanel({ response, span, imperial, carName }: PanelData & Pick<HomeDashboardProps, "imperial" | "carName"> & { span: Span }) {
  const favourite = response?.favouriteCar ?? null;
  const car = useDashboardCar(favourite?.gameId, favourite?.identity, favourite != null);
  const image = useCarImageSource(favourite?.gameId, car?.imageUrl || car?.specs?.imageUrl);
  return <Panel span={span} className="dash-favourite">
    <div>
      <PanelTitle>{m.home_insights_favourite_car_title()}</PanelTitle>
      <h3>{favourite ? carName(favourite.gameId, favourite.identity) : NO_VALUE}</h3>
      {favourite && <Facts items={favouriteFacts(favourite, imperial)} />}
    </div>
    {favourite && image.src && <CarArt key={image.key} gameId={favourite.gameId} src={image.src} onError={image.onError} />}
    {response && !favourite && <PanelEmpty />}
  </Panel>;
}

/** Driven time per day over sixteen weeks, seven days to a column. */
export function ActivityPanel({ response, span }: PanelData & { span: Span }) {
  const days = response?.activity ?? [];
  const most = Math.max(0, ...days.map((day) => day.drivenSeconds));
  const date = new Intl.DateTimeFormat(getLocale(), { dateStyle: "medium", timeZone: "UTC" });
  return <Panel span={span}>
    <PanelTitle aside={m.home_dash_last_weeks()}>{m.heatmap_title()}</PanelTitle>
    <div className="dash-calendar" role="group" aria-label={m.heatmap_title()}>
      {days.map((day) => {
        const strength = most > 0 ? day.drivenSeconds / most : 0;
        const label = `${date.format(new Date(`${day.day}T00:00:00Z`))}: ${formatDriven(day.drivenSeconds)}`;
        return <i key={day.day} role="img" aria-label={label} title={label} style={strength > 0 ? { background: `color-mix(in srgb, var(--app-accent) ${Math.round(18 + strength * 82)}%, transparent)` } : undefined} />;
      })}
    </div>
  </Panel>;
}

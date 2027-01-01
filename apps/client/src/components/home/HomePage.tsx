import type { DashboardResponse } from "@raceiq/shared/racing/sessions/dashboard";
import type { SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { Link } from "@tanstack/react-router";
import { type CSSProperties } from "react";
import { Skeleton } from "@raceiq/client-ui/skeleton";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { formatCount, formatDriven, formatLaps, lapsLabel, NO_VALUE } from "./dashboard-format";
import { GAME_MARKS } from "@raceiq/client-platform/media/game-marks";
import { GAME_BRANDS } from "./game-brands";
import { ActivityPanel, CleanLapsPanel, ConsistencyPanel, FavouriteCarPanel, FavouriteTrackPanel, Panel, PanelEmpty, PanelTitle, PeriodSwitch, PodiumPanel, SessionTimePanel, TotalsStrip, TrackTimePanel } from "./panels";
import { isPrepared, LatestActivityPanel } from "./LatestActivityPanel";
import { RecentSessionsPanel } from "./RecentSessionsPanel";
import type { DashboardState, LatestActivity } from "./types";
import { useHomeDashboard } from "./use-home-dashboard";
import "./home-page.css";

export function HomePage() {
  const home = useHomeDashboard();
  const { displaySettings } = useSettings();
  const hiddenGames = displaySettings.hiddenGames ?? [];
  const { response, state, period, onPeriodChange, imperial, latest, trackName, carName, canOpenSession, onOpenSession, onRefreshProcessing } = home;
  const data = { response, state };
  return <div className="home-dash">
    <header className="dash-header">
      <h1 className="sr-only">{m.nav_home()}</h1>
      <PeriodSwitch period={period} onPeriodChange={onPeriodChange} />
    </header>
    {state === "error" && <p role="alert" className="dash-note">{m.home_insights_analytics_error()}</p>}
    <div className="dash-grid">
      <LatestActivityPanel response={response} state={state} latest={latest} imperial={imperial} onRefreshProcessing={onRefreshProcessing}>
        <TotalsStrip {...data} imperial={imperial} />
        <GameStrip {...data} hiddenGames={hiddenGames} />
      </LatestActivityPanel>
      <SessionLapsPanel latest={latest} state={state} />
      <CleanLapsPanel {...data} span={3} />
      <ConsistencyPanel {...data} span={3} />
      <PodiumPanel {...data} span={3} />
      <FavouriteTrackPanel {...data} span={6} imperial={imperial} trackName={trackName} />
      <FavouriteCarPanel {...data} span={6} imperial={imperial} carName={carName} />
      <TrackTimePanel {...data} span={6} title={m.home_dash_track_time()} trackName={trackName} />
      <SessionTimePanel {...data} span={6} />
      <RecentSessionsPanel title={m.home_recent_sessions()} showGame {...data} trackName={trackName} carName={carName} canOpenSession={canOpenSession} onOpenSession={onOpenSession} />
      <ActivityPanel {...data} span={4} />
    </div>
  </div>;
}

function GameStrip({ response, state, hiddenGames }: { response: DashboardResponse | null; state: DashboardState; hiddenGames: readonly string[] }) {
  const raceRoom = useFeatureFlag("raceRoom");
  const brands = GAME_BRANDS.filter(({ gameId }) => !hiddenGames.includes(gameId) && (raceRoom || gameId !== "raceroom"));
  if (brands.length === 0) return null;
  const columns = {
    "--dash-games": brands.length,
    "--dash-games-medium": Math.min(4, brands.length),
    "--dash-games-small": Math.min(2, brands.length),
  } as CSSProperties;
  return <nav className="dash-games" aria-label={m.home_col_game()} style={columns}>
    {brands.map(({ gameId, route, name }) => {
      const card = response?.cards[gameId];
      const idle = card?.laps === 0;
      return <Link key={gameId} to={route} data-game-brand={gameId} aria-label={name} title={name} data-idle={idle || undefined}>
        <img src={GAME_MARKS[gameId]} alt="" />
        <span>
          <b><Skeleton loading={state === "loading" && !card}>{!card ? NO_VALUE : idle ? m.home_dash_no_laps() : formatLaps(card.laps)}</Skeleton></b>
          {card && !idle ? formatDriven(card.drivenSeconds) : "\u00a0"}
        </span>
      </Link>;
    })}
  </nav>;
}


const FASTEST_HEIGHT = 72;
const SLOWEST_HEIGHT = 22.4;
/** Laps slower than this multiple of the fastest share the lowest height, so a pit lap does not flatten the rest. */
const SLOWEST_SHOWN = 1.15;
const ALL_NUMBERS_UP_TO = 14;

function lapHeights(laps: SessionRecap["sparkline"], bestLapSec: number | null): number[] {
  const times = laps.map((lap) => lap.lapTimeSec).filter((seconds) => seconds > 0);
  const fastest = bestLapSec ?? Math.min(...times);
  const slowest = Math.min(fastest * SLOWEST_SHOWN, Math.max(...times));
  return laps.map(({ lapTimeSec }) => {
    if (lapTimeSec <= 0) return SLOWEST_HEIGHT;
    const pace = slowest > fastest ? (slowest - lapTimeSec) / (slowest - fastest) : 1;
    return SLOWEST_HEIGHT + Math.min(1, Math.max(0, pace)) * (FASTEST_HEIGHT - SLOWEST_HEIGHT);
  });
}

function lapGap(count: number): number {
  if (count <= ALL_NUMBERS_UP_TO) return 5;
  if (count <= 40) return 2;
  return count <= 90 ? 1 : 0;
}

function SessionLapsPanel({ latest, state }: { latest: LatestActivity | null; state: DashboardState }) {
  const recap = latest?.recap;
  const laps = recap?.sparkline ?? [];
  const heights = lapHeights(laps, recap?.bestLapSec ?? null);
  const numberEvery = laps.length > ALL_NUMBERS_UP_TO ? Math.ceil(laps.length / 9) : 1;
  const loading = latest ? isPrepared(latest) && latest.recapState === "loading" : state === "loading";
  return <Panel span={3}>
    <PanelTitle aside={recap && <><b>{formatCount(recap.lapsTotal)}</b> {lapsLabel(recap.lapsTotal)}</>}>{m.home_dash_laps_this_session()}</PanelTitle>
    <div className="dash-laps" role="group" aria-label={m.home_dash_laps_this_session()} aria-busy={loading} data-dense={laps.length > ALL_NUMBERS_UP_TO || undefined} style={{ gap: lapGap(laps.length) }}>
      {laps.map((lap, index) => {
        const values = { lap: lap.lapNumber, time: lap.lapTimeSec > 0 ? formatLapTime(lap.lapTimeSec) : NO_VALUE };
        const label = lap.isValid ? m.home_dash_lap_label(values) : m.home_dash_lap_label_invalid(values);
        return <div key={lap.lapId} role="img" aria-label={label} title={label} data-highlight={lap.lapId === recap?.bestLapId || undefined} data-invalid={!lap.isValid || undefined}>
          <i style={{ height: `${heights[index]}%` }} />
          <span>{index % numberEvery === 0 ? lap.lapNumber : "\u00a0"}</span>
        </div>;
      })}
    </div>
    {!loading && laps.length === 0 && <PanelEmpty />}
  </Panel>;
}

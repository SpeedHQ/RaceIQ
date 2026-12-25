import type { GameId } from "@raceiq/shared/games/ids";
import type { DashboardCarTotal, DashboardTrackBest } from "@raceiq/shared/racing/sessions/dashboard";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { TrackOutlineData } from "@/components/SessionRecap";
import { useDashboardCar } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";
import { trackRoutePath } from "@raceiq/client-platform/routes/track-routes";
import { m } from "@raceiq/client-platform/messages";
import { formatBestLap, formatCount, formatDay, formatDistance, formatDriven, formatLaps } from "./dashboard-format";
import { trackPath, trackShape } from "./dashboard-track";
import { gameBrand } from "./game-brands";
import { CarArt } from "./CarArt";
import { ActivityPanel, CleanLapsPanel, ConsistencyPanel, FavouriteTrackPanel, Panel, PanelEmpty, PanelTitle, PeriodSwitch, PodiumPanel, SessionTimePanel, TotalsStrip, TrackTimePanel } from "./panels";
import { LatestActivityPanel } from "./LatestActivityPanel";
import { RecentSessionsPanel } from "./RecentSessionsPanel";
import type { GameHomeProps } from "./types";
import { useHomeDashboard } from "./use-home-dashboard";
import "./game-home-page.css";

export function GameHomePage({ gameId }: { gameId: GameId }) {
  const props: GameHomeProps = { ...useHomeDashboard(), gameId };
  const { response, state, period, onPeriodChange, imperial, trackName } = props;
  const brand = gameBrand(gameId);
  const data = { response, state };
  const isEmpty = state === "ready" && response?.totals.laps === 0;
  return <div className="home-dash game-dash">
    <header className="dash-header">
      <div className="game-brand"><img src={brand.logo} alt="" /><h1>{brand.name}</h1></div>
      <PeriodSwitch period={period} onPeriodChange={onPeriodChange} />
    </header>
    {state === "error" && <p role="alert" className="game-error">{m.home_insights_analytics_error()}</p>}
    <div className="dash-grid game-grid">
      <LatestActivityPanel {...props} />
      {isEmpty ? <>
        <Panel span={12} className="game-empty">
          <b role="heading" aria-level={2}>{period === "today" ? m.home_dash_game_empty_title({ game: brand.name }) : m.home_dash_game_empty_title_period({ game: brand.name })}</b>
          {m.home_dash_game_empty_body()}
          {period !== "week" && <><br /><button type="button" className="dash-button" data-quiet onClick={() => onPeriodChange("week")}>{m.home_dash_show_week()}</button></>}
        </Panel>
        <PersonalBestsPanel {...props} />
        <ActivityPanel {...data} span={5} />
      </> : <>
        <TotalsStrip {...data} imperial={imperial} />
        <PersonalBestsPanel {...props} />
        <CarsPanel {...props} />
        <CleanLapsPanel {...data} span={4} filled />
        <ConsistencyPanel {...data} span={4} />
        <PodiumPanel {...data} span={4} />
        <FavouriteTrackPanel {...data} span={4} imperial={imperial} trackName={trackName} turnAbove={1.4} />
        <TrackTimePanel {...data} span={4} title={m.home_dash_game_track_time()} trackName={trackName} />
        <SessionTimePanel {...data} span={4} />
        <RecentSessionsPanel title={m.home_dash_recent_sessions()} {...props} />
        <ActivityPanel {...data} span={4} />
      </>}
    </div>
  </div>;
}

function TrackDrawing({ className, outline, stroke, strokeWidth }: { className: string; outline: TrackOutlineData | undefined; stroke: string; strokeWidth: number }) {
  const shape = trackShape(outline, 1);
  return shape && <svg className={className} viewBox={`-20 -20 ${shape.width + 40} ${shape.height + 40}`} aria-hidden="true"><path className="dash-track" d={trackPath(shape.points, shape.closed)} stroke={stroke} strokeWidth={strokeWidth} /></svg>;
}

function PersonalBestsPanel({ gameId, response, imperial, trackName }: GameHomeProps) {
  const bests = response?.game?.personalBests ?? [];
  return <Panel span={7}>
    <PanelTitle aside={m.home_dash_all_time()}>{m.home_dash_personal_bests()}</PanelTitle>
    <table className="dash-table game-bests" data-static-headers>
      <thead><tr>
        <th aria-hidden="true" /><th>{m.label_track()}</th>
        <th data-wide-only data-end>{m.trackinfo_length()}</th><th data-wide-only data-end>{m.home_dash_set()}</th><th data-end>{m.recap_best_lap()}</th>
      </tr></thead>
      <tbody>{bests.map((best) => <PersonalBestRow key={`${best.identity}:${best.route?.routeId ?? ""}`} best={best} gameId={gameId} imperial={imperial} name={best.route?.routeName ?? best.name ?? trackName(gameId, best.identity)} />)}</tbody>
    </table>
    {response && bests.length === 0 && <PanelEmpty />}
  </Panel>;
}

function PersonalBestRow({ best, gameId, imperial, name }: { best: DashboardTrackBest; gameId: GameId; imperial: boolean; name: string }) {
  const { identity, route } = best;
  const { data: outline } = useTrackOutline(identity, gameId, route?.routeId);
  return <tr>
    <td><TrackDrawing className="game-bests-track" outline={outline} stroke="var(--dash-track-small)" strokeWidth={1.6} /></td>
    <td><Link to={trackRoutePath(gameId, identity, route ? `${route.kind}/${route.routeId}` : undefined) as never}>{name}</Link></td>
    <td data-wide-only data-end className="dash-secondary">{formatDistance(best.lengthMeters, imperial, 2)}</td>
    <td data-wide-only data-end className="dash-secondary">{formatDay(best.setAt)}</td>
    <td data-end className="game-bests-lap">{formatBestLap(best.bestLapSeconds)}</td>
  </tr>;
}

function CarsPanel({ gameId, response, imperial, carName }: GameHomeProps) {
  const cars = response?.game?.cars ?? [];
  return <Panel span={5}>
    <PanelTitle aside={response && <><b>{formatCount(response.totals.cars)}</b> {m.home_dash_cars_driven()}</>}>{m.home_dash_your_cars()}</PanelTitle>
    <ul className="game-cars">
      {cars.map((car) => <CarRow key={car.identity} car={car} gameId={gameId} imperial={imperial} name={car.name ?? carName(gameId, car.identity)} />)}
    </ul>
    {response && cars.length === 0 && <PanelEmpty />}
  </Panel>;
}

function CarRow({ car, gameId, imperial, name }: { car: DashboardCarTotal; gameId: GameId; imperial: boolean; name: string }) {
  const catalogCar = useDashboardCar(gameId, car.identity, true);
  const [failedUrl, setFailedUrl] = useState<string>();
  const imageUrl = catalogCar?.imageUrl || catalogCar?.specs?.imageUrl;
  const usage = [formatDriven(car.seconds), formatLaps(car.laps), formatDistance(car.distanceMeters, imperial)].join(", ");
  const hasImage = !!imageUrl && imageUrl !== failedUrl;
  return <li data-no-image={!hasImage || undefined}>
    {hasImage && <span className="game-car-frame"><CarArt key={imageUrl} className="game-car-thumb" gameId={gameId} src={imageUrl} onError={() => setFailedUrl(imageUrl)} /></span>}
    <div>
      <b>{name}</b>
      <p>{usage}</p>
      <div className="game-car-share"><i style={{ width: `${car.share * 100}%` }} /></div>
    </div>
  </li>;
}

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { getAllGames, getGame } from "@raceiq/shared/games/registry";
import { decodeSemanticLapTelemetry, SEMANTIC_REPLAY_MEDIA_TYPE } from "@raceiq/lap-replay-contracts";
import type { SpectateLap, SpectateReading } from "@raceiq/lap-replay-contracts";
import { chassisAttitude, prepareSpectateLap, replaySpringThresholds, replaySpringTravel, sampleLap, sceneChassisAttitudeFit, SCENE_ATTITUDE_SIGNS, type ChassisAttitudeFit } from "@raceiq/lap-replay/ui";
import { isTravelQuad, meanHeave, sceneSuspensionHeaveProfile, suspensionCornerThresholds, suspensionHeave, type SuspensionHeaveProfile, type SuspensionThresholds } from "@raceiq/scene-3d/suspension";
import { suspensionColor } from "@raceiq/scene-3d/wireframe-utils";
import { client } from "../../lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Button } from "@raceiq/client-ui/button";

/** What the replay renders for one car at one instant, in car-group metres and radians. */
interface TravelPose {
  /** Spring tint travel per wheel, 0..1 with 1 compressed. */
  travel: readonly number[];
  /** Body offset from the wheels' frame (+ up). */
  bodyY: number;
  /** Body tilt on its springs, relative to the road: + raises the nose / lowers the right side. */
  bodyPitch: number;
  bodyRoll: number;
  /** Road attitude under the wheels (car group). Drawn as level ground, so wheels always sit on it. */
  roadPitch: number;
  roadRoll: number;
  /** Car-group lift that keeps the wheels on the road while the body holds its recorded height. */
  groupLift: number;
  /** Spring top height above each wheel centre. */
  springTop: number[];
}

const LEGACY_STROKE_M = 0.08;
const SPRING_REST_M = 0.23;
const WHEELS = ["FL", "FR", "RL", "RR"] as const;

/** Pre-change display range: raw lap extrema (ACC/iRacing fixed), no AMS2 direction flip. */
function legacyRangeMm(lap: SpectateLap, gameId: GameId): { min: number; max: number } {
  if (gameId === "acc") return { min: 0, max: 50 };
  if (gameId === "iracing") return { min: 0, max: 100 };
  let min = Infinity, max = -Infinity;
  for (const sample of lap.samples) {
    const values = sample.values["suspension.suspension-travel-m"];
    if (!Array.isArray(values)) continue;
    for (let index = 0; index < 4; index++) {
      const value = values[index];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      min = Math.min(min, value * 1000);
      max = Math.max(max, value * 1000);
    }
  }
  if (!Number.isFinite(min)) min = max = 0;
  return max > min ? { min, max } : { min: min - 0.5, max: max + 0.5 };
}

/** Replay suspension before this branch: travel scaled around 0.5, body tilted by suspension, recorded attitude only on AC EVO. */
function beforePose(reading: SpectateReading, gameId: GameId, range: { min: number; max: number }): TravelPose {
  const normalized = reading.values["suspension.norm-suspension-travel"];
  const raw = reading.values["suspension.suspension-travel-m"];
  const span = range.max - range.min;
  const travel = isTravelQuad(normalized) ? normalized.slice(0, 4)
    : isTravelQuad(raw) ? raw.slice(0, 4).map(value => Math.max(0, Math.min(1, (value * 1000 - range.min) / span)))
      : [0.5, 0.5, 0.5, 0.5];
  const [fl, fr, rl, rr] = travel as [number, number, number, number];
  const evo = gameId === "ac-evo";
  return {
    travel,
    bodyY: -((fl + fr + rl + rr) / 4 - 0.5) * LEGACY_STROKE_M,
    bodyPitch: ((fl + fr - rl - rr) / 2) * 0.06,
    bodyRoll: ((fr + rr - fl - rl) / 2) * 0.1,
    roadPitch: evo ? reading.pose?.pitch ?? 0 : 0,
    roadRoll: evo ? reading.pose?.roll ?? 0 : 0,
    groupLift: 0,
    springTop: travel.map(value => SPRING_REST_M - (value - 0.5) * LEGACY_STROKE_M),
  };
}

/**
 * Current replay: metric bounce around the lap median; recorded attitude split into the chassis on its
 * springs (body) and the road under the wheels (group). Schematic tracks follow recorded grade but
 * draw no banking, so road roll stays level; installed AC EVO/F1 scenery is not modelled here.
 */
function afterPose(reading: SpectateReading, lap: SpectateLap, gameId: GameId, profile: SuspensionHeaveProfile | null, fit: ChassisAttitudeFit | null, elevated: boolean): TravelPose {
  const heave = [0, 0, 0, 0];
  if (!suspensionHeave(reading.values["suspension.suspension-travel-m"], profile, heave)) heave.fill(0);
  const mean = meanHeave(heave);
  const signs = SCENE_ATTITUDE_SIGNS[gameId];
  const chassis = fit ? chassisAttitude(heave, fit, { pitch: 0, roll: 0 }) : { pitch: 0, roll: 0 };
  return {
    travel: replaySpringTravel(reading.values, lap, gameId, profile) ?? [0, 0, 0, 0],
    bodyY: -mean,
    bodyPitch: chassis.pitch,
    bodyRoll: chassis.roll,
    roadPitch: elevated ? (reading.pose?.pitch ?? 0) * signs.pitch - chassis.pitch : 0,
    roadRoll: 0,
    groupLift: elevated ? mean : 0,
    springTop: heave.map(value => SPRING_REST_M - value),
  };
}

const VIEW_W = 360, VIEW_H = 180, PX_PER_M = 60, GROUND_Y = 150, WHEEL_R = 0.33;

/** Side (pitch) or front (roll) schematic in the road frame; travel scaled by `gain`, body tilt by `tiltGain`. */
function CarView({ pose, view, gain, tiltGain, thresholds }: { pose: TravelPose; view: "side" | "front"; gain: number; tiltGain: number; thresholds: SuspensionThresholds }) {
  const side = view === "side";
  // Side: x = forward (front on the right), wheels FL & RL. Front: x = right, wheels FL & FR.
  const halfSpan = side ? 1.3 : 0.8;
  const pairs: [number, number][] = side ? [[2, -halfSpan], [0, halfSpan]] : [[0, -halfSpan], [1, halfSpan]];
  const bodyAngle = (side ? pose.bodyPitch : -pose.bodyRoll) * tiltGain;
  const bodyHalf = side ? 2.2 : 1;
  const bodyBottom = WHEEL_R + 0.05 + pose.bodyY * gain;
  const x = (m: number) => VIEW_W / 2 + m * PX_PER_M;
  const y = (m: number) => GROUND_Y - m * PX_PER_M;
  const deg = (rad: number) => -rad * 180 / Math.PI;
  return (
    <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="w-full text-app-text-muted" role="img" aria-label={`${view} view`}>
      <line x1={0} x2={VIEW_W} y1={GROUND_Y} y2={GROUND_Y} stroke="currentColor" strokeDasharray="4 4" />
      <g transform={`rotate(${deg(bodyAngle)} ${x(0)} ${y(bodyBottom)})`}>
        <rect x={x(-bodyHalf)} y={y(bodyBottom + 0.45)} width={bodyHalf * 2 * PX_PER_M} height={0.45 * PX_PER_M}
          fill="none" stroke="currentColor" className="text-app-text" rx={6} />
      </g>
      {pairs.map(([wheel, at]) => (
        <g key={wheel}>
          <circle cx={x(at)} cy={y(WHEEL_R)} r={WHEEL_R * PX_PER_M} fill="none" stroke="currentColor" />
          <line x1={x(at)} x2={x(at)} y1={y(WHEEL_R)} y2={y(WHEEL_R + SPRING_REST_M + (pose.springTop[wheel]! - SPRING_REST_M) * gain)}
            stroke={suspensionColor(pose.travel[wheel]!, thresholds[wheel]!)} strokeWidth={5} strokeLinecap="round" />
          <text x={x(at)} y={y(-0.2)} textAnchor="middle" fontSize={11} fill="currentColor">{WHEELS[wheel]}</text>
        </g>
      ))}
    </svg>
  );
}

function Readout({ pose }: { pose: TravelPose }) {
  const mm = (m: number) => `${(m * 1000).toFixed(1)} mm`;
  const deg = (rad: number) => `${(rad * 180 / Math.PI).toFixed(2)}°`;
  return (
    <table className="w-full text-xs tabular-nums">
      <tbody>
        <tr><td className="text-app-text-muted">Travel FL/FR/RL/RR</td><td>{pose.travel.map(value => value.toFixed(2)).join(" / ")}</td></tr>
        <tr><td className="text-app-text-muted">Body offset</td><td>{mm(pose.bodyY)}</td></tr>
        <tr><td className="text-app-text-muted">Car lift</td><td>{mm(pose.groupLift)}</td></tr>
        <tr><td className="text-app-text-muted">Pitch road / body</td><td>{deg(pose.roadPitch)} / {deg(pose.bodyPitch)}</td></tr>
        <tr><td className="text-app-text-muted">Roll road / body</td><td>{deg(pose.roadRoll)} / {deg(pose.bodyRoll)}</td></tr>
      </tbody>
    </table>
  );
}

const TRACE_W = 720, TRACE_H = 80, TRACE_POINTS = 600;

/** Body offset over the lap for both models, with the playhead. */
function OffsetTrace({ lap, before, after, time }: { lap: SpectateLap; before: (reading: SpectateReading) => TravelPose; after: (reading: SpectateReading) => TravelPose; time: number }) {
  const series = useMemo(() => {
    const step = Math.max(1, Math.floor(lap.samples.length / TRACE_POINTS));
    const rows: { time: number; before: number; after: number }[] = [];
    for (let index = 0; index < lap.samples.length; index += step) {
      const sample = lap.samples[index]!;
      const reading = { time: sample.time, distance: sample.distance, pose: null, values: sample.values };
      rows.push({ time: sample.time, before: before(reading).bodyY, after: after(reading).bodyY });
    }
    return rows;
  }, [lap, before, after]);
  const limit = Math.max(1e-4, ...series.flatMap(row => [Math.abs(row.before), Math.abs(row.after)]));
  const x = (t: number) => (t / Math.max(lap.duration, 1e-6)) * TRACE_W;
  const y = (m: number) => TRACE_H / 2 - (m / limit) * (TRACE_H / 2 - 4);
  const path = (key: "before" | "after") => series.map(row => `${x(row.time).toFixed(1)},${y(row[key]).toFixed(1)}`).join(" ");
  return (
    <div>
      <div className="mb-1 flex gap-4 text-xs text-app-text-muted">
        <span>Body offset over lap (±{(limit * 1000).toFixed(1)} mm)</span>
        <span className="text-app-text-muted">— before</span>
        <span className="text-app-accent">— after</span>
      </div>
      <svg viewBox={`0 0 ${TRACE_W} ${TRACE_H}`} className="w-full" preserveAspectRatio="none" role="img" aria-label="Body offset over lap">
        <line x1={0} x2={TRACE_W} y1={TRACE_H / 2} y2={TRACE_H / 2} stroke="currentColor" className="text-app-border" />
        <polyline points={path("before")} fill="none" stroke="currentColor" className="text-app-text-muted" strokeWidth={1} />
        <polyline points={path("after")} fill="none" stroke="currentColor" className="text-app-accent" strokeWidth={1} />
        <line x1={x(time)} x2={x(time)} y1={0} y2={TRACE_H} stroke="currentColor" className="text-app-text" />
      </svg>
    </div>
  );
}

export function ReplayTravelComparison() {
  const games = useMemo(() => getAllGames(), []);
  const [gameId, setGameId] = useState<GameId>(games[0]!.id);
  const [lapId, setLapId] = useState<number | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [gain, setGain] = useState(5);
  const [tiltGain, setTiltGain] = useState(1);

  const laps = useQuery({
    queryKey: ["dev-replay-travel-laps", gameId],
    queryFn: async () => rpcJson<LapMeta[]>(await client.api.laps.$get({ query: { gameId } })),
  });
  const replay = useQuery({
    queryKey: ["dev-replay-travel", gameId, lapId],
    enabled: lapId != null,
    gcTime: 0,
    queryFn: async () => {
      const response = await client.api.laps[":id"]["semantic-telemetry"].$get({ param: { id: String(lapId) } }, { headers: { "X-Game-Id": gameId, Accept: SEMANTIC_REPLAY_MEDIA_TYPE } });
      const body = await response.json() as { error?: string; parseError?: string };
      if (!response.ok || body.parseError) throw new Error(body.parseError ?? body.error ?? response.statusText);
      return prepareSpectateLap(decodeSemanticLapTelemetry(body));
    },
  });
  const lap = replay.data ?? null;

  const before = useMemo(() => {
    if (!lap) return null;
    const range = legacyRangeMm(lap, gameId);
    return (reading: SpectateReading) => beforePose(reading, gameId, range);
  }, [lap, gameId]);
  const fit = useMemo(() => lap ? sceneChassisAttitudeFit(lap.samples, gameId, sceneSuspensionHeaveProfile(lap.samples, gameId)) : null, [lap, gameId]);
  const after = useMemo(() => {
    if (!lap) return null;
    const profile = sceneSuspensionHeaveProfile(lap.samples, gameId);
    // Mirrors the replay scene: laps with recorded height sit on an elevated track.
    const elevated = lap.samples.some(sample => Number.isFinite(sample.values["motion.position-y"]));
    return (reading: SpectateReading) => afterPose(reading, lap, gameId, profile, fit, elevated);
  }, [lap, gameId, fit]);

  const last = useRef<number | null>(null);
  useEffect(() => {
    if (!playing || !lap) return;
    let frame = 0;
    const tick = (now: number) => {
      const delta = last.current == null ? 0 : (now - last.current) / 1000;
      last.current = now;
      setTime(current => (current + delta) % Math.max(lap.duration, 1e-6));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); last.current = null; };
  }, [playing, lap]);

  const reading = lap ? sampleLap(lap, time, true) : null;
  const beforeThresholds = suspensionCornerThresholds(getGame(gameId).suspensionThresholds.values, null);
  const afterThresholds = replaySpringThresholds(lap, gameId, lap && sceneSuspensionHeaveProfile(lap.samples, gameId));
  const stops = lap && "suspensionStops" in lap.replay ? lap.replay.suspensionStops : null;
  const lapOptions = (laps.data ?? []).map(item => ({
    value: String(item.id),
    label: `#${item.id} · L${item.lapNumber} · ${formatLapTime(item.lapTime)} · ${getGame(gameId).getCarName(item.carId)} @ ${getGame(gameId).getTrackName(item.trackId)}`,
  }));

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-6 text-app-text">
      <div className="flex flex-wrap items-center gap-3">
        <SearchSelect value={gameId} onChange={value => { setGameId(value as GameId); setLapId(null); setTime(0); setPlaying(false); }}
          options={games.map(game => ({ value: game.id, label: game.displayName }))} ariaLabel="Game" className="min-w-[200px]" />
        <SearchSelect value={lapId == null ? "" : String(lapId)} onChange={value => { setLapId(value ? Number(value) : null); setTime(0); setPlaying(false); }}
          options={lapOptions} placeholder={laps.isLoading ? "Loading laps…" : `${lapOptions.length} laps`} ariaLabel="Lap" className="min-w-[420px]" />
        <label className="flex items-center gap-2 text-sm">
          Travel ×
          <input type="number" min={1} max={50} value={gain} onChange={event => setGain(Math.max(1, Number(event.target.value) || 1))}
            className="w-16 rounded border border-app-border bg-app-surface px-2 py-1" />
        </label>
        <label className="flex items-center gap-2 text-sm">
          Tilt ×
          <input type="number" min={1} max={50} value={tiltGain} onChange={event => setTiltGain(Math.max(1, Number(event.target.value) || 1))}
            className="w-16 rounded border border-app-border bg-app-surface px-2 py-1" />
        </label>
      </div>

      {replay.isLoading && <p className="text-sm text-app-text-muted">Loading replay…</p>}
      {replay.error && <p className="text-sm text-app-danger">{replay.error.message}</p>}
      {lap && reading && before && after && (
        <>
          <div className="flex items-center gap-3">
            <Button variant="app-outline" size="app-sm" onClick={() => setPlaying(value => !value)}>{playing ? "Pause" : "Play"}</Button>
            <input type="range" min={0} max={lap.duration} step={0.01} value={time} aria-label="Lap time"
              onChange={event => { setPlaying(false); setTime(Number(event.target.value)); }} className="flex-1" />
            <span className="w-20 text-right text-sm tabular-nums">{time.toFixed(2)} s</span>
          </div>
          <p className="text-xs text-app-text-muted">
            Spring stops: {stops ? `${stops.source} — ${stops.bumpstopM.map(value => (value * 1000).toFixed(1)).join(" / ")} mm` : "none (game-normalized or lap-percentile range)"}
            {" · "}Chassis fit: {fit ? `${fit.pitch.toFixed(2)} rad/m pitch, ${fit.roll.toFixed(2)} rad/m roll` : "none (body does not tilt)"}
            {" · "}Travel ×{gain}, tilt ×{tiltGain}; drawn in the road frame, so wheels sit on the ground line.
          </p>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {([["Before", before(reading), beforeThresholds], ["After", after(reading), afterThresholds]] as const).map(([title, pose, thresholds]) => (
              <section key={title} className="rounded border border-app-border p-3">
                <h3 className="mb-2 text-sm font-semibold">{title}</h3>
                <div className="grid grid-cols-2 gap-2">
                  <CarView pose={pose} view="side" gain={gain} tiltGain={tiltGain} thresholds={thresholds} />
                  <CarView pose={pose} view="front" gain={gain} tiltGain={tiltGain} thresholds={thresholds} />
                </div>
                <Readout pose={pose} />
              </section>
            ))}
          </div>
          <OffsetTrace lap={lap} before={before} after={after} time={time} />
        </>
      )}
    </div>
  );
}

import { IRSDK_FLAGS, isCautionStatus } from "@raceiq/live-engineer-core/race-events/status";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import { cleanLapAverageFromLaps } from "@raceiq/shared/racing/live/clean-lap-average";
import {
  ENGINEER_HISTORY_MAX_ROWS,
  type EngineerBrief, type EngineerRival, type EngineerRivals, type EngineerFuelStrategy, type EngineerGap, type EngineerPace, type EngineerPenalty, type EngineerRaceStatus, type EngineerSectionComparison, type EngineerSectionTime,
  type EngineerSessionHistory, type EngineerToolArgs, type EngineerToolData, type EngineerToolName, type EngineerToolResult,
} from "@raceiq/shared/racing/live/engineer-questions";
import { raceLap, raceTimeLeftSeconds, raceTotalLaps } from "@raceiq/shared/racing/live/race-time-left";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { isDrivenPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { ScreenPenalty } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveEngineerSession } from "../telemetry/live-pipeline";
import type { LiveLapSnapshots } from "../telemetry/pipeline-ports";
import type { AllTimeBestLap } from "./engineer-all-time-best";
import { readSessionData } from "./engineer-session-data";
import { isOnlyOnTrack, isRaceNeighbour, readRaceField, relationOf, resolveCar, signedGapS, type CarRelation, type RaceCar, type RaceField } from "./gap-lap-history";
import { matchLiveMarker, type MarkerReferenceLap } from "./input-markers";
import type { RecordingStart } from "./race-lap-history";
import type { RivalLap } from "./rival-section-history";
import { sectionTimesFromTrace, type LapSection, type LapSectionTimes, type SectionLoss } from "./segment-lap-history";

const MAX_FRAME_AGE_MS = 5_000;
export const TRACK_LIMITS_NOTE = "Some of these laps were invalid for track limits.";
const RECENT_LAPS = 5;
const BIGGEST_LOSSES = 3;
const LAP_TIME_TOLERANCE_S = 0.1;
const KMH_PER_MPS = 3.6;
const LMU_BLUE_FLAG = 6;
const F1_SAFETY_CAR: Readonly<Record<number, string>> = { 1: "safety car", 2: "virtual safety car", 3: "formation lap" };

export interface EngineerPlan {
  sessionId: number;
  /** Null when the plan has no stop left. */
  nextStopLap: number | null;
}

export interface EngineerQueryContext {
  lastDiscussedCarId: string | null;
  plan: EngineerPlan | null;
  /** Null while it loads or when no lap is stored. */
  allTimeBest: { sessionKey: string; lap: AllTimeBestLap | null } | null;
}

/** What the main thread needs to pick lap recordings and database rows for the live session. */
export interface EngineerLapInfo {
  sessionKey: string;
  sessionId: number;
  gameId: GameId;
  carId: string;
  trackId: string;
  trackLengthM: number;
  currentLap: { lap: number; timeS: number; valid: boolean };
  /** Saved lap number minus the lap number the driver sees. */
  lapNumberOffset: number;
  recordingStart: RecordingStart | null;
  /** For planning stops; null while the game has not reported it. */
  totalLaps: number | null;
  fuelCapacity: number | null;
  snapshots: LiveLapSnapshots;
}

export type EngineerLiveTool = Exclude<EngineerToolName, "get_car_dynamics" | "get_lap_trace" | "get_lap_records">;

interface LiveView {
  live: LiveEngineerSession;
  packet: TelemetryPacket;
  field: RaceField;
}

const unavailable = (reason: string): { status: "unavailable"; reason: string } => ({ status: "unavailable", reason });
const positive = (value: number | null | undefined): number | null => value != null && Number.isFinite(value) && value > 0 ? value : null;

function viewOf(live: LiveEngineerSession | null): LiveView | null {
  const latest = live?.history.latest;
  if (!live || !latest || Date.now() - live.packetReceivedAtMs > MAX_FRAME_AGE_MS) return null;
  return { live, packet: latest.packet, field: readRaceField(latest.packet, latest.nativeValues, latest.gapTrend, latest.standings, latest.trackedCars?.()) };
}

function sessionKeyOf({ session: { gameId, sessionId, carId, trackId } }: LiveEngineerSession): string {
  return JSON.stringify([gameId, sessionId, carId, trackId]);
}

function sessionTypeOf({ f1, iracing, lmu, acc, ams2 }: TelemetryPacket): string | null {
  const type = f1?.sessionType ?? iracing?.sessionType ?? lmu?.sessionType ?? acc?.acEvo?.sessionType ?? acc?.sessionType ?? ams2?.sessionType;
  return type && type !== "unknown" ? type : null;
}

type GameData<Key extends keyof TelemetryPacket> = NonNullable<TelemetryPacket[Key]>;

function f1Flags({ flagStatus, safetyCarStatus }: GameData<"f1">): string[] | null {
  if (flagStatus === undefined && safetyCarStatus === undefined) return null;
  const safetyCar = F1_SAFETY_CAR[safetyCarStatus ?? 0];
  const flag = flagStatus && flagStatus !== "none" && flagStatus !== "invalid" ? [flagStatus] : [];
  return safetyCar ? [...flag, safetyCar] : flag;
}

function iracingFlags({ sessionFlags }: GameData<"iracing">): string[] | null {
  if (sessionFlags === undefined) return null;
  return Object.entries(IRSDK_FLAGS).filter(([, bit]) => (sessionFlags & bit) !== 0).map(([name]) => name.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`));
}

function lmuFlags({ yellowFlagState, underYellow, primaryFlag }: GameData<"lmu">): string[] | null {
  if (yellowFlagState === undefined && underYellow === undefined && primaryFlag === undefined) return null;
  const flags = isCautionStatus("race.yellow-flag-state", yellowFlagState) ? ["full course yellow"] : underYellow ? ["yellow"] : [];
  return primaryFlag === LMU_BLUE_FLAG ? [...flags, "blue"] : flags;
}

/** Null when the game does not report flags. */
function flagsOf({ f1, iracing, lmu, acc }: TelemetryPacket): string[] | null {
  if (f1) return f1Flags(f1);
  if (iracing) return iracingFlags(iracing);
  if (lmu) return lmuFlags(lmu);
  if (acc?.flagStatus === undefined) return null;
  return acc.flagStatus === "none" || acc.flagStatus === "unknown" ? [] : [acc.flagStatus];
}

/** The meaning of a distance is not known, so its amount is never told. */
const engineerPenalty = (penalty: ScreenPenalty | null): EngineerPenalty | null => penalty?.kind === "distance" ? { kind: "distance" } : penalty;

/** AC Evo's board has no count, so nothing is said about it. */
const pitStopsOf = ({ standings }: RaceField, pitStops: number | null): { pitStops?: number | null } => standings?.gameId === "fm-2023" ? { pitStops } : {};

function statusOf({ live, packet, field }: LiveView): EngineerRaceStatus {
  return {
    sessionType: sessionTypeOf(packet) ?? (packet.screenPracticeTimeLeftS === undefined ? null : "practice"),
    position: field.player?.position ?? positive(packet.RacePosition),
    classPosition: field.player?.classPosition ?? null,
    lap: positive(raceLap(packet)),
    totalLaps: raceTotalLaps(packet),
    lapsRemaining: field.isRace === false ? null : live.pit?.raceLapsRemaining ?? null,
    timeRemainingS: raceTimeLeftSeconds(packet) ?? packet.screenPracticeTimeLeftS ?? null,
    flags: flagsOf(packet) ?? [],
    inPit: field.playerInPit,
    ...(packet.screenTireCompound && { tyreCompound: packet.screenTireCompound }),
    ...(field.standings && { penalty: engineerPenalty(field.standings.playerPenalty), ...pitStopsOf(field, field.standings.playerPitStops) }),
  };
}

function raceStatus(view: LiveView): EngineerToolResult<EngineerRaceStatus> {
  const limitations = flagsOf(view.packet) === null ? ["The game does not report flags."] : [];
  return { status: "ok", asOfLap: view.packet.LapNumber, limitations, data: statusOf(view) };
}

/** What a time penalty changes between the player and the car next to them in the race. */
function penaltyEffectOf(field: RaceField, car: RaceCar, relation: CarRelation, gapS: number | null): EngineerGap["penaltyEffect"] {
  if (gapS === null || !isRaceNeighbour(field, car, relation)) return null;
  const penalty = relation === "ahead" ? car.board?.penalty : field.standings?.playerPenalty;
  if (penalty?.kind !== "time" || penalty.seconds <= gapS) return null;
  return relation === "ahead" ? "player-inside-penalty" : "position-at-risk";
}

function boardGapOf(field: RaceField, car: RaceCar, relation: CarRelation, gapS: number | null): Pick<EngineerGap, "penalty" | "pitStops" | "didNotFinish" | "gapScope" | "penaltyEffect"> {
  if (!field.standings) return {};
  return {
    penalty: engineerPenalty(car.board?.penalty ?? null),
    ...pitStopsOf(field, car.board?.pitStops ?? null),
    ...(car.board?.didNotFinish && { didNotFinish: true as const }),
    ...(gapS !== null && { gapScope: isOnlyOnTrack(field, car, gapS) ? "on-track" as const : "race" as const }),
    penaltyEffect: penaltyEffectOf(field, car, relation, gapS),
  };
}

const planFor = ({ session }: LiveEngineerSession, plan: EngineerPlan | null): EngineerPlan | null => plan?.sessionId === session.sessionId ? plan : null;

function fasterBestLapOf(playerS: number | null, rivalS: number | null): EngineerGap["fasterBestLap"] {
  if (playerS === null || rivalS === null || playerS === rivalS) return null;
  return playerS < rivalS ? "player" : "rival";
}

/** Estimated from the time left in a timed race. */
function totalLapsOf({ live, packet }: LiveView): number | null {
  const remaining = live.pit?.raceLapsRemaining ?? null;
  return raceTotalLaps(packet) ?? (remaining === null ? null : raceLap(packet) + remaining - 1);
}

function gapTo(view: LiveView, car: RaceCar, relation: CarRelation, plan: EngineerPlan | null): { gap: EngineerGap; limitations: string[] } {
  const { live, field } = view;
  const { gapS, bestLapDeltaS, catch: estimate, limitations } = live.history.gaps.report(field, car, relation, { totalLaps: totalLapsOf(view), plan: planFor(live, plan) });
  const { id, name, number, trackGapS, position, classPosition, lastLapS, bestLapS, inPit, tyreCompound, tyreAgeLaps } = car;
  return {
    gap: { carId: id, name, number, position, classPosition, relation, gapS, onTrackGapS: trackGapS === null ? null : Math.abs(trackGapS), ...incidentsOf(view, car), bestLapDeltaS, fasterBestLap: fasterBestLapOf(field.player?.bestLapS ?? null, bestLapS), catch: estimate, lastLapS, bestLapS, inPit, tyreCompound, tyreAgeLaps, virtualEnergyPct: energyPctOf(car), ...boardGapOf(field, car, relation, gapS) },
    limitations,
  };
}

/** A followed car whose gap is not known yet. */
const isOutOfSight = ({ onTrack }: RaceField, { id, board, trackGapS }: RaceCar): boolean => onTrack !== null && board === null && trackGapS === null && id !== onTrack.ahead?.id && id !== onTrack.behind?.id;

function gaps(view: LiveView, { target }: EngineerToolArgs["get_gaps"], { lastDiscussedCarId, plan }: EngineerQueryContext): EngineerToolResult<EngineerGap> {
  const found = resolveCar(view.field, target, lastDiscussedCarId);
  if (found.status !== "ok") return found;
  const { gap, limitations } = gapTo(view, found.car, found.relation, plan);
  if (view.packet.gameId === "ac-evo" && found.car.lastLapS === null) limitations.push("No lap time yet: RaceIQ times this car itself, and it has not driven a full lap since.");
  if (isOutOfSight(view.field, found.car)) limitations.push("This car is not next to the player and not on the standings, so its place, its gap and whether it is ahead are not known yet.");
  return { status: "ok", asOfLap: view.packet.LapNumber, limitations, data: gap };
}

/** Laps from before a restart have numbers that the driver no longer sees. */
export const isCurrentRunLap = (lapNumber: number, offset: number): boolean => offset <= 0 || lapNumber > offset;

/** Saved laps keep counting after a restart; the game starts again. */
export const toGameLap = (savedLap: number, offset: number): number => savedLap - offset;

const fastestOf = (laps: readonly LapMeta[]): number | null => laps.length > 0 ? Math.min(...laps.map(({ lapTime }) => lapTime)) : null;

function paceLimits(driven: readonly LapMeta[]): string[] {
  if (driven.length === 0) return ["No full lap at race pace has been recorded yet, so there is no average."];
  return driven.some(({ isValid }) => !isValid) ? [TRACK_LIMITS_NOTE] : [];
}

const sectorTimesOf = (sectors: LiveEngineerSession["sectors"]): EngineerPace["sectors"] => Array.from({ length: sectors?.sectorCount ?? 0 }, (_, index) => ({
  sector: index + 1, lastS: positive(sectors!.lastTimes[index]), bestS: positive(sectors!.bestTimes[index]),
}));

function pace({ live, packet }: LiveView): EngineerToolResult<EngineerPace> {
  const timed = live.laps.filter(({ lapTime }) => lapTime > 0);
  const driven = timed.filter(isDrivenPaceLap);
  const bestLapS = positive(packet.BestLap) ?? fastestOf(timed.filter(({ isValid }) => isValid));
  if (timed.length === 0 && bestLapS === null) return unavailable("No lap has been completed yet.");
  const offset = live.lapNumberOffset ?? 0;
  const shown = timed.filter(({ lapNumber }) => isCurrentRunLap(lapNumber, offset)).slice(-RECENT_LAPS);
  const fastest = [bestLapS, fastestOf(driven)].filter((timeS) => timeS !== null);
  return {
    status: "ok", asOfLap: packet.LapNumber, limitations: paceLimits(driven),
    data: {
      recentLaps: shown.map(({ lapNumber, lapTime, isValid }) => ({ lap: toGameLap(lapNumber, offset), timeS: lapTime, valid: isValid })),
      bestLapS,
      fastestLapS: fastest.length > 0 ? Math.min(...fastest) : null,
      averageLapS: cleanLapAverageFromLaps(driven.map(({ lapTime }) => lapTime)),
      sectors: sectorTimesOf(live.sectors),
    },
  };
}

interface ReferenceLap {
  times: LapSectionTimes;
  markers: MarkerReferenceLap | null;
}

function sessionBestReference({ history, markerLap }: LiveEngineerSession): ReferenceLap | null {
  const times = history.sections.sessionBest;
  const markers = markerLap("session-best");
  return times && { times, markers: markers?.lapTimeS === times.lapTimeS ? markers : null };
}

function allTimeReference(live: LiveEngineerSession, { sectors, trace, ...markers }: AllTimeBestLap): ReferenceLap {
  const best = sessionBestReference(live);
  if (best && best.times.lapTimeS <= markers.lapTimeS) return best;
  const segments = live.history.sections.sections.flatMap(({ segment }) => segment ?? []);
  const segmentTimes = sectionTimesFromTrace(trace, segments, live.history.reference.getTrackLength());
  return { times: { lapTimeS: markers.lapTimeS, segmentTimes, sectorTimes: sectors.map((time) => positive(time)) }, markers };
}

/** How much later the driver brakes for a corner and applies throttle in it, compared with the reference lap. */
function markerDeltas(live: LiveEngineerSession, { segment }: LapSection, reference: MarkerReferenceLap | null): { brakeLaterM: number | null; throttleLaterM: number | null } {
  const none = { brakeLaterM: null, throttleLaterM: null };
  const driven = live.markerLap("last");
  // The newest markers can come from a lap that was not measured.
  if (!reference || !driven || driven.lapTimeS !== live.history.sections.laps.at(-1)?.lapTimeS) return none;
  if (segment?.type !== "corner" || segment.startFrac > segment.endFrac) return none;
  const trackLengthM = live.history.reference.getTrackLength();
  const corners = live.history.sections.sections.flatMap((other) => other.segment?.type === "corner" ? [other.segment] : []);
  const approachM = trackLengthM * Math.max(0, ...corners.map(({ endFrac }) => endFrac).filter((end) => end <= segment.startFrac));
  const nextCornerM = trackLengthM * Math.min(1, ...corners.map(({ startFrac }) => startFrac).filter((start) => start >= segment.endFrac));
  const brake = reference.brakes.findLast(({ lapDistanceM }) => lapDistanceM >= approachM && lapDistanceM < segment.endFrac * trackLengthM);
  const throttleFromM = brake?.lapDistanceM ?? segment.startFrac * trackLengthM;
  const throttle = reference.throttles.find(({ lapDistanceM }) => lapDistanceM >= throttleFromM && lapDistanceM < nextCornerM);
  const drivenBrake = brake && matchLiveMarker(driven.brakes, brake.lapDistanceM);
  const drivenThrottle = throttle && matchLiveMarker(driven.throttles, throttle.lapDistanceM);
  return {
    brakeLaterM: brake && drivenBrake ? drivenBrake.lapDistanceM - brake.lapDistanceM : null,
    throttleLaterM: throttle && drivenThrottle ? drivenThrottle.lapDistanceM - throttle.lapDistanceM : null,
  };
}

function referenceLap(
  live: LiveEngineerSession,
  kind: EngineerToolArgs["get_section_time"]["reference"],
  allTimeBest: EngineerQueryContext["allTimeBest"],
): { status: "ok"; reference: ReferenceLap | null } | { status: "unavailable"; reason: string } {
  if (kind !== "all-time-best") return { status: "ok", reference: sessionBestReference(live) };
  if (allTimeBest?.sessionKey !== sessionKeyOf(live)) return unavailable("The all-time best lap is still loading.");
  if (!allTimeBest.lap) return unavailable("No all-time best lap is stored for this car and track.");
  return { status: "ok", reference: allTimeReference(live, allTimeBest.lap) };
}

function lapFraction({ lapDistanceM, history }: LiveEngineerSession): number | null {
  const trackLengthM = history.reference.getTrackLength();
  return lapDistanceM === null || trackLengthM <= 0 ? null : lapDistanceM / trackLengthM;
}

function sectionTimes(
  { live, packet }: LiveView,
  { section: wanted, reference: kind }: EngineerToolArgs["get_section_time"],
  { allTimeBest }: EngineerQueryContext,
): EngineerToolResult<EngineerSectionTime[]> {
  const { sections } = live.history;
  let losses: SectionLoss[] | null = null;
  let section: LapSection | null = null;
  if (wanted?.trim()) {
    const found = sections.lookup(wanted, lapFraction(live));
    if (found.status !== "ok") return found;
    section = found.section;
  }
  const compared = referenceLap(live, kind, allTimeBest);
  if (compared.status !== "ok") return compared;
  const { reference } = compared;
  if (sections.laps.length < 2 || !reference) return unavailable("Fewer than two full laps have section times.");
  if (section) {
    const loss = sections.lossIn(section, reference.times);
    if (!loss) return unavailable(`${section.label} was not timed in enough laps to compare.`);
    losses = [loss];
  }
  losses ??= sections.rankLosses(reference.times).slice(0, BIGGEST_LOSSES);
  if (losses.length === 0) return unavailable("No section was timed in enough laps to compare.");
  const data = losses.map(({ section: measured, lapsMeasured, lastS, averageS, referenceS, lossS, spreadS }) => ({
    section: measured.label, lapsMeasured, lastS, averageS, referenceS, lossS, spreadS, ...markerDeltas(live, measured, reference.markers),
  }));
  const hasCause = data.some(({ brakeLaterM, throttleLaterM }) => brakeLaterM !== null || throttleLaterM !== null);
  return {
    status: "ok", asOfLap: sections.laps.at(-1)?.lap ?? packet.LapNumber,
    limitations: hasCause ? [] : ["Braking and throttle points could not be compared, so the cause is not known."],
    data,
  };
}

function comparisonLimits({ packet }: LiveView, car: RaceCar, rival: RivalLap, kind: "last" | "best"): string[] {
  const limits: string[] = [];
  if (packet.gameId === "acc" || packet.gameId === "ac-evo") limits.push("Timed from car positions, so differences under a tenth of a second may not be real.");
  if (rival.valid === null) limits.push("The game does not say whether that car's lap was valid.");
  if (car.inPit === null) limits.push("The game does not say whether that car was in the pits.");
  const nativeS = kind === "best" ? car.bestLapS : car.lastLapS;
  if (nativeS !== null && rival.lapTimeS - nativeS > LAP_TIME_TOLERANCE_S) limits.push(`That car's ${kind} lap could not be timed by section; this is an earlier or slower one.`);
  return limits;
}

function sectionsToCompare(live: LiveEngineerSession, wanted: string | undefined): { status: "ok"; compared: readonly LapSection[] } | Exclude<EngineerToolResult<unknown>, { status: "ok" }> {
  const { sections } = live.history;
  const compared = sections.sections.filter(({ kind }) => kind !== "sector");
  if (compared.length === 0) return unavailable("This track has no known corners.");
  if (!wanted?.trim()) return { status: "ok", compared };
  const asked = sections.lookup(wanted, lapFraction(live));
  if (asked.status !== "ok") return asked;
  if (asked.section.kind === "sector") return unavailable("Other cars are timed by corner and straight, not by sector.");
  return { status: "ok", compared: [asked.section] };
}

function compareSection(view: LiveView, { target, section: wanted, lap: kind }: EngineerToolArgs["compare_section"], { lastDiscussedCarId }: EngineerQueryContext): EngineerToolResult<EngineerSectionComparison> {
  const { live, field } = view;
  const { sections, rivals } = live.history;
  const found = resolveCar(field, target, lastDiscussedCarId);
  if (found.status !== "ok") return found;
  const { car } = found;
  const chosen = sectionsToCompare(live, wanted);
  if (chosen.status !== "ok") return chosen;
  if (!rivals.locatesRivals) return unavailable("The game has not said where the other cars are on the lap.");
  const rival = rivals.lap(car.id, kind);
  if (!rival) return unavailable("No complete lap of that car has been timed yet.");
  const player = kind === "best" ? sections.sessionBest : sections.laps.at(-1);
  if (!player) return unavailable("No full lap of the player has been timed yet.");
  const kmh = (speedMps: number | null | undefined): number | null => speedMps == null ? null : speedMps * KMH_PER_MPS;
  const rows = chosen.compared.flatMap(({ label, index }) => {
    const playerS = player.segmentTimes[index] ?? null;
    const rivalS = rival.segmentTimes[index] ?? null;
    return playerS === null || rivalS === null ? [] : [{
      section: label, playerS, rivalS, lossS: playerS - rivalS,
      playerMinSpeedKmh: kmh(rivals.playerMinSpeed(player.lap, index)), rivalMinSpeedKmh: kmh(rival.minSpeeds[index]),
    }];
  }).sort((a, b) => b.lossS - a.lossS).slice(0, BIGGEST_LOSSES);
  if (rows.length === 0) return unavailable("That section was not timed for both cars.");
  return {
    status: "ok", asOfLap: player.lap, limitations: comparisonLimits(view, car, rival, kind),
    data: { carId: car.id, name: car.name, position: car.position, compared: kind, playerLap: player.lap, rivalLap: rival.lap, playerLapS: player.lapTimeS, rivalLapS: rival.lapTimeS, sections: rows },
  };
}

/** The fuel balance at the finish, in the unit of `fuel`. */
function fuelAtFinish({ live, field }: LiveView, fuel: number | null, scale: number) {
  const { raceLapsRemaining = null, raceLapsRemainingSource, fuelToFinish: needed = null } = live.pit ?? {};
  const limitations: string[] = [];
  if (raceLapsRemaining === null) limitations.push("The laps to the finish are not known yet: a timed race needs one clean lap first.");
  else if (raceLapsRemainingSource === "time") limitations.push("The laps to the finish are an estimate from the time left and your lap times.");
  if (field.isRace === false) limitations.push("The game reports that this is not a race, so the finish is the end of this session.");
  const fuelToFinish = needed === null ? null : needed * scale;
  const spareFuel = fuel === null || fuelToFinish === null ? null : fuel - fuelToFinish;
  return { limitations, finish: { lapsToFinish: raceLapsRemaining, fuelToFinish, spareFuel, enoughFuelToFinish: spareFuel === null ? null : spareFuel >= 0 } };
}

function fuelStrategy(view: LiveView, _args: unknown, context: EngineerQueryContext): EngineerToolResult<EngineerFuelStrategy> {
  const { live, packet } = view;
  const plan = planFor(live, context.plan);
  // Games that report a share of the tank store it as 0..1.
  const isShare = getServerGame(packet.gameId).telemetry.fuel.packetUnit === "fraction";
  const scale = isShare ? 100 : 1;
  const perLap = positive(live.pit?.fuelPerLap);
  const limitations = perLap === null ? ["Fuel use per lap is not known yet."] : [];
  if (!plan) limitations.push("No race plan is active.");
  else if (plan.nextStopLap === null) limitations.push("The race plan has no stop left.");
  const fuel = Number.isFinite(packet.Fuel) ? packet.Fuel * scale : null;
  const { finish, limitations: finishLimitations } = fuelAtFinish(view, fuel, scale);
  return {
    status: "ok", asOfLap: packet.LapNumber, limitations: [...limitations, ...finishLimitations],
    data: {
      fuel,
      fuelUnit: isShare ? "%" : "L",
      fuelPerLap: perLap === null ? null : perLap * scale,
      lapsOfFuelLeft: perLap === null ? null : live.pit?.fuelLapsRemaining ?? null,
      nextStopLap: plan?.nextStopLap ?? null,
      timeLeftS: raceTimeLeftSeconds(packet),
      ...finish,
    },
  };
}

const MAX_RIVALS = 40;

const energyPctOf = ({ virtualEnergyFraction }: RaceCar) => virtualEnergyFraction === null ? null : Math.round(virtualEnergyFraction * 100);

function incidentsOf({ live }: LiveView, { id, incidents, trackCuts }: RaceCar): Pick<EngineerRival, "incidents" | "trackCuts"> {
  const risky = live.history.latest?.gapTrend?.riskyCars.find(({ carId }) => carId === id);
  return { incidents: incidents ?? risky?.incidentCount ?? null, trackCuts: trackCuts ?? risky?.trackCutCount ?? null };
}

function rivals(view: LiveView): EngineerToolResult<EngineerRivals> {
  const { field, packet } = view;
  const { player } = field;
  if (!player) return unavailable("The game does not report the other cars.");
  const listed = field.cars.filter(({ isPlayer }) => !isPlayer).map((entry) => {
    const raceGapS = entry.trackGapS === null && field.isRace !== false ? signedGapS(field, entry) : null;
    return { entry, gapS: entry.trackGapS ?? raceGapS, places: Math.abs((entry.position ?? Infinity) - (player.position ?? 0)) };
  }).sort((a, b) => Math.abs(a.gapS ?? Infinity) - Math.abs(b.gapS ?? Infinity) || a.places - b.places || 0);
  if (listed.length === 0) return unavailable("No other car is in the session.");
  const limitations = packet.gameId === "ac-evo"
    ? ["RaceIQ follows these cars itself. Gaps are on track, so a car may be laps ahead or behind. A null lap time means no full lap of that car is timed yet."]
    : ["Null incidents or track cuts: none worth a warning, or the game does not report them.", ...(field.isRace === false ? ["Gaps are on track, because this is not a race."] : [])];
  return {
    status: "ok", asOfLap: packet.LapNumber, limitations,
    data: {
      cars: listed.slice(0, MAX_RIVALS).map(({ entry, gapS }) => ({
        number: entry.number, name: entry.name, position: entry.position, relation: relationOf(player, entry), gapS: gapS === null ? null : Math.abs(gapS),
        lastLapS: entry.lastLapS, bestLapS: entry.bestLapS, inPit: entry.inPit, virtualEnergyPct: energyPctOf(entry), ...incidentsOf(view, entry),
      })),
    },
  };
}

export function joinedLateNote(start: RecordingStart | null): string[] {
  return start?.joinedMidSession ? [`Recording joined during lap ${start.lap}, so anything earlier is missing.`] : [];
}

/** Keeps the newest rows of the asked laps. */
export function historyResult(
  kind: EngineerSessionHistory["kind"], rows: EngineerSessionHistory["rows"], asOfLap: number, limitations: string[],
): EngineerToolResult<EngineerSessionHistory> {
  const trimmed = rows.length > ENGINEER_HISTORY_MAX_ROWS ? [`Only the newest ${ENGINEER_HISTORY_MAX_ROWS} of ${rows.length} rows are shown.`] : [];
  return { status: "ok", asOfLap, limitations: [...limitations, ...trimmed], data: { kind, rows: rows.slice(-ENGINEER_HISTORY_MAX_ROWS) } };
}

export function isLapAsked(lap: number, { fromLap = -Infinity, toLap = Infinity }: { fromLap?: number; toLap?: number }): boolean {
  return lap >= fromLap && lap <= toLap;
}

const PRIVATE_PAYLOAD = /(driver|user|car|team|club)id$|index$/i;

function sessionHistory({ live, packet, field }: LiveView, args: EngineerToolArgs["get_session_history"], { lastDiscussedCarId }: EngineerQueryContext): EngineerToolResult<EngineerSessionHistory> {
  const { race } = live.history;
  let carId: string | null = null;
  if (args.target?.trim()) {
    const found = resolveCar(field, args.target, lastDiscussedCarId);
    if (found.status !== "ok") return found;
    carId = found.car.id;
  }
  const limitations = joinedLateNote(race.recordingStart);
  if (args.kind === "events") {
    if (!live.recordsEvents) return unavailable("Race events are not recorded for this game.");
    // LMU events name the vehicle without the count of its reuses.
    const carOf = (subjectId: string): RaceCar | undefined => field.cars.find(({ id }) => id === subjectId || id.startsWith(`${subjectId}/`));
    const rows = race.events
      .filter(({ lap, subjectId }) => isLapAsked(lap, args) && (carId === null || (subjectId !== null && (subjectId === carId || carOf(subjectId)?.id === carId))))
      .map(({ lap, sessionTimeMs, family, eventKey, subjectId, payload }) => ({
        ...Object.fromEntries(Object.entries(payload).filter(([key]) => !PRIVATE_PAYLOAD.test(key)).map(([key, value]) => [key, Array.isArray(value) ? value.join(", ") : value as string | number | boolean | null])),
        lap, sessionTimeS: sessionTimeMs / 1000, family, event: eventKey,
        car: subjectId === null ? null : race.nameOf(subjectId) ?? carOf(subjectId)?.name ?? null,
      }));
    return historyResult("events", rows, packet.LapNumber, limitations);
  }
  const rows = race.laps.filter(({ lap }) => isLapAsked(lap, args)).flatMap(({ lap, caution, cars }) => {
    const car = cars.find((entry) => carId === null ? entry.isPlayer : entry.carId === carId);
    return car ? [{ lap, car: race.nameOf(car.carId), position: car.position, classPosition: car.classPosition, inPit: car.inPit, pitted: car.pitted, caution }] : [];
  });
  if (rows.length === 0) return unavailable("No finished lap has a recorded position for that.");
  return historyResult("positions", rows, packet.LapNumber, limitations);
}

const HANDLERS: { [Name in EngineerLiveTool]: (view: LiveView, args: EngineerToolArgs[Name], context: EngineerQueryContext) => EngineerToolResult<EngineerToolData[Name]> } = {
  get_race_status: raceStatus,
  get_gaps: gaps,
  get_pace: pace,
  get_section_time: sectionTimes,
  compare_section: compareSection,
  get_fuel_strategy: fuelStrategy,
  get_rivals: rivals,
  get_session_data: ({ live }, args, { lastDiscussedCarId }) => readSessionData({ packet: live.history.latest!.packet, nativeValues: live.history.latest!.readAllNativeValues(), gapTrend: live.history.latest!.gapTrend, standings: live.history.latest!.standings }, args, lastDiscussedCarId),
  get_session_history: sessionHistory,
};

/** Answers from the pipeline's memory alone; laps and stints are database rows and belong to the main thread. */
export function answerEngineerQuery<Name extends EngineerLiveTool>(
  live: LiveEngineerSession | null, tool: Name, args: EngineerToolArgs[Name], context: EngineerQueryContext,
): EngineerToolResult<EngineerToolData[Name]> {
  const view = viewOf(live);
  return view ? HANDLERS[tool](view, args, context) : unavailable("There is no live session.");
}

export function readEngineerBrief(live: LiveEngineerSession | null, plan: EngineerPlan | null): EngineerBrief | null {
  const view = viewOf(live);
  if (!view) return null;
  const neighbour = (target: "next" | "behind"): EngineerGap | null => {
    const found = resolveCar(view.field, target);
    return found.status === "ok" ? gapTo(view, found.car, found.relation, plan).gap : null;
  };
  const own = pace(view);
  const last = own.status === "ok" ? own.data.recentLaps.at(-1) : undefined;
  return {
    sessionKey: sessionKeyOf(view.live), lapNumberOffset: view.live.lapNumberOffset ?? 0, status: statusOf(view),
    pace: own.status === "ok" && last ? { lastLapS: last.timeS, lastLapValid: last.valid, bestValidLapS: own.data.bestLapS, fastestLapS: own.data.fastestLapS } : null, ahead: neighbour("next"), behind: neighbour("behind"),
    sections: view.live.history.sections.sections.map(({ label }) => label),
  };
}

export function readEngineerLapInfo(live: LiveEngineerSession | null): EngineerLapInfo | null {
  const view = viewOf(live);
  if (!view) return null;
  const { session: { sessionId, gameId, carId, trackId }, history, lapIsValid, lapSnapshots } = view.live;
  return {
    sessionKey: sessionKeyOf(view.live), sessionId, gameId, carId, trackId,
    trackLengthM: history.reference.getTrackLength(),
    currentLap: { lap: view.packet.LapNumber, timeS: view.packet.CurrentLap, valid: lapIsValid },
    lapNumberOffset: view.live.lapNumberOffset ?? 0,
    recordingStart: history.race.recordingStart,
    totalLaps: totalLapsOf(view),
    fuelCapacity: positive(view.packet.FuelCapacity),
    snapshots: lapSnapshots,
  };
}

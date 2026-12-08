/**
 * MoTeC `.ld` import entry point.
 *
 * Transcodes the log to an AC Evo session capture (see `../games/ac-evo/motec.ts`) and feeds
 * it through the ordinary import pipeline, so imported laps are built by the
 * same lap detector, sector timer and metrics code as recorded ones — and are
 * re-materialisable afterwards, because the pipeline's recorder persists the
 * frames it was given.
 *
 * The only thing that marks them out is `sessions.source = 'motec'`, stamped
 * after the fact so the pipeline's own signatures stay untouched.
 *
 * ## One transcoder per game
 *
 * `.ld` is a container format, not a schema: the channel names, units and
 * corner-suffix conventions inside one are chosen by whichever exporter wrote
 * it. The mapping in `../games/ac-evo/motec.ts` was derived from an AC Evo export and has
 * only ever been checked against one. Pointing it at an iRacing or rFactor log
 * would produce frames that parse cleanly and mean the wrong things — silently.
 *
 * So this file is game-agnostic and knows nothing about AC Evo: which games can
 * be imported, and how each is transcoded, lives in `targets.ts`. Adding a game
 * is an entry there.
 */

import { MOTEC_SESSION_SOURCE } from "@raceiq/shared/integrations/motec";
import { importSessionPackets, ImportSourceRecorder, type ImportedLap } from "../session-capture/import-pipeline";
import { updateLapTune } from "@raceiq/db/tune-queries";
import { parseLd } from "@raceiq/game-sdk/motec/ld";
import { parseLdxBeacons } from "./ldx";
import type { MotecCarTrack } from "@raceiq/game-sdk/motec/types";
import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { GameId } from "@raceiq/shared/games/ids";
import { beginRecordingStorageImport } from "../session-capture/storage-activity";
import {
  analyseSemanticIds,
  unavailableAnalysisFeatures,
  type UnavailableAnalysisFeature,
} from "@raceiq/shared/games/metric-contracts";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { groupsById } from "@raceiq/shared/telemetry/catalog/query";
import { resolveMotecTarget } from "./targets";
import { persistMotecSourceArchive } from "./source-archive";
import { resolveTelemetryReplay } from "../telemetry/replay";
import { getServerGame } from "@raceiq/game-sdk/games/registry";

export { MOTEC_SESSION_SOURCE };
export { resolveMotecTarget };



export interface MotecImportResult {
  gameId: string;
  laps: ImportedLap[];
  packetCount: number;
  lapCount: number;
  carTrack: MotecCarTrack;
  /** Log header fields, for showing the user what they just imported. */
  meta: {
    driver: string;
    venue: string;
    vehicleId: string;
    date: string;
    time: string;
    duration: number;
  };
  capabilities: Array<{ semanticId: string; label: string; group: string; available: boolean }>;
  unavailableFeatures: UnavailableAnalysisFeature[];
  sampleRates: Array<{ name: string; hz: number }>;
  yawFromLateralG: boolean;
  limitations: readonly string[];
}

export interface MotecImportOptions {
  /** Which game's transcoder to run the log through. */
  gameId: GameId;
  /** Native or game-normalized string IDs chosen by the user. */
  carId?: string;
  trackId?: string;
  /**
   * Optional setup the stint was run on, as a `tunes` row id. Stamped onto every
   * imported lap so the laps sit in the same comparison scope as recorded laps
   * on that setup. Left null when the driver doesn't know or doesn't care —
   * unlike car and track, an absent setup costs nothing but a missing label.
   */
  tuneId?: number;
  ownership?: SessionOwnership;
}

/**
 * Import a MoTeC `.ld` log with its required `.ldx` signal sidecar.
 */
export async function importMotec(
  ldBytes: Buffer,
  ldxBytes: Buffer | undefined,
  options: MotecImportOptions,
): Promise<MotecImportResult> {
  const releaseStorageImport = beginRecordingStorageImport();
  try {
  if (!ldxBytes) throw new Error("MoTeC .ldx signal file is required");
  const target = resolveMotecTarget(options.gameId);
  const log = parseLd(ldBytes);
  const beacons = parseLdxBeacons(ldxBytes.toString("utf8"));
  const carTrack = target.resolveCarTrack(log, { carId: options.carId, trackId: options.trackId });
  const adapter = getServerGame(target.gameId);
  const semanticIds = analyseSemanticIds(adapter);
  const conversion = target.convert(log, beacons, carTrack);
  const samplePackets = conversion.packets.slice(0, 2);
  const semanticReplay = resolveTelemetryReplay(
    0,
    {
      id: 0,
      sessionId: 0,
      createdAt: new Date().toISOString(),
      gameId: target.gameId,
      source: MOTEC_SESSION_SOURCE,
      carId: carTrack.carId,
      trackId: carTrack.trackId,
      rawFile: null,
      rawByteOffset: null,
      rawFrameCount: null,
      captureFormatVersion: null,
    },
    samplePackets,
    semanticIds,
  );
  const availableSemanticIds = new Set<string>();
  for (const envelope of semanticReplay.envelopes) {
    for (const value of envelope.values) {
      if (value.state === "ok") availableSemanticIds.add(value.semanticId);
    }
  }
  const capabilities = semanticIds
    .map((semanticId) => TELEMETRY_CATALOG.variables.find((variable) => variable.id === semanticId))
    .filter((variable): variable is (typeof TELEMETRY_CATALOG.variables)[number] => variable !== undefined)
    .map((variable) => ({
      semanticId: variable.id,
      label: variable.label,
      group: groupsById.get(variable.parentId)?.label ?? variable.parentId,
      available: availableSemanticIds.has(variable.id),
    }))
    .sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
  const unavailableFeatures = unavailableAnalysisFeatures(adapter, availableSemanticIds);
  const sourcePath = await persistMotecSourceArchive(options.gameId, ldBytes, ldxBytes, options.ownership);
  const { packetCount, laps } = await importSessionPackets(
    conversion.packets,
    target.gameId,
    {
      ownership: options.ownership,
      recorder: new ImportSourceRecorder(sourcePath),
      sessionSource: MOTEC_SESSION_SOURCE,
      rollbackFiles: [sourcePath],
      requireLaps: true,
      ...(options.tuneId === undefined ? {} : {
        onImportedLaps: async (importedLaps: readonly ImportedLap[]) => {
          for (const lap of importedLaps) {
            await updateLapTune(lap.lapId, options.tuneId!);
          }
        },
      }),
    },
  );

  return {
    gameId: target.gameId,
    laps,
    packetCount,
    lapCount: conversion.lapCount,
    carTrack,
    meta: {
      driver: log.driver,
      venue: log.venue,
      vehicleId: log.vehicleId,
      date: log.date,
      time: log.time,
      duration: log.duration,
    },
    sampleRates: conversion.sampleRates,
    capabilities,
    unavailableFeatures,
    yawFromLateralG: conversion.yawFromLateralG,
    limitations: target.limitations,
  };
  } finally {
    releaseStorageImport();
  }
}

import { Schema } from "effect";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import type { LapMeta, ProcessingMetadata, SessionCaptureSplitPhase } from "@raceiq/shared/racing/sessions/types";

/** Session rows store the game as text; decoding rejects ids no registered game owns. */
const GameIdText = Schema.Literals(KNOWN_GAME_IDS);
export const decodeGameId = Schema.decodeUnknownSync(GameIdText);
const isKnownGameId = Schema.is(GameIdText);

type StoredLapMetaRow = {
  processing: ProcessingMetadata;
  id: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean | number;
  classification: LapMeta["classification"];
  invalidReason: string | null;
  notes: string | null;
  pi: number | null;
  carSetup: string | null;
  createdAt: string;
  carId: string;
  trackId: string;
  tuneId: number | null;
  tuneName: string | null;
  gameId: string;
  sectorTimes: number[] | null;
  source: string | null;
  experimentId: number | null;
  experimentVersionId: number | null;
  experimentOuting?: number | null;
  experimentExcluded: boolean | number | null;
  experimentExcludedSource: string | null;
  fuelPerLap: number | null;
  tyreWear: number | null;
  tyreCompound: string | null;
  catalogVersion?: string | null;
  catalogHash?: string | null;
  catalogSchemaVersion?: string | null;
  parserVersion?: string | null;
  resolverVersion?: string | null;
  derivationVersion?: string | null;
  rawFrameCount?: number | null;
  rawByteOffset?: number | null;
  rawFile?: string | null;
  isFavorite?: boolean | number | null;
  telemetryAvailable?: boolean | number | null;
  ownership?: string | null;
  sourceAuthorDisplayName?: string | null;
  sourceAuthorUserId?: string | null;
  recordedAt?: string | null;
  standaloneCaptureReady?: boolean | number | null;
  captureManifestFile?: string | null;
  capturePhase?: SessionCaptureSplitPhase | null;
};
export function mergeLapProcessingMetadata(
  capturePhase: SessionCaptureSplitPhase | null | undefined,
  indexProcessing: ProcessingMetadata,
): ProcessingMetadata {
  if (capturePhase === "failed") return { state: "failed", stage: "capture", error: "Capture preparation failed" };
  if (capturePhase === "queued") return { state: "queued", stage: "capture", error: null };
  if (capturePhase === "splitting" || capturePhase === "verifying" || capturePhase === "publishing") {
    return { state: "processing", stage: "capture", error: null };
  }
  return indexProcessing;
}

/** Normalize nullable SQLite fields into the public LapMeta representation. */
export function toLapMeta(row: StoredLapMetaRow): LapMeta {
  const {
    isValid,
    classification,
    invalidReason,
    notes,
    pi,
    carSetup,
    tuneId,
    carId,
    trackId,
    tuneName,
    gameId,
    sectorTimes,
    source,
    experimentId,
    experimentVersionId,
    experimentOuting,
    experimentExcluded,
    experimentExcludedSource,
    fuelPerLap,
    tyreWear,
    tyreCompound,
    catalogVersion,
    catalogHash,
    catalogSchemaVersion,
    parserVersion,
    resolverVersion,
    derivationVersion,
    ownership,
    rawFrameCount,
    rawByteOffset,
    rawFile: _rawFile,
    captureManifestFile: _captureManifestFile,
    capturePhase: _capturePhase,
    isFavorite,
    telemetryAvailable,
    standaloneCaptureReady,
    processing,
    ...base
  } = row;

  const versionIdentity = "catalogVersion" in row
    ? {
        catalogVersion: catalogVersion ?? undefined,
        catalogHash: catalogHash ?? undefined,
        catalogSchemaVersion: catalogSchemaVersion ?? undefined,
        parserVersion: parserVersion ?? undefined,
        resolverVersion: resolverVersion ?? undefined,
        derivationVersion: derivationVersion ?? undefined,
      }
    : {};
  const frameCount = "rawFrameCount" in row
    ? { rawFrameCount: rawFrameCount ?? null }
    : {};
  // Manifest-backed captures store `rawFile` as the manifest path, so the legacy
  // byte-range check alone would mark their laps as having no telemetry.
  const lapTelemetryAvailable = telemetryAvailable !== undefined
    ? Boolean(telemetryAvailable)
    : standaloneCaptureReady !== undefined
      ? Boolean(standaloneCaptureReady)
      : _rawFile !== undefined
        ? _rawFile !== null && !_rawFile.endsWith("manifest.json") && rawByteOffset != null && (rawFrameCount ?? 0) > 0
        : undefined;

  return {
    ...base,
    processing,
    carId,
    trackId,
    ...versionIdentity,
    ...frameCount,
    isValid: Boolean(isValid),
    classification: classification ?? null,
    invalidReason: invalidReason ?? undefined,
    notes: notes ?? undefined,
    pi: pi ?? 0,
    carSetup: carSetup ?? undefined,
    tuneId: tuneId ?? undefined,
    tuneName: tuneName ?? undefined,
    // List reads stay readable when a stored session names a game this build no longer ships.
    gameId: isKnownGameId(gameId) ? gameId : undefined,
    sectorTimes: sectorTimes ?? undefined,
    source: source === "motec" || source === "ibt" || source === "cloud-import" ? source : null,
    ownership: ownership === "others" ? "others" : "mine",
    experimentId: experimentId ?? null,
    experimentVersionId: experimentVersionId ?? null,
    experimentOuting: experimentOuting ?? null,
    experimentExcluded: Boolean(experimentExcluded),
    // Manual provenance must travel with the flag or review selection can
    // incorrectly rank an excluded lap back into the fastest-N pool.
    experimentExcludedSource:
      (experimentExcludedSource as "auto" | "manual" | null) ?? null,
    fuelPerLap: fuelPerLap ?? null,
    tyreWear: tyreWear ?? null,
    // An empty string marks a lap derived from a game that reports no compound.
    tyreCompound: tyreCompound || null,
    isFavorite: Boolean(isFavorite),
    telemetryAvailable: lapTelemetryAvailable,
    standaloneCaptureReady: standaloneCaptureReady === undefined ? undefined : Boolean(standaloneCaptureReady),
  };
}

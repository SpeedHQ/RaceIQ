import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseCsvLine } from "@raceiq/shared/core/csv";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import offsets from "../segment-offsets.json";

export interface IRacingCatalogTrack {
  ordinal: number;
  name: string;
  location: string;
  country: string;
  variant: string;
  lengthKm: number;
  commonTrackName: string;
  category: string;
  path: string;
  mapUrl: string;
  pitMapUrl: string;
  startFinishMapUrl: string;
  turnsMapUrl: string;
  cornersPerLap: number;
  pitRoadSpeedLimitMph: number | null;
  numberPitStalls: number;
  maxCars: number;
  nightLighting: boolean;
  rainEnabled: boolean;
  latitude: number;
  longitude: number;
  timeZone: string;
}

const segmentOffsets = new Map<string, number>(Object.entries(offsets));
const tracks = readFileSync(resolve(gameCatalogDir("iracing"), "tracks.csv"), "utf-8")
  .split(/\r?\n/)
  .slice(1)
  .map((line): IRacingCatalogTrack | null => {
    if (!line.trim()) return null;
    const fields = parseCsvLine(line);
    const ordinal = Number(fields[0]);
    const lengthKm = Number(fields[5]);
    const cornersPerLap = Number(fields[13]);
    const pitRoadSpeedLimitMph = fields[14]?.trim() ? Number(fields[14]) : null;
    const numberPitStalls = Number(fields[15]);
    const maxCars = Number(fields[16]);
    const latitude = Number(fields[19]);
    const longitude = Number(fields[20]);
    return Number.isInteger(ordinal) && fields[1]?.trim()
      ? {
          ordinal,
          name: fields[1].trim(),
          location: fields[2]?.trim() ?? "",
          country: fields[3]?.trim() ?? "",
          variant: fields[4]?.trim() ?? "",
          lengthKm: Number.isFinite(lengthKm) ? lengthKm : 0,
          commonTrackName: fields[6]?.trim() ?? "",
          category: fields[7]?.trim() ?? "",
          path: fields[8]?.trim() ?? "",
          mapUrl: fields[9]?.trim() ?? "",
          pitMapUrl: fields[10]?.trim() ?? "",
          startFinishMapUrl: fields[11]?.trim() ?? "",
          turnsMapUrl: fields[12]?.trim() ?? "",
          cornersPerLap: Number.isFinite(cornersPerLap) ? cornersPerLap : 0,
          pitRoadSpeedLimitMph: pitRoadSpeedLimitMph !== null && Number.isFinite(pitRoadSpeedLimitMph) ? pitRoadSpeedLimitMph : null,
          numberPitStalls: Number.isFinite(numberPitStalls) ? numberPitStalls : 0,
          maxCars: Number.isFinite(maxCars) ? maxCars : 0,
          nightLighting: fields[17] === "true",
          rainEnabled: fields[18] === "true",
          latitude: Number.isFinite(latitude) ? latitude : 0,
          longitude: Number.isFinite(longitude) ? longitude : 0,
          timeZone: fields[21]?.trim() ?? "",
        }
      : null;
  })
  .filter((track): track is IRacingCatalogTrack => track !== null);

const tracksByOrdinal = new Map(tracks.map((track) => [track.ordinal, track]));

function normalized(value: string): string {
  return value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function getAllIRacingTracks(): IRacingCatalogTrack[] {
  return tracks;
}

export function getIRacingTrack(ordinal: number): IRacingCatalogTrack | undefined {
  return tracksByOrdinal.get(ordinal);
}

export function getIRacingTrackName(ordinal: number): string {
  const track = getIRacingTrack(ordinal);
  if (!track) return `iRacing track #${ordinal}`;
  return track.variant ? `${track.name} - ${track.variant}` : track.name;
}

export function getIRacingSharedTrackName(ordinal: number): string | undefined {
  return getIRacingTrack(ordinal)?.commonTrackName || undefined;
}

/** Where the lap start of the shared segment geometry falls on this layout's lap. */
export function getIRacingSegmentOffset(ordinal: number): number {
  return segmentOffsets.get(String(ordinal)) ?? 0;
}

export function getIRacingTrackOrdinalByName(name: string): number | undefined {
  const needle = normalized(name);
  if (!needle) return undefined;
  const exact = tracks.find((track) =>
    [`${track.name} ${track.variant}`, track.path]
      .some((candidate) => normalized(candidate) === needle));
  if (exact) return exact.ordinal;

  const byTrackName = tracks.filter((track) => normalized(track.name) === needle);
  return byTrackName.length === 1 ? byTrackName[0].ordinal : undefined;
}
export const getIRacingTrackIdByName = getIRacingTrackOrdinalByName;

/**
 * Physical racing direction for oval layouts. iRacing's oval catalogue is
 * counter-clockwise except configurations explicitly named right-turning.
 */
export function getIRacingOvalDirection(ordinal: number): "left" | "right" | undefined {
  const track = getIRacingTrack(ordinal);
  if (!track?.category.endsWith("oval")) return undefined;
  return /\bright(?:\s|-)*turning\b/i.test(`${track.name} ${track.variant}`) ? "right" : "left";
}


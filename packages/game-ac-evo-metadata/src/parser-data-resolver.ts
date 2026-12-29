import { cars, tracks } from "./parser-data.generated";

function normalizeSourceName(value: string): string {
  return value.trim().normalize("NFC").toLowerCase();
}

// fallow-ignore-next-line unused-export -- only reader of the generated AC Evo parser catalogue in parser-data.generated.ts
export function getAcEvoParserCarByDisplayName(displayName: string) {
  const needle = normalizeSourceName(displayName);
  return needle ? cars.find((car) => normalizeSourceName(car.name) === needle) : undefined;
}

// fallow-ignore-next-line unused-export -- only reader of the generated AC Evo parser catalogue in parser-data.generated.ts
export function getAcEvoParserTrackByName(trackName: string, config = "") {
  const needle = JSON.stringify([normalizeSourceName(trackName), normalizeSourceName(config)]);
  if (!normalizeSourceName(trackName)) return undefined;
  return tracks.find((track) => JSON.stringify([
    normalizeSourceName(track.name),
    normalizeSourceName(track.variant),
  ]) === needle);
}

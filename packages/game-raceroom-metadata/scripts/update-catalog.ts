import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { composeRaceRoomTrackName } from "../src/track-name";
import { gameCatalogDir, SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { savePackRepositoryFile } from "@raceiq/shared/racing/tracks/storage/pack-repository";

const officialCatalogUrl = "https://raw.githubusercontent.com/kwstudios-sweden/r3e-spectator-overlay/master/r3e-data.json";
interface Entity { Id: number; Name: string }
interface OfficialCatalog {
  cars: Record<string, Entity & { BrandName: string; CarManufacturer: number; Class: number; DefaultLivery: number; liveries: (Entity & { Class: number })[] }>;
  manufacturers: Record<string, Entity>;
  classes: Record<string, Entity & { Cars: { Id: number }[] }>;
  tracks: Record<string, Entity>;
  layouts: Record<string, Entity & { Track: number; MaxNumberOfVehicles: number }>;
}
const mappings = JSON.parse(await readFile(resolve(gameCatalogDir("raceroom"), "track-mappings.json"), "utf8")) as { circuits: Record<string, string>; layouts: Record<string, string> };
const canonicalMappings: Record<string, string> = mappings.circuits;
const layoutMappings: Record<string, string> = mappings.layouts;
export function buildCatalog(source: OfficialCatalog, bytes: Uint8Array, sourceUrl: string) {
  const carDetails = Object.fromEntries(Object.entries(source.cars).map(([id, car]) => {
    if (String(car.Id) !== id || !car.Name || !source.manufacturers[car.CarManufacturer] || !source.classes[car.Class]) throw new Error(`Invalid car identity ${id}`);
    const classIds = [...new Set([String(car.Class), ...Object.values(source.classes).filter(c => c.Cars.some(member => member.Id === car.Id)).map(c => String(c.Id)), ...car.liveries.map(l => String(l.Class))])];
    for (const classId of classIds) if (!source.classes[classId]) throw new Error(`Unknown class ${classId} for car ${id}`);
    return [id, { manufacturer: source.manufacturers[car.CarManufacturer]!.Name, manufacturerId: String(car.CarManufacturer), brand: car.BrandName,
      classId: String(car.Class), classIds, classes: classIds.map(classId => source.classes[classId]!.Name), defaultLiveryId: String(car.DefaultLivery),
      liveries: car.liveries.map(l => ({ id: String(l.Id), name: l.Name, classId: String(l.Class) })) }];
  }));
  const trackDetails = Object.fromEntries(Object.entries(source.layouts).map(([id, layout]) => {
    const circuit = source.tracks[layout.Track];
    if (String(layout.Id) !== id || !layout.Name || !circuit) throw new Error(`Invalid layout identity ${id}`);
    const commonTrackName = layoutMappings[id] ?? canonicalMappings[String(layout.Track)] ?? null;
    return [id, { circuitId: String(layout.Track), circuitName: circuit.Name, variant: layout.Name, commonTrackName, maxVehicles: layout.MaxNumberOfVehicles }];
  }));
  const names = (items: Record<string, Entity>) => Object.fromEntries(Object.entries(items).map(([id, value]) => [id, value.Name]));
  return { provenance: { sourceUrl, sha256: createHash("sha256").update(bytes).digest("hex") },
    cars: names(source.cars), tracks: Object.fromEntries(Object.entries(trackDetails).map(([id, track]) => [id, composeRaceRoomTrackName(track.circuitName, track.variant)])),
    classes: names(source.classes), carClasses: Object.fromEntries(Object.entries(source.cars).map(([id, car]) => [id, String(car.Class)])), carDetails, trackDetails };
}
function csv(value: string) { return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value; }
export function buildTracksCsv(catalog: { trackDetails: Record<string, { circuitName: string; variant: string; commonTrackName: string | null; circuitId: string }> }) {
  return "id,name,variant,commonTrackName,circuitId\n" + Object.entries(catalog.trackDetails).map(([id, track]) => [id, track.circuitName, track.variant, track.commonTrackName ?? "", track.circuitId].map(csv).join(",")).join("\n") + "\n";
}
if (import.meta.main) {
  const sourceIndex = process.argv.indexOf("--source");
  const sourcePath = sourceIndex < 0 ? undefined : process.argv[sourceIndex + 1];
  if (sourceIndex >= 0 && (!sourcePath || sourcePath.startsWith("--"))) throw new Error("--source requires an official r3e-data.json path");
  const bytes = sourcePath ? new Uint8Array(await readFile(sourcePath)) : new Uint8Array(await (async () => { const response = await fetch(officialCatalogUrl); if (!response.ok) throw new Error(`Official catalog HTTP ${response.status}`); return response.arrayBuffer(); })());
  const catalog = buildCatalog(JSON.parse(new TextDecoder().decode(bytes)), bytes, sourcePath ? "installed-game:Game/GameData/General/r3e-data.json" : officialCatalogUrl);
  for (const slug of new Set([...Object.values(canonicalMappings), ...Object.values(layoutMappings)])) await readFile(resolve(SHARED_DIR, "tracks", "meta", `${slug}.json`));
  for (const [file, output] of [["catalog.json", JSON.stringify(catalog, null, 2) + "\n"], ["tracks.csv", buildTracksCsv(catalog)]]) {
    if (process.argv.includes("--check")) { if (await readFile(resolve(gameCatalogDir("raceroom"), file!), "utf8") !== output) throw new Error(`${file} is stale; run catalog:update`); }
    else savePackRepositoryFile({ kind: "catalog", gameId: "raceroom", path: file! }, output!);
  }
  console.log(`RaceRoom catalog: ${Object.keys(catalog.cars).length} cars, ${Object.keys(catalog.classes).length} classes, ${Object.keys(catalog.tracks).length} layouts; ${Object.values(catalog.trackDetails).filter(t => t.commonTrackName).length} shared mappings`);
}

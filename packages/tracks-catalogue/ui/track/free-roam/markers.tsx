import { BedDouble, Flag, Fuel, Landmark, PersonStanding, SquareParking, Timer, Utensils, Warehouse, type LucideIcon } from "lucide-react";
import type { TracksCatalogueSimpleMessage } from "../../../contracts/host";

/** Marker categories the AC EVO free-roam map draws, in list order. */
export const FREE_ROAM_MARKER_TYPES = [
  "time-attack",
  "sprint-race",
  "parking",
  "gas-station",
  "garage",
  "landmark",
  "restaurant",
  "hotel",
  "statue",
] as const;
export type FreeRoamMarkerType = (typeof FREE_ROAM_MARKER_TYPES)[number];

export interface FreeRoamMarker {
  type: FreeRoamMarkerType;
  name: string;
  /** Native world X/Z in metres: the map SVG's own coordinate space. */
  x: number;
  z: number;
  /** Description per locale (`en`, `de`, `zh-CN`, ...); empty when the game ships none. */
  descriptions: Record<string, string>;
}

export const FREE_ROAM_MARKER_STYLE: Record<FreeRoamMarkerType, { icon: LucideIcon; color: string; label: TracksCatalogueSimpleMessage }> = {
  "time-attack": { icon: Timer, color: "var(--status-danger)", label: "track_map_marker_time_attack" },
  "sprint-race": { icon: Flag, color: "var(--visualization-series-1)", label: "track_map_marker_sprint_race" },
  parking: { icon: SquareParking, color: "var(--visualization-series-2)", label: "track_map_marker_parking" },
  "gas-station": { icon: Fuel, color: "var(--visualization-series-3)", label: "track_map_marker_gas_station" },
  garage: { icon: Warehouse, color: "var(--visualization-series-4)", label: "track_map_marker_garage" },
  landmark: { icon: Landmark, color: "var(--visualization-series-5)", label: "track_map_marker_landmark" },
  restaurant: { icon: Utensils, color: "var(--visualization-series-6)", label: "track_map_marker_restaurant" },
  hotel: { icon: BedDouble, color: "var(--visualization-series-7)", label: "track_map_marker_hotel" },
  statue: { icon: PersonStanding, color: "var(--visualization-series-8)", label: "track_map_marker_statue" },
};

const isMarkerType = (value: string | null): value is FreeRoamMarkerType => (FREE_ROAM_MARKER_TYPES as readonly (string | null)[]).includes(value);

/** Reads the `circle.marker` pins the extraction writes into a free-roam map SVG. */
export function parseFreeRoamMarkers(root: Element): FreeRoamMarker[] {
  return [...root.querySelectorAll("circle.marker")].flatMap((circle) => {
    const type = circle.getAttribute("data-type");
    const name = circle.querySelector("title")?.textContent?.trim();
    const x = Number(circle.getAttribute("cx"));
    const z = Number(circle.getAttribute("cy"));
    if (!isMarkerType(type) || !name || !Number.isFinite(x) || !Number.isFinite(z)) return [];
    const descriptions: Record<string, string> = {};
    for (const desc of circle.querySelectorAll("desc")) {
      const locale = desc.getAttribute("lang");
      if (locale && desc.textContent) descriptions[locale] = desc.textContent;
    }
    return [{ type, name, x, z, descriptions }];
  });
}

/** The description in the UI locale, else its language, else English. */
export function markerDescription(marker: FreeRoamMarker, locale: string): string | undefined {
  return marker.descriptions[locale] ?? marker.descriptions[locale.split("-")[0]!] ?? marker.descriptions.en;
}

/** Stable key: names repeat across categories (a landmark and its garage share one). */
export const markerKey = (marker: FreeRoamMarker): string => `${marker.type}:${marker.name}`;

/** Lower-case text without accents, so searches match "Nürburg" or "Café" typed plainly. */
export const foldText = (value: string): string => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
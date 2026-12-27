type Tint = readonly [red: number, green: number, blue: number, alpha: number];

interface SurfaceClass {
  tint: Tint;
  /** Drivable surface: streamed with the base cell. */
  road?: true;
  kerb?: true;
  /** Collision geometry rises far above the object the driver sees; cut it at this height above the ground, in metres. */
  maxHeight?: number;
}

const surfaceClasses = {
  asphalt: { tint: [0.055, 0.057, 0.062, 1], road: true },
  "asphalt-light": { tint: [0.13, 0.13, 0.135, 1], road: true },
  "asphalt-blue": { tint: [0.03, 0.09, 0.24, 1], road: true },
  "asphalt-red": { tint: [0.28, 0.035, 0.03, 1], road: true },
  "asphalt-green": { tint: [0.035, 0.16, 0.06, 1], road: true },
  concrete: { tint: [0.27, 0.265, 0.25, 1], road: true },
  paint: { tint: [0.62, 0.62, 0.6, 1], road: true },
  kerb: { tint: [0.42, 0.06, 0.05, 1], road: true, kerb: true },
  grass: { tint: [0.055, 0.115, 0.03, 1] },
  gravel: { tint: [0.36, 0.29, 0.19, 1] },
  terrain: { tint: [0.09, 0.11, 0.05, 1] },
  armco: { tint: [0.42, 0.44, 0.46, 1], maxHeight: 1.1 },
  tyres: { tint: [0.035, 0.035, 0.04, 1], maxHeight: 1.2 },
  tecpro: { tint: [0.05, 0.13, 0.4, 1], maxHeight: 1.3 },
  wall: { tint: [0.33, 0.33, 0.32, 1], maxHeight: 1.2 },
  building: { tint: [0.24, 0.25, 0.27, 1], maxHeight: 12 },
  other: { tint: [0.2, 0.2, 0.2, 1], maxHeight: 2 },
} satisfies Record<string, SurfaceClass>;

type SurfaceClassName = keyof typeof surfaceClasses;

export const surfaceClassNames = Object.keys(surfaceClasses) as SurfaceClassName[];
export const surfaceClassList: readonly SurfaceClass[] = Object.values(surfaceClasses);

/** First match wins, so object names that contain a ground name come first. */
const patterns: readonly (readonly [RegExp, SurfaceClassName])[] = [
  [/CURB|KERB|RMBL|RBML|RUMBLE/, "kerb"],
  [/TECPRO/, "tecpro"],
  [/TYRE|TIRE/, "tyres"],
  [/ARMCO|GUARDRAIL|CROWDBARRIER|FENCE|REDGATE/, "armco"],
  [/^(?:SAFER|C?WALL|CMWL|CONCWALL|CHICANERUNOFFBARRIERS|BARRIER|BARREL)|WALL/, "wall"],
  [/^(?:BLD|PITBUILDING|PITOLD|PITNEW|GSTAND)/, "building"],
  [/GRVL|GRAVEL|SAND|DIRT/, "gravel"],
  [/GRASS|ASTRO|TURF/, "grass"],
  [/^(?:RD|ROA|RUNOFF|PAINT).*BLUE/, "asphalt-blue"],
  [/^(?:RD|ROA|RUNOFF|PAINT).*RED(?:_|$)/, "asphalt-red"],
  [/^(?:RD|ROA|RUNOFF|PAINT).*GREEN|^CONCILGREEN/, "asphalt-green"],
  [/^(?:RD|ROAD?).*PAINT|^PAINT/, "paint"],
  [/CONC|CRETE|^CONIL|^DRAIN/, "concrete"],
  [/^(?:RDRUNOFF|RDOUTER|ROAD_OUTER|RDSTREET|ROADPADDOCK|ROADTEST|RUNOFF)/, "asphalt-light"],
  [/^(?:RD|ROA|ASPH|TARMAC)/, "asphalt"],
  [/TERRAIN|TERRA/, "terrain"],
  [/BLD|BUILDING|PIT|GSTAND|GRANDSTAND|DOOR|GARAGE|STAND|FLOOR/, "building"],
];

/** Index into `surfaceClassNames` for a collision material name. */
export function classifySurface(material: string): number {
  const name = material.toUpperCase();
  return surfaceClassNames.indexOf(patterns.find(([pattern]) => pattern.test(name))?.[1] ?? "other");
}

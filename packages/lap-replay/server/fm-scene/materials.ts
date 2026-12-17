export type FmMaterialKind = "road" | "kerb" | "racing" | "terrain" | "tree" | "building" | "barrier" | "water" | "glass" | "default";

type FmTint = [number, number, number, number];

export interface FmMaterialInfo {
  kind: FmMaterialKind;
  tint: FmTint;
  transparent?: true;
  kerb?: true;
  tree?: true;
  base: boolean;
  road: boolean;
}

const HELPER_NAMES = /^(?:default|light_?proxy|\d*_+default)$/i;
const FOG_NAMES = /^(?:fog|fog_?volume|fog_?proxy|fog_?plane)/i;
// Visibility occluders, the distant sky matte and drop-shadow cards are invisible or texture-only in game;
// drawn as untextured solids they become grey walls and slabs across the scene.
const INVISIBLE_NAMES = /occlud|^sky_|(?:^|_)(?:drop_?)?shadows?(?:$|_)/i;

export function isFmHelperMaterial(name: string | undefined | null): boolean {
  if (!name) return true;
  const trimmed = name.trim();
  if (!trimmed) return true;
  return HELPER_NAMES.test(trimmed) || FOG_NAMES.test(trimmed) || INVISIBLE_NAMES.test(trimmed);
}

function roadName(name: string): boolean {
  if (/road\s*blocker|roadblock/i.test(name)) return false;
  if (/^(?:bldg|building|rceday|obj)_/i.test(name)) return false;
  if (/asphalt|tarmac/i.test(name)) return true;
  if (/^(?:road|rdline|raceline|racing_?line|racing_?surface|race_?surface)(?:$|[_\d])/i.test(name)) return true;
  if (/(?:^|_)groov(?:e|ed)(?:$|[_\d])/i.test(name)) return true;
  return /(?:^|_)road(?:$|[_\d])/i.test(name) && !/building|fence|sign|barrier/i.test(name);
}

function terrainInfo(name: string): { tint: FmTint; water?: boolean } {
  if (!/riverbed|river_bed/i.test(name) && /water|river|lake|ocean|pond|puddle|stream|canal/i.test(name)) {
    return { tint: [0.14, 0.34, 0.48, 0.72], water: true };
  }
  if (/grass|meadow|field|hedge|moss/i.test(name)) return { tint: [0.24, 0.35, 0.18, 1] };
  if (/gravel|sand|dirt|soil|mud|dust|ash/i.test(name)) return { tint: [0.43, 0.37, 0.29, 1] };
  if (/rock|boulder|cliff|pebble|4blend/i.test(name)) return { tint: [0.42, 0.42, 0.4, 1] };
  if (/snow|ice/i.test(name)) return { tint: [0.76, 0.8, 0.84, 1] };
  return { tint: [0.28, 0.37, 0.22, 1] };
}

interface MaterialRule {
  matches: (name: string) => boolean;
  info: (name: string) => FmMaterialInfo;
}

function pattern(regex: RegExp): (name: string) => boolean {
  return name => regex.test(name);
}

function buildingTint(name: string): FmTint {
  const warm = /\bred\b|brick/i.test(name);
  return [/wood|timber|plank|tent/i.test(name) ? 0.44 : warm ? 0.5 : 0.55, warm ? 0.34 : 0.54, warm ? 0.3 : 0.51, 1];
}

function terrainOrWater(name: string): FmMaterialInfo {
  const info = terrainInfo(name);
  if (info.water) return { kind: "water", tint: info.tint, transparent: true, base: false, road: false };
  return { kind: "terrain", tint: info.tint, base: false, road: false };
}

// Order matters: the first matching rule wins.
const MATERIAL_RULES: readonly MaterialRule[] = [
  {
    matches: pattern(/kerb|curb|sausage|apex|rumble|_PC_\d/i),
    info: () => ({ kind: "kerb", tint: [0.78, 0.22, 0.16, 1], kerb: true, base: true, road: false }),
  },
  // Road ribbons carry their grass verges as far-shoulder strips; their texture is grass, not asphalt.
  {
    matches: pattern(/shoulder_?far|_DE_\d/i),
    info: () => ({ kind: "terrain", tint: [0.24, 0.35, 0.18, 1], base: true, road: false }),
  },
  {
    matches: pattern(/^RDLINE_(?:White|Yellow)|RDLINE.*_(?:white|yellow)(?:$|_)/i),
    info: name => ({ kind: "road", tint: /yellow/i.test(name) ? [0.85, 0.7, 0.1, 1] : [0.85, 0.85, 0.85, 1], base: true, road: true }),
  },
  {
    matches: roadName,
    info: () => ({ kind: "road", tint: [0.15, 0.15, 0.16, 1], base: true, road: true }),
  },
  {
    matches: pattern(/^(?:race|racing)(?:$|[_\d])|raceline|racing_?line|racing_?surface|race_?surface/i),
    info: () => ({ kind: "racing", tint: [0.17, 0.18, 0.2, 1], base: true, road: true }),
  },
  {
    matches: pattern(/leaves?|foliage|canopy|bush|shrub|hedge|palm|pine|conifer|tree|branch|root/i),
    info: () => ({ kind: "tree", tint: [0.17, 0.33, 0.14, 1], tree: true, base: false, road: false }),
  },
  {
    matches: pattern(/bark|trunk|timber/i),
    info: () => ({ kind: "tree", tint: [0.32, 0.24, 0.16, 1], tree: true, base: false, road: false }),
  },
  {
    matches: pattern(/glass|window|windshield|windscreen|mirror|visor/i),
    info: () => ({ kind: "glass", tint: [0.58, 0.69, 0.74, 0.5], transparent: true, base: false, road: false }),
  },
  {
    matches: pattern(/terr|terrain|grass|ground|dirt|soil|sand|mud|gravel|rock|boulder|cliff|landscape|4blend|snow|ice|moss|meadow|field|desert|dust|pebble|water|river|lake|ocean|pond|puddle|stream|canal/i),
    info: terrainOrWater,
  },
  // Mesh fences and wires are alpha-cut cards in game; without their texture they must stay see-through.
  {
    matches: pattern(/chain_?link|steel_?cable|wire/i),
    info: () => ({ kind: "barrier", tint: [0.6, 0.6, 0.6, 0.25], transparent: true, base: false, road: false }),
  },
  {
    matches: pattern(/barr|armco|barrier|catchfence|fence|jersey|guardrail|tyre|tire/i),
    info: () => ({ kind: "barrier", tint: [0.66, 0.66, 0.63, 1], base: false, road: false }),
  },
  {
    matches: pattern(/bldg|building|concrete|cement|stucco|plaster|brick|stone|roof|wood|plank|metal|steel|aluminum|aluminium|plastic|fabric|tent|billboard|sign|paint|facade|wall/i),
    info: name => ({ kind: "building", tint: buildingTint(name), base: false, road: false }),
  },
];

export function classifyFmMaterial(name: string | undefined | null): FmMaterialInfo | undefined {
  if (!name || isFmHelperMaterial(name)) return undefined;
  const normalized = name.trim();
  const rule = MATERIAL_RULES.find(candidate => candidate.matches(normalized));
  if (rule) return rule.info(normalized);
  return { kind: "default", tint: [0.55, 0.56, 0.55, 1], base: false, road: false };
}

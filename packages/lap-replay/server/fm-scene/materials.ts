export type FmMaterialKind = "road" | "kerb" | "racing" | "terrain" | "tree" | "building" | "barrier" | "water" | "glass" | "default";

export type FmTint = [number, number, number, number];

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

export function classifyFmMaterial(name: string | undefined | null): FmMaterialInfo | undefined {
  if (!name || isFmHelperMaterial(name)) return undefined;
  const normalized = name.trim();
  if (/kerb|curb|sausage|apex|rumble|_PC_\d/i.test(normalized)) {
    return { kind: "kerb", tint: [0.78, 0.22, 0.16, 1], kerb: true, base: true, road: false };
  }
  // Road ribbons carry their grass verges as far-shoulder strips; their texture is grass, not asphalt.
  if (/shoulder_?far|_DE_\d/i.test(normalized)) {
    return { kind: "terrain", tint: [0.24, 0.35, 0.18, 1], base: true, road: false };
  }
  if (/^RDLINE_(?:White|Yellow)|RDLINE.*_(?:white|yellow)(?:$|_)/i.test(normalized)) {
    const yellow = /yellow/i.test(normalized);
    return { kind: "road", tint: yellow ? [0.85, 0.7, 0.1, 1] : [0.85, 0.85, 0.85, 1], base: true, road: true };
  }
  if (roadName(normalized)) {
    return { kind: "road", tint: [0.15, 0.15, 0.16, 1], base: true, road: true };
  }
  if (/^(?:race|racing)(?:$|[_\d])|raceline|racing_?line|racing_?surface|race_?surface/i.test(normalized)) {
    return { kind: "racing", tint: [0.17, 0.18, 0.2, 1], base: true, road: true };
  }
  if (/leaves?|foliage|canopy|bush|shrub|hedge|palm|pine|conifer|tree|branch|root/i.test(normalized)) {
    return { kind: "tree", tint: [0.17, 0.33, 0.14, 1], tree: true, base: false, road: false };
  }
  if (/bark|trunk|timber/i.test(normalized)) {
    return { kind: "tree", tint: [0.32, 0.24, 0.16, 1], tree: true, base: false, road: false };
  }
  if (/glass|window|windshield|windscreen|mirror|visor/i.test(normalized)) {
    return { kind: "glass", tint: [0.58, 0.69, 0.74, 0.5], transparent: true, base: false, road: false };
  }
  if (/terr|terrain|grass|ground|dirt|soil|sand|mud|gravel|rock|boulder|cliff|landscape|4blend|snow|ice|moss|meadow|field|desert|dust|pebble|water|river|lake|ocean|pond|puddle|stream|canal/i.test(normalized)) {
    const info = terrainInfo(normalized);
    if (info.water) {
      return { kind: "water", tint: info.tint, transparent: true, base: false, road: false };
    }
    return { kind: "terrain", tint: info.tint, base: false, road: false };
  }
  // Mesh fences and wires are alpha-cut cards in game; without their texture they must stay see-through.
  if (/chain_?link|steel_?cable|wire/i.test(normalized)) {
    return { kind: "barrier", tint: [0.6, 0.6, 0.6, 0.25], transparent: true, base: false, road: false };
  }
  if (/barr|armco|barrier|catchfence|fence|jersey|guardrail|tyre|tire/i.test(normalized)) {
    return { kind: "barrier", tint: [0.66, 0.66, 0.63, 1], base: false, road: false };
  }
  if (/bldg|building|concrete|cement|stucco|plaster|brick|stone|roof|wood|plank|metal|steel|aluminum|aluminium|plastic|fabric|tent|billboard|sign|paint|facade|wall/i.test(normalized)) {
    return { kind: "building", tint: [/wood|timber|plank|tent/i.test(normalized) ? 0.44 : /\bred\b|brick/i.test(normalized) ? 0.5 : 0.55, /\bred\b|brick/i.test(normalized) ? 0.34 : 0.54, /\bred\b|brick/i.test(normalized) ? 0.3 : 0.51, 1], base: false, road: false };
  }
  return { kind: "default", tint: [0.55, 0.56, 0.55, 1], base: false, road: false };
}

import { parseAcEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { archiveScenePath, block, fields } from "./scene-wire";

type ArchiveEntry = { path: string; isDirectory: boolean };

export interface TrackScene {
  key: string;
  worldScene: string;
  layoutScene: string | undefined;
  idealLine: string;
  pitLane: string | undefined;
  curatedIndy: boolean;
  /** Everything the layout places is drawn, whatever its name, material or distance from the racing line. */
  complete: boolean;
  includesMesh(path: string): boolean;
  includesContainer(path: string): boolean;
}

// Shapes that light, shadow or block the world but are never seen themselves.
const helperMesh = /\/physics\/|(?:irradiance|invisible|shadow_proxy|collider|collision)[^/]*\.mesh$/;

const trackPath = /^content[\\/]tracks[\\/]([^\\/]+)[\\/]/i;
const idealLinePath = /^(?:content\/)?layouts\/([^/]+)\.ideal_line\.aisplinedata$/;
const presetPath = /^dynamic_track\/([^/]+)\.dynamictrackpresetcompressed$/;
const layoutPrefix = /^layout[ _-]+/i;

const sharedTreeRoot = "content/tracks/common_assets/meshes/vegetation/big/trees/";
// These visual meshes are referenced by installed Brands Hatch scene objects.
const sharedTreeMeshes = new Set([
  `${sharedTreeRoot}beech_7/lod0.mesh`,
  `${sharedTreeRoot}plane_london_custom_3/lod0.mesh`,
  `${sharedTreeRoot}birch_custom_4b/lod0.mesh`,
  `${sharedTreeRoot}billboards/bb_1/bb_1_lod0.mesh`,
  `${sharedTreeRoot}billboards/bb_2/bb_2_lod0.mesh`,
  `${sharedTreeRoot}billboards/bb_3/bb_3_lod0.mesh`,
  `${sharedTreeRoot}billboards/plane_london_cf/cf1.mesh`,
  `${sharedTreeRoot}billboards/plane_london_cf/cf2/cf2.mesh`,
]);

export function isSharedTreeMesh(path: string): boolean {
  return sharedTreeMeshes.has(path);
}

// Shared objects must still be referenced by the selected venue scene.
export function isSharedSceneryMesh(path: string): boolean {
  return path.endsWith(".mesh") && (isSharedTreeMesh(path) ||
    /^content\/tracks\/common_assets\/meshes\/props\/(?:big_screen|pit_in_out|pitlane_gazebo|refuellers|belt_barrier|plastic_panel_box|furnishing\/lcd_tv|internals_generic\/tables|mechanic_props\/(?:air_tanks|fire_extinguisher|tools\/toolbox))\//.test(path));
}
const venueAliases: Readonly<Record<string, string>> = {
  bathurst: "mountpanorama",
  circuitdespafrancorchamps: "spa",
  circuitoftheamericas: "cota",
  doningtonpark: "donington",
  fujispeedway: "fuji",
  nurburgringnordschleife: "nurburgring",
  sebringinternationalraceway: "sebring",
  spafrancorchamps: "spa",
  suzukacircuit: "suzuka",
  watkinsgleninternational: "watkinsglen",
};

// Preset/display labels that cannot be derived from the archived layout stem.
const layoutAliases: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  donington: { gp: "grandprix" },
  fuji: { gp: "gpcircuit", gpshort: "gpcircuitshortcut", grandprixshort: "gpcircuitshortcut" },
  imola: { gp: "imola" },
  laguna_seca: { gp: "lagunaseca" },
  mount_panorama: { gp: "tracklayout" },
  nurburgring: { gp: "gpstrecke", btg: "nordschleifebtg", touristenfahrten: "nordschleifetouristenfahrten" },
  oulton_park: { gp: "international" },
  paul_ricard: { gp: "1av2" },
};

function nameKey(name: string): string {
  return name.normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function layoutKey(name: string): string {
  return nameKey(name.trim().replace(layoutPrefix, ""));
}

function isVariantContainer(venue: string, layout: string, stem: string): boolean | undefined {
  if (venue === "watkins_glen") {
    switch (stem) {
      case "common_gp": return layout.startsWith("layout_gp");
      case "common_short": return layout.startsWith("layout_short");
      case "common_inner_loop": return layout.endsWith("_inner_loop");
      case "common_no_inner_loop": return !layout.endsWith("_inner_loop");
    }
  }
  if (venue === "nurburgring") {
    const tourist = layout === "layout_nordschleife_touristenfahrten";
    const combined = layout === "layout_24h";
    const sprint = layout === "layout_sprint";
    const gp = layout === "layout_gp_strecke";
    switch (stem) {
      case "gp_drift_on": return false;
      case "gp_drift_off": return true;
      case "gp_sprint_on": return sprint;
      case "gp_sprint_off": return !sprint;
      case "mercedes_arena_on": return gp || sprint || layout === "layout_oldtimer";
      case "mercedes_arena_off": return !(gp || sprint || layout === "layout_oldtimer");
      case "chicane_f1_on": return gp || sprint;
      case "chicane_f1_off": return !(gp || sprint);
      case "nords_connected_on":
      case "special_24h":
      case "special_grail_park_closed": return combined;
      case "nords_connected_off": return !combined;
      case "park_entrance_open":
      case "park_nordschleife_open":
      case "park_new_exit_open":
      case "nords_exit_touristenfahrten": return tourist;
      case "park_entrance_closed":
      case "park_nordschleife_closed":
      case "park_new_exit_closed": return !tourist;
      case "t13_on": return layout === "layout_nordschleife";
      case "t13_off": return layout !== "layout_nordschleife";
      case "pitlane_td": return false;
    }
  }
}

function rootScene(files: ReadonlySet<string>, root: string, primary: string, read: (path: string) => Buffer) {
  const parents = new Map<string, string | null>();
  for (const file of files) {
    // A venue may wrap its main world in a second top-level scene with the game-space transform.
    if (!file.endsWith(".scene") || file.indexOf("/", root.length) !== -1 || file === primary) continue;
    for (const [, object] of fields(read(file), 2, 2)) {
      const components = block(object, 50);
      const container = components && block(components, 121);
      const reference = container && block(container, 1);
      if (!reference) continue;
      const child = archiveScenePath(reference.toString());
      if (!child.startsWith(root) || child.indexOf("/", root.length) !== -1 || !files.has(child)) continue;
      parents.set(child, parents.has(child) ? null : file);
    }
  }
  let outer = primary;
  const seen = new Set<string>();
  while (true) {
    const parent = parents.get(outer);
    if (parent === undefined) return outer;
    if (parent === null || seen.has(outer)) return;
    seen.add(outer);
    outer = parent;
  }
}

export function resolveTrackScene(
  entries: readonly ArchiveEntry[],
  read: (path: string) => Buffer,
  trackId: string,
  complete = false,
): TrackScene | undefined {
  const identity = parseAcEvoTrackId(trackId);
  if (!identity) return;
  const name = nameKey(identity.trackName);
  if (!name) return;
  const venueKey = venueAliases[name] ?? name;
  const filesByVenue = new Map<string, Set<string>>();
  const sharedMeshes = new Set<string>();
  const commonContainers = new Set<string>();
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const folder = trackPath.exec(entry.path)?.[1]?.toLowerCase();
    if (folder === "common_assets") {
      const path = archiveScenePath(entry.path);
      if (complete ? path.endsWith(".mesh") : isSharedSceneryMesh(path)) sharedMeshes.add(path);
      else if (complete && path.endsWith(".scene")) commonContainers.add(path);
      continue;
    }
    if (!folder || nameKey(folder) !== venueKey) continue;
    let files = filesByVenue.get(folder);
    if (!files) filesByVenue.set(folder, files = new Set());
    files.add(archiveScenePath(entry.path));
  }

  for (const [folder, files] of filesByVenue) {
    const root = `content/tracks/${folder}/`;
    if (!files.has(`${root}${folder}.track`) || !files.has(`${root}${folder}.scene`)) filesByVenue.delete(folder);
  }
  if (filesByVenue.size !== 1) return;
  const [venue, files] = filesByVenue.entries().next().value!;
  const root = `content/tracks/${venue}/`;
  const idealLines = new Map<string, string>();
  const presets = new Set<string>();
  for (const path of files) {
    const relative = path.slice(root.length);
    const stem = idealLinePath.exec(relative)?.[1];
    // Some Nürburgring layouts have both an authored and a generated driving line.
    if (stem && (!idealLines.has(stem) || relative.startsWith("layouts/"))) idealLines.set(stem, path);
    const preset = presetPath.exec(relative)?.[1];
    if (preset) presets.add(layoutKey(preset));
  }

  const config = identity.trackConfiguration.trim();
  const isNordschleife = name === "nurburgringnordschleife";
  const input = layoutKey(config);
  if (config && !input) return;
  const requested = input === "grandprix" ? "gp" : input;
  const alias = layoutAliases[venue]?.[requested];
  const matches = [...idealLines].filter(([stem]) => {
    if (isNordschleife && stem !== "layout_24h" && !stem.startsWith("layout_nordschleife")) return false;
    if (!input) return isNordschleife ? stem === "layout_nordschleife" : idealLines.size === 1;
    const key = layoutKey(stem);
    return key === input || key === requested || key === alias || (
      idealLines.size === 1 && presets.size === 1 && (presets.has(input) || presets.has(requested))
    );
  });
  if (matches.length !== 1 || !block(read(`${root}${venue}.track`), 1)) return;
  const worldScene = rootScene(files, root, `${root}${venue}.scene`, read);
  if (!worldScene) return;
  const [layout, idealLine] = matches[0]!;
  const preferredScene = `${root}containers/${layout}.scene`;
  const matchingScenes = files.has(preferredScene) ? [preferredScene] : [...files].filter(path => (
    path.endsWith(`/${layout}.scene`) && path !== worldScene && !path.startsWith(`${root}layouts/`)
  ));
  if (matchingScenes.length > 1) return;
  const layoutScene = matchingScenes[0];
  const pitLine = idealLine.replace(/\.ideal_line\.aisplinedata$/, ".pitlane.aisplinedata");
  const layouts = [...idealLines.keys()].sort((a, b) => b.length - a.length);
  return {
    key: `${venue}/${layout}`,
    worldScene, layoutScene, idealLine,
    pitLane: files.has(pitLine) ? pitLine : undefined,
    complete,
    curatedIndy: !complete && venue === "brands_hatch" && layoutScene === preferredScene && layout === "layout_indy",
    includesMesh: path => (files.has(path) || sharedMeshes.has(path)) && !(complete && helperMesh.test(path)),
    includesContainer(path) {
      if (commonContainers.has(path)) return true;
      if (!path.startsWith(root) || !files.has(path)) return false;
      if (path === layoutScene) return true;
      const stem = path.slice(path.lastIndexOf("/") + 1, -".scene".length);
      if (!complete && /(?:vegetation|foliage|trees|crowd|spectators|camera|marshal)/.test(stem)) return false;
      if (stem === "layout_endurance" || stem === "layout_nordschleife_cruise") return false;
      const selected = isVariantContainer(venue, layout, stem);
      if (selected !== undefined) return selected;
      // Supplemental variants (such as Suzuka's barriers) use the same layout suffix.
      const taggedStem = `_${stem}_`;
      const owner = layouts.find(name => taggedStem.includes(`_${name}_`));
      return owner === undefined || (owner === layout && stem !== layout);
    },
  };
}

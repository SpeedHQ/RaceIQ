import { dirname, join } from "node:path";
import { archiveIdentity } from "../evo-scene-install";
import type { SceneDecoder } from "../scene-engine/scene-decoder";
import { fmDedupePath } from "./install";
import { FmArchive, FmDedupe } from "./index";
import {
  decodeTexture,
  readMaterialParams,
  resolveSurface,
  surfaceSource,
  surfaceSourceKey,
  type FmSurface,
  type FmSurfaceSource,
  type FmTextureResult,
} from "./texture";

/** Archives that hold a track's swatch textures, nearest first: its own quality tiers, then the shared library. */
export function fmTextureArchivePaths(root: string, binZip: string): string[] {
  const directory = dirname(binZip);
  return [
    join(directory, "bin_pri_80.zip"),
    join(directory, "bin_high.zip"),
    join(root, "media", "pcfamily", "_library", "textures.zip"),
  ].filter(path => archiveIdentity(path) !== undefined);
}

/**
 * The albedo texture of every material source the track uses, resolved through its asset manifest, and of every
 * material instance that sets its own albedo. Entries without a readable material or an installed albedo are left out.
 */
export function resolveTrackSurfaces(
  root: string,
  binZip: string,
  memberBySource: ReadonlyMap<string, string>,
  sources: Iterable<string>,
  instances: Iterable<FmSurfaceSource>,
): { bySource: Map<string, FmSurface>; byInstance: Map<string, FmSurface> } {
  const bySource = new Map<string, FmSurface>();
  const byInstance = new Map<string, FmSurface>();
  const dedupePath = fmDedupePath(root);
  const store = archiveIdentity(dedupePath) !== undefined ? FmDedupe.open(dedupePath) : undefined;
  const options = store ? { dedupe: store } : undefined;
  const opened: FmArchive[] = [];
  try {
    const bin = FmArchive.open(binZip, options);
    opened.push(bin);
    const textures = fmTextureArchivePaths(root, binZip).map(path => {
      const archive = FmArchive.open(path, options);
      opened.push(archive);
      return archive;
    });
    for (const source of sources) {
      const member = memberBySource.get(source);
      if (member === undefined || !bin.has(`Materials/${member}`)) continue;
      const material = surfaceSource(readMaterialParams(bin.read(`Materials/${member}`)));
      const surface = material && resolveSurface(material, textures);
      if (surface) bySource.set(source, surface);
    }
    for (const instance of instances) {
      const key = surfaceSourceKey(instance);
      if (byInstance.has(key)) continue;
      const surface = resolveSurface(instance, textures);
      if (surface) byInstance.set(key, surface);
    }
  } finally {
    for (const archive of opened) archive.close();
    store?.close();
  }
  return { bySource, byInstance };
}

export interface FmTextureInput {
  paths: string[];
  dedupe?: string;
  hash: number;
  cap: number;
  cutout: boolean;
}

let workerTextures: { key: string; archives: FmArchive[]; store?: FmDedupe } | undefined;

function closeTextureArchives(): void {
  if (!workerTextures) return;
  const { archives, store } = workerTextures;
  workerTextures = undefined;
  for (const archive of archives) archive.close();
  store?.close();
}

export const fmTextureDecoder: SceneDecoder<FmTextureInput, FmTextureResult | { missing: true }> = {
  decode({ paths, dedupe, hash, cap, cutout }) {
    const key = `${dedupe ?? ""}|${paths.join("|")}`;
    if (workerTextures?.key !== key) {
      closeTextureArchives();
      const store = dedupe ? FmDedupe.open(dedupe) : undefined;
      const archives: FmArchive[] = [];
      try {
        for (const path of paths) archives.push(FmArchive.open(path, store ? { dedupe: store } : undefined));
      } catch (error) {
        for (const archive of archives) archive.close();
        store?.close();
        throw error;
      }
      workerTextures = { key, archives, store };
    }
    return decodeTexture(workerTextures.archives, hash, cap, cutout) ?? { missing: true };
  },
  transfer: result => "rgba" in result ? [result.rgba.buffer as ArrayBuffer, ...(result.opacity ? [result.opacity.buffer as ArrayBuffer] : [])] : [],
  retire: closeTextureArchives,
};

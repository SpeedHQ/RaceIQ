import type { EvoSceneArchive } from "../evo-scene-install";
import { archiveScenePath, fields } from "./scene-wire";
import { decodeColorTexture, decodeMaterial, parentMaterial, type Surface } from "./texture";
import { LAYERS, materialSplat, materialSurface, type MaterialTextures, readMaterialTextures } from "./texture-wire";

type Color = readonly [number, number, number];
type MapImage = NonNullable<Surface["color"]>;

/** A material fitted to a slot of the car, with a replacement for its colour texture. */
export interface LiverySkin {
  material: string;
  color?: MapImage;
  /** The colour texture already includes the material's tint. */
  tinted?: boolean;
}

/** One sheet covers the whole body, so sponsor lettering needs the size the game ships. */
const LIVERY_SIZE = 4096;

export const archivePath = (value: Buffer | undefined) => value?.toString().replaceAll("/", "\\").toLowerCase();

const child = (data: Buffer | undefined, number: number) => data && fields(data, 2, number).next().value?.[1];

/** Follows nested message fields from a file's root; the last one is the value. */
export function nested(archive: EvoSceneArchive, path: string | undefined, ...numbers: number[]): Buffer | undefined {
  if (!path || !archive.exists(path)) return;
  return numbers.reduce<Buffer | undefined>(child, archive.read(path));
}

const toSrgb = (value: number) => 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * Math.min(1, value) ** (1 / 2.4) - 0.055);

/** The linear colour of a `.oemmultilayercolor` file (#3: r, g, b; proto3 omits zeros). */
function paintColor(archive: EvoSceneArchive, path: string | undefined): Color | undefined {
  const color = nested(archive, path, 3);
  if (!color) return;
  const rgb: [number, number, number] = [0, 0, 0];
  for (const [channel, value] of fields(color, 5, 1, 2, 3)) rgb[channel - 1] = value.readFloatLE();
  return rgb.every(Number.isFinite) ? rgb : undefined;
}

/** The nearest material in the parent chain that says how layers mix. One with a constant instead of a map has its finished paint in the sheet. */
function layeredMaterial(archive: EvoSceneArchive, material: string): { info: MaterialTextures; splat: NonNullable<ReturnType<typeof materialSplat>> } | undefined {
  let path: string | undefined = material;
  for (let depth = 0; path && depth < 4 && archive.exists(path); depth++) {
    const bytes = archive.read(path);
    const info = readMaterialTextures(bytes);
    const splat = materialSplat(info);
    if (splat) return splat.map ? { info, splat } : undefined;
    path = parentMaterial(bytes, path);
  }
}

type DecodedSheet = NonNullable<ReturnType<typeof decodeColorTexture>>;

interface PaintLayer {
  /** Splat map channel that masks the layer. */
  index: number;
  linear: readonly number[];
  srgb: readonly number[];
}

interface LayeredPaint {
  splat: DecodedSheet;
  layers: PaintLayer[];
  multiplyColor: boolean;
}

function splatSheet(archive: EvoSceneArchive, path: string | undefined): DecodedSheet | null {
  if (!path || !archive.exists(path) || !archive.exists(`${path}mips`)) return null;
  return decodeColorTexture(file => archive.read(file), path, LIVERY_SIZE);
}

/** The paint layers of a material and the map that places them. */
function layeredPaint(archive: EvoSceneArchive, material: string, chosen: readonly (Color | undefined)[]): LayeredPaint | undefined {
  const layered = layeredMaterial(archive, material);
  if (!layered) return;
  const splat = splatSheet(archive, layered.splat.map?.path);
  if (!splat) return;
  const layers = layered.splat.layers.flatMap((prefix, index) => {
    if (!prefix) return [];
    const color = chosen[index] ?? materialSurface(layered.info, prefix).tint;
    return [{ index, linear: color, srgb: [toSrgb(color[0]!), toSrgb(color[1]!), toSrgb(color[2]!)] }];
  });
  return { splat, layers, multiplyColor: layered.splat.multiplyColor };
}

function blendPixel(rgba: Uint8Array, pixel: number, { linear, srgb }: PaintLayer, weight: number, multiplyColor: boolean) {
  for (let channel = 0; channel < 3; channel++) {
    const under = rgba[pixel + channel]!;
    const over = multiplyColor ? under * linear[channel]! : srgb[channel]!;
    rgba[pixel + channel] = under + (over - under) * weight;
  }
}

/** A copy of the sheet with the layers blended in wherever the splat map says so. */
function paintSheet({ width, height, rgba: source }: DecodedSheet, { splat, layers, multiplyColor }: LayeredPaint) {
  const rgba = Uint8Array.from(source);
  for (let y = 0; y < height; y++) {
    const splatRow = Math.floor(y * splat.height / height) * splat.width;
    for (let x = 0; x < width; x++) {
      const pixel = (y * width + x) * 4;
      const mask = (splatRow + Math.floor(x * splat.width / width)) * 4;
      for (const layer of layers) {
        const weight = splat.rgba[mask + layer.index]! / 255;
        if (weight) blendPixel(rgba, pixel, layer, weight, multiplyColor);
      }
    }
  }
  return rgba;
}

/** Lays the red, green and blue paint layers over the livery sheet wherever the material's splat map says so. */
function paintedLivery(archive: EvoSceneArchive, material: string, chosen: readonly (Color | undefined)[]): MapImage | undefined {
  const read = (path: string) => archive.read(path);
  const base = decodeMaterial(read, material, path => archive.exists(path), ["color"]).surface?.color;
  if (!base) return;
  const sheet = decodeColorTexture(read, base.path, LIVERY_SIZE);
  if (!sheet) return;
  const image = { ...base, ...sheet, path: `${base.path}#${material}` };
  const paint = layeredPaint(archive, material, chosen);
  return paint ? { ...image, rgba: paintSheet(sheet, paint) } : image;
}

/** Material slot → livery skin for the first visual preset the car's actor lists. */
export function installedLivery(archive: EvoSceneArchive, root: string, model: string): Map<string, LiverySkin> {
  const skins = new Map<string, LiverySkin>();
  try {
    const preset = archivePath(nested(archive, `${root}ks_${model}.actor`, 103, 13, 11));
    const design = archivePath(nested(archive, archivePath(nested(archive, preset, 5)), 1));
    if (!preset || !design || !archive.exists(design)) return skins;
    const chosen = new Map<string, (Color | undefined)[]>();
    for (const [, assignment] of fields(archive.read(preset), 2, 8)) {
      const material = archivePath(child(assignment, 1));
      // #2, #3 and #4 are the red, green and blue layers; #10 is the colour picked for one.
      if (material) chosen.set(material, LAYERS.map((_, index) => paintColor(archive, archivePath(child(child(assignment, 2 + index), 10)))));
    }
    for (const [, entry] of fields(archive.read(design), 2, 3)) {
      const slot = archivePath(child(entry, 1));
      const material = archivePath(child(entry, 3));
      if (!slot || !material || !archive.exists(material)) continue;
      const color = material.startsWith(`${root}skins\\`) ? paintedLivery(archive, material, chosen.get(material) ?? []) : undefined;
      skins.set(slot, { material, color, tinted: !!color });
    }
  } catch {
    // Optional livery data must not make a valid chassis unavailable.
  }
  return skins;
}

/** What an external livery for a car has to name, and the presets that show one. */
type ExternalLiverySlots = {
  /** The car's folder name. */
  model: string;
  /** Batch names of the livery sheets, as the car's actor spells them. */
  slots: string[];
  /** Archive paths of the visual presets that accept an external livery. */
  presets: string[];
};

const isExternallyCustomizable = (preset: Buffer) => [...fields(preset, 0, 19)].some(([, value]) => value.length === 1 && value[0] === 1);

export function externalLiverySlots(archive: EvoSceneArchive, model: string): ExternalLiverySlots {
  const folder = `ks_${model}`;
  const batches = nested(archive, `content/cars/${folder}/${folder}.actor`, 103, 510);
  const slots = batches ? [...fields(batches, 2, 1)].map(([, name]) => name.toString()).filter(name => /^EXT_SKIN/i.test(name)) : [];
  const presetFile = new RegExp(`^content/cars/${folder}/presets/[^/]+\\.visualcarpreset$`);
  const presets = archive.entries
    .filter(({ path, isDirectory }) => !isDirectory && presetFile.test(archiveScenePath(path)) && isExternallyCustomizable(archive.read(path)))
    .map(({ path }) => path.replaceAll("/", "\\"));
  return { model: folder, slots, presets };
}

const TYRE_MATERIAL = "content\\cars\\common_assets\\parts\\tyres\\materials\\ext_tyre.material";
/** Below this the sidewall lettering turns to noise. */
const TYRE_SIZE = 2048;

/** Tyre meshes share one plain material; the actor (#103.#18) names the texture set of the tyre fitted, whose #5 is its colour. */
export function fittedTyre(archive: EvoSceneArchive, actorPath: string): Map<string, LiverySkin> {
  const skins = new Map<string, LiverySkin>();
  const path = archivePath(nested(archive, archivePath(nested(archive, actorPath, 103, 18)), 5));
  if (!path || !archive.exists(TYRE_MATERIAL)) return skins;
  const read = (file: string) => archive.read(file);
  const plain = decodeMaterial(read, TYRE_MATERIAL, file => archive.exists(file), ["color"]).surface?.color;
  const texture = plain && archive.exists(path) && archive.exists(`${path}mips`) ? decodeColorTexture(read, path, TYRE_SIZE) : null;
  if (texture) skins.set("ext_tyre", { material: TYRE_MATERIAL, color: { ...plain!, ...texture, path } });
  return skins;
}

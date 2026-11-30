import { decodeBcColorMip } from "./evo-scene/texture";
import { openF1Erp, type F1ErpArchive, type F1ErpResource } from "./f1-erp.js";
import { f1MipReader, type F1MipReader } from "./f1-scene-mips";

type TextureMapping = { repeat?: [number, number]; worldSpace?: true };

export interface F1SceneTexture extends TextureMapping {
  width: number;
  height: number;
  rgba: Uint8Array;
  transparent?: true;
}

type Rgb = [number, number, number];
type MaterialColor = { name: string; mapping?: TextureMapping; tint?: Rgb; paint?: true };
type ArchiveEntry = { archive: F1ErpArchive; resource: F1ErpResource };

const maxMetadataBytes = 64 * 1024;
const maxMipChainBytes = 32 * 1024 * 1024;
const maxPreviewBytes = 32 * 1024 * 1024;
const priorityPreviewBytes = maxPreviewBytes / 2;
const priorityPreviewDimension = 1024;
const maxPreviewDimension = 256;
const materialHeaderBytes = 32;
const parameterBytes = 36;
const colorSlots = [
  "me_albedoMap", "me_diffuseMap", "me_diffuseTex", "me_baseDiffuseTex",
  "me_smoothTarmacMap", "me_layer1_albedoMap", "me_interiorMap",
];

function stringAt(data: Buffer, start: number, limit: number): string | undefined {
  if (start >= limit) return undefined;
  const end = data.indexOf(0, start);
  return end > start && end < limit ? data.toString("utf8", start, end) : undefined;
}

function materialColor(data: Buffer): MaterialColor | undefined {
  if (data.length < materialHeaderBytes) return undefined;
  const count = data.readUInt32LE(0);
  const valueBase = materialHeaderBytes + count * parameterBytes;
  const valueEnd = valueBase + data.readUInt32LE(8);
  const shaderBase = valueBase + data.readUInt32LE(12);
  const nameBase = valueBase + data.readUInt32LE(16);
  const textureBase = valueBase + data.readUInt32LE(20);
  const textureEnd = valueBase + data.readUInt32LE(24);
  if (valueEnd > shaderBase || shaderBase > nameBase || nameBase > textureBase
    || textureBase > textureEnd || textureEnd > data.length) return undefined;
  const shader = stringAt(data, shaderBase, nameBase);
  const ribbon = shader === "eaid://shader_package/track/ts_ribbon.nefx2"
    || shader === "eaid://shader_package/track/ts_off_ribbon.nefx2";
  const local = shader === "eaid://shader_package/track_surface/track_local.nefx2";
  const paint = shader === "eaid://shader_package/track/ts_painted_line.nefx2";
  const selectedSlot = paint ? "me_paintLineMap" : local ? "me_smoothTarmacMap" : ribbon ? "me_albedoMap" : undefined;
  const tintSlot = paint ? "me_paintLineColour" : local ? "me_smoothTintColour" : ribbon ? "me_baseMapTint" : undefined;
  const uSlot = paint ? "me_paintLineMapUScale" : ribbon ? "me_baseMapUScale" : undefined;
  const vSlot = paint ? "me_paintLineMapVScale" : ribbon ? "me_baseMapVScale" : undefined;
  let tint: Rgb | undefined;

  let best = colorSlots.length;
  let name: string | undefined;
  let u: number | undefined, v: number | undefined, worldMapping: number | undefined;
  // Parameter records address the value, name and active texture string tables separately.
  for (let i = 0; i < count; i++) {
    const at = materialHeaderBytes + i * parameterBytes;
    const kind = data.readUInt32LE(at + 4);
    const type = data.readUInt32LE(at + 8);
    const size = data.readUInt32LE(at + 16);
    const offset = data.readUInt32LE(at + 28);
    const slot = stringAt(data, nameBase + data.readUInt32LE(at), textureBase);
    if (!slot) continue;
    if (kind === 2 && type === 2) {
      const priority = selectedSlot ? (slot === selectedSlot ? 0 : -1) : colorSlots.indexOf(slot);
      if (priority < 0 || priority >= best) continue;
      const start = textureBase + offset;
      if (size < 8 || start + size > textureEnd || data[start + size - 1] !== 0) continue;
      const uri = data.toString("utf8", start, start + size - 1);
      if (!uri.startsWith("eaid://") || uri.includes("\0")) continue;
      best = priority;
      name = uri;
    } else if (kind === 1 && valueBase + offset + size <= valueEnd) {
      const value = valueBase + offset;
      if (size === 4 && type === 3 && slot === uSlot) u = data.readFloatLE(value);
      else if (size === 4 && type === 3 && slot === vSlot) v = data.readFloatLE(value);
      else if (size === 4 && type === 6 && ribbon && slot === "me_baseMapWSM") worldMapping = data.readUInt32LE(value);
      else if (size === 12 && type === 0x30003 && slot === tintSlot) {
        const rgb: Rgb = [data.readFloatLE(value), data.readFloatLE(value + 4), data.readFloatLE(value + 8)];
        // The local and painted-line shaders square their authored color factors.
        if (rgb.every(c => Number.isFinite(c) && c >= 0 && c <= 4)) {
          tint = local || paint ? [rgb[0] ** 2, rgb[1] ** 2, rgb[2] ** 2] : rgb;
          if (tint.every(c => c === 1)) tint = undefined;
        }
      }
    }
  }
  if (!name) return undefined;
  let mapping: TextureMapping | undefined;
  if (u !== undefined && v !== undefined && Number.isFinite(u) && Number.isFinite(v) && u > 0 && v > 0) {
    // Ribbons select world XZ or authored UV0 before scaling; paint always uses UV0.
    if (worldMapping) mapping = { worldSpace: true, repeat: [u, v] };
    else if (u !== 1 || v !== 1) mapping = { repeat: [u, v] };
  }
  return { name, mapping, tint, paint: paint || undefined };
}

async function readBounded({ archive, resource }: ArchiveEntry, index: number, limit: number): Promise<Buffer | undefined> {
  const fragment = resource.fragments[index];
  if (!fragment || fragment.storedSize > limit || fragment.decodedSize > limit) return undefined;
  return archive.readFragment(resource, index);
}

function linearToSrgb(linear: number): number {
  return Math.min(255, Math.round(255 * (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055)));
}

const srgbToLinear = Float64Array.from({ length: 256 }, (_, byte) => {
  const srgb = byte / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
});
const linearBytesToSrgb = Uint8Array.from({ length: 256 }, (_, byte) => linearToSrgb(byte / 255));

async function decodeSurface(
  entry: ArchiveEntry, maxDimension: number, { tint, paint }: MaterialColor, stream?: F1MipReader,
): Promise<F1SceneTexture | undefined> {
  const header = await readBounded(entry, 0, 40);
  if (!header || header.length < 36 || header.readUInt32LE(28) !== 1) return undefined;
  // GfxSurfaceRes uses EGO format IDs and stores its resident mip chain in fragment 1.
  const id = header.readUInt32LE(8);
  const format = id === 52 || id === 54 ? "bc1" : id === 55 || id === 57 ? "bc3" : id === 63 ? "bc4"
    : id === 69 || id === 70 ? "bc7" : undefined;
  let width = header.readUInt32LE(12);
  let height = header.readUInt32LE(16);
  const mips = header.readUInt32LE(24);
  if (!format || !width || !height || width > 16_384 || height > 16_384 || !mips
    || mips > 32 - Math.clz32(Math.max(width, height))) return undefined;

  const blockBytes = format === "bc1" || format === "bc4" ? 8 : 16;
  const residentWidth = width, residentHeight = height;
  let mip: { width: number; height: number; start: number; end: number } | undefined;
  let bytes = 0;
  for (let i = 0; i < mips; i++) {
    const size = Math.ceil(width / 4) * Math.ceil(height / 4) * blockBytes;
    if (!mip && Math.max(width, height) <= maxDimension) mip = { width, height, start: bytes, end: bytes + size };
    bytes += size;
    width = Math.max(1, width >>> 1);
    height = Math.max(1, height >>> 1);
  }
  if (!mip || bytes !== entry.resource.fragments[1]?.decodedSize) return undefined;
  let pixels: { width: number; height: number; data: Buffer } | undefined;
  if (stream && maxDimension >= 2 * Math.max(residentWidth, residentHeight)) {
    const descriptor = await readBounded(entry, 2, maxMetadataBytes);
    if (descriptor) pixels = await stream(entry.resource.name, descriptor, residentWidth, residentHeight, blockBytes, maxDimension);
  }
  if (!pixels) {
    const chain = await readBounded(entry, 1, maxMipChainBytes);
    if (!chain) return undefined;
    pixels = { width: mip.width, height: mip.height, data: chain.subarray(mip.start, mip.end) };
  }

  const rgba = decodeBcColorMip(pixels.data, pixels.width, pixels.height, format);
  const linear = id === 52 || id === 55 || id === 63 || id === 69;
  if (paint || tint || linear) {
    const tables = tint ? tint.map(c => Uint8Array.from({ length: 256 },
      (_, byte) => linearToSrgb(c * (linear ? byte / 255 : srgbToLinear[byte]!)))) : undefined;
    for (let i = 0; i < rgba.length; i += 4) {
      // Paint maps pack luminance in R and coverage in A with a wear mask in B, not RGB color.
      const red = rgba[i]!;
      const green = paint ? red : rgba[i + 1]!;
      const blue = paint ? red : rgba[i + 2]!;
      if (paint) rgba[i + 3] = Math.round(rgba[i + 3]! * rgba[i + 2]! / 255);
      rgba[i] = tables?.[0]?.[red] ?? (linear ? linearBytesToSrgb[red]! : red);
      rgba[i + 1] = tables?.[1]?.[green] ?? (linear ? linearBytesToSrgb[green]! : green);
      rgba[i + 2] = tables?.[2]?.[blue] ?? (linear ? linearBytesToSrgb[blue]! : blue);
    }
  }
  return { width: pixels.width, height: pixels.height, rgba, transparent: paint };
}

export async function loadF1SceneTextures(
  commonErpPath: string, variantErpPath: string | undefined, materials: ReadonlySet<string>,
  priorityMaterials?: ReadonlySet<string>,
): Promise<Map<string, F1SceneTexture>> {
  const textures = new Map<string, F1SceneTexture>();
  if (!materials.size) return textures;
  const common = await openF1Erp(commonErpPath);
  let variant: F1ErpArchive | undefined;
  try {
    if (variantErpPath) variant = await openF1Erp(variantErpPath);
    // EAID references are exact, archive-local index keys, never filesystem paths.
    function lookup(name: string, type: string): ArchiveEntry | undefined {
      const override = variant?.getResource(name);
      if (variant && override?.type === type) return { archive: variant, resource: override };
      const resource = common.getResource(name);
      if (resource?.type === type) return { archive: common, resource };
    }

    const views = new Map<string, ArchiveEntry | undefined>();
    const surfaces = new Map<string, {
      entry: ArchiveEntry; color: MaterialColor; priority: boolean; bindings: [string, TextureMapping | undefined][];
    }>();
    for (const material of materials) {
      const entry = lookup(material, "GfxMaterialRes");
      if (!entry) continue;
      const bytes = await readBounded(entry, 0, maxMetadataBytes);
      const color = bytes && materialColor(bytes);
      if (!color) continue;
      let surface = views.get(color.name);
      if (!views.has(color.name)) {
        const view = lookup(color.name, "GfxSRVResource");
        const header = view && await readBounded(view, 0, maxMetadataBytes);
        const reference = header && stringAt(header, 24, header.length);
        surface = reference?.startsWith("eaid://") ? lookup(reference, "GfxSurfaceRes") : undefined;
        views.set(color.name, surface);
      }
      if (!surface) continue;
      const key = `${surface.resource.name}\0${color.tint?.join(",") ?? ""}\0${color.paint === true}`;
      const priority = priorityMaterials?.has(material) ?? false;
      let target = surfaces.get(key);
      if (!target) surfaces.set(key, target = { entry: surface, color, priority, bindings: [] });
      else target.priority ||= priority;
      target.bindings.push([material, color.mapping]);
    }
    const stream = f1MipReader(commonErpPath);
    const targets = [...surfaces.values()];
    const priority = targets.filter(target => target.priority);
    const other = targets.filter(target => !target.priority);
    let used = 0;
    for (const group of [priority, other]) {
      if (!group.length) continue;
      const important = group === priority;
      const budget = important ? priorityPreviewBytes : maxPreviewBytes - used;
      const maxDimension = Math.min(important ? priorityPreviewDimension : maxPreviewDimension,
        Math.floor(Math.sqrt(budget / (4 * group.length))));
      for (const { entry, color, bindings } of group) {
        const texture = await decodeSurface(entry, maxDimension, color, important ? stream : undefined);
        if (!texture) continue;
        used += texture.rgba.byteLength;
        for (const [material, mapping] of bindings) textures.set(material, mapping ? { ...texture, ...mapping } : texture);
      }
    }
    return textures;
  } finally {
    await Promise.all([common.close(), variant?.close()]);
  }
}

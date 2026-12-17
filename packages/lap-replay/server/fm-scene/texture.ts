import { crc32 } from "node:zlib";
import { decodeBcColorMip } from "../evo-scene/texture";
import { readBurgChunks, type BurgChunk } from "./burg";
import type { FmArchive } from "./zip";

interface FmMaterialTexture {
  slot: number;
  path: string;
  pathHash: number;
}

interface FmMaterialParams {
  textures: FmMaterialTexture[];
  scalars: Map<number, number>;
  vectors: Map<number, number[]>;
}

const ALBEDO_SLOT_A = 0x810e7224;
const DIFFUSE_NAME = /diffuse|(?:^|_)diff(?:$|_)|albedo|basecolor|base_color/i;
const NON_ALBEDO_NAME = /normal|nrml|rough|metal|mask|heightcone|grunge|_ao(?:$|_)|detail/i;

const TYPE_VECTOR = 0;
const TYPE_COLOR = 1;
const TYPE_FLOAT = 2;
const TYPE_BOOL = 3;
const TYPE_INT = 4;
const TYPE_SWIZZLE = 5;
const TYPE_TEXTURE = 6;
const TYPE_SAMPLER = 7;
const TYPE_FUNCTION_RANGE = 9;
const TYPE_VECTOR2 = 11;

interface ParamHeader {
  major: number;
  minor: number;
  slot: number;
  type: number;
}

function readParamCount(bytes: Uint8Array, view: DataView, chunk: BurgChunk): { count: number; next: number } {
  const major = chunk.flags & 0xff;
  const minor = (chunk.flags >> 8) & 0xff;
  if (major > 2 || (major === 2 && minor >= 1)) return { count: view.getUint16(chunk.offset, true), next: chunk.offset + 2 };
  return { count: bytes[chunk.offset]!, next: chunk.offset + 1 };
}

function readTextureParam(bytes: Uint8Array, view: DataView, params: FmMaterialParams, header: ParamHeader, start: number): number {
  let p = start;
  let length = 0;
  for (let shift = 0; ; shift += 7) {
    const byte = bytes[p++]!;
    length |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) break;
  }
  const path = String.fromCharCode(...bytes.subarray(p, p + length));
  p += length;
  let pathHash = crc32(Buffer.from(path.toLowerCase(), "latin1")) >>> 0;
  if (header.major >= 2) {
    pathHash = view.getUint32(p, true);
    p += 4;
  }
  params.textures.push({ slot: header.slot, path, pathHash });
  return p;
}

function isFourComponentType(type: number): boolean {
  return type === TYPE_VECTOR || type === TYPE_COLOR || type === TYPE_SWIZZLE || type === TYPE_FUNCTION_RANGE;
}

function readParamValue(bytes: Uint8Array, view: DataView, params: FmMaterialParams, header: ParamHeader, p: number): number | undefined {
  const { type, slot } = header;
  if (type === TYPE_TEXTURE) return readTextureParam(bytes, view, params, header, p);
  if (isFourComponentType(type)) {
    params.vectors.set(slot, [0, 1, 2, 3].map(k => view.getFloat32(p + k * 4, true)));
    return p + 16;
  }
  if (type === TYPE_FLOAT) {
    params.scalars.set(slot, view.getFloat32(p, true));
    return p + 4;
  }
  if (type === TYPE_BOOL || type === TYPE_INT) return p + 4;
  if (type === TYPE_VECTOR2) {
    params.vectors.set(slot, [view.getFloat32(p, true), view.getFloat32(p + 4, true)]);
    return p + (header.minor === 1 ? 16 : 8);
  }
  return type === TYPE_SAMPLER ? p + 12 : undefined;
}

/** Texture, scalar and vector parameters of a `.materialbin`, keyed by the CRC32 of their parameter names. */
export function readMaterialParams(bytes: Uint8Array): FmMaterialParams {
  const params: FmMaterialParams = { textures: [], scalars: new Map(), vectors: new Map() };
  const chunk = readBurgChunks(bytes).find(c => c.tag === "MTPR");
  if (!chunk) return params;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { count, next } = readParamCount(bytes, view, chunk);
  let p = next;
  for (let i = 0; i < count; i++) {
    const major = bytes[p]!;
    const minor = bytes[p + 1]!;
    const slot = view.getUint32(p + 2, true);
    p += 6;
    if ((major > 3 || (major === 3 && minor >= 1)) && bytes[p++]) p += 4;
    const type = bytes[p++]!;
    if (major >= 3) p += 16;
    const end = readParamValue(bytes, view, params, { major, minor, slot, type }, p);
    if (end === undefined) break;
    p = end;
  }
  return params;
}

/** What a material contributes to its surface: albedo candidates, best first, and its UV tile count. */
export interface FmSurfaceSource {
  albedo: FmMaterialTexture[];
  scale?: [number, number];
}

/** Surface inputs of a material's parameters; undefined when they name no albedo. */
export function surfaceSource(params: FmMaterialParams): FmSurfaceSource | undefined {
  const albedo = albedoCandidates(params);
  if (albedo.length === 0) return undefined;
  // Venue UVs run 1 per 10 m; the first Vector2 of at least 1 on both axes is the material's tile count across that span.
  const scale = [...params.vectors.values()].find(vector => vector.length === 2 && vector[0]! >= 1 && vector[1]! >= 1);
  return { albedo, ...(scale ? { scale: [scale[0]!, scale[1]!] } : {}) };
}

/** Albedo a `MatI` body sets over its source material; bodies without their own parameter block set none. */
export function instanceSurfaceSource(body: Uint8Array): FmSurfaceSource | undefined {
  if (body.length < 4 || body[0] !== 0x62 || body[1] !== 0x75 || body[2] !== 0x72 || body[3] !== 0x47) return undefined;
  return surfaceSource(readMaterialParams(body));
}

export function surfaceSourceKey(source: FmSurfaceSource): string {
  return `${source.albedo.map(texture => texture.pathHash).join(",")}|${source.scale?.join(",") ?? ""}`;
}

/** Candidate albedo textures of a material, best first: layer A diffuse, then any other diffuse-named texture. */
function albedoCandidates(params: FmMaterialParams): FmMaterialTexture[] {
  const name = (texture: FmMaterialTexture) => texture.path.slice(texture.path.lastIndexOf("\\") + 1);
  const primary = params.textures.filter(texture => texture.slot === ALBEDO_SLOT_A);
  const others = params.textures.filter(texture => texture.slot !== ALBEDO_SLOT_A && DIFFUSE_NAME.test(name(texture)) && !NON_ALBEDO_NAME.test(name(texture)));
  return [...primary, ...others];
}

function swatchMemberName(pathHash: number, tier: number): string {
  const hex = pathHash.toString(16).toUpperCase().padStart(8, "0");
  return tier === 0 ? `_0x${hex}.swatchbin` : `_0x${hex}_${tier}.swatchbin`;
}

const SWATCH_TIERS = [0, 2, 3, 4, 5];
const SWATCH_HEADER_BYTES = 0x100;

interface FmSwatchSource {
  archive: FmArchive;
  member: string;
  width: number;
  height: number;
}

function swatchHeader(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 0x60 || bytes[0] !== 0x62 || bytes[1] !== 0x75) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const base = view.getUint32(0x1c, true) + 8;
  if (base + 0x40 > bytes.length) return undefined;
  return { width: view.getUint32(base + 0x18, true), height: view.getUint32(base + 0x1c, true) };
}

/** Every stored quality tier of one texture across the archives, with their pixel sizes. */
function swatchTiers(archives: readonly FmArchive[], pathHash: number): FmSwatchSource[] {
  const tiers: FmSwatchSource[] = [];
  for (const archive of archives) {
    for (const tier of SWATCH_TIERS) {
      const member = swatchMemberName(pathHash, tier);
      if (!archive.has(member)) continue;
      const header = swatchHeader(archive.readPrefix(member, SWATCH_HEADER_BYTES));
      if (header) tiers.push({ archive, member, ...header });
    }
  }
  return tiers;
}

/** The largest tier within `cap` pixels, else the smallest one stored. */
function pickSwatchTier(tiers: readonly FmSwatchSource[], cap: number): FmSwatchSource | undefined {
  let best: FmSwatchSource | undefined;
  for (const tier of tiers) {
    const size = Math.max(tier.width, tier.height);
    if (!best) {
      best = tier;
      continue;
    }
    const bestSize = Math.max(best.width, best.height);
    if (bestSize > cap ? size < bestSize : size <= cap && size > bestSize) best = tier;
  }
  return best;
}

const ENCODING_RGBA8 = 13;
const BC_FORMAT_BY_ENCODING = new Map<number, "bc1" | "bc3" | "bc4" | "bc7">([[0, "bc1"], [2, "bc3"], [3, "bc4"], [9, "bc7"]]);

interface FmDecodedSwatch {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** Top mip of a swatchbin as RGBA8; undefined for encodings that are not colour images. */
function decodeSwatch(bytes: Uint8Array): FmDecodedSwatch | undefined {
  const chunk = readBurgChunks(bytes).find(c => c.tag === "TXCB");
  if (!chunk) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const base = chunk.meta + 8;
  const width = view.getUint32(base + 0x18, true);
  const height = view.getUint32(base + 0x1c, true);
  const slice = base + view.getUint32(base + 0x38, true);
  const encoding = view.getInt32(slice, true);
  const mip = base + view.getUint32(slice + 4, true);
  const size = view.getUint32(mip, true);
  const start = chunk.offset + view.getUint32(mip + 4, true);
  if (start + size > bytes.length) return undefined;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset + start, size);
  if (encoding === ENCODING_RGBA8) {
    return size >= width * height * 4 ? { width, height, rgba: Uint8Array.from(data.subarray(0, width * height * 4)) } : undefined;
  }
  const format = BC_FORMAT_BY_ENCODING.get(encoding);
  return format ? { width, height, rgba: decodeBcColorMip(data, width, height, format) } : undefined;
}

export interface FmSurface {
  hash: number;
  /** Lowercase swatch file name, which says what the surface is. */
  name: string;
  repeat: [number, number];
  cutout: boolean;
}

/** The first albedo of a surface source present in the install, with its UV repeat. */
export function resolveSurface(source: FmSurfaceSource, archives: readonly FmArchive[]): FmSurface | undefined {
  for (const texture of source.albedo) {
    if (!SWATCH_TIERS.some(tier => archives.some(archive => archive.has(swatchMemberName(texture.pathHash, tier))))) continue;
    return {
      hash: texture.pathHash,
      name: texture.path.slice(texture.path.lastIndexOf("\\") + 1).toLowerCase(),
      repeat: source.scale ?? [1, 1],
      cutout: /diffusealpha|cutout/.test(texture.path.toLowerCase()),
    };
  }
}

export interface FmTextureResult {
  width: number;
  height: number;
  rgba: Uint8Array;
  /** One byte per texel, present when the texture is a cut-out. */
  opacity?: Uint8Array;
}

const CUTOUT_COVERAGE = 0.01;

/** Opaque albedo of a swatch near `cap` pixels; its alpha moves to `opacity` when `cutout` is wanted and the alpha is real. */
export function decodeTexture(archives: readonly FmArchive[], hash: number, cap: number, cutout: boolean): FmTextureResult | undefined {
  const tier = pickSwatchTier(swatchTiers(archives, hash), cap);
  if (!tier) return undefined;
  const decoded = decodeSwatch(tier.archive.read(tier.member));
  if (!decoded) return undefined;
  const { width, height, rgba } = decoded;
  let see = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i]! < 250) see++;
  let opacity: Uint8Array | undefined;
  if (cutout && see > width * height * CUTOUT_COVERAGE) {
    opacity = new Uint8Array(width * height);
    for (let i = 0; i < opacity.length; i++) opacity[i] = rgba[i * 4 + 3]!;
  }
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  return { width, height, rgba, ...(opacity ? { opacity } : {}) };
}

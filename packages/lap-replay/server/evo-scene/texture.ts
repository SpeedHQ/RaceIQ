import {
  InvalidTexture, type MaterialMap, materialRenderState, materialSurface,
  type MaterialTextures, readMaterialTextures, type SurfaceProperties, type TextureBinding, textureBindings, tiledHeader,
} from "./texture-wire";

const TILE_BYTES = 65_536;
type Read = (path: string) => Buffer;
type DecodedTexture = { width: number; height: number; rgba: Uint8Array; colorSpace?: "linear" };
type DecodedMap = DecodedTexture & TextureBinding;
const SURFACE_MAPS = ["color", "opacity"] as const;
type SurfaceMap = Exclude<MaterialMap, "splat">;
export type Surface = SurfaceProperties & Partial<Record<SurfaceMap, DecodedMap>>;

// BC7 subset labels (one or two bits per texel) and fix-up index masks, in raster order.
// BPTC tables: https://github.com/iOrange/bcdec/blob/main/bcdec.h (public-domain option).
const PARTITION_2 = [
  0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80,
  0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000,
  0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce,
  0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0, 0x718e, 0x399c,
  0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a,
  0x73ce, 0x13c8, 0x324c, 0x3bdc, 0x6996, 0xc33c, 0x9966, 0x0660,
  0x0272, 0x04e4, 0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c,
  0x9336, 0x9cc6, 0x817e, 0xe718, 0xccf0, 0x0fcc, 0x7744, 0xee22,
];
const ANCHOR_2 = [
  0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001,
  0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001,
  0x8001, 0x0005, 0x0101, 0x0005, 0x0005, 0x0101, 0x0101, 0x8001,
  0x0005, 0x0101, 0x0005, 0x0005, 0x0101, 0x0101, 0x0005, 0x0005,
  0x8001, 0x8001, 0x0041, 0x0101, 0x0005, 0x0101, 0x8001, 0x8001,
  0x0005, 0x0101, 0x0005, 0x0005, 0x0005, 0x8001, 0x8001, 0x0041,
  0x0041, 0x0005, 0x0041, 0x0101, 0x8001, 0x8001, 0x0005, 0x0005,
  0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x0005, 0x0005, 0x8001,
];
const PARTITION_3 = [
  0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0, 0x5a5a5050,
  0xaa550000, 0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4, 0xa9a59450, 0x2a0a4250,
  0xa5945040, 0x0a425054, 0xa5a5a500, 0x55a0a0a0, 0xa8a85454, 0x6a6a4040, 0xa4a45000, 0x1a1a0500,
  0x0050a4a4, 0xaaa59090, 0x14696914, 0x69691400, 0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200,
  0xa9a58000, 0x5090a0a8, 0xa8a09050, 0x24242424, 0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50,
  0x500aa550, 0xaaaa4444, 0x66660000, 0xa5a0a5a0, 0x50a050a0, 0x69286928, 0x44aaaa44, 0x66666600,
  0xaa444444, 0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580, 0xaa141414, 0x96960000,
  0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44, 0x2a4a5254,
];
const ANCHOR_3 = [
  0x8009, 0x0109, 0x8101, 0x8009, 0x8101, 0x8009, 0x8009, 0x8101,
  0x8101, 0x8101, 0x8041, 0x8041, 0x8041, 0x8021, 0x8009, 0x0109,
  0x8009, 0x0109, 0x8101, 0x8009, 0x8009, 0x0109, 0x8041, 0x0501,
  0x0029, 0x8101, 0x0141, 0x0441, 0x8101, 0x8021, 0x8401, 0x8101,
  0x8101, 0x8009, 0x8009, 0x0421, 0x0441, 0x0501, 0x0301, 0x8401,
  0x8041, 0x8009, 0x8101, 0x8021, 0x8009, 0x8041, 0x8041, 0x8101,
  0x8009, 0x8009, 0x8021, 0x8021, 0x8021, 0x8101, 0x8021, 0x8401,
  0x8021, 0x8401, 0x8101, 0xa001, 0x8009, 0x9001, 0x8009, 0x0109,
];
const SUBSETS = [3, 2, 3, 2, 1, 1, 1, 2];
const RGB_BITS = [4, 6, 5, 7, 5, 7, 7, 5];
const ALPHA_BITS = [0, 0, 0, 0, 6, 8, 7, 5];
const WEIGHTS = [
  [], [], [0, 21, 43, 64], [0, 9, 18, 27, 37, 46, 55, 64],
  [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64],
];

function expand(value: number, bits: number): number {
  const top = value << (8 - bits);
  return top | (top >>> bits);
}

function bc7Decoder(data: Buffer, block: Uint8Array): (offset: number) => void {
  const endpoints = new Uint8Array(24);
  const primaryWeights = new Uint8Array(16);
  let start = 0;
  let bit = 0;
  function bits(count: number): number {
    const byte = start + (bit >>> 3);
    const shift = bit & 7;
    bit += count;
    const pair = shift + count > 8 ? data[byte] | (data[byte + 1] << 8) : data[byte];
    return (pair >>> shift) & ((1 << count) - 1);
  }
  return (offset) => {
    const prefix = data[offset];
    if (prefix === 0) {
      // The reserved BC7 mode decodes to transparent black.
      block.fill(0);
      return;
    }
    const mode = 31 - Math.clz32(prefix & -prefix);
    const subsets = SUBSETS[mode];
    start = offset;
    bit = mode + 1;
    const partition = subsets > 1 ? bits(mode === 0 ? 4 : 6) : 0;
    const anchors = subsets === 3 ? ANCHOR_3[partition] : subsets === 2 ? ANCHOR_2[partition] : 1;
    const labels = subsets === 3 ? PARTITION_3[partition] : subsets === 2 ? PARTITION_2[partition] : 0;
    const labelBits = subsets === 3 ? 2 : 1;
    const rotation = mode === 4 || mode === 5 ? bits(2) : 0;
    const swapIndices = mode === 4 && bits(1) !== 0;
    const endpointCount = subsets * 2;
    const rgbBits = RGB_BITS[mode];
    const alphaBits = ALPHA_BITS[mode];
    const channels = alphaBits ? 4 : 3;
    for (let c = 0; c < channels; c++) {
      const size = c === 3 ? alphaBits : rgbBits;
      for (let e = 0; e < endpointCount; e++) endpoints[e * 4 + c] = bits(size);
    }
    const hasP = (0xcb >>> mode) & 1;
    let p = 0;
    for (let e = 0; e < endpointCount; e++) {
      if (hasP && (mode !== 1 || (e & 1) === 0)) p = bits(1);
      for (let c = 0; c < channels; c++) {
        const k = e * 4 + c;
        endpoints[k] = expand((endpoints[k] << hasP) | p, (c === 3 ? alphaBits : rgbBits) + hasP);
      }
      if (!alphaBits) endpoints[e * 4 + 3] = 255;
    }
    const indexBits = mode <= 1 ? 3 : mode === 6 ? 4 : 2;
    const secondaryBits = mode === 4 ? 3 : mode === 5 ? 2 : 0;
    const weights = WEIGHTS[indexBits];
    const secondary = WEIGHTS[secondaryBits];
    if (secondaryBits) {
      for (let i = 0; i < 16; i++) primaryWeights[i] = weights[bits(indexBits - (i === 0 ? 1 : 0))];
    }
    for (let i = 0; i < 16; i++) {
      const a = ((labels >>> (i * labelBits)) & ((1 << labelBits) - 1)) * 8;
      const w = secondaryBits ? primaryWeights[i] : weights[bits(indexBits - ((anchors >>> i) & 1))];
      const w2 = secondaryBits ? secondary[bits(secondaryBits - (i === 0 ? 1 : 0))] : w;
      const colorWeight = swapIndices ? w2 : w;
      const alphaWeight = swapIndices ? w : w2;
      const pixel = i * 4;
      for (let c = 0; c < 4; c++) {
        const weight = c === 3 ? alphaWeight : colorWeight;
        block[pixel + c] = (endpoints[a + c] * (64 - weight) + endpoints[a + c + 4] * weight + 32) >>> 6;
      }
      if (rotation) {
        const channel = pixel + rotation - 1;
        const value = block[channel];
        block[channel] = block[pixel + 3];
        block[pixel + 3] = value;
      }
    }
  };
}

function bcAlphaIndices(data: Buffer, offset: number, levels: Uint8Array): number {
  const a = levels[0] = data[offset]!, b = levels[1] = data[offset + 1]!;
  const n = a > b ? 7 : 5;
  for (let i = 1; i < n; i++) levels[1 + i] = ((n - i) * a + i * b) / n;
  if (a <= b) {
    levels[6] = 0;
    levels[7] = 255;
  }
  return data.readUIntLE(offset + 2, 6);
}

function bcRedDecoder(data: Buffer, block: Uint8Array, bc5: boolean): (offset: number) => void {
  const red = new Uint8Array(8);
  const green = bc5 ? new Uint8Array(8) : null;
  return (offset) => {
    let r = bcAlphaIndices(data, offset, red);
    let g = green ? bcAlphaIndices(data, offset + 8, green) : 0;
    for (let pixel = 0; pixel < 64; pixel += 4) {
      const x = block[pixel] = red[r & 7]!;
      r = Math.floor(r / 8);
      if (green) {
        const y = block[pixel + 1] = green[g & 7]!;
        g = Math.floor(g / 8);
        const nx = x / 127.5 - 1;
        const ny = y / 127.5 - 1;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        block[pixel + 2] = Math.round((nz + 1) * 127.5);
        block[pixel + 3] = 255;
      }
    }
  };
}

function bcColorDecoder(data: Buffer, block: Uint8Array, bc3: boolean, opaque: boolean): (offset: number) => void {
  const palette = new Uint8Array(16);
  const alpha = bc3 ? new Uint8Array(8) : null;
  return (offset) => {
    const color = offset + (bc3 ? 8 : 0);
    const a = data.readUInt16LE(color);
    const b = data.readUInt16LE(color + 2);
    palette[0] = expand(a >>> 11, 5);
    palette[1] = expand((a >>> 5) & 63, 6);
    palette[2] = expand(a & 31, 5);
    palette[3] = 255;
    palette[4] = expand(b >>> 11, 5);
    palette[5] = expand((b >>> 5) & 63, 6);
    palette[6] = expand(b & 31, 5);
    palette[7] = 255;
    const fourColors = bc3 || a > b;
    for (let c = 0; c < 3; c++) {
      const first = palette[c];
      const second = palette[4 + c];
      palette[8 + c] = fourColors ? (2 * first + second) / 3 : (first + second) / 2;
      palette[12 + c] = fourColors ? (first + 2 * second) / 3 : 0;
    }
    palette[11] = 255;
    palette[15] = fourColors ? 255 : 0;
    let alphaIndices = alpha ? bcAlphaIndices(data, offset, alpha) : 0;
    let indices = data.readUInt32LE(color + 4);
    for (let pixel = 0; pixel < 64; pixel += 4) {
      const p = (indices & 3) * 4;
      block[pixel] = palette[p];
      block[pixel + 1] = palette[p + 1];
      block[pixel + 2] = palette[p + 2];
      block[pixel + 3] = alpha ? alpha[alphaIndices & 7]! : opaque ? 255 : palette[p + 3];
      if (alpha) alphaIndices = Math.floor(alphaIndices / 8);
      indices >>>= 2;
    }
  };
}

/** Decode one tightly packed mip, without the EVO archive's fixed-size tile layout. */
export function decodeBcColorMip(data: Buffer, width: number, height: number, format: "bc1" | "bc3" | "bc4" | "bc7"): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  const pixels = new Uint32Array(rgba.buffer);
  const block = new Uint8Array(64);
  const blockPixels = new Uint32Array(block.buffer);
  const gray = format === "bc4";
  const blockBytes = gray || format === "bc1" ? 8 : 16;
  const decode = gray ? bcRedDecoder(data, block, false)
    : format === "bc7" ? bc7Decoder(data, block) : bcColorDecoder(data, block, format === "bc3", false);
  let offset = 0;
  for (let y = 0; y < height; y += 4) {
    const rows = Math.min(4, height - y);
    for (let x = 0; x < width; x += 4) {
      decode(offset);
      offset += blockBytes;
      const columns = Math.min(4, width - x);
      for (let row = 0; row < rows; row++) {
        const dest = (y + row) * width + x;
        for (let col = 0; col < columns; col++) {
          const texel = row * 4 + col;
          pixels[dest + col] = gray ? (0xff000000 | (block[texel * 4]! * 0x010101)) : blockPixels[texel]!;
        }
      }
    }
  }
  return rgba;
}

function readOptional(read: Read, path: string): Buffer | undefined {
  try {
    return read(path);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("kspkg entry not found:")) return;
    throw error;
  }
}

function decodeMip(read: Read, path: string, maxSize: number, kind: MaterialMap): DecodedTexture | null {
  const bytes = readOptional(read, path);
  if (!bytes) return null;
  const { format, tileWidth, tileHeight, starts, counts, width: fullWidth, height: fullHeight } = tiledHeader(bytes);
  const normal = kind === "normal";
  const color = kind === "color" || kind === "emissive";
  const singleChannel = !color && !normal && kind !== "splat";
  // An absent format with 128×128 tiles is also used for uncompressed RGBA masks.
  const rawMask = singleChannel && format === 0 && tileWidth === 128 && tileHeight === 128;
  const bc7 = !rawMask && (format === 0 || format === 1);
  const bc3 = format === 6 || format === 7;
  const bc1 = format === 5 || format === 8;
  const bc4 = format === 2;
  const bc5 = (format === 3 || format === 9) && normal;
  if (!(rawMask || bc7 || bc3 || bc1 || bc4 || bc5) || !fullWidth || !fullHeight) return null;
  const blockBytes = bc1 || bc4 ? 8 : 16;
  const tileStride = (tileWidth / 4) * blockBytes;
  if (!rawMask && (tileWidth % 4 || tileHeight % 4 || tileStride * (tileHeight / 4) !== TILE_BYTES)) return null;

  let width = fullWidth;
  let height = fullHeight;
  let mip = 0;
  while (Math.max(width, height) > maxSize) {
    width = Math.max(1, Math.floor(width / 2));
    height = Math.max(1, Math.floor(height / 2));
    mip++;
  }
  const tilesX = Math.ceil(width / tileWidth);
  const tilesY = Math.ceil(height / tileHeight);
  const firstTile = starts[mip];
  const tileCount = tilesX * tilesY;
  if (firstTile === undefined || (counts[mip] !== undefined && counts[mip] !== tileCount)) return null;
  const mips = readOptional(read, `${path}mips`);
  if (!mips || (firstTile + tileCount) * TILE_BYTES > mips.length) return null;

  const rgba = new Uint8Array(width * height * (singleChannel ? 1 : 4));
  const block = new Uint8Array(64);
  const pixels = singleChannel ? null : new Uint32Array(rgba.buffer);
  const blockPixels = new Uint32Array(block.buffer);
  const decodeBlock = rawMask ? null : bc4 || bc5 ? bcRedDecoder(mips, block, bc5)
    : bc7 ? bc7Decoder(mips, block) : bcColorDecoder(mips, block, bc3, normal);
  let tileOffset = firstTile * TILE_BYTES;
  for (let y = 0; y < height; y += tileHeight) {
    const tileBottom = Math.min(height, y + tileHeight);
    for (let x = 0; x < width; x += tileWidth) {
      const tileRight = Math.min(width, x + tileWidth);
      if (!decodeBlock) {
        for (let row = y; row < tileBottom; row++) {
          let source = tileOffset + (row - y) * tileWidth * 4;
          let destination = row * width + x;
          for (let col = x; col < tileRight; col++, source += 4) rgba[destination++] = mips[source]!;
        }
        tileOffset += TILE_BYTES;
        continue;
      }
      for (let by = y; by < tileBottom; by += 4) {
        let offset = tileOffset + ((by - y) / 4) * tileStride;
        const rows = Math.min(4, tileBottom - by);
        for (let bx = x; bx < tileRight; bx += 4) {
          decodeBlock(offset);
          offset += blockBytes;
          const columns = Math.min(4, tileRight - bx);
          for (let row = 0; row < rows; row++) {
            const dest = (by + row) * width + bx;
            for (let col = 0; col < columns; col++) {
              const texel = row * 4 + col;
              if (pixels) {
                const red = block[texel * 4]!;
                pixels[dest + col] = bc4 ? 0xff000000 | (red * 0x010101) : blockPixels[texel]!;
              } else rgba[dest + col] = block[texel * 4]!;
            }
          }
        }
      }
      tileOffset += TILE_BYTES;
    }
  }
  return { width, height, rgba, colorSpace: color && (format === 1 || format === 5 || format === 6) ? "linear" : undefined };
}

/** Decode one colour texture down to at most `maxSize` pixels on its longest side, or null when it is missing or in an unknown format. */
export function decodeColorTexture(read: Read, path: string, maxSize: number): DecodedTexture | null {
  return optionalMip(read, path, maxSize, "color");
}

function optionalMip(read: Read, path: string, maxSize: number, kind: MaterialMap): DecodedTexture | null {
  try {
    return decodeMip(read, path, maxSize, kind);
  } catch (error) {
    if (!(error instanceof InvalidTexture)) throw error;
    return null;
  }
}

/**
 * The material a material instance derives from. Instances such as the Eifel beeches bind only editor
 * placeholder textures themselves and take their real textures from this parent.
 */
export function parentMaterial(bytes: Buffer, path: string): string | undefined {
  const self = path.replaceAll("/", "\\").toLowerCase();
  // eslint-disable-next-line no-control-regex -- exclude control chars in path bytes
  for (const [candidate] of bytes.toString("latin1").matchAll(/content\\[^\x00-\x1f*"]+?\.material/gi)) {
    if (candidate.toLowerCase() !== self) return candidate;
  }
}

const MAX_MATERIAL_DEPTH = 4;

/** A material ready to draw: its surface maps and the render state the client applies. */
interface DecodedMaterial {
  path: string;
  unavailable?: "missing-material" | "invalid-material";
  shader?: string;
  surface: Surface | undefined;
  alphaTest: number;
  transparent: boolean;
  doubleSide: boolean;
}

/** Whether a material, or the parent it derives from, binds a shipped colour texture; without one it draws flat. */
export function materialHasColorTexture(read: Read, path: string, exists: (path: string) => boolean, depth = 0): boolean {
  const bytes = readOptional(read, path);
  if (!bytes) return false;
  try {
    const info = readMaterialTextures(bytes);
    for (const binding of textureBindings(info, "color")) {
      if (exists(binding.path) && exists(`${binding.path}mips`)) return true;
    }
  } catch (error) {
    if (!(error instanceof InvalidTexture)) throw error;
  }
  const parent = depth < MAX_MATERIAL_DEPTH ? parentMaterial(bytes, path) : undefined;
  return parent !== undefined && materialHasColorTexture(read, parent, exists, depth + 1);
}

/** Longest side, in pixels, of a material's colour map and of its other maps. */
interface MapSizes { color: number; mask: number }

export function decodeMaterial(
  read: Read,
  path: string,
  exists: (path: string) => boolean,
  maps: readonly SurfaceMap[] = SURFACE_MAPS,
  sizes?: MapSizes,
  depth = 0,
): DecodedMaterial {
  const own = decodeOwnMaterial(read, path, exists, maps, sizes);
  if (own.surface?.color || depth >= MAX_MATERIAL_DEPTH) return own;
  const bytes = readOptional(read, path);
  const parent = bytes && parentMaterial(bytes, path);
  if (!parent) return own;
  const inherited = decodeMaterial(read, parent, exists, maps, sizes, depth + 1);
  return inherited.surface?.color ? { ...inherited, path } : own;
}

function readOwnMaterialInfo(read: Read, path: string): { info?: MaterialTextures; unavailable?: "missing-material" | "invalid-material" } {
  const bytes = readOptional(read, path);
  if (!bytes) return { unavailable: "missing-material" };
  try {
    return { info: readMaterialTextures(bytes) };
  } catch (error) {
    if (!(error instanceof InvalidTexture)) throw error;
    return { unavailable: "invalid-material" };
  }
}

function resolveSurfaceMaps(
  read: Read,
  path: string,
  info: MaterialTextures,
  exists: (path: string) => boolean,
  maps: readonly SurfaceMap[],
  sizes: MapSizes = { color: 512, mask: 512 },
): Surface {
  const colorSize = /asph|grass|terrain|topograph|curb|brake/i.test(path) ? Math.max(1024, sizes.color) : sizes.color;
  const surface: Surface = materialSurface(info);
  for (const kind of maps) {
    for (const binding of textureBindings(info, kind)) {
      if (!exists(binding.path) || !exists(`${binding.path}mips`)) continue;
      const mip = optionalMip(read, binding.path, kind === "color" ? colorSize : sizes.mask, kind);
      if (!mip) continue;
      surface[kind] = { ...mip, ...binding };
      break;
    }
  }
  return surface;
}

function decodeOwnMaterial(read: Read, path: string, exists: (path: string) => boolean, maps: readonly SurfaceMap[], sizes?: MapSizes): DecodedMaterial {
  const { info, unavailable } = readOwnMaterialInfo(read, path);
  if (!info) {
    return {
      path, unavailable, surface: undefined,
      alphaTest: 0, transparent: false, doubleSide: true,
    };
  }
  const surface = resolveSurfaceMaps(read, path, info, exists, maps, sizes);
  return {
    path, unavailable, shader: info.shader, surface, ...materialRenderState(info),
  };
}

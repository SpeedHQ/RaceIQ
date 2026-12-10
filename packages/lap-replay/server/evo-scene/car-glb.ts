import { crc32, deflateSync } from "node:zlib";
import type { EvoSceneArchive } from "../evo-scene-install";
import { decodeMesh, meshBounds } from "./mesh";
import { block, fields } from "./scene-wire";
import { decodeMaterial, type Surface } from "./texture";
import { evoCarWheels } from "./car-wheels";
import { carSetupBumpstopRanges } from "@raceiq/game-ac-evo/carsetup";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";

function pngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.allocUnsafe(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "ascii");
  chunk.set(data, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

const linearToSrgb = Uint8Array.from({ length: 256 }, (_, byte) => {
  const value = byte / 255;
  return Math.round(255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
});

function png(width: number, height: number, paintRow: (row: Buffer, y: number) => void): Buffer {
  const stride = width * 4 + 1;
  const scanlines = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    scanlines[row] = 0;
    paintRow(scanlines.subarray(row + 1, row + stride), y);
  }
  const meta = Buffer.alloc(13);
  meta.writeUInt32BE(width, 0);
  meta.writeUInt32BE(height, 4);
  meta[8] = 8;
  meta[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", meta), pngChunk("IDAT", deflateSync(scanlines, { level: 1 })), pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

type MapImage = NonNullable<Surface["color"]>;
const carMaps = ["color", "normal", "roughness", "metalness", "occlusion", "opacity", "emissive"] as const;
function scalarPixel(image: MapImage, x: number, y: number, width: number, height: number): number {
  return image.rgba[Math.floor(y * image.height / height) * image.width + Math.floor(x * image.width / width)]!;
}

function colorPng(image: MapImage, opacity?: MapImage, maskOnly = false): Buffer {
  const { width, height, rgba, colorSpace } = image;
  return png(width, height, (row, y) => {
    if (maskOnly) row.fill(255);
    else row.set(rgba.subarray(y * width * 4, (y + 1) * width * 4));
    if (colorSpace === "linear") {
      for (let i = 0; i < row.length; i++) if (i % 4 !== 3) row[i] = linearToSrgb[row[i]!]!;
    }
    if (opacity) for (let x = 0; x < width; x++) row[x * 4 + 3] = scalarPixel(opacity, x, y, width, height);
  });
}

function scalarPng(image: MapImage, channels: readonly (MapImage | undefined)[]): Buffer {
  const { width, height } = image;
  return png(width, height, (row, y) => {
    row.fill(255);
    for (let c = 0; c < channels.length; c++) {
      const map = channels[c];
      if (map) for (let x = 0; x < width; x++) row[x * 4 + c] = scalarPixel(map, x, y, width, height);
    }
  });
}

function sameBinding(a: MapImage, b: MapImage): boolean {
  return a.channel === b.channel && (a.repeat?.[0] ?? 1) === (b.repeat?.[0] ?? 1) && (a.repeat?.[1] ?? 1) === (b.repeat?.[1] ?? 1);
}

const unit = (value: number): number => Math.max(0, Math.min(1, value));

function numberField(data: Buffer, field: number): number {
  const item = fields(data, 5, field).next().value;
  return item ? item[1].readFloatLE() : NaN;
}

const skinMaterial = /\\ext_skin(?:_?design_?\d+)?\.material$/;

function installedBodyPaint(archive: EvoSceneArchive, root: string, model: string) {
  const at = (data: Buffer | undefined, field: number) => data && block(data, field);
  try {
    const actorPath = `${root}ks_${model}.actor`;
    if (!archive.exists(actorPath)) return;
    const actor = at(archive.read(actorPath), 103);
    // The actor lists visual presets in order. Use the first when telemetry has no livery ID.
    const presetPath = at(at(actor, 13), 11)?.toString().replaceAll("/", "\\").toLowerCase();
    if (!presetPath?.startsWith(`${root}presets\\`) || !presetPath.endsWith(".visualcarpreset") || !archive.exists(presetPath)) return;
    for (const [, assignment] of fields(archive.read(presetPath), 2, 8)) {
      const material = at(assignment, 1)?.toString().replaceAll("/", "\\").toLowerCase();
      if (!material?.startsWith(root) || !skinMaterial.test(material) || !archive.exists(material)) continue;
      const ref = at(at(assignment, 2), 10)?.toString().replaceAll("/", "\\").toLowerCase();
      if (!ref?.startsWith("content\\cars\\") || !ref.endsWith(".oemmultilayercolor") || !archive.exists(ref)) continue;
      const color = at(archive.read(ref), 3);
      if (!color) continue;
      const factor: [number, number, number, number] = [0, 0, 0, 1];
      let found = false;
      for (const [channel, value] of fields(color, 5, 1, 2, 3)) {
        const component = value.readFloatLE();
        if (!Number.isFinite(component)) return;
        factor[channel - 1] = unit(component);
        found = true;
      }
      if (found) return { material, factor };
    }
  } catch {
    // Optional paint data must not make a valid chassis unavailable.
  }
}

/** The archive's non-directory entries under the installed car's content root. */
function installedCarEntries(archive: EvoSceneArchive, model: string) {
  const root = `content\\cars\\ks_${model}\\`;
  return { root, entries: archive.entries.filter(entry => !entry.isDirectory && entry.path.toLowerCase().startsWith(root)) };
}

/**
 * The installed car's default bumpstop range per corner (FL, FR, RL, RR) in metres.
 * The `.car` record names the setup the game loads by default (#19, e.g. the Audi R8 GT3's
 * `_safe` preset, which matches an in-game "Default" save). Without a readable preset, fall
 * back to the physics record's inline front (#2.#8) and rear (#2.#9) coilovers, whose #4
 * block is the bumpstop { #1 range, …, #3 rate }. proto3 omits a zero range.
 */
export function evoCarBumpstops(archive: EvoSceneArchive, model: string): [number, number, number, number] | undefined {
  const { root, entries } = installedCarEntries(archive, model);
  const carData = entries.filter(entry => /^data\\[^\\]+\.car$/i.test(entry.path.slice(root.length)));
  if (carData.length !== 1) return;
  const car = archive.read(carData[0]!.path);
  const presetPath = fields(car, 2, 19).next().value?.[1].toString("utf8");
  const preset = presetPath && archive.exists(presetPath) ? parseCarSetup(archive.read(presetPath)) : null;
  const fromPreset = preset && carSetupBumpstopRanges(preset);
  if (fromPreset) return fromPreset;
  const physics = block(car, 2);
  const range = (axle: number) => {
    const coilover = physics && block(physics, axle);
    const bumpstop = coilover && block(coilover, 4);
    if (!bumpstop) return NaN;
    const value = numberField(bumpstop, 1);
    return Number.isNaN(value) ? 0 : value;
  };
  const front = range(8), rear = range(9);
  return Number.isFinite(front) && Number.isFinite(rear) ? [front, front, rear, rear] : undefined;
}

export function evoCarGlb(archive: EvoSceneArchive, model: string): Buffer<ArrayBuffer> | undefined {
  const { root, entries } = installedCarEntries(archive, model);
  const body = entries.find(entry => /^meshes\\[^\\]+_exterior\.mesh$/i.test(entry.path.slice(root.length)));
  if (!body) return;
  const carData = entries.filter(entry => /^data\\[^\\]+\.car$/i.test(entry.path.slice(root.length)));
  const car = carData.length === 1 && archive.read(carData[0]!.path);
  const physics = car && block(car, 2);
  if (!car || !physics) throw new Error("Missing EVO car physics");
  const wheelbase = numberField(physics, 2);
  const tracks = new Map<number, number>();
  // The physics record points to the active axle files, not alternate or backup suspensions.
  for (const [field, reference] of fields(physics, 2, 22, 23)) {
    const path = reference.toString("utf8").toLowerCase();
    if (!entries.some(entry => entry.path.toLowerCase() === path) || !path.endsWith(".suspension")) continue;
    const axle = block(archive.read(path), 1);
    if (axle) tracks.set(field, numberField(axle, 2));
  }

  const bytes = archive.read(body.path);
  const wheels = evoCarWheels(archive, car, bytes, wheelbase);
  // Current game builds no longer store the track in the axle file; the wheel bones give it directly.
  const [fl, fr, rl, rr] = wheels.wheelCenters ?? [];
  const front = fl && fr ? Math.abs(fr[2] - fl[2]) : tracks.get(22);
  const rear = rl && rr ? Math.abs(rr[2] - rl[2]) : tracks.get(23);
  if (!(wheelbase > 1 && wheelbase < 5 && front && front > 0.7 && front < 3 && rear && rear > 0.7 && rear < 3)) {
    throw new Error("Invalid EVO axle dimensions");
  }

  const { positions, normals, indices, groups, uvChannels } = decodeMesh(bytes);
  const bounds = meshBounds(bytes);
  if (!bounds.every(Number.isFinite) || !normals || bounds[5] - bounds[2] < wheelbase) throw new Error("Invalid EVO car geometry");
  const paint = installedBodyPaint(archive, root, model);
  const bodyLength = bounds[5] - bounds[2];
  const evoChassis = { halfWheelbase: wheelbase / 2, halfFrontTrack: front / 2, halfRearTrack: rear / 2, bodyLength, ...wheels.sizes, wheelCenters: wheels.wheelCenters };
  // EVO +Z forward becomes replay +X forward.
  // Uncalibrated bodies retain 3 cm clearance with default 33 cm virtual tires.
  const rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  const translation = wheels.translation ?? [-(bounds[2] + bounds[5]) / 2, -0.30 - bounds[1], 0];
  const buffers: Uint8Array[] = [];
  const bufferViews: { buffer: number; byteOffset: number; byteLength: number; target?: number }[] = [];
  const addView = (array: Uint8Array | Float32Array | Uint32Array, target?: number) => {
    const byteOffset = binLength;
    binLength += Math.ceil(array.byteLength / 4) * 4;
    buffers.push(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    return bufferViews.push({ buffer: 0, byteOffset, byteLength: array.byteLength, target }) - 1;
  };
  let binLength = 0;
  const accessors = [
    { bufferView: addView(positions, 34962), componentType: 5126, count: positions.length / 3, type: "VEC3", min: bounds.slice(0, 3), max: bounds.slice(3) },
    { bufferView: addView(normals, 34962), componentType: 5126, count: normals.length / 3, type: "VEC3" },
  ] as { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] }[];
  const indexView = addView(indices, 34963);
  const uvAccessors = new Map<number, number>();
  const images: { bufferView: number; mimeType: "image/png" }[] = [];
  const textures: { source: number }[] = [];
  const imagesByPath = new Map<string, number>();
  const materials: object[] = [];
  let useTransform = false;
  const primitives = groups.map(group => {
    const index = accessors.push({ bufferView: indexView, byteOffset: group.start * 4, componentType: 5125, count: group.count, type: "SCALAR" }) - 1;
    const attributes: Record<string, number> = { POSITION: 0, NORMAL: 1 };
    const flat = { attributes, indices: index };
    const materialPath = group.material.replaceAll("/", "\\").toLowerCase();
    const applied = paint && (materialPath === paint.material || materialPath === `${root}materials\\ext_skin.material`) ? paint : undefined;
    let decoded = decodeMaterial(archive.read, applied?.material ?? group.material, archive.exists, carMaps);
    if (applied && !decoded.surface) decoded = decodeMaterial(archive.read, group.material, archive.exists, carMaps);
    const { surface, alphaTest, transparent } = decoded;
    if (!surface && !applied) return flat;
    const available = (map?: MapImage) => map && uvChannels[map.channel] ? map : undefined;
    const localChannels = new Map<number, number>();
    function bind(map: MapImage | undefined, key: string, encode: () => Buffer) {
      if (!map) return;
      let texture = imagesByPath.get(key);
      if (texture === undefined) {
        const source = images.push({ bufferView: addView(encode()), mimeType: "image/png" }) - 1;
        texture = textures.push({ source }) - 1;
        imagesByPath.set(key, texture);
      }
      let texCoord = localChannels.get(map.channel);
      if (texCoord === undefined) {
        let accessor = uvAccessors.get(map.channel);
        if (accessor === undefined) {
          const uv = uvChannels[map.channel]!;
          accessor = accessors.push({ bufferView: addView(uv, 34962), componentType: 5126, count: uv.length / 2, type: "VEC2" }) - 1;
          uvAccessors.set(map.channel, accessor);
        }
        texCoord = localChannels.size;
        localChannels.set(map.channel, texCoord);
        attributes[`TEXCOORD_${texCoord}`] = accessor;
      }
      const [u, v] = map.repeat ?? [1, 1];
      const extensions = u !== 1 || v !== 1 ? { KHR_texture_transform: { scale: [u, v] } } : undefined;
      if (extensions) useTransform = true;
      return { index: texture, texCoord, extensions };
    }
    const color = available(surface?.color);
    const opacity = alphaTest || transparent ? available(surface?.opacity) : undefined;
    const mask = opacity && (!color || sameBinding(opacity, color)) ? opacity : undefined;
    const albedo = color ?? mask;
    const baseColorTexture = bind(albedo, `color\0${color?.path ?? ""}\0${mask?.path ?? ""}`, () => colorPng(albedo!, mask, !color));
    const normal = available(surface?.normal);
    const normalTexture = bind(normal, `normal\0${normal?.path}`, () => colorPng(normal!));
    const roughness = available(surface?.roughness);
    const metalness = available(surface?.metalness);
    const packedMetalness = metalness && (!roughness || sameBinding(roughness, metalness)) ? metalness : undefined;
    const physical = roughness ?? packedMetalness;
    const metallicRoughnessTexture = bind(physical, `mr\0${roughness?.path ?? ""}\0${packedMetalness?.path ?? ""}`,
      () => scalarPng(physical!, [undefined, roughness, packedMetalness]));
    const occlusion = available(surface?.occlusion);
    const occlusionTexture = bind(occlusion, `ao\0${occlusion?.path}`, () => scalarPng(occlusion!, [occlusion]));
    const emissive = available(surface?.emissive);
    const emissiveTexture = bind(emissive, `emissive\0${emissive?.path}`, () => colorPng(emissive!));
    if (!localChannels.size && !applied) return flat;
    const material = materials.push({
      name: applied?.material.split("\\").at(-1),
      doubleSided: true,
      alphaMode: alphaTest ? "MASK" : transparent ? "BLEND" : "OPAQUE",
      alphaCutoff: alphaTest || undefined,
      extras: applied ? { evoInstalledPaint: true } : !color ? { evoReplayTint: true } : undefined,
      normalTexture, occlusionTexture, emissiveTexture,
      emissiveFactor: emissiveTexture ? (surface?.emissiveColor ?? [1, 1, 1]).map(unit) : undefined,
      pbrMetallicRoughness: {
        baseColorFactor: applied?.factor,
        baseColorTexture, metallicRoughnessTexture,
        metallicFactor: unit(surface?.metalnessFactor ?? (packedMetalness ? 1 : 0)),
        roughnessFactor: unit(surface?.roughnessFactor ?? 1),
      },
    }) - 1;
    return { ...flat, material };
  });
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0" }, scene: 0,
    scenes: [{ nodes: [0], extras: { evoChassis } }], nodes: [{ mesh: 0, rotation, translation }],
    meshes: [{ primitives }], buffers: [{ byteLength: binLength }], bufferViews, accessors,
    ...(materials.length ? { materials } : {}),
    ...(textures.length ? { textures, images } : {}),
    extensionsUsed: useTransform ? ["KHR_texture_transform"] : undefined,
  }));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const bin = 20 + jsonLength;
  const glb = Buffer.allocUnsafe(bin + 8 + binLength);
  glb.write("glTF", 0, "ascii");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jsonLength, 12);
  glb.write("JSON", 16, "ascii");
  json.copy(glb, 20);
  glb.fill(0x20, 20 + json.length, bin);
  glb.writeUInt32LE(binLength, bin);
  glb.write("BIN\0", bin + 4, "ascii");
  for (let i = 0; i < buffers.length; i++) {
    const { byteOffset, byteLength } = bufferViews[i]!;
    glb.set(buffers[i]!, bin + 8 + byteOffset);
    glb.fill(0, bin + 8 + byteOffset + byteLength, bin + 8 + byteOffset + Math.ceil(byteLength / 4) * 4);
  }
  return glb;
}

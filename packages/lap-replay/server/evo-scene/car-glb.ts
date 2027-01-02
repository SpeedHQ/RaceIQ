import { crc32, deflateSync } from "node:zlib";
import type { EvoSceneArchive } from "../evo-scene-install";
import { decodeMesh, meshBounds } from "./mesh";
import { block, fields } from "./scene-wire";
import { decodeMaterial, type Surface } from "./texture";
import { archivePath, fittedTyre, installedLivery, type LiverySkin, nested } from "./car-livery";
import { evoCarWheels } from "./car-wheels";
import { packGlbContainer } from "../scene-engine/glb-container";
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

const carRecordPath = /^content\\cars\\ks_([a-z0-9_]+)\\data\\[^\\]+\.car$/;

// Some cars also ship a development record (`cardata_test.car`) beside the one the game loads.
function carRecord<T extends { path: string }>(records: readonly T[]): T | undefined {
  const released = records.filter(entry => !/_test\.car$/i.test(entry.path));
  return released.length === 1 ? released[0] : undefined;
}

function carNameKey(name: string): string {
  return name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

const installedCarNames = new WeakMap<EvoSceneArchive, Map<string, string | null>>();

function installedCarsByName(archive: EvoSceneArchive): Map<string, string | null> {
  const cached = installedCarNames.get(archive);
  if (cached) return cached;
  const recordsByModel = new Map<string, { path: string }[]>();
  for (const entry of archive.entries) {
    const model = entry.isDirectory ? undefined : carRecordPath.exec(entry.path.toLowerCase())?.[1];
    if (!model) continue;
    const records = recordsByModel.get(model);
    if (records) records.push(entry);
    else recordsByModel.set(model, [entry]);
  }
  const byName = new Map<string, string | null>();
  for (const [model, records] of recordsByModel) {
    const record = carRecord(records);
    let name: string | undefined;
    try {
      const identity = record && block(archive.read(record.path), 1);
      name = identity && block(identity, 2)?.toString("utf8");
    } catch {
      continue;
    }
    const key = name && carNameKey(name);
    if (key) byName.set(key, byName.has(key) ? null : model);
  }
  installedCarNames.set(archive, byName);
  return byName;
}

/**
 * The installed car folder (without `ks_`) whose record carries this display name. Telemetry
 * truncates long names, so an unmatched name falls back to the single installed name it prefixes.
 */
export function installedEvoCarModel(archive: EvoSceneArchive, displayName: string): string | undefined {
  const key = carNameKey(displayName);
  if (!key) return;
  const byName = installedCarsByName(archive);
  const exact = byName.get(key);
  if (exact !== undefined) return exact ?? undefined;
  const prefixed = [...byName].filter(([name]) => name.startsWith(key));
  return prefixed.length === 1 ? prefixed[0]![1] ?? undefined : undefined;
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
  const record = carRecord(entries.filter(entry => /^data\\[^\\]+\.car$/i.test(entry.path.slice(root.length))));
  if (!record) return;
  const car = archive.read(record.path);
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

interface GlbAccessor { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] }

/** Mutable glTF binary-chunk and index tables shared by every primitive of one car. */
interface GlbState {
  buffers: Uint8Array[];
  bufferViews: { buffer: number; byteOffset: number; byteLength: number; target?: number }[];
  binLength: number;
  accessors: GlbAccessor[];
  uvAccessors: Map<number, number>;
  images: { bufferView: number; mimeType: "image/png" }[];
  textures: { source: number }[];
  imagesByPath: Map<string, number>;
  materials: object[];
  useTransform: boolean;
}

function addView(state: GlbState, array: Uint8Array | Float32Array | Uint32Array, target?: number) {
  const byteOffset = state.binLength;
  state.binLength += Math.ceil(array.byteLength / 4) * 4;
  state.buffers.push(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  return state.bufferViews.push({ buffer: 0, byteOffset, byteLength: array.byteLength, target }) - 1;
}

/** The track of each active axle, keyed by its physics field (22 front, 23 rear). */
function axleTracks(archive: EvoSceneArchive, entries: { path: string }[], physics: Buffer) {
  const tracks = new Map<number, number>();
  // The physics record points to the active axle files, not alternate or backup suspensions.
  for (const [field, reference] of fields(physics, 2, 22, 23)) {
    const path = reference.toString("utf8").toLowerCase();
    if (!entries.some(entry => entry.path.toLowerCase() === path) || !path.endsWith(".suspension")) continue;
    const axle = block(archive.read(path), 1);
    if (axle) tracks.set(field, numberField(axle, 2));
  }
  return tracks;
}

const plausibleTrack = (track: number | undefined): track is number => track !== undefined && track > 0.7 && track < 3;

/** Front and rear track, metres. Current game builds no longer store the track in the axle file; the wheel bones give it directly. */
function axleDimensions(wheelCenters: readonly (readonly number[])[] | undefined, tracks: Map<number, number>, wheelbase: number) {
  const [fl, fr, rl, rr] = wheelCenters ?? [];
  const front = fl && fr ? Math.abs(fr[2]! - fl[2]!) : tracks.get(22);
  const rear = rl && rr ? Math.abs(rr[2]! - rl[2]!) : tracks.get(23);
  if (!(wheelbase > 1 && wheelbase < 5 && plausibleTrack(front) && plausibleTrack(rear))) {
    throw new Error("Invalid EVO axle dimensions");
  }
  return { front, rear };
}

/** Binds a texture map to a primitive, returning its glTF texture reference. */
function bindMap(
  state: GlbState,
  uvChannels: (Float32Array | null)[],
  localChannels: Map<number, number>,
  attributes: Record<string, number>,
  map: MapImage | undefined,
  key: string,
  encode: () => Buffer,
) {
  if (!map) return;
  let texture = state.imagesByPath.get(key);
  if (texture === undefined) {
    const source = state.images.push({ bufferView: addView(state, encode()), mimeType: "image/png" }) - 1;
    texture = state.textures.push({ source }) - 1;
    state.imagesByPath.set(key, texture);
  }
  let texCoord = localChannels.get(map.channel);
  if (texCoord === undefined) {
    let accessor = state.uvAccessors.get(map.channel);
    if (accessor === undefined) {
      const uv = uvChannels[map.channel]!;
      accessor = state.accessors.push({ bufferView: addView(state, uv, 34962), componentType: 5126, count: uv.length / 2, type: "VEC2" }) - 1;
      state.uvAccessors.set(map.channel, accessor);
    }
    texCoord = localChannels.size;
    localChannels.set(map.channel, texCoord);
    attributes[`TEXCOORD_${texCoord}`] = accessor;
  }
  const [u, v] = map.repeat ?? [1, 1];
  const extensions = u !== 1 || v !== 1 ? { KHR_texture_transform: { scale: [u, v] } } : undefined;
  if (extensions) state.useTransform = true;
  return { index: texture, texCoord, extensions };
}

interface Paint { material: string; factor: [number, number, number, number] }

interface PrimitiveContext {
  archive: EvoSceneArchive;
  state: GlbState;
  uvChannels: (Float32Array | null)[];
  root: string;
  paint: Paint | undefined;
  indexView: number;
  positionAccessor: number;
  /** Keep the game's own material colours; replay leaves them out and tints cars per driver instead. */
  gameColors: boolean;
}

interface TextureRef { index: number; texCoord: number; extensions?: object }
type Bind = (map: MapImage | undefined, key: string, encode: () => Buffer) => TextureRef | undefined;
type Available = (map?: MapImage) => MapImage | undefined;

/** Joins the paths of the maps that share one texture, so equal bindings reuse one image. */
const pathKey = (...maps: (MapImage | undefined)[]) => maps.map(map => map?.path ?? "").join("\0");

function bindColor(bind: Bind, available: Available, surface: Surface | undefined, masked: boolean) {
  const color = available(surface?.color);
  const opacity = masked ? available(surface?.opacity) : undefined;
  const mask = opacity && (!color || sameBinding(opacity, color)) ? opacity : undefined;
  const albedo = color ?? mask;
  const baseColorTexture = bind(albedo, `color\0${pathKey(color, mask)}`, () => colorPng(albedo!, mask, !color));
  const normal = available(surface?.normal);
  const normalTexture = bind(normal, `normal\0${pathKey(normal)}`, () => colorPng(normal!));
  return { baseColorTexture, normalTexture, hasColor: !!color };
}

function bindPhysical(bind: Bind, available: Available, surface: Surface | undefined) {
  const roughness = available(surface?.roughness);
  const metalness = available(surface?.metalness);
  const packedMetalness = metalness && (!roughness || sameBinding(roughness, metalness)) ? metalness : undefined;
  const physical = roughness ?? packedMetalness;
  const metallicRoughnessTexture = bind(physical, `mr\0${pathKey(roughness, packedMetalness)}`,
    () => scalarPng(physical!, [undefined, roughness, packedMetalness]));
  return { metallicRoughnessTexture, hasPackedMetalness: !!packedMetalness };
}

function bindOcclusionEmissive(bind: Bind, available: Available, surface: Surface | undefined) {
  const occlusion = available(surface?.occlusion);
  const occlusionTexture = bind(occlusion, `ao\0${pathKey(occlusion)}`, () => scalarPng(occlusion!, [occlusion]));
  const emissive = available(surface?.emissive);
  const emissiveTexture = bind(emissive, `emissive\0${pathKey(emissive)}`, () => colorPng(emissive!));
  return { occlusionTexture, emissiveTexture };
}

/** The texture bindings of one material group, plus the flags that decide its material. */
function bindSurface(context: PrimitiveContext, surface: Surface | undefined, masked: boolean, attributes: Record<string, number>) {
  const { state, uvChannels } = context;
  const available: Available = map => map && uvChannels[map.channel] ? map : undefined;
  const localChannels = new Map<number, number>();
  const bind: Bind = (map, key, encode) => bindMap(state, uvChannels, localChannels, attributes, map, key, encode);
  const color = bindColor(bind, available, surface, masked);
  const physical = bindPhysical(bind, available, surface);
  const extra = bindOcclusionEmissive(bind, available, surface);
  return { boundChannels: localChannels.size, ...color, ...physical, ...extra };
}

/** The close-up car keeps part lettering readable; the livery sheet has its own size. */
const FULL_SIZES = { color: 2048, mask: 1024 };

type SurfaceBindings = ReturnType<typeof bindSurface>;

/** The group's material, or the installed paint's when this group is the car's painted skin. */
function groupMaterial(archive: EvoSceneArchive, group: { material: string }, applied: Paint | undefined, full: boolean) {
  const decode = (material: string) => decodeMaterial(archive.read, material, archive.exists, carMaps, full ? FULL_SIZES : undefined);
  const decoded = decode(applied?.material ?? group.material);
  return applied && !decoded.surface ? decode(group.material) : decoded;
}

/** A mesh group's decoded material as the primitive shows it. */
interface ResolvedMaterial {
  applied: Paint | undefined;
  surface: Surface | undefined;
  alphaTest: boolean | number | undefined;
  transparent: boolean | undefined;
}

function alphaMode({ alphaTest, transparent }: ResolvedMaterial) {
  if (alphaTest) return "MASK";
  return transparent ? "BLEND" : "OPAQUE";
}

function materialExtras(applied: Paint | undefined, hasColor: boolean) {
  if (applied) return { evoInstalledPaint: true };
  return hasColor ? undefined : { evoReplayTint: true };
}

const emissiveFactor = (surface: Surface | undefined) => (surface?.emissiveColor ?? [1, 1, 1]).map(unit);

const baseColorFactor = ({ applied, surface }: ResolvedMaterial, gameColors: boolean) =>
  applied?.factor ?? (gameColors ? surface?.tint.map(unit) : undefined);

const metallicFactor = (surface: Surface | undefined, hasPackedMetalness: boolean) =>
  unit(surface?.metalnessFactor ?? (hasPackedMetalness ? 1 : 0));

function roughnessFactor(surface: Surface | undefined, gameColors: boolean): number {
  if (!surface) return 1;
  // The game's roughness value stands in for a missing map; multiplying both turns rubber into a mirror.
  return gameColors && surface.roughness ? 1 : unit(surface.roughnessFactor);
}

function pushMaterial(state: GlbState, resolved: ResolvedMaterial, bound: SurfaceBindings, gameColors: boolean) {
  const { applied, surface, alphaTest } = resolved;
  const { baseColorTexture, normalTexture, metallicRoughnessTexture, occlusionTexture, emissiveTexture } = bound;
  return state.materials.push({
    name: applied?.material.split("\\").at(-1),
    doubleSided: true,
    alphaMode: alphaMode(resolved),
    alphaCutoff: alphaTest || undefined,
    extras: materialExtras(applied, bound.hasColor),
    normalTexture, occlusionTexture, emissiveTexture,
    emissiveFactor: emissiveTexture ? emissiveFactor(surface) : undefined,
    pbrMetallicRoughness: {
      baseColorFactor: baseColorFactor(resolved, gameColors),
      baseColorTexture, metallicRoughnessTexture,
      metallicFactor: metallicFactor(surface, bound.hasPackedMetalness),
      roughnessFactor: roughnessFactor(surface, gameColors),
    },
  }) - 1;
}

/** The installed paint, when this group is the car's painted skin. */
function appliedPaint({ paint, root }: PrimitiveContext, material: string): Paint | undefined {
  if (!paint) return;
  const materialPath = material.replaceAll("/", "\\").toLowerCase();
  return materialPath === paint.material || materialPath === `${root}materials\\ext_skin.material` ? paint : undefined;
}

function gameSurface(surface: Surface, skin: LiverySkin | undefined): Surface {
  return {
    ...surface,
    color: skin?.color ?? surface.color,
    // Car normal maps are BC6H, which the texture decoder reads as BC5 noise.
    normal: undefined,
    tint: skin?.tinted ? [1, 1, 1, 1] as const : surface.tint,
  };
}

function resolveMaterial(context: PrimitiveContext, group: { material: string }, skin: LiverySkin | undefined): ResolvedMaterial {
  const { archive, gameColors } = context;
  const applied = skin ? undefined : appliedPaint(context, group.material);
  const { alphaTest, transparent, surface } = groupMaterial(archive, skin ?? group, applied, gameColors);
  return { applied, alphaTest, transparent, surface: gameColors && surface ? gameSurface(surface, skin) : surface };
}

/** Binds the maps and adds the material; undefined when the group would get no visible one. */
function bindMaterial(context: PrimitiveContext, resolved: ResolvedMaterial, attributes: Record<string, number>): number | undefined {
  const { state, gameColors } = context;
  const { applied, surface, alphaTest, transparent } = resolved;
  const bound = bindSurface(context, surface, !!(alphaTest || transparent), attributes);
  if (!bound.boundChannels && !applied && !gameColors) return;
  return pushMaterial(state, resolved, bound, gameColors);
}

/** One primitive per mesh group, with a material when the group has textures or the installed paint applies. */
function buildPrimitive(context: PrimitiveContext, group: { start: number; count: number; material: string }, skin?: LiverySkin) {
  const { state, indexView, positionAccessor } = context;
  const index = state.accessors.push({ bufferView: indexView, byteOffset: group.start * 4, componentType: 5125, count: group.count, type: "SCALAR" }) - 1;
  const attributes: Record<string, number> = { POSITION: positionAccessor, NORMAL: positionAccessor + 1 };
  const flat = { attributes, indices: index };
  const resolved = resolveMaterial(context, group, skin);
  const material = resolved.surface || resolved.applied ? bindMaterial(context, resolved, attributes) : undefined;
  const extras = context.gameColors ? paintExtras(context, group.material, attributes) : undefined;
  return { ...flat, ...(material === undefined ? {} : { material }), ...(extras ? { extras } : {}) };
}

/** Names a body paint slot and the texture coordinates of its livery sheet, which the material itself may not use. */
function paintExtras({ state, uvChannels }: PrimitiveContext, materialPath: string, attributes: Record<string, number>) {
  const paintSlot = materialPath.split(/[\\/]/).at(-1)!.replace(/\.material$/i, "").toUpperCase();
  const sheetUv = uvChannels[0];
  if (!/^EXT_SKIN(_\d+)?$/.test(paintSlot) || !sheetUv) return;
  let accessor = state.uvAccessors.get(0);
  if (accessor === undefined) {
    accessor = state.accessors.push({ bufferView: addView(state, sheetUv, 34962), componentType: 5126, count: sheetUv.length / 2, type: "VEC2" }) - 1;
    state.uvAccessors.set(0, accessor);
  }
  const channels = Object.keys(attributes).filter(name => name.startsWith("TEXCOORD_"));
  const bound = channels.find(name => attributes[name] === accessor);
  const name = bound ?? `TEXCOORD_${channels.length}`;
  attributes[name] = accessor;
  return { paintSlot, paintTexCoord: Number(name.slice("TEXCOORD_".length)) };
}

/** Wraps the JSON chunk and the packed buffers into a binary glTF container. */
function packGlb(json: Buffer, state: GlbState): Buffer<ArrayBuffer> {
  const { buffers, bufferViews, binLength } = state;
  return packGlbContainer(json, binLength, (glb, binOffset) => {
    for (let i = 0; i < buffers.length; i++) {
      const { byteOffset, byteLength } = bufferViews[i]!;
      glb.set(buffers[i]!, binOffset + byteOffset);
      glb.fill(0, binOffset + byteOffset + byteLength, binOffset + byteOffset + Math.ceil(byteLength / 4) * 4);
    }
  });
}

/** Appends one mesh's geometry and materials, sharing textures with the meshes before it. */
function addMeshPrimitives(state: GlbState, archive: EvoSceneArchive, root: string, paint: Paint | undefined, bytes: Buffer, gameColors: boolean, livery?: Map<string, LiverySkin>) {
  const { positions, normals, indices, groups, uvChannels } = decodeMesh(bytes);
  const bounds = meshBounds(bytes);
  if (!bounds.every(Number.isFinite) || !normals) throw new Error("Invalid EVO car geometry");
  const positionAccessor = state.accessors.push(
    { bufferView: addView(state, positions, 34962), componentType: 5126, count: positions.length / 3, type: "VEC3", min: bounds.slice(0, 3), max: bounds.slice(3) },
    { bufferView: addView(state, normals, 34962), componentType: 5126, count: normals.length / 3, type: "VEC3" },
  ) - 2;
  const indexView = addView(state, indices, 34963);
  state.uvAccessors = new Map();
  const context: PrimitiveContext = { archive, state, uvChannels, root, paint, indexView, positionAccessor, gameColors };
  return groups.map(group => {
    const slot = group.material.split(/[\\/]/).at(-1)!.replace(/\.material$/i, "").toLowerCase();
    return buildPrimitive(context, group, livery?.get(slot));
  });
}

/** Rim and tyre nodes at the car's wheel bones. A part that cannot be read is left out; the body stays usable. */
function addWheels(state: GlbState, archive: EvoSceneArchive, car: { root: string; model: string }, wheelCenters: readonly (readonly number[])[] | undefined, rotation: number[]) {
  const nodes: object[] = [];
  const meshes: { primitives: object[] }[] = [];
  const actorPath = `${car.root}ks_${car.model}.actor`;
  if (!wheelCenters || !archive.exists(actorPath)) return { nodes, meshes };
  const meshIndex = new Map<string, number>();
  const place = (name: string, path: string | undefined, translation: readonly number[], skins?: Map<string, LiverySkin>) => {
    if (!path || !archive.exists(path)) return;
    let mesh = meshIndex.get(path);
    if (mesh === undefined) {
      mesh = meshes.push({ primitives: addMeshPrimitives(state, archive, car.root, undefined, archive.read(path), true, skins) });
      meshIndex.set(path, mesh);
    }
    nodes.push({ name, mesh, rotation, translation });
  };
  try {
    const tyreSkins = fittedTyre(archive, actorPath);
    // Actor #103.#12: tyres at #2 to #5 and rims at #6 to #9, both in FL, FR, RL, RR order.
    ["fl", "fr", "rl", "rr"].forEach((corner, index) => {
      place(`rim_${corner}`, archivePath(nested(archive, actorPath, 103, 12, 6 + index, 1)), wheelCenters[index]!);
      place(`tyre_${corner}`, archivePath(nested(archive, actorPath, 103, 12, 2 + index, 1)), wheelCenters[index]!, tyreSkins);
    });
  } catch {
    // Unreadable wheel data must not make a valid chassis unavailable.
  }
  return { nodes, meshes };
}

/** `full` adds the game's own colours, rims and tyres; replay draws its own wheels and driver colours. */
export function evoCarGlb(archive: EvoSceneArchive, model: string, full = false): Buffer<ArrayBuffer> | undefined {
  const { root, entries } = installedCarEntries(archive, model);
  const body = entries.find(entry => /^meshes\\[^\\]+_exterior\.mesh$/i.test(entry.path.slice(root.length)));
  if (!body) return;
  const record = carRecord(entries.filter(entry => /^data\\[^\\]+\.car$/i.test(entry.path.slice(root.length))));
  const car = record && archive.read(record.path);
  const physics = car && block(car, 2);
  if (!car || !physics) throw new Error("Missing EVO car physics");
  const wheelbase = numberField(physics, 2);
  const tracks = axleTracks(archive, entries, physics);

  const bytes = archive.read(body.path);
  const wheels = evoCarWheels(archive, car, bytes, wheelbase);
  const { front, rear } = axleDimensions(wheels.wheelCenters, tracks, wheelbase);

  const bounds = meshBounds(bytes);
  if (!bounds.every(Number.isFinite) || bounds[5] - bounds[2] < wheelbase) throw new Error("Invalid EVO car geometry");
  const paint = installedBodyPaint(archive, root, model);
  const bodyLength = bounds[5] - bounds[2];
  const installedChassis = { halfWheelbase: wheelbase / 2, halfFrontTrack: front / 2, halfRearTrack: rear / 2, bodyLength, ...wheels.sizes, wheelCenters: wheels.wheelCenters };
  // EVO +Z forward becomes replay +X forward.
  // Uncalibrated bodies retain 3 cm clearance with default 33 cm virtual tires.
  const rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  const translation = wheels.translation ?? [-(bounds[2] + bounds[5]) / 2, -0.30 - bounds[1], 0];
  const state: GlbState = {
    buffers: [], bufferViews: [], binLength: 0, accessors: [], uvAccessors: new Map(),
    images: [], textures: [], imagesByPath: new Map(), materials: [], useTransform: false,
  };
  const primitives = addMeshPrimitives(state, archive, root, paint, bytes, full, full ? installedLivery(archive, root, model) : undefined);
  const fitted = full ? addWheels(state, archive, { root, model }, wheels.wheelCenters, rotation) : { nodes: [], meshes: [] };
  const nodes = [{ mesh: 0, rotation, translation }, ...fitted.nodes];
  const { materials, textures, images, useTransform, binLength, bufferViews, accessors } = state;
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0" }, scene: 0,
    scenes: [{ nodes: nodes.map((_, index) => index), extras: { installedChassis } }], nodes,
    meshes: [{ primitives }, ...fitted.meshes], buffers: [{ byteLength: binLength }], bufferViews, accessors,
    ...(materials.length ? { materials } : {}),
    ...(textures.length ? { textures, images } : {}),
    extensionsUsed: useTransform ? ["KHR_texture_transform"] : undefined,
  }));
  return packGlb(json, state);
}

// EVO material bindings and tiled texture headers are protobuf messages.
// Field layout: https://github.com/Wackyhcky/EVO2UE/blob/main/FORMAT_NOTES.md
export class InvalidTexture extends Error {}

class Wire {
  offset = 0;
  field = 0;
  type = 0;
  value = 0;
  start = 0;

  private readonly data: Buffer;
  constructor(data: Buffer) {
    this.data = data;
  }

  varint(): number {
    let value = 0;
    for (let shift = 0; shift <= 63 && this.offset < this.data.length; shift += 7) {
      const byte = this.data[this.offset++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new InvalidTexture("Invalid protobuf varint");
  }

  next(): boolean {
    if (this.offset === this.data.length) return false;
    const tag = this.varint();
    this.field = tag >>> 3;
    this.type = tag & 7;
    if (this.field === 0 || tag > 0xffffffff) throw new InvalidTexture("Invalid protobuf tag");
    if (this.type === 0) {
      this.value = this.varint();
    } else {
      const size = this.type === 2 ? this.varint() : this.type === 1 ? 8 : this.type === 5 ? 4 : -1;
      this.start = this.offset;
      if (size < 0 || size > this.data.length - this.offset) throw new InvalidTexture("Invalid protobuf field");
      this.offset += size;
    }
    return true;
  }

  bytes(): Buffer {
    return this.data.subarray(this.start, this.offset);
  }

  text(): string {
    return this.data.toString("utf8", this.start, this.offset);
  }

  float32(): number {
    return this.data.readFloatLE(this.start);
  }

  packed(values: number[]): void {
    if (this.type === 0) {
      values.push(this.value);
    } else {
      const packed = new Wire(this.bytes());
      while (packed.offset < this.offset - this.start) values.push(packed.varint());
    }
  }
}

const STANDARD_COLOR = ["Base_BaseColorMap", "BaseColorMap", "txDiffuse", "txAlbedo", "AlbedoMap"];
const LEGACY_COLOR = ["txDiffuse", "txAlbedo", "BaseColorMap", "AlbedoMap", "Base_BaseColorMap"];
const VEGETATION_SHADERS: Readonly<Record<string, true>> = {
  grass: true, subsurface: true, crossimpostor: true, impostor: true,
};
export type MaterialMap = "color" | "occlusion" | "normal" | "roughness" | "metalness" | "opacity" | "emissive" | "splat";
type Repeat = [number, number];
type RGB = [number, number, number];
type LayerPrefix = "" | "Base_" | "Red_" | "Green_" | "Blue_";
export type TextureBinding = { slot: string; path: string; channel: number; repeat?: Repeat };
export interface MaterialTextures {
  shader: string;
  params: Map<string, Buffer>;
  slots: Map<string, string>;
}

export interface SurfaceProperties {
  tint: readonly [number, number, number, number];
  emissiveColor?: RGB;
  roughnessFactor: number;
  metalnessFactor?: number;
}

function vector(material: MaterialTextures, name: string, size: number, defaults: number[], ignoreEmpty = false) {
  const bytes = material.params.get(name);
  if (!bytes) return;
  const param = new Wire(bytes);
  while (param.next()) {
    if (param.type !== 2 || param.field < size - 1 || param.field > 4) continue;
    const packed = param.bytes();
    if (ignoreEmpty && packed.length === 0) continue;
    const values = [...defaults];
    const components = new Wire(packed);
    while (components.next()) {
      if (components.type !== 5 || components.field > values.length) continue;
      const value = components.float32();
      if (Number.isFinite(value)) values[components.field - 1] = value;
    }
    return values;
  }
}

export function readMaterialTextures(data: Buffer): MaterialTextures {
  let shader = "";
  const params = new Map<string, Buffer>();
  const slots = new Map<string, string>();
  const material = new Wire(data);
  while (material.next()) {
    if (material.type !== 2) continue;
    if (material.field === 1) shader = material.text();
    if (material.field === 4) {
      const param = new Wire(material.bytes());
      let name = "";
      let value: Buffer | undefined;
      while (param.next()) {
        if (param.type !== 2) continue;
        if (param.field === 1) name = param.text();
        if (param.field === 2) value = param.bytes();
      }
      if (value) params.set(name, value);
    }
    if (material.field !== 5) continue;
    let slot = "";
    let path = "";
    const binding = new Wire(material.bytes());
    while (binding.next()) {
      if (binding.type !== 2) continue;
      if (binding.field === 1) slot = binding.text();
      if (binding.field === 2) {
        const reference = new Wire(binding.bytes());
        while (reference.next()) {
          if (reference.field === 2 && reference.type === 2) path = reference.text().replaceAll("\\", "/");
        }
      }
    }
    if (slot && /\.texture$/i.test(path)) slots.set(slot, path);
  }
  return { shader: shader.toLowerCase(), params, slots };
}

function scalar(material: MaterialTextures, name: string): number | undefined {
  const bytes = material.params.get(name);
  if (!bytes) return;
  const value = new Wire(bytes);
  while (value.next()) {
    if (value.field === 1 && value.type === 5) {
      const number = value.float32();
      if (Number.isFinite(number)) return number;
    }
  }
}

const scale = (material: MaterialTextures, name: string) => vector(material, name, 3, [0, 0]) as Repeat | undefined;
const rgba = (material: MaterialTextures, name: string, ignoreEmpty = false) => vector(material, name, 4, [0, 0, 0, 1], ignoreEmpty) as
  [number, number, number, number] | undefined;

function lookup(material: MaterialTextures, slot: string, uvPrefix: string, suffix = ""): TextureBinding | undefined {
  const path = material.slots.get(slot);
  if (!path || /(^|\/)editor\/textures\/default_material\//i.test(path)) return;
  const authored = scalar(material, `${uvPrefix}UVchannel${suffix}`);
  const channel = Number.isInteger(authored) && authored! >= 0 && authored! <= 3 ? authored! : 0;
  const repeat = scale(material, `${uvPrefix}UVscale${suffix}`);
  return { slot, path, channel, repeat: repeat?.some(value => value !== 0) ? repeat : undefined };
}

function legacyShader(material: MaterialTextures) {
  return material.shader.startsWith("dynamictrack") || material.shader.startsWith("default") ||
    Object.hasOwn(VEGETATION_SHADERS, material.shader) || material.shader === "particle";
}

export function materialSurface(material: MaterialTextures, prefix?: LayerPrefix): SurfaceProperties {
  const primary = prefix ?? (legacyShader(material) ? "" : "Base_");
  const other = primary === "" ? "Base_" : "";
  // Empty tint vectors are placeholders, not black multipliers for the color texture. Beside an
  // empty base tint, the legacy one is a leftover: Imola's grass keeps an unused pure red there.
  const color = rgba(material, `${primary}Basecolor`, true) ??
    (prefix === undefined && !(primary && material.params.has("Base_Basecolor")) ? rgba(material, `${other}Basecolor`, true) : undefined);
  const emissive = rgba(material, `${primary}EmissiveColor`) ??
    (prefix === undefined ? rgba(material, `${other}EmissiveColor`) : undefined);
  return {
    tint: color ?? [1, 1, 1, 1],
    emissiveColor: emissive?.slice(0, 3) as RGB | undefined,
    roughnessFactor: scalar(material, `${primary}Roughness`) ?? scalar(material, `${primary}ksRoughness`) ?? 1,
    metalnessFactor: scalar(material, `${primary}Metalness`) ?? scalar(material, `${primary}ksMetalness`),
  };
}

export function materialRenderState(material: MaterialTextures) {
  const blend = scalar(material, "blendMode");
  const alphaTest = alphaCutoff(material);
  return {
    alphaTest,
    transparent: alphaTest === 0 && (blend === 1 || blend === 3),
    doubleSide: scalar(material, "cullMode") === 2 || ["grass", "particle", "fence", "crossimpostor"].includes(material.shader),
  };
}

export const LAYERS = ["Red_", "Green_", "Blue_"] as const;

export function materialSplat(material: MaterialTextures) {
  const constant = scalar(material, "Splatmap_UseConstant") === 1
    ? vector(material, "Splatmap_Constant", 4, [0, 0, 0]) as RGB | undefined : undefined;
  const vertexOnly = scalar(material, "Splatmap_UseVertexInsteadOfTexture") === 1;
  const map = !constant && !vertexOnly
    ? lookup(material, "SpatMap", "Splatmap_") ?? lookup(material, "SplatMap", "Splatmap_") : undefined;
  if (!map && !constant?.some(value => value > 0) && !vertexOnly) return;
  const layers = LAYERS.map(prefix => {
    const key = `${prefix}Enable`;
    return !material.params.has(key) || scalar(material, key) === 1 ? prefix : null;
  });
  return {
    constant, map, vertexOnly,
    multiplyVertex: scalar(material, "Splatmap_MultiplyVertexColor") === 1,
    addVertex: scalar(material, "Splatmap_AddVertexColor") === 1,
    multiplyColor: scalar(material, "Splatmap_UseMultiply") === 1 && scalar(material, "Splatmap_MultiplyBaseColor") === 1,
    layers,
  };
}

function alphaCutoff(material: MaterialTextures): number {
  const blend = scalar(material, "blendMode");
  if (blend !== 2 && blend !== 4 && material.shader !== "fence" &&
    material.shader !== "crossimpostor" && material.shader !== "impostor") return 0;
  for (const name of ["alphaCutoff", "a2cCutoff", "cutoff"]) {
    const cutoff = scalar(material, name);
    if (cutoff !== undefined && cutoff > 0 && cutoff <= 1) return cutoff;
  }
  // EVO also uses alpha-to-coverage and blended fence cards. Render them as cutouts.
  return 0.5;
}

const SUFFIX = {
  color: "BaseColorMap", occlusion: "AmbientOcclusionMap", normal: "NormalMap",
  roughness: "RoughnessMap", metalness: "MetalnessMap", opacity: "OpacityMap", emissive: "EmissiveMap",
} as const;

export function* textureBindings(material: MaterialTextures, kind: Exclude<MaterialMap, "splat">, layer?: LayerPrefix) {
  const suffix = SUFFIX[kind];
  const legacy = legacyShader(material);
  const alternate = kind === "normal" ? "txNormal" : kind === "roughness" ? "txRoughness" : undefined;
  const slots = layer !== undefined ? [`${layer}${suffix}`] : kind === "color" ? (legacy ? LEGACY_COLOR : STANDARD_COLOR)
    : legacy ? [alternate, suffix, `Base_${suffix}`] : [`Base_${suffix}`, suffix, alternate];
  for (const slot of slots) {
    if (!slot) continue;
    const prefix = slot.match(/^(?:Base|Red|Green|Blue)_/)?.[0] ?? "";
    const legacyEnable = slot.startsWith("tx") ? scalar(material, `ksHas${suffix}`) : undefined;
    if ((legacyEnable ?? scalar(material, `${prefix}Has${suffix}`)) === 0) continue;
    const custom = kind === "normal" ? "Normal" : kind === "opacity" ? "Opacity" : kind === "emissive" ? "Emissive"
      : kind === "roughness" || kind === "metalness" || kind === "occlusion" ? "Pbr" : "";
    const useCustom = custom && (scalar(material, `${prefix}Custom${custom}UV`) ||
      (kind === "emissive" && scalar(material, `${prefix}UVchannelEmissive`)));
    const binding = lookup(material, slot, prefix, useCustom ? custom : "");
    if (binding) yield binding;
  }
}

export function tiledHeader(data: Buffer) {
  let width = 0;
  let height = 0;
  let format = 0;
  let tileWidth = 0;
  let tileHeight = 0;
  const starts: number[] = [];
  const counts: number[] = [];
  const header = new Wire(data);
  while (header.next()) {
    if (header.type === 0) {
      if (header.field === 1) width = header.value;
      if (header.field === 2) height = header.value;
    } else if (header.type === 2 && header.field === 11) {
      const encoding = new Wire(header.bytes());
      while (encoding.next()) {
        if (encoding.field === 1 && encoding.type === 0) format = encoding.value;
      }
    } else if (header.type === 2 && header.field === 12) {
      const tiling = new Wire(header.bytes());
      while (tiling.next()) {
        if (tiling.type === 0) {
          if (tiling.field === 1) tileWidth = tiling.value;
          if (tiling.field === 2) tileHeight = tiling.value;
        }
        if (tiling.type === 0 || tiling.type === 2) {
          if (tiling.field === 4) tiling.packed(starts);
          if (tiling.field === 5) tiling.packed(counts);
        }
      }
    }
  }
  return { width, height, format, tileWidth, tileHeight, starts, counts };
}

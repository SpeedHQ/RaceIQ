import * as THREE from "three";
import { MIN_FACING, paintFrames, type ExportSheet, type PaintDocument, type PaintFinish, type PaintLayer, type PaintSurface } from "../../contracts";
import { drawLayerPicture } from "./layer-picture";

/** Clearcoat, roughness and metalness, in the channels three.js reads them from. */
const FINISHES: Record<PaintFinish, [clearcoat: number, roughness: number, metalness: number]> = {
  gloss: [1, 0.35, 0],
  satin: [0.2, 0.5, 0],
  matte: [0, 0.85, 0],
  metallic: [1, 0.35, 0.7],
  chrome: [1, 0.05, 1],
};

/** The render-target texture each exported file comes from, and the one channel a grey file shows. */
const EXPORT_SOURCES: [sheet: ExportSheet, texture: number, channel?: number][] = [
  ["color", 0], ["clearcoat", 1, 0], ["roughness", 1, 1], ["metalness", 1, 2],
];

const SHEET_VERTEX = `
in vec2 sheetUv;
out vec3 carPoint;
out vec3 carNormal;
void main() {
  carPoint = position;
  carNormal = normal;
  gl_Position = vec4(sheetUv * 2.0 - 1.0, 0.0, 1.0);
}`;

const LAYER_FRAGMENT = `
layout(location = 0) out vec4 paintColor;
layout(location = 1) out vec4 paintFinish;
in vec3 carPoint;
in vec3 carNormal;
uniform vec3 center, u, v, n;
uniform vec3 size;
uniform vec3 color, finish;
uniform float opacity;
uniform bool pictured;
uniform sampler2D picture;
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  vec3 offset = carPoint - center;
  vec2 at = vec2(dot(offset, u) / size.x, dot(offset, v) / size.y) + 0.5;
  vec2 soft = max(fwidth(at), vec2(1e-5));
  vec2 edge = smoothstep(vec2(0.0), soft, at) * smoothstep(vec2(0.0), soft, 1.0 - at);
  float facing = smoothstep(${MIN_FACING.toFixed(2)}, ${(MIN_FACING + 0.1).toFixed(2)}, dot(normalize(carNormal), n));
  float within = step(abs(dot(offset, n)), size.z);
  vec4 art = vec4(color, 1.0);
  if (pictured) {
    art = texture(picture, at);
    art.rgb = toLinear(art.rgb / max(art.a, 1e-4));
  }
  float cover = art.a * opacity * edge.x * edge.y * facing * within;
  if (cover <= 0.0) discard;
  paintColor = vec4(art.rgb, cover);
  paintFinish = vec4(finish, cover);
}`;

const MASK_FRAGMENT = `
layout(location = 0) out vec4 island;
in vec3 carPoint;
in vec3 carNormal;
void main() { island = vec4(1.0); }`;

const SCREEN_VERTEX = `
out vec2 at;
void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** Texels outside an island copy the nearest painted one, so filtering never draws the background along a seam. */
const BLEED_FRAGMENT = `
layout(location = 0) out vec4 paintColor;
layout(location = 1) out vec4 paintFinish;
in vec2 at;
uniform sampler2D sheet, finishSheet, islands;
uniform float texel;
void main() {
  vec2 source = at;
  if (textureLod(islands, at, 0.0).r < 0.5) {
    bool found = false;
    for (int reach = 1; reach <= 12 && !found; reach++) {
      for (int turn = 0; turn < 12 && !found; turn++) {
        float angle = float(turn) * 0.5235988;
        vec2 near = at + vec2(cos(angle), sin(angle)) * float(reach) * texel;
        if (textureLod(islands, near, 0.0).r > 0.5) { source = near; found = true; }
      }
    }
  }
  paintColor = vec4(textureLod(sheet, source, 0.0).rgb, 1.0);
  paintFinish = vec4(textureLod(finishSheet, source, 0.0).rgb, 1.0);
}`;

function sheetTarget(size: number, mipmaps: boolean): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(size, size, { count: 2, depthBuffer: false, generateMipmaps: mipmaps });
  target.textures[0]!.colorSpace = THREE.SRGBColorSpace;
  for (const texture of target.textures) {
    texture.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
    texture.magFilter = mipmaps ? THREE.LinearFilter : THREE.NearestFilter;
    texture.anisotropy = mipmaps ? 8 : 1;
  }
  return target;
}

interface Picture { key: string; texture: THREE.Texture | null }

function showChannel(pixels: Uint8Array, channel: number): void {
  for (let at = 0; at < pixels.length; at += 4) pixels.fill(pixels[at + channel]!, at, at + 3);
}

function encodePng(canvas: HTMLCanvasElement): Promise<Blob> {
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("The browser could not encode the livery.")), "image/png");
  return promise;
}

/** Paints a design into the car's livery sheet on the GPU. The live car and the exported files use the same sheet. */
export class LiveryPainter {
  readonly size: number;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly surface: PaintSurface;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly work: THREE.WebGLRenderTarget;
  private readonly sheet: THREE.WebGLRenderTarget;
  private readonly islands: THREE.WebGLRenderTarget;
  private readonly layerMaterial: THREE.ShaderMaterial;
  private readonly bleedMaterial: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;
  private readonly screen: THREE.Mesh;
  private readonly camera = new THREE.Camera();
  private readonly pictures = new Map<string, Picture>();
  private readonly frames = new WeakMap<PaintLayer, ReturnType<typeof paintFrames>>();

  constructor(renderer: THREE.WebGLRenderer, surface: PaintSurface, size = 4096) {
    this.renderer = renderer;
    this.surface = surface;
    this.size = size;
    this.geometry.setAttribute("position", new THREE.BufferAttribute(surface.positions, 3));
    this.geometry.setAttribute("normal", new THREE.BufferAttribute(surface.normals, 3));
    this.geometry.setAttribute("sheetUv", new THREE.BufferAttribute(surface.uvs, 2));
    this.work = sheetTarget(size, false);
    this.sheet = sheetTarget(size, true);
    this.islands = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const shared = { glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, side: THREE.DoubleSide };
    this.layerMaterial = new THREE.ShaderMaterial({
      ...shared, vertexShader: SHEET_VERTEX, fragmentShader: LAYER_FRAGMENT, transparent: true,
      uniforms: {
        center: { value: new THREE.Vector3() }, u: { value: new THREE.Vector3() }, v: { value: new THREE.Vector3() }, n: { value: new THREE.Vector3() },
        size: { value: new THREE.Vector3() }, color: { value: new THREE.Color() }, finish: { value: new THREE.Vector3() },
        opacity: { value: 1 }, pictured: { value: false }, picture: { value: null },
      },
    });
    this.bleedMaterial = new THREE.ShaderMaterial({
      ...shared, vertexShader: SCREEN_VERTEX, fragmentShader: BLEED_FRAGMENT,
      uniforms: {
        sheet: { value: this.work.textures[0] }, finishSheet: { value: this.work.textures[1] },
        islands: { value: this.islands.texture }, texel: { value: 1 / size },
      },
    });
    this.mesh = new THREE.Mesh(this.geometry, this.layerMaterial);
    this.mesh.frustumCulled = false;
    this.screen = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bleedMaterial);
    this.screen.frustumCulled = false;
    this.drawIslands();
  }

  get colorTexture(): THREE.Texture { return this.sheet.textures[0]!; }
  get finishTexture(): THREE.Texture { return this.sheet.textures[1]!; }

  /** Repaints the whole sheet. `images` holds the loaded artwork by asset id. */
  paint(design: PaintDocument, images: ReadonlyMap<string, CanvasImageSource> = new Map()): void {
    this.offscreen(() => {
      this.fillBase(design);
      this.renderer.setRenderTarget(this.work);
      for (const layer of design.layers) this.paintLayer(layer, images);
      this.renderer.setRenderTarget(this.sheet);
      this.renderer.render(this.screen, this.camera);
    });
    this.dropPictures(design.layers);
  }

  /** The sheet as PNG files, first row at the top of the livery image. One pixel buffer serves every file, because each takes 64 MB. */
  async exportSheets(): Promise<Record<ExportSheet, Blob>> {
    const { renderer, size } = this;
    const pixels = new Uint8Array(size * size * 4);
    const image = new ImageData(new Uint8ClampedArray(pixels.buffer), size, size);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true })!;
    const files = {} as Record<ExportSheet, Blob>;
    for (const [sheet, texture, channel] of EXPORT_SOURCES) {
      const read = await renderer.readRenderTargetPixelsAsync(this.sheet, 0, 0, size, size, pixels, undefined, texture).catch(() => undefined);
      // A lost context reads as black, rejects with nothing, or leaves the last sheet in the buffer once it is back.
      if (read !== pixels || renderer.getContext().isContextLost()) throw new Error("The graphics context was lost during the export.");
      if (channel !== undefined) showChannel(pixels, channel);
      context.putImageData(image, 0, 0);
      files[sheet] = await encodePng(canvas);
    }
    return files;
  }

  /** Redraws what a lost graphics context dropped; call `paint` afterwards. */
  restore(): void {
    this.drawIslands();
  }

  dispose(): void {
    this.dropPictures([]);
    this.geometry.dispose();
    this.screen.geometry.dispose();
    this.layerMaterial.dispose();
    this.bleedMaterial.dispose();
    this.work.dispose();
    this.sheet.dispose();
    this.islands.dispose();
  }

  private offscreen(draw: () => void): void {
    const { renderer } = this;
    const target = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    draw();
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(target);
  }

  private drawIslands(): void {
    const mask = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SHEET_VERTEX, fragmentShader: MASK_FRAGMENT,
      depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    });
    this.offscreen(() => {
      this.renderer.setRenderTarget(this.islands);
      this.mesh.material = mask;
      this.renderer.render(this.mesh, this.camera);
      this.mesh.material = this.layerMaterial;
    });
    mask.dispose();
  }

  private fillBase({ base }: PaintDocument): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const color = new THREE.Color(base.color);
    this.renderer.setRenderTarget(this.work);
    gl.colorMask(true, true, true, true);
    gl.clearBufferfv(gl.COLOR, 0, [color.r, color.g, color.b, 1]);
    gl.clearBufferfv(gl.COLOR, 1, [...FINISHES[base.finish], 1]);
  }

  private paintLayer(layer: PaintLayer, images: ReadonlyMap<string, CanvasImageSource>): void {
    const image = layer.kind === "image" ? images.get(layer.assetId) : undefined;
    if (layer.kind === "image" && !image) return;
    const { uniforms } = this.layerMaterial;
    const picture = this.picture(layer, image);
    uniforms.pictured!.value = !!picture;
    uniforms.picture!.value = picture;
    if (layer.kind !== "image") uniforms.color!.value.set(layer.color);
    uniforms.finish!.value.fromArray(FINISHES[layer.finish]);
    uniforms.opacity!.value = layer.opacity;
    for (const frame of this.framesOf(layer)) {
      uniforms.center!.value.fromArray(frame.center);
      uniforms.u!.value.fromArray(frame.u);
      uniforms.v!.value.fromArray(frame.v);
      uniforms.n!.value.fromArray(frame.n);
      uniforms.size!.value.set(frame.width, frame.height, frame.depth);
      this.renderer.render(this.mesh, this.camera);
    }
  }

  /** A frame searches the whole car, and an edit replaces only the layer it changed. */
  private framesOf(layer: PaintLayer): ReturnType<typeof paintFrames> {
    const known = this.frames.get(layer) ?? paintFrames(this.surface, layer);
    this.frames.set(layer, known);
    return known;
  }

  private picture(layer: PaintLayer, image: CanvasImageSource | undefined): THREE.Texture | null {
    const { placement, opacity: _opacity, finish: _finish, name: _name, ...art } = layer;
    const key = JSON.stringify([art, placement.width / placement.height]);
    const cached = this.pictures.get(layer.id);
    if (cached?.key === key) return cached.texture;
    cached?.texture?.dispose();
    const canvas = drawLayerPicture(layer, image);
    const texture = canvas && new THREE.CanvasTexture(canvas);
    if (texture) {
      // Premultiplied and decoded in the shader, so transparent edges do not pull in black.
      texture.premultiplyAlpha = true;
      texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    }
    this.pictures.set(layer.id, { key, texture });
    return texture;
  }

  private dropPictures(layers: readonly PaintLayer[]): void {
    const kept = new Set(layers.map(layer => layer.id));
    for (const [id, { texture }] of this.pictures) {
      if (kept.has(id)) continue;
      texture?.dispose();
      this.pictures.delete(id);
    }
  }
}

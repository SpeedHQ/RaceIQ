import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { readPaintSurface, type ExportSheet, type PaintDocument, type PaintSide, type PaintSurface } from "../../contracts";
import { nearestSide } from "../place-layer";
import { LiveryPainter } from "./livery-painter";

export interface PaintStage {
  surface: PaintSurface;
  show(design: PaintDocument, images?: ReadonlyMap<string, CanvasImageSource>): void;
  /** The side of the car in view. */
  facing(): PaintSide;
  /** Turns the view round the car, in radians. */
  turn(left: number, up: number): void;
  /** The paintable point under a pointer, in car metres. */
  pick(event: { clientX: number; clientY: number }): THREE.Vector3 | null;
  /** The files of the design shown last. Later paint waits until they are written. */
  exportSheets(): Promise<Record<ExportSheet, Blob>>;
  /** A still of the design shown last, taken before this returns. Null while that design cannot be painted. */
  snapshot(): Promise<Blob | null>;
  dispose(): void;
}

/** Three quarters from the front left, a little above the car. */
const FRONT_LEFT = new THREE.Vector3(0.8, 0.32, -1).normalize();
const SNAPSHOT = { width: 640, height: 400, oversample: 2, fill: 0.94 };

/** The sheet is one texture on the GPU, so every painted part reads it through the same coordinate set. */
const SHEET_CHANNEL = 3;

function paintMaterial(original: THREE.Material, painter: LiveryPainter): THREE.MeshPhysicalMaterial {
  const { normalMap, aoMap } = original as THREE.MeshStandardMaterial;
  const material = new THREE.MeshPhysicalMaterial({
    map: painter.colorTexture, roughnessMap: painter.finishTexture, metalnessMap: painter.finishTexture,
    clearcoatMap: painter.finishTexture, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.05,
    normalMap: normalMap ?? null, aoMap: aoMap ?? null, side: THREE.DoubleSide,
  });
  // Through the windows the far panels show their inside, which carries no paint.
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", "#include <map_fragment>\nif (!gl_FrontFacing) diffuseColor.rgb = vec3(0.02);");
  };
  return material;
}

const VERTICAL_FOV = 30;
/** Horizontal degrees a whole car fills from the side, so a narrow stage still shows nose and wing. */
const CAR_FOV = 44;

/** Looks from the front left at a distance where the whole box fits the picture. */
function snapshotCamera(box: THREE.Box3): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(VERTICAL_FOV, SNAPSHOT.width / SNAPSHOT.height, 0.1, 60);
  const middle = box.getCenter(new THREE.Vector3());
  camera.position.copy(middle).add(FRONT_LEFT);
  camera.lookAt(middle);
  camera.updateMatrixWorld();
  const [right, up, toward] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  camera.matrixWorld.extractBasis(right, up, toward);
  const tall = Math.tan(THREE.MathUtils.degToRad(VERTICAL_FOV / 2)) * SNAPSHOT.fill;
  const wide = tall * camera.aspect;
  let distance = 0;
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    const corner = new THREE.Vector3(x, y, z).sub(middle);
    distance = Math.max(distance, corner.dot(toward) + Math.max(Math.abs(corner.dot(right)) / wide, Math.abs(corner.dot(up)) / tall));
  }
  camera.position.copy(middle).addScaledVector(toward, distance);
  return camera;
}

/** Shows the installed car in `host` wearing a design. Returns undefined when the car has no paintable bodywork. */
export async function createPaintStage(host: HTMLElement, glb: ArrayBuffer): Promise<PaintStage | undefined> {
  const surface = readPaintSurface(new Uint8Array(glb));
  if (!surface) return;
  const { scene: car } = await new GLTFLoader().parseAsync(glb, "");
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.domElement.className = "block h-full w-full";
  host.append(renderer.domElement);
  const painter = new LiveryPainter(renderer, surface);

  painter.colorTexture.channel = SHEET_CHANNEL;
  painter.finishTexture.channel = SHEET_CHANNEL;

  const scene = new THREE.Scene();
  const environment = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  let lighting = environment.fromScene(room, 0.04);
  scene.environment = lighting.texture;
  scene.environmentIntensity = 0.7;
  scene.add(car);
  const painted: THREE.Mesh[] = [];
  car.traverse(child => {
    const mesh = child as THREE.Mesh;
    const channel: number | undefined = mesh.geometry?.userData.paintTexCoord;
    if (channel === undefined) return;
    mesh.geometry.setAttribute(`uv${SHEET_CHANNEL}`, mesh.geometry.getAttribute(channel ? `uv${channel}` : "uv"));
    mesh.material = paintMaterial(mesh.material as THREE.Material, painter);
    painted.push(mesh);
  });

  const box = new THREE.Box3().setFromObject(car);
  const middle = box.getCenter(new THREE.Vector3());
  const length = box.getSize(new THREE.Vector3()).x;
  const camera = new THREE.PerspectiveCamera(VERTICAL_FOV, 1, 0.1, 60);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(middle);
  controls.minDistance = length * 0.3;
  controls.maxDistance = length * 3;

  let frame = 0;
  let shown: [PaintDocument, ReadonlyMap<string, CanvasImageSource> | undefined] | undefined;
  let stale = false;
  let exporting = false;
  const paint = () => {
    if (exporting) return;
    if (shown && stale) painter.paint(...shown);
    stale = false;
  };
  const draw = () => {
    frame = 0;
    paint();
    renderer.render(scene, camera);
  };
  const redraw = () => { frame ||= requestAnimationFrame(draw); };
  controls.addEventListener("change", redraw);
  const resize = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = host;
    if (!clientWidth || !clientHeight) return;
    renderer.setSize(clientWidth, clientHeight, false);
    camera.aspect = clientWidth / clientHeight;
    camera.fov = Math.max(VERTICAL_FOV, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(CAR_FOV / 2)) / camera.aspect)));
    camera.updateProjectionMatrix();
    redraw();
  });
  resize.observe(host);

  camera.position.copy(middle).addScaledVector(FRONT_LEFT, length * 1.6);
  controls.update();
  redraw();

  const repaint = () => {
    stale = true;
    redraw();
  };
  const restored = () => {
    lighting.dispose();
    lighting = environment.fromScene(room, 0.04);
    scene.environment = lighting.texture;
    painter.restore();
    repaint();
  };
  renderer.domElement.addEventListener("webglcontextrestored", restored);
  const ray = new THREE.Raycaster();
  const stillCamera = snapshotCamera(box);

  return {
    surface,
    facing() {
      const { x, y, z } = camera.position.clone().sub(controls.target).normalize();
      return nearestSide([x, y, z]);
    },
    turn(left, up) {
      controls.rotateLeft(left);
      controls.rotateUp(up);
    },
    show(design, images) {
      shown = [design, images];
      repaint();
    },
    pick({ clientX, clientY }) {
      const view = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2((clientX - view.left) / view.width * 2 - 1, 1 - (clientY - view.top) / view.height * 2), camera);
      return ray.intersectObjects(painted, false)[0]?.point ?? null;
    },
    async exportSheets() {
      paint();
      exporting = true;
      try {
        return await painter.exportSheets();
      } finally {
        exporting = false;
        if (stale) redraw();
      }
    },
    async snapshot() {
      paint();
      if (!shown || stale || renderer.getContext().isContextLost()) return null;
      const still = document.createElement("canvas");
      still.width = SNAPSHOT.width;
      still.height = SNAPSHOT.height;
      const context = still.getContext("2d")!;
      context.imageSmoothingQuality = "high";
      const size = renderer.getSize(new THREE.Vector2());
      const pixelRatio = renderer.getPixelRatio();
      // Drawn on the page's own canvas, because tone mapping skips render targets. The browser shows only the last drawing of a task.
      renderer.setDrawingBufferSize(SNAPSHOT.width, SNAPSHOT.height, SNAPSHOT.oversample);
      renderer.render(scene, stillCamera);
      context.drawImage(renderer.domElement, 0, 0, SNAPSHOT.width, SNAPSHOT.height);
      renderer.setDrawingBufferSize(size.x, size.y, pixelRatio);
      renderer.render(scene, camera);
      if (renderer.getContext().isContextLost()) return null;
      return new Promise<Blob | null>(resolve => { still.toBlob(resolve, "image/webp", 0.9); });
    },
    dispose() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener("webglcontextrestored", restored);
      car.traverse(child => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      });
      painter.dispose();
      lighting.dispose();
      environment.dispose();
      room.dispose();
      renderer.dispose();
      // The car file's own textures have no other owner; dropping the context frees them now.
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}

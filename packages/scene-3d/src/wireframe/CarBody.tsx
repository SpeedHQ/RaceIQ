import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "meshoptimizer";
import type { CarModelEnrichment } from "../model-types";
import { THREE_COLORS } from "../wireframe-utils";
import { classifyMesh, DEFAULT_HIDDEN_MESHES } from "./classify-mesh";

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const modelCache = new Map<string, Promise<GLTF>>();


export function loadCarBodyModel(path: string): Promise<GLTF> {
  let cached = modelCache.get(path);
  if (!cached) {
    const request: Promise<GLTF> = loader.loadAsync(path).catch((reason: unknown) => {
      if (modelCache.get(path) === request) modelCache.delete(path);
      throw reason;
    });
    cached = request;
    modelCache.set(path, request);
  }
  return cached;
}

export function canonicalModelYawAlignment(modelPath: string): number {
  return modelPath === "/models/f1_2025_mclaren_mcl39_optimised.glb" || modelPath === "/models/peugeot_9x8_evo_2024_optimised.glb" ? Math.PI / 2 : 0;
}

export interface CarBodyInstance {
  root: THREE.Group;
  refreshTheme(): void;
  setFit(fit: CarModelEnrichment["bodyFit"]): void;
  select(mesh: THREE.Mesh): void;
  dispose(): void;
}

/** Clone scene graph only; geometry and original materials remain cache-owned. */
export interface CarBodyCreationOptions {
  preserveNativeWheels?: boolean;
  /** The asset is already wheel-free and aligned in car-local meters. */
  prealignedBody?: boolean;
}

export async function createCarBody(
  carModel: CarModelEnrichment & { hasModel: boolean },
  solid: "wire" | "solid" | "hidden",
  modelOffsetX: number,
  hideModelWheels = false,
  options: CarBodyCreationOptions = {},
): Promise<CarBodyInstance> {
  const { scene } = await loadCarBodyModel(carModel.modelPath);
  const yawAlignment = options.prealignedBody ? 0 : canonicalModelYawAlignment(carModel.modelPath);
  const clone = scene.clone(true);
  const replacement =
    solid === "hidden"
      ? null
      : solid === "solid"
        ? new THREE.MeshStandardMaterial({
            color: THREE_COLORS.appTextDim,
            metalness: 0.7,
            roughness: 0.25,
            side: THREE.DoubleSide,
          })
        : new THREE.MeshBasicMaterial({
            color: THREE_COLORS.wireframeStructure,
            wireframe: true,
            transparent: true,
            opacity: 0.03,
          });
  const toRemove: THREE.Object3D[] = [];
  const ownedMaterials: THREE.Material[] = [];
  let retainedNativeWheelMeshes = 0;
  const customWheelMeshes = carModel.solidHiddenMeshes;
  clone.traverse((child) => {
    if (!(child as THREE.Mesh).isMesh) return;
    const mesh = child as THREE.Mesh;
    const skipClassify = options.prealignedBody || carModel.importedBody;
    const action = skipClassify ? (solid === "hidden" ? "remove" : solid) : classifyMesh(mesh.name, solid, hideModelWheels, carModel.solidHiddenMeshes);
    const meshNumber = action === "remove" && options.preserveNativeWheels ? parseInt(mesh.name.replace(/\D/g, ""), 10) : NaN;
    if (action === "remove" && options.preserveNativeWheels && (customWheelMeshes?.length ? customWheelMeshes.includes(meshNumber) : DEFAULT_HIDDEN_MESHES.has(meshNumber))) {
      retainedNativeWheelMeshes++;
      mesh.material = Array.isArray(mesh.material)
        ? mesh.material.map((material) => {
            const clone = material.clone();
            ownedMaterials.push(clone);
            return clone;
          })
        : (() => {
            const clone = (mesh.material as THREE.Material).clone();
            ownedMaterials.push(clone);
            return clone;
          })();
    } else if (action === "remove") toRemove.push(mesh);
    else if (carModel.importedBody && solid === "solid") {
      const original = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const materials = original.map(material => material.clone());
      ownedMaterials.push(...materials);
      mesh.material = Array.isArray(mesh.material) ? materials : materials[0]!;
    } else if (replacement) mesh.material = replacement;
  });
  for (const object of toRemove) object.parent?.remove(object);

  const root = new THREE.Group();
  root.userData.nativeWheelMeshCount = retainedNativeWheelMeshes;
  const fitTarget = options.prealignedBody ? root : new THREE.Group();
  function setFit(fit: CarModelEnrichment["bodyFit"]) {
    fitTarget.position.set(fit?.x ?? 0, fit?.y ?? 0, fit?.z ?? 0);
    fitTarget.rotation.set(THREE.MathUtils.degToRad(fit?.roll ?? 0), THREE.MathUtils.degToRad(fit?.yaw ?? 0), THREE.MathUtils.degToRad(fit?.pitch ?? 0), "YXZ");
    fitTarget.scale.setScalar(fit?.scale ?? 1);
  }
  setFit(carModel.bodyFit);
  if (options.prealignedBody) {
    root.add(clone);
  } else {
    const aligned = new THREE.Group();
    aligned.rotation.y = yawAlignment;
    root.add(fitTarget);
    fitTarget.add(aligned);
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = carModel.glbWheelbase
      ? (carModel.bodyWheelbase ?? carModel.halfWheelbase * 2) / carModel.glbWheelbase
      : carModel.useModelUnits ? 1 : carModel.bodyLength / Math.max(size.x, size.y, size.z);
    const offset = center.multiplyScalar(-scale);
    if (yawAlignment === 0) offset.x += modelOffsetX;
    const scaled = new THREE.Group();
    scaled.scale.setScalar(scale);
    scaled.position.set(offset.x, offset.y + 0.25 + (carModel.glbOffsetY ?? 0), offset.z + (carModel.glbOffsetZ ?? 0));
    scaled.add(clone);
    aligned.add(scaled);
  }
  let selected: string | null = null;
  let highlighted: THREE.Mesh[] = [];
  let originalMaterials: THREE.Material[] = [];
  let highlightMaterial: THREE.MeshBasicMaterial | null = null;
  function clearHighlight(): void {
    highlighted.forEach((mesh, index) => {
      if (mesh.material === highlightMaterial) mesh.material = originalMaterials[index];
    });
    highlightMaterial?.dispose();
    highlightMaterial = null;
    highlighted = [];
    originalMaterials = [];
  }
  return {
    root,
    refreshTheme() {
      replacement?.color.copy(solid === "solid" ? THREE_COLORS.appTextDim : THREE_COLORS.wireframeStructure);
    },
    setFit,
    select(mesh) {
      if (!mesh.isMesh) return;
      const num = parseInt(mesh.name.replace(/\D/g, ""), 10);
      const dimensions = new THREE.Vector3();
      new THREE.Box3().setFromObject(mesh).getSize(dimensions);
      console.log(`[CarBody] Clicked: ${mesh.name} (#${num}) [${dimensions.x.toFixed(2)} x ${dimensions.y.toFixed(2)} x ${dimensions.z.toFixed(2)}]`);
      const next = selected === mesh.name ? null : mesh.name;
      clearHighlight();
      selected = next;
      if (!next) return;
      clone.traverse((child) => {
        if ((child as THREE.Mesh).isMesh && child.name === next) highlighted.push(child as THREE.Mesh);
      });
      if (!highlighted.length) return;
      originalMaterials = highlighted.map((item) => item.material as THREE.Material);
      highlightMaterial = new THREE.MeshBasicMaterial({
        color: THREE_COLORS.wireframeAlert,
        transparent: true,
        opacity: 0.6,
      });
      for (const item of highlighted) item.material = highlightMaterial;
    },
    dispose() {
      clearHighlight();
      root.removeFromParent();
      ownedMaterials.forEach((material) => material.dispose());
      replacement?.dispose();
    },
  };
}

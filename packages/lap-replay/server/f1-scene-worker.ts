import { parentPort, workerData } from "node:worker_threads";
import { loadF1SceneGeometry } from "./f1-scene-geometry";
import { meshBounds } from "./f1-scene-resources";

const { common, variant } = workerData as { common: string; variant?: string };
const geometry = await loadF1SceneGeometry(common, variant);
const buffers = new Set<ArrayBuffer>();
for (const mesh of geometry.meshes) {
  buffers.add(mesh.positions.buffer as ArrayBuffer);
  buffers.add(mesh.indices.buffer as ArrayBuffer);
}
parentPort!.postMessage({ ...geometry, bounds: geometry.meshes.map(mesh => meshBounds(mesh.positions)) }, [...buffers]);

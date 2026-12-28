import { LMU_CELL_SIZE, type LmuVenue } from "./lmu-scene/venue";
import { surfaceClassList } from "./lmu-scene/surfaces";
import { packet, packetHeaders as headers, sceneError, type SceneResources } from "./scene-engine/packet";

const PLACEMENT_BYTES = 72;
const INVALID_RESOURCE = "Invalid Le Mans Ultimate scene resource";
const MISSING_RESOURCE = "Le Mans Ultimate scene resource not found";

function cellRecords(meshes: readonly number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(meshes.length * PLACEMENT_BYTES);
  const view = new DataView(bytes.buffer);
  meshes.forEach((mesh, i) => {
    const offset = i * PLACEMENT_BYTES;
    view.setUint32(offset, mesh, true);
    view.setUint32(offset + 4, 1, true);
    for (let diagonal = 0; diagonal < 16; diagonal += 5) view.setFloat32(offset + 8 + diagonal * 4, 1, true);
  });
  return bytes;
}

function cellResponse(cells: ReadonlyMap<string, number[]>, id: string): Response {
  if (id !== "base" && !/^-?\d+,-?\d+$/.test(id)) return sceneError(400, INVALID_RESOURCE);
  const cell = cells.get(id);
  return cell ? new Response(cellRecords(cell), { headers }) : sceneError(404, MISSING_RESOURCE);
}

function materialResponse(id: string): Response {
  const material = surfaceClassList[Number(id)];
  return material ? new Response(packet(() => ({ doubleSide: true, tint: material.tint })), { headers }) : sceneError(404, MISSING_RESOURCE);
}

function meshResponse(meshes: LmuVenue["meshes"], id: string): Response {
  const mesh = meshes[Number(id)];
  if (!mesh) return sceneError(404, MISSING_RESOURCE);
  return new Response(packet(append => ({
    positions: append(mesh.positions),
    indices: append(mesh.indices),
    indexBytes: mesh.indices.BYTES_PER_ELEMENT,
    groups: mesh.groups,
  })), { headers });
}

export function lmuSceneResources({ meshes, roadBounds }: LmuVenue): SceneResources {
  const cells = new Map<string, number[]>([["base", []]]);
  const cellBounds: SceneResources["directory"]["cellBounds"] = {};
  meshes.forEach(({ cell, bounds }, i) => {
    const members = cells.get(cell);
    if (members) members.push(i);
    else cells.set(cell, [i]);
    if (cell !== "base") cellBounds[cell] = bounds;
  });
  return {
    directory: { cellSize: LMU_CELL_SIZE, cells: [...cells.keys()], cellBounds, meshCount: meshes.length, placements: meshes.length, roadBounds },
    resource(kind, id) {
      if (kind === "cell") return cellResponse(cells, id);
      if (!/^(?:0|[1-9]\d*)$/.test(id)) return sceneError(400, INVALID_RESOURCE);
      if (kind === "material") return materialResponse(id);
      if (kind === "mesh") return meshResponse(meshes, id);
      return sceneError(400, INVALID_RESOURCE);
    },
  };
}

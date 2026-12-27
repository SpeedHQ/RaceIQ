/**
 * Decode every layout of an installed Le Mans Ultimate and report what the scene would show.
 * Run: bun packages/lap-replay/dev/lmu-scene-audit.ts [game folder]
 */
import { parseCollisionMesh } from "../server/lmu-scene/cbash";
import { lmuGameRoots, lmuLocationsDirectory } from "../server/lmu-scene/install";
import { lmuLayoutIndex } from "../server/lmu-scene/layouts";
import { readMasMember } from "../server/lmu-scene/mas";
import { classifySurface, surfaceClassList, surfaceClassNames } from "../server/lmu-scene/surfaces";
import { buildLmuVenue, type LmuVenueMesh } from "../server/lmu-scene/venue";

const locations = [...lmuGameRoots(process.argv[2])].map(lmuLocationsDirectory).find(path => path !== undefined);
if (!locations) throw new Error("Le Mans Ultimate is not installed");

function facesUp(positions: Float32Array, a: number, b: number, c: number): boolean {
  return (positions[b + 2]! - positions[a + 2]!) * (positions[c]! - positions[a]!) - (positions[b]! - positions[a]!) * (positions[c + 2]! - positions[a + 2]!) > 0;
}

function roadUpShare({ positions, indices, groups }: LmuVenueMesh): [up: number, total: number] {
  let up = 0, total = 0;
  for (const { start, count } of groups.filter(({ material }) => surfaceClassList[material]!.road)) {
    for (let i = start; i < start + count; i += 3) {
      if (facesUp(positions, indices[i]! * 3, indices[i + 1]! * 3, indices[i + 2]! * 3)) up++;
      total++;
    }
  }
  return [up, total];
}

const unknown = new Map<string, number>();
const classes = new Map<string, Set<string>>();
let failures = 0;
const { byId, byTrackName } = lmuLayoutIndex(locations);
for (const { id, archive, collision } of byId.values()) {
  const started = performance.now();
  try {
    const mesh = parseCollisionMesh(readMasMember(archive, collision));
    const venue = buildLmuVenue(mesh);
    const elapsed = performance.now() - started;
    for (const { material } of mesh.surfaces) {
      const name = surfaceClassNames[classifySurface(material)]!;
      if (name === "other") unknown.set(material, (unknown.get(material) ?? 0) + 1);
      let members = classes.get(name);
      if (!members) classes.set(name, members = new Set());
      members.add(material);
    }
    const [up, total] = venue.meshes.map(roadUpShare).reduce((sum, item) => [sum[0] + item[0], sum[1] + item[1]], [0, 0]);
    const bytes = venue.meshes.reduce((sum, item) => sum + item.positions.byteLength + item.indices.byteLength, 0);
    console.log(`${id}: ${mesh.triangleCount} triangles, ${venue.meshes.length} meshes, ${(bytes / 1e6).toFixed(1)} MB, ${Math.round(elapsed)} ms, road facing up ${(100 * up / total).toFixed(1)}%`);
  } catch (error) {
    failures++;
    console.error(`${id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(`${byId.size} layouts, ${failures} failed; track names shared by several layouts: ${[...byTrackName].filter(([, layout]) => !layout).map(([name]) => name).join(", ") || "none"}`);
if (process.argv.includes("--surfaces")) for (const [name, members] of classes) console.log(`${name}: ${[...members].sort().join(" ")}`);
console.log(`Unclassified surfaces: ${[...unknown.keys()].sort().join(" ") || "none"}`);
if (failures) process.exitCode = 1;

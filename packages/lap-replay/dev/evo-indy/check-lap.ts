// Independent geometry check: the reference spline is never used to generate the scene.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const [archive, readerDir] = process.argv.slice(2);
if (!archive || !readerDir) throw new Error("Usage: bun check-lap.ts <content.kspkg> <SpeedHQ ac-evo source directory>");
// The user supplies a separate SpeedHQ checkout, not a workspace dependency.
const { Kspkg } = await import(pathToFileURL(resolve(readerDir, "kspkg.ts")).href);
const { parseAiSpline } = await import(pathToFileURL(resolve(readerDir, "aispline.ts")).href);
const pkg = Kspkg.open(archive);
type Point = { x: number; y: number; z: number };
const points: Point[] = (() => { try { return parseAiSpline(pkg.readFile("content\\tracks\\brands_hatch\\layouts\\layout_indy.ideal_line.aisplinedata")); } finally { pkg.close(); } })();
const base = `http://127.0.0.1:${process.env.PORT ?? 4398}`;
const venue: {cellSize:number; cells:string[]} = await (await fetch(base + "/venue")).json();
const available = new Set(venue.cells);
const nearLap = new Set(["base"]);
for (const p of points) {
  const x = Math.floor(p.x / venue.cellSize), z = Math.floor(p.z / venue.cellSize);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const id = `${x+dx},${z+dz}`;
    if (available.has(id)) nearLap.add(id);
  }
}
type Span = [number, number];
type Group = {start:number; count:number; material:number; materialPath:string};
type Road = {verts:Float32Array; idx:Uint32Array; road:Group[]};
const meshes = new Map<number, Road | null>(), textured = new Map<number, boolean>();
async function roadMesh(id: number) {
  if (meshes.has(id)) return meshes.get(id);
  const response = await fetch(`${base}/mesh/${id}`);
  if (!response.ok) throw Error(`Mesh ${id}: ${response.status}`);
  const bytes = await response.arrayBuffer(), n = new DataView(bytes).getUint32(0, true);
  const offset = 4 + Math.ceil(n/4)*4;
  const meta: {groups:Group[]; positions:Span; indices:Span} = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,4,n)));
  const road = [];
  for (const group of meta.groups) {
    if (!/asph|tarmac|road|curb|kerb|concrete_green/i.test(group.materialPath)) continue;
    if (!textured.has(group.material)) {
      const res = await fetch(`${base}/material/${group.material}`);
      if (!res.ok) throw Error(`Material ${group.material}: ${res.status}`);
      const data = await res.arrayBuffer(), length = new DataView(data).getUint32(0, true);
      const material = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)));
      textured.set(group.material, Boolean(material.color));
    }
    if (textured.get(group.material)) road.push(group);
  }
  const result = road.length ? { road, verts: new Float32Array(bytes,offset+meta.positions[0],meta.positions[1]), idx: new Uint32Array(bytes,offset+meta.indices[0],meta.indices[1]) } : null;
  meshes.set(id,result);
  return result;
}
const found = new Uint8Array(points.length);
const grid = new Map<string, number[]>();
const cell = (v: number) => Math.floor(v / 12);
points.forEach((p, i) => {
  const key = `${cell(p.x)},${cell(p.z)}`;
  if (!grid.has(key)) grid.set(key, []);
  grid.get(key)!.push(i);
});
function intersect({road, verts, idx}: Road, m: Float32Array) {
  const world = new Float32Array(verts.length);
  for (let i = 0; i < verts.length; i += 3) for (let j = 0; j < 3; j++) {
    world[i+j] = m[j]*verts[i]! + m[4+j]*verts[i+1]! + m[8+j]*verts[i+2]! + m[12+j];
  }
  for (const g of road) for (let t = g.start; t < g.start + g.count; t += 3) {
    const a = idx[t]! * 3, b = idx[t+1]! * 3, c = idx[t+2]! * 3;
    const x = world[a]!, z = world[a+2]!, bx = world[b]!-x, bz = world[b+2]!-z, cx = world[c]!-x, cz = world[c+2]!-z;
    const det = bx*cz - bz*cx;
    if (Math.abs(det) < 1e-8) continue;
    for (let gx = cell(x+Math.min(0,bx,cx)); gx <= cell(x+Math.max(0,bx,cx)); gx++) {
      for (let gz = cell(z+Math.min(0,bz,cz)); gz <= cell(z+Math.max(0,bz,cz)); gz++) {
        const bucket = grid.get(`${gx},${gz}`);
        if (!bucket) continue;
        for (const i of bucket) {
          if (found[i]) continue;
          const p = points[i]!, dx = p.x-x, dz = p.z-z;
          const u = (dx*cz-dz*cx)/det, v = (bx*dz-bz*dx)/det;
          if (u < 0 || v < 0 || u+v > 1) continue;
          const y = world[a+1]!*(1-u-v) + world[b+1]!*u + world[c+1]!*v;
          if (Math.abs(y-p.y) <= 2) found[i] = 1;
        }
      }
    }
  }
}
for (const cellId of nearLap) {
  const response = await fetch(`${base}/cell/${cellId}`);
  if (!response.ok) throw Error(`Cell ${cellId}: ${response.status}`);
  const bytes = await response.arrayBuffer(), view = new DataView(bytes);
  for (let at = 0; at < bytes.byteLength;) {
    const id = view.getUint32(at,true), count = view.getUint32(at+4,true);
    at += 8;
    const mesh = await roadMesh(id);
    if (mesh) for (let i=0; i<count; i++) intersect(mesh,new Float32Array(bytes, at+i*64, 16));
    at += count*64;
  }
  if (found.every(hit => hit === 1)) break;
}
const hits = found.reduce((a,b) => a+b, 0);
console.log(`${hits}/${points.length} Indy ideal-line points intersect served textured road or kerb triangles within 2 m elevation.`);
if (!points.length || hits !== points.length) throw new Error(`Missing reference points: ${Array.from(found.keys()).filter(i => !found[i]).slice(0,20)}`);

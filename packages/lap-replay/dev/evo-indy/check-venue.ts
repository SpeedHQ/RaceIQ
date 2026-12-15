// Exercise the same indexed resources as the browser, including cells outside the starting view.
import assert from "node:assert/strict";

const base = `http://127.0.0.1:${process.env.PORT ?? 4398}`;
async function response(path: string) {
  const result = await fetch(base + path);
  assert.equal(result.status, 200, `${path}: ${result.status}`);
  return result;
}
async function packet<T>(path: string): Promise<T> {
  const bytes = await (await response(path)).arrayBuffer();
  const size = new DataView(bytes).getUint32(0, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, size)));
}
const venue: { cells: string[]; placements: number; meshCount: number } = await (await response('/venue')).json();
const markerMaterials = new Set<string>();
const meshes = new Set<number>(), materials = new Map<number, string>();
let placements = 0, groups = 0;
for (const cell of venue.cells) {
  const data = new DataView(await (await response(`/cell/${cell}`)).arrayBuffer());
  let at = 0;
  while (at < data.byteLength) {
    const id = data.getUint32(at, true), count = data.getUint32(at + 4, true);
    assert(id < venue.meshCount && count > 0, cell);
    meshes.add(id);
    placements += count;
    at += 8 + count * 64;
  }
  assert.equal(at, data.byteLength, cell);
}
assert.equal(placements, venue.placements);
assert.equal(meshes.size, venue.meshCount);
for (const id of meshes) {
  const mesh = await packet<{path:string; indices:[number,number]; groups:{start:number; count:number; material:number; materialPath:string}[]}>(`/mesh/${id}`);
  assert(!/\/npc_characters\/(?:marshall|pitlane_crew|spectartors_etc)\/|\/low\/grass\/(?:dallis_grass|tracks_terrain_vegetation\/grass_2)\//i.test(mesh.path), mesh.path);
  let at = 0;
  for (const g of mesh.groups.toSorted((a,b) => a.start-b.start)) {
    assert.equal(g.start, at, `${mesh.path}: uncovered or overlapping index range`);
    assert(g.count > 0 && g.count % 3 === 0, mesh.path);
    at += g.count;
    materials.set(g.material, g.materialPath);
    if (/[/\\](?:brake_main|brake_polel|dist_[123])\.mesh$/i.test(mesh.path)) markerMaterials.add(g.materialPath);
    groups++;
  }
  assert.equal(at, mesh.indices[1], mesh.path);
}
for (const name of ["brake_sign", "dist", "grail_tess"]) {
  assert([...markerMaterials].some(path => path.replaceAll("\\","/").toLowerCase().endsWith(`/${name}.material`)), `Missing braking reference: ${name}`);
}
const noColor: string[] = [];
for (const [id,path] of materials) {
  const material = await packet<{color?:unknown;unavailable?:string;bindings?:{status:string}[]}>(`/material/${id}`);
  assert(!material.unavailable, path);
  if (markerMaterials.has(path)) assert(material.color, `Untextured braking reference: ${path}`);
  assert(!material.bindings?.some(b=>b.status === 'unsupported-texture'), path);
  if (!material.color) noColor.push(path);
}
console.log(`${venue.cells.length} cells; ${placements} placements; ${meshes.size} meshes; ${groups} complete index ranges; ${materials.size} served materials.`);
console.log(`${noColor.length} materials without a decoded base-color texture:`, noColor.join('\n'));

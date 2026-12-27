import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { decodeDirectory, FILE_TYPE_KEYS } from "../../server/lmu-scene/mas";

/** Corners in the game's own frame, before the scene negates Z. */
type Corner = readonly [x: number, y: number, z: number];
export interface FixtureSurface {
  material: string;
  triangles: readonly (readonly [Corner, Corner, Corner])[];
}

/** Corners go clockwise seen from above, or from the visible side of a wall. */
export function quad(a: Corner, b: Corner, c: Corner, d: Corner): FixtureSurface["triangles"] {
  return [[a, c, b], [a, d, c]];
}

export function collisionFixture(surfaces: readonly FixtureSurface[], version = 1238): Buffer {
  const header = Buffer.alloc(12 + (version >= 1238 ? 8 : 4));
  header.writeUInt32LE(version, 0);
  const count = Buffer.alloc(4);
  count.writeUInt32LE(surfaces.length);
  const names = Buffer.from(surfaces.map(({ material }) => `${material}\0${material}.GMT\0${material}\0`).join(""), "latin1");
  const all = surfaces.flatMap(({ triangles }, surface) => triangles.map(corners => ({ surface, corners })));
  const triangles = Buffer.alloc(4 + all.length * 24 + 4);
  const vertices = Buffer.alloc(all.length * 3 * 54);
  triangles.writeUInt32LE(all.length);
  all.forEach(({ surface, corners }, i) => {
    corners.forEach((corner, k) => {
      triangles.writeUInt32LE(i * 3 + k, 4 + i * 24 + k * 4);
      corner.forEach((value, axis) => vertices.writeDoubleLE(value, (i * 3 + k) * 54 + axis * 8));
    });
    triangles.writeUInt32LE(surface, 4 + i * 24 + 16);
  });
  triangles.writeUInt32LE(all.length * 3, 4 + all.length * 24);
  return Buffer.concat([header, count, names, triangles, vertices]);
}

export function masFixture(members: Readonly<Record<string, Buffer>>): Buffer {
  const entries = Object.entries(members).map(([name, bytes]) => ({ name, size: bytes.length, stored: deflateSync(bytes) }));
  const directory = Buffer.alloc(12 + entries.length * 256);
  directory.writeUInt32LE(entries.length, 4);
  entries.forEach(({ name, size, stored }, i) => {
    directory.write(name, 16 + i * 256, "latin1");
    directory.writeUInt32LE(size, 252 + i * 256);
    directory.writeUInt32LE(stored.length, 260 + i * 256);
  });
  const header = Buffer.alloc(124);
  header.write("LMU100_MAS_2.90", "latin1");
  FILE_TYPE_KEYS.forEach((key, i) => { header[i]! ^= key >> 1; });
  header.writeUInt32LE(7, 16);
  header.writeUInt32LE(99, 20);
  header.writeUInt32LE(directory.length, 120);
  return Buffer.concat([header, decodeDirectory(directory, [7, 99]), ...entries.map(({ stored }) => stored)]);
}

/** Write one layout archive, plus the executable that marks the folder as an LMU installation. */
export function writeLmuLayout(root: string, trackId: string, archive: Buffer | FixtureSurface[], version = "1.0"): void {
  const [location, layout] = trackId.split("/") as [string, string];
  const folder = join(root, "Installed", "Locations", location, version);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(root, "Le Mans Ultimate.exe"), "marker");
  writeFileSync(join(folder, `layout_${layout}.mas`), Buffer.isBuffer(archive) ? archive : masFixture({ [`${layout}.cbash`]: collisionFixture(archive) }));
}

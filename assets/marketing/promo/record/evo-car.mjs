// Run with Bun where Assetto Corsa EVO is installed: unpacks the Porsche 992 GT3 R into plain meshes for setup-car.mjs. Game files stay in tmp/.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { openEvoSceneArchive } from "../../../../packages/lap-replay/server/evo-scene-install.ts";
import { evoCarGlb } from "../../../../packages/lap-replay/server/evo-scene/car-glb.ts";
import { decodeMesh } from "../../../../packages/lap-replay/server/evo-scene/mesh.ts";

const car = "porsche_992_gt3_r_rennsport", meshes = `content\\cars\\ks_${car}\\meshes\\porsche_992_gt3_rennsport_`;
const out = `${process.env.PROMO_WORK ?? resolve(import.meta.dirname, "../../../../tmp/promo/work")}/car`;
mkdirSync(out, { recursive: true });
const archive = openEvoSceneArchive(process.env.AC_EVO_KSPKG), parts = {};
for (const name of ["exterior", "rim_lf", "rim_rf", "rim_lr", "rim_rr"]) {
  const { positions, indices, groups } = decodeMesh(archive.read(`${meshes}${name}.mesh`));
  for (const [kind, data] of [["positions", positions], ["indices", indices]]) writeFileSync(`${out}/${name}.${kind}`, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  parts[name] = { index: indices.BYTES_PER_ELEMENT, position: positions.constructor.name, groups };
}
const glb = evoCarGlb(archive, car), { scenes, nodes } = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
writeFileSync(`${out}/car.json`, JSON.stringify({ chassis: scenes[0].extras.installedChassis, translation: nodes[0].translation, parts }));
console.log("unpacked", Object.keys(parts).join(" "));

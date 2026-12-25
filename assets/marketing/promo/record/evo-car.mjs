// Run with Bun: unpacks one installed Assetto Corsa EVO car into plain mesh files for setup-car.mjs. Game files stay in tmp/.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { openEvoSceneArchive } from "../../../../packages/lap-replay/server/evo-scene-install.ts";
import { decodeMesh, meshBounds } from "../../../../packages/lap-replay/server/evo-scene/mesh.ts";

const root = "content\\cars\\ks_porsche_992_gt3_r_rennsport\\", out = `${process.env.PROMO_WORK ?? resolve(import.meta.dirname, "../../../../tmp/promo/work")}/car`;
const archive = openEvoSceneArchive(process.env.AC_EVO_KSPKG), names = archive.entries.map(e => e.path);
if (process.argv[2] === "list") {
  console.log(names.filter(n => /^content.cars.ks_porsche_99[^.]*$/i.test(n) && n.split("\\").length === 3).join(" "));
  for (const n of names.filter(n => n.toLowerCase().startsWith(process.argv[3] ?? root) && /\.mesh$/i.test(n))) { try { const m = decodeMesh(archive.read(n)); console.log(n.split("\\").slice(3).join("/"), m.indices.length / 3, meshBounds(archive.read(n)).map(v => v.toFixed(2)).join(","), m.groups.length); } catch (e) { console.log(n, "ERR", e.message); } }
}

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Capture folder timestamps describe acquisition; training and recovery change file mtimes later.
export function latestIndyRecording(library = join(homedir(), "Videos", "RaceIQ Splats")) {
  if (!existsSync(library)) return;
  const dirs = readdirSync(library, { withFileTypes: true }).filter(d => d.isDirectory() && /\d{8}-\d{6}$/.test(d.name));
  dirs.sort((a, b) => b.name.slice(-15).localeCompare(a.name.slice(-15)));
  for (const { name } of dirs) {
    const session = join(library, name, "session.json"), poses = join(library, name, "poses.csv");
    if (!existsSync(session) || !existsSync(poses)) continue;
    const meta = JSON.parse(readFileSync(session, "utf8"));
    if (meta.track !== "Brands Hatch" || meta.layout !== "Indy") continue;
    const [header, ...lines] = readFileSync(poses, "utf8").trim().split(/\r?\n/);
    if (header?.split(",").slice(0,4).join(",") !== "epoch_s,x,y,z" || lines.length < 2) continue;
    const samples = new Float32Array(lines.length * 4);
    let start = 0;
    for (let i = 0; i < lines.length; i++) {
      const row = lines[i]!.split(",", 4);
      if (row.length !== 4 || row.some(v => v.trim() === "" || !Number.isFinite(Number(v)))) throw new Error(`Invalid coordinates in ${name}, row ${i + 2}`);
      const [epoch, x, y, z] = row.map(Number) as [number, number, number, number];
      if (i === 0) start = epoch;
      const at = i * 4;
      samples[at] = epoch - start;
      if (i && samples[at]! <= samples[at - 4]!) throw new Error(`Unordered timestamps in ${name}, row ${i + 2}`);
      samples[at+1] = x; samples[at+2] = y; samples[at+3] = z;
    }
    return { name, samples };
  }
}

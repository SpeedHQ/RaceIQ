/**
 * Diagnostic: read AC Evo v2 lap recording and dump PHYSICS struct values
 * at frame ~12000 using ACC struct offsets.
 *
 * Format v2: 16-byte header, then frames of [type:u8][size:u32LE][data:size bytes]
 * type=0 → physics (800 bytes)
 */

import { readFileSync } from "node:fs";
import { PHYSICS } from "@raceiq/capture-formats/ac-evo/structs";

const HEADER_SIZE = 16;

const { SIZE: PHYSICS_SIZE, ...FIELDS } = PHYSICS;

const BIN_PATH = "C:/Users/acoop/Documents/GitHub/RaceIQ/test/artifacts/sessions/ac-evo-2026-04-14T13-22-58-048Z.bin";

const buf = readFileSync(BIN_PATH);
console.log(`File size: ${buf.length} bytes`);

// Parse header (16 bytes)
// Bytes 0-3: magic/version, 4-7: game, 8-11: count or something, 12-15: ?
const magic = buf.readUInt32LE(0);
const version = buf.readUInt32LE(4);
const frameCount = buf.readUInt32LE(8);
const reserved = buf.readUInt32LE(12);
console.log(`Header: magic=0x${magic.toString(16)} version=${version} frameCount=${frameCount} reserved=${reserved}`);

// Parse all frames, collect physics (type=0) frames

const physicsFrames: Buffer[] = [];
let pos = HEADER_SIZE;
let totalFrames = 0;

while (pos < buf.length) {
  if (pos + 5 > buf.length) break;
  const type = buf[pos];
  const size = buf.readUInt32LE(pos + 1);
  pos += 5;
  if (pos + size > buf.length) break;
  const data = buf.slice(pos, pos + size);
  pos += size;
  totalFrames++;
  if (type === 0) {
    physicsFrames.push(data);
  }
}

console.log(`Total frames parsed: ${totalFrames}, physics frames: ${physicsFrames.length}`);

// Pick frame ~12000 (or nearest available)
const targetIdx = Math.min(12000, physicsFrames.length - 1);
const frame = physicsFrames[targetIdx];
console.log(`\nUsing physics frame index: ${targetIdx} (data size: ${frame.length} bytes)`);

if (frame.length < PHYSICS_SIZE) {
  console.warn(`WARNING: frame size ${frame.length} < expected ${PHYSICS_SIZE}`);
}

const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);

function readField(offset: number, type: "f32" | "i32"): number {
  if (offset + 4 > frame.length) return NaN;
  if (type === "f32") return view.getFloat32(offset, true);
  return view.getInt32(offset, true);
}

console.log(`\n=== PHYSICS FIELD VALUES AT FRAME ${targetIdx} ===`);
console.log("Field                    Offset  Type   Value");
console.log("─".repeat(60));

const KEY_FIELDS = new Set([
  "gas","brake","steerAngle","speedKmh","rpms","gear","fuel",
  "heading","pitch","roll",
  "tyreTempFL","tyreTempFR","tyreTempRL","tyreTempRR",
  "tyreCoreFL","tyreCoreFR","tyreCoreRL","tyreCoreRR",
  "tyrePressureFL","tyrePressureFR","tyrePressureRL","tyrePressureRR",
  "tc","abs","brakeBias","waterTemp","currentMaxRpm",
  "suspTravelFL","suspTravelFR","suspTravelRL","suspTravelRR",
]);

for (const [name, { offset, type }] of Object.entries(FIELDS)) {
  const val = readField(offset, type);
  const star = KEY_FIELDS.has(name) ? " ★" : "";
  console.log(`${name.padEnd(24)} ${String(offset).padStart(5)}  ${type}  ${val.toFixed(4)}${star}`);
}

// Scan all f32 offsets 0..796 step 4, check which are always-zero across ALL physics frames
console.log("\n=== ALWAYS-ZERO SCAN (all physics frames) ===");
// Collect all frame DataViews
const allViews = physicsFrames.map(f => new DataView(f.buffer, f.byteOffset, f.byteLength));

const alwaysZero: number[] = [];
const hasData: number[] = [];

for (let off = 0; off <= 796; off += 4) {
  let allZero = true;
  let _anyNonZero = false;
  for (const dv of allViews) {
    if (off + 4 > dv.byteLength) continue;
    const v = dv.getFloat32(off, true);
    if (v !== 0.0 && !Number.isNaN(v) && Number.isFinite(v)) {
      _anyNonZero = true;
      allZero = false;
      break;
    }
  }
  if (allZero) alwaysZero.push(off);
  else hasData.push(off);
}

console.log(`Offsets (f32) always zero across all frames: ${alwaysZero.length}`);
console.log("Always-zero offsets:", alwaysZero.join(", "));

// Map always-zero offsets back to named fields
const namedAlwaysZero: string[] = [];
const namedAlwaysZeroSet = new Set(alwaysZero);
for (const [name, { offset, type }] of Object.entries(FIELDS)) {
  if (type === "f32" && namedAlwaysZeroSet.has(offset)) {
    namedAlwaysZero.push(`${name} (offset ${offset})`);
  }
}
console.log("\nNamed PHYSICS fields that are always zero:");
for (const f of namedAlwaysZero) console.log("  ", f);

// Sanity check summary
console.log("\n=== SANITY CHECK SUMMARY ===");
const f = physicsFrames[targetIdx];
const dv = new DataView(f.buffer, f.byteOffset, f.byteLength);
const checks: [string, number, string, boolean][] = [
  ["gas",            dv.getFloat32(4, true),   "0–1",        (v => v >= 0 && v <= 1)(dv.getFloat32(4, true))],
  ["brake",          dv.getFloat32(8, true),   "0–1",        (v => v >= 0 && v <= 1)(dv.getFloat32(8, true))],
  ["steerAngle",     dv.getFloat32(24, true),  "-1–1",       (v => v >= -1 && v <= 1)(dv.getFloat32(24, true))],
  ["speedKmh",       dv.getFloat32(28, true),  "50–350",     (v => v >= 50 && v <= 350)(dv.getFloat32(28, true))],
  ["rpms",           dv.getInt32(20, true),    "3000–12000", (v => v >= 3000 && v <= 12000)(dv.getInt32(20, true))],
  ["gear",           dv.getInt32(16, true),    "2–8",        (v => v >= 2 && v <= 8)(dv.getInt32(16, true))],
  ["fuel",           dv.getFloat32(12, true),  "5–80",       (v => v >= 5 && v <= 80)(dv.getFloat32(12, true))],
  ["waterTemp",      dv.getFloat32(712, true), "60–120",     (v => v >= 60 && v <= 120)(dv.getFloat32(712, true))],
  ["tyreTempFL",     dv.getFloat32(696, true), "30–150",     (v => v >= 30 && v <= 150)(dv.getFloat32(696, true))],
  ["tyrePressureFL", dv.getFloat32(88, true),  "20–45",      (v => v >= 20 && v <= 45)(dv.getFloat32(88, true))],
  ["brakeBias",      dv.getFloat32(564, true), "0.45–0.75",  (v => v >= 0.45 && v <= 0.75)(dv.getFloat32(564, true))],
  ["currentMaxRpm",  dv.getInt32(588, true),   "6000–12000", (v => v >= 6000 && v <= 12000)(dv.getInt32(588, true))],
];
for (const [name, val, range, ok] of checks) {
  console.log(`  ${ok ? "OK" : "FAIL"} ${name.padEnd(20)} = ${typeof val === "number" ? val.toFixed(2) : val}  (expected ${range})`);
}

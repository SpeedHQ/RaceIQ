import * as session from "../packages/live-engineer-core/src/callouts/blocks/session";
import * as strategy from "../packages/live-engineer-core/src/callouts/blocks/strategy";
import * as car from "../packages/live-engineer-core/src/callouts/blocks/car-health";
import * as rc from "../packages/live-engineer-core/src/callouts/blocks/race-control";
import * as cond from "../packages/live-engineer-core/src/callouts/blocks/conditions";
import * as opp from "../packages/live-engineer-core/src/callouts/blocks/opponents";
import { GAME_CALLOUTS } from "../packages/live-engineer-core/src/callouts/games";
import { SOURCE_IDS } from "../packages/live-engineer-core/src/callouts/sources";
const typesText = await Bun.file("packages/shared/telemetry/catalog/generated/telemetry-catalog.types.ts").text();
const availBlock = typesText.slice(typesText.indexOf("TelemetryAvailableIdByGame = {"));
const AV: Record<string, Set<string>> = {};
for (const line of availBlock.split("\n").slice(1)) { const m = line.match(/^\s+"([^"]+)": (.*);$/); if (!m) break; AV[m[1]] = new Set([...m[2].matchAll(/"([^"]+)"/g)].map(x => x[1])); }
const blocks: [string, any][] = [];
for (const m of [session, strategy, car, rc, cond, opp]) for (const [k, v] of Object.entries(m)) if (v && typeof v === "object" && "event" in (v as any)) blocks.push([k, v]);
for (const [g, cells] of Object.entries(GAME_CALLOUTS as any)) for (const [e, c] of Object.entries(cells as any)) {
  if ((c as any).status !== "not-built" || g === "gt7") continue;
  const cands = blocks.filter(([, b]) => b.event === e).map(([n, b]) => (b.kind === "radar" ? `${n}[radar:${b.mode}]` : (()=>{const miss=[...b.requires, ...b.readiness].filter((i:string)=>!AV[g].has(i)); return `${n}${miss.length?"❌"+miss.join(","):"✅"}`})()));
  console.log(g, e, "::", cands.join("  ") || "NO BLOCK");
}

const pre = ["race.", "session.", "timing.", "engine.", "weather.", "aero.", "damage.", "identity.", "fuel."];
for (const g of ["fm-2023", "f1-2025", "lmu", "ams2", "gt7", "iracing"]) console.log("\n##", g, [...AV[g]].filter(i => pre.some(p => i.startsWith(p)) && !i.includes("competitor.") ).join(" "));

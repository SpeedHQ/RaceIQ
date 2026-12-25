import type { InValue } from "@libsql/client";
import { StintSummarySchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import type { HistoricalBaseline, MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { client } from "@raceiq/db";
import { z } from "zod";

const TotalsSchema = z.record(z.string(), z.unknown());
const WHEEL_LABELS = ["fl", "fr", "rl", "rr"] as const;

type BaselineSource = { summary: StintSummary; totals: Record<string, unknown> };
interface MetricSpec {
  version: string | null;
  label: HistoricalBaseline["evidence"][number]["metric"];
  totalsKey: string;
  unit: MetricRate["unit"];
  comparable(source: StintSummary): boolean;
  rate(source: StintSummary): MetricRate;
}

function fuelMetric(target: StintSummary): MetricSpec {
  const version = target.compatibility.fuelSemanticVersion;
  return { version, label: "fuel", totalsKey: "fuel", unit: target.fuelUnit === "L" ? "L/lap" : "tankFraction/lap",
    comparable: (source) => source.fuelUnit === target.fuelUnit && source.compatibility.fuelSemanticVersion === version,
    rate: (source) => source.fuel };
}

function tireMetric(target: StintSummary, wheel: number): MetricSpec {
  const version = target.compatibility.tireSemanticVersions[wheel];
  return { version, label: WHEEL_LABELS[wheel], totalsKey: `tire${wheel}`, unit: "wearFraction/lap",
    comparable: (source) => source.compounds[wheel] === target.compounds[wheel] && source.compatibility.tireSemanticVersions[wheel] === version,
    rate: (source) => source.tires[wheel] };
}

function historicalRate(spec: MetricSpec, sources: readonly BaselineSource[], evidence: HistoricalBaseline["evidence"]): MetricRate {
  let sum = 0;
  let count = 0;
  if (spec.version != null) for (const { summary: source, totals } of sources) {
    const rate = spec.rate(source);
    const numerator = totals[spec.totalsKey];
    if (!spec.comparable(source) || rate.value == null || rate.eligibleLaps === 0) continue;
    if (typeof numerator !== "number" || !Number.isFinite(numerator)) continue;
    sum += numerator;
    count += rate.eligibleLaps;
    evidence.push({ metric: spec.label, sessionId: source.sessionId, stintId: source.id, eligibleLaps: rate.eligibleLaps, endedAt: source.endedAt! });
  }
  if (count === 0) return { value: null, unit: spec.unit, eligibleLaps: 0, source: null, provisional: false, unavailableReason: "no-compatible-history" };
  return { value: sum / count, unit: spec.unit, eligibleLaps: count, source: "history", provisional: false, unavailableReason: null };
}

/** Compatibility and eligibility are filtered in SQLite before the shared latest-20 bound. */
export async function getStrategyBaseline(target: StintSummary): Promise<HistoricalBaseline> {
  const tx = await client.transaction("read");
  try {
    const args: InValue[] = [target.driverKey, target.gameId, target.trackId, target.carId, target.compatibility.setupKey, target.gameId, target.trackId, target.carId, target.id];
    let piFilter = "";
    if (target.gameId === "fm-2023") {
      piFilter = "AND json_extract(s.payload, '$.pi') = ?";
      args.push(target.pi);
    }
    const predicates: string[] = [];
    const fuelVersion = target.compatibility.fuelSemanticVersion;
    if (fuelVersion != null) {
      predicates.push("(json_extract(s.payload, '$.fuelUnit') = ? AND json_extract(s.payload, '$.compatibility.fuelSemanticVersion') = ? AND json_extract(s.payload, '$.fuel.eligibleLaps') > 0)");
      args.push(target.fuelUnit, fuelVersion);
    }
    for (let wheel = 0; wheel < 4; wheel++) {
      const version = target.compatibility.tireSemanticVersions[wheel];
      if (version == null) continue;
      predicates.push(`(json_extract(s.payload, '$.compatibility.tireSemanticVersions[${wheel}]') = ? AND json_extract(s.payload, '$.compounds[${wheel}]') IS ? AND json_extract(s.payload, '$.tires[${wheel}].eligibleLaps') > 0)`);
      args.push(version, target.compounds[wheel]);
    }
    const result = target.carId === "" || target.trackId === "" ? { rows: [] } : await tx.execute({
      sql: `SELECT s.payload, s.totals FROM strategy_stints s JOIN sessions ON sessions.id = s.session_id
        WHERE s.driver_key = ? AND s.status IN ('completed','interrupted')
          AND json_extract(s.payload, '$.gameId') = ? AND json_extract(s.payload, '$.trackId') = ? AND json_extract(s.payload, '$.carId') = ?
          AND json_extract(s.payload, '$.compatibility.setupKey') IS ?
          AND sessions.game_id = ? AND sessions.ownership = 'mine' AND sessions.track_id = ? AND sessions.car_id = ? AND s.id != ? ${piFilter}
          AND json_extract(s.payload, '$.endedAt') IS NOT NULL
          AND (${predicates.join(" OR ") || "0"})
        ORDER BY json_extract(s.payload, '$.endedAt') DESC, s.id DESC LIMIT 20`, args,
    });
    const sources = result.rows.map((row) => ({ summary: StintSummarySchema.parse(JSON.parse(String(row.payload))), totals: TotalsSchema.parse(JSON.parse(String(row.totals))) }));
    const revision = await tx.execute({ sql: "SELECT revision FROM strategy_history_revisions WHERE game_id = ? AND driver_key = ?", args: [target.gameId, target.driverKey] });
    const evidence: HistoricalBaseline["evidence"] = [];
    const fuel = historicalRate(fuelMetric(target), sources, evidence);
    const tires = [0, 1, 2, 3].map((wheel) => historicalRate(tireMetric(target, wheel), sources, evidence)) as HistoricalBaseline["tires"];
    const limitations: string[] = [];
    if (target.compatibility.setupKey == null) limitations.push("unknown-setup-key");
    if (target.compounds.some((compound) => compound == null)) limitations.push("unknown-tire-compound");
    if (target.compatibility.fuelSemanticVersion == null) limitations.push("unknown-fuel-semantic-version");
    if (target.compatibility.tireSemanticVersions.some((version) => version == null)) limitations.push("unknown-tire-semantic-version");
    const baseline: HistoricalBaseline = { fuel, tires, evidence, lastObservedAt: evidence.reduce<string | null>((latest, entry) => latest == null || entry.endedAt > latest ? entry.endedAt : latest, null), limitations, historyRevision: Number(revision.rows[0]?.revision ?? 0) };
    await tx.commit();
    return baseline;
  } catch (error) { await tx.rollback(); throw error; }
}

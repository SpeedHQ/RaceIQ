import { useState } from "react";
import type { ExperimentArmComparison, ExperimentVersion } from "../../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { useExperimentArmComparison } from "../../queries/experiments";

const SELECT_CLASS = "h-[34px] min-w-0 max-w-full rounded-full bg-app-card-raised px-3 text-app-detail text-app-text focus-visible:outline-2 focus-visible:outline-app-accent";

function fmt(value: number | null, unit: string): string {
  return value == null ? "—" : `${value.toFixed(3)} ${unit}`.trim();
}

function significanceLabel(significance: ExperimentArmComparison["significance"]): string {
  if (significance === "significant") return m.tunes_compare_significant();
  if (significance === "not-significant") return m.tunes_compare_not_significant();
  return m.tunes_compare_inconclusive();
}

function favouredLabel(data: ExperimentArmComparison): string | null {
  if (data.favours === "a") return data.a.label;
  if (data.favours === "b") return data.b.label;
  return null;
}

function deltaSuffix(data: ExperimentArmComparison): string {
  const ci = data.ci ? ` [${data.ci[0].toFixed(3)}, ${data.ci[1].toFixed(3)}]` : "";
  const p = data.pValue != null ? ` · p=${data.pValue.toFixed(3)}` : "";
  return ci + p;
}

function ComparisonResult({ data }: { data: ExperimentArmComparison }) {
  const favoured = favouredLabel(data);
  return (
    <div className="flex flex-col gap-1 text-app-detail text-app-text-muted">
      <div className="text-app-text">
        {significanceLabel(data.significance)}
        {data.significance === "significant" && favoured ? ` — ${m.tunes_compare_favours({ label: favoured })}` : ""}
      </div>
      <div className="tabular-nums">
        {data.a.label}: {fmt(data.a.mean, data.unit)} ({data.a.n}) · {data.b.label}: {fmt(data.b.mean, data.unit)} ({data.b.n})
      </div>
      <div className="tabular-nums">
        {m.tunes_compare_delta()}: {fmt(data.deltaMean, data.unit)}
        {deltaSuffix(data)}
      </div>
      {data.underpowered && <div className="text-status-warning">{m.tunes_compare_underpowered()}</div>}
      {data.reason && <div>{data.reason}</div>}
    </div>
  );
}

function ComparisonBody({ same, isError, isFetching, data }: { same: boolean; isError: boolean; isFetching: boolean; data: ExperimentArmComparison | undefined }) {
  if (same) return <div className="text-app-detail text-app-text-muted">{m.tunes_compare_pick_two()}</div>;
  if (isError) {
    return (
      <div role="alert" className="text-app-detail text-status-danger">
        {m.tunes_compare_error()}
      </div>
    );
  }
  if (data) return <ComparisonResult data={data} />;
  return isFetching ? <div className="text-app-detail text-app-text-muted">{m.tunes_comparing()}</div> : null;
}

/**
 * A/B significance between two versions of an experiment on lap time. Read-only:
 * `significance` says whether the difference is distinguishable from noise, not
 * whether the change was good — the verdict stays the driver's call.
 */
export function ArmComparisonPanel({ sessionId, tests }: { sessionId: number; tests: ExperimentVersion[] }) {
  const [pickedA, setPickedA] = useState<number | null>(null);
  const [pickedB, setPickedB] = useState<number | null>(null);
  const ids = new Set(tests.map((t) => t.id));
  // Default to the latest two versions; a stale pick (version since deleted) falls back too.
  const a = pickedA != null && ids.has(pickedA) ? pickedA : (tests[tests.length - 2]?.id ?? null);
  const b = pickedB != null && ids.has(pickedB) ? pickedB : (tests[tests.length - 1]?.id ?? null);
  const { data, isFetching, isError } = useExperimentArmComparison(sessionId, a, b);

  const options = tests.map((t) => (
    <option key={t.id} value={t.id}>
      {t.label}
    </option>
  ));

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={m.tunes_compare_version_a()} className={SELECT_CLASS} value={a ?? ""} onChange={(e) => setPickedA(Number(e.target.value))}>
          {options}
        </select>
        <span className="text-app-detail text-app-text-muted">vs</span>
        <select aria-label={m.tunes_compare_version_b()} className={SELECT_CLASS} value={b ?? ""} onChange={(e) => setPickedB(Number(e.target.value))}>
          {options}
        </select>
      </div>
      <ComparisonBody same={a === b} isError={isError} isFetching={isFetching} data={data} />
    </div>
  );
}

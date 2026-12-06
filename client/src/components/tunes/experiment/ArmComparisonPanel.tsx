import { m } from "@/paraglide/messages";
import { useState } from "react";
import { type ExperimentVersion, useExperimentArmComparison } from "@/hooks/experiments";

const SELECT_CLASS = "rounded border border-app-border bg-app-surface-alt/30 px-2 py-1 text-xs text-app-text";

function fmt(value: number | null, unit: string): string {
  return value == null ? "—" : `${value.toFixed(3)} ${unit}`.trim();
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
  const favoured = data?.favours === "a" ? data.a.label : data?.favours === "b" ? data.b.label : null;

  return (
    <div className="mx-2 mb-2 flex flex-col gap-2 rounded-lg border border-app-border p-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-app-caption uppercase tracking-wider text-app-text-muted">{m.tunes_compare_versions()}</span>
        <select aria-label={m.tunes_compare_version_a()} className={SELECT_CLASS} value={a ?? ""} onChange={(e) => setPickedA(Number(e.target.value))}>
          {options}
        </select>
        <span className="text-xs text-app-text-muted">vs</span>
        <select aria-label={m.tunes_compare_version_b()} className={SELECT_CLASS} value={b ?? ""} onChange={(e) => setPickedB(Number(e.target.value))}>
          {options}
        </select>
      </div>
      {a === b ? (
        <div className="text-xs text-app-text-dim">{m.tunes_compare_pick_two()}</div>
      ) : isError ? (
        <div role="alert" className="text-xs text-status-danger">
          {m.tunes_compare_error()}
        </div>
      ) : isFetching && !data ? (
        <div className="text-xs text-app-text-dim">{m.tunes_comparing()}</div>
      ) : data ? (
        <div className="flex flex-col gap-1 text-xs text-app-text-dim">
          <div className="text-app-text">
            {data.significance === "significant" ? m.tunes_compare_significant() : data.significance === "not-significant" ? m.tunes_compare_not_significant() : m.tunes_compare_inconclusive()}
            {data.significance === "significant" && favoured ? ` — ${m.tunes_compare_favours({ label: favoured })}` : ""}
          </div>
          <div className="font-mono tabular-nums">
            {data.a.label}: {fmt(data.a.mean, data.unit)} ({data.a.n}) · {data.b.label}: {fmt(data.b.mean, data.unit)} ({data.b.n})
          </div>
          <div className="font-mono tabular-nums">
            {m.tunes_compare_delta()}: {fmt(data.deltaMean, data.unit)}
            {data.ci ? ` [${data.ci[0].toFixed(3)}, ${data.ci[1].toFixed(3)}]` : ""}
            {data.pValue != null ? ` · p=${data.pValue.toFixed(3)}` : ""}
          </div>
          {data.underpowered && <div className="text-status-warning">{m.tunes_compare_underpowered()}</div>}
          {data.reason && <div>{data.reason}</div>}
        </div>
      ) : null}
    </div>
  );
}

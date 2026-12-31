import { m } from "@raceiq/client-platform/messages";
import { useMemo, useState } from "react";
import { detectCorners, ZONE_HALF_WIDTH } from "./detect-corners";
import { BRAKE_ACTIVE_THRESHOLD, THROTTLE_PICKUP_THRESHOLD } from "./input-analysis";
import type { TrackCorner } from "@raceiq/client-platform/hooks/track-queries";
import type { LapTrace } from "@raceiq/analysis-core/racing/laps/trace/types";
import { SetupRangeBar } from "@raceiq/client-ui/setup-range-bar";
import { Table, TableBody as TBody, TableCell as TD, TableHead as TH, TableHeader as THead, TableRow as TRow } from "@raceiq/client-ui/table";

interface SegmentLedgerProps {
  traces: LapTrace[];
  primaryLapId: number | null;
  cornerFracs: number[];
  corners: TrackCorner[];
  cursorFrac: number | null;
  onCursorFrac: (f: number | null) => void;
  /** Fired on row hover with the per-lap brake/throttle onset fracs for that
   *  corner (null on leave) — used to overlay points on the track map. */
  onHoverPoints?: (pts: { brake: number[]; throttle: number[] } | null) => void;
  /** Fired on row hover with corner's track span (null on leave). */
  onHoverRange?: (range: { startFrac: number; endFrac: number } | null) => void;
  /** Track-fraction scope from active telemetry zoom. */
  visibleRange?: { start: number; end: number } | null;
}

interface LedgerRow {
  corner: TrackCorner;
  frac: number;
  minSpeedBest: number | null;
  topSpeedBest: number | null;
  medianSpeedBest: number | null;
  deltaBest: number | null;
  brakeVarPct: number | null;
  throttleVarPct: number | null;
  brakeOnsets: number[];
  throttleOnsets: number[];
  dtLoss: number | null;
}

function zoneIndices(frac: Float32Array, cf: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < frac.length; i++) {
    if (Math.abs(frac[i] - cf) < ZONE_HALF_WIDTH) out.push(i);
  }
  return out;
}

function minOver(arr: Float32Array, idxs: number[]): number | null {
  if (idxs.length === 0) return null;
  let m = Number.POSITIVE_INFINITY;
  for (const i of idxs) if (arr[i] < m) m = arr[i];
  return Number.isFinite(m) ? m : null;
}

function maxOver(arr: Float32Array, idxs: number[]): number | null {
  if (idxs.length === 0) return null;
  let m = Number.NEGATIVE_INFINITY;
  for (const i of idxs) if (arr[i] > m) m = arr[i];
  return Number.isFinite(m) ? m : null;
}

function medianOver(arr: Float32Array, idxs: number[]): number | null {
  if (idxs.length === 0) return null;
  const vals = idxs.map((i) => arr[i]).sort((a, b) => a - b);
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

/** First index (within the zone) where brake exceeds a light threshold —
 *  approximates the driver's brake application point for that corner. */
function brakeOnsetFrac(trace: LapTrace, idxs: number[]): number | null {
  for (const i of idxs) if (trace.brake[i] > BRAKE_ACTIVE_THRESHOLD) return trace.frac[i];
  return null;
}

/** First index (within the zone) after the apex (min speed) where throttle is
 *  reapplied past a light threshold — approximates the driver's throttle
 *  pickup point for that corner. */
function throttleOnsetFrac(trace: LapTrace, idxs: number[]): number | null {
  if (idxs.length === 0) return null;
  let apexPos = 0;
  let minV = Number.POSITIVE_INFINITY;
  for (let k = 0; k < idxs.length; k++) {
    const v = trace.speedKmh[idxs[k]];
    if (v < minV) {
      minV = v;
      apexPos = k;
    }
  }
  for (let k = apexPos; k < idxs.length; k++) {
    const i = idxs[k];
    if (trace.throttle[i] > THROTTLE_PICKUP_THRESHOLD) return trace.frac[i];
  }
  return null;
}

function stdDev(vals: number[]): number | null {
  if (vals.length < 2) return null;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length;
  return Math.sqrt(variance);
}

function buildRows(traces: LapTrace[], primaryLapId: number | null, cornerFracs: number[], corners: TrackCorner[]): LedgerRow[] {
  if (traces.length === 0 || corners.length === 0) return [];
  const bestTrace = traces.find((t) => t.lapId === primaryLapId) ?? traces[0];
  const others = traces.filter((t) => t.lapId !== bestTrace.lapId && t.isValid);

  return corners.map((corner, i) => {
    const cf = cornerFracs[i] ?? 0;
    const idxs = zoneIndices(bestTrace.frac, cf);
    const minSpeedBest = minOver(bestTrace.speedKmh, idxs);
    const topSpeedBest = maxOver(bestTrace.speedKmh, idxs);
    const medianSpeedBest = medianOver(bestTrace.speedKmh, idxs);

    // Pick the "worst" other lap in this zone (largest cumulative time loss
    // vs the best lap across the zone) to drive the delta/verdict columns.
    let worst: LapTrace | null = null;
    let worstDt = Number.NEGATIVE_INFINITY;
    for (const t of others) {
      const oIdxs = zoneIndices(t.frac, cf);
      if (idxs.length < 2 || oIdxs.length < 2) continue;
      const bestSeg = bestTrace.timeS[idxs[idxs.length - 1]] - bestTrace.timeS[idxs[0]];
      const otherSeg = t.timeS[oIdxs[oIdxs.length - 1]] - t.timeS[oIdxs[0]];
      const dt = otherSeg - bestSeg;
      if (dt > worstDt) {
        worstDt = dt;
        worst = t;
      }
    }

    const deltaBest = worst ? (minOver(worst.speedKmh, zoneIndices(worst.frac, cf)) ?? 0) - (minSpeedBest ?? 0) : null;
    const dtLoss = worst && Number.isFinite(worstDt) ? worstDt : null;

    const onsets: number[] = [];
    for (const t of traces) {
      const f = brakeOnsetFrac(t, zoneIndices(t.frac, cf));
      if (f != null) onsets.push(f);
    }
    const brakeVarPct = onsets.length >= 2 ? (stdDev(onsets) ?? 0) * 100 : null;

    const tOnsets: number[] = [];
    for (const t of traces) {
      const f = throttleOnsetFrac(t, zoneIndices(t.frac, cf));
      if (f != null) tOnsets.push(f);
    }
    const throttleVarPct = tOnsets.length >= 2 ? (stdDev(tOnsets) ?? 0) * 100 : null;

    return { corner, frac: cf, minSpeedBest, topSpeedBest, medianSpeedBest, deltaBest, brakeVarPct, throttleVarPct, brakeOnsets: onsets, throttleOnsets: tOnsets, dtLoss };
  });
}

function deltaColor(dv: number | null): string {
  if (dv == null) return "text-app-text-dim";
  if (dv < -4) return "text-(--severity-critical)";
  if (dv < -1.5) return "text-(--severity-caution)";
  return "text-(--severity-nominal)";
}

function brakeVarColor(v: number | null): string {
  if (v == null) return "text-app-text-dim";
  if (v > 1.2) return "text-(--severity-critical)";
  if (v > 0.6) return "text-(--severity-caution)";
  return "text-(--severity-nominal)";
}

/**
 * Consistency score (0-100) for a corner zone, derived purely from how tightly
 * the driver repeats their brake and throttle application points across the
 * stint. Pace/time-loss deliberately plays no part: this column answers "did
 * you drive it the same way every lap", not "was it fast".
 *
 * Each variance figure is a percent-of-lap spread; 2%+ spread scores 0.
 */
const VAR_PCT_FOR_ZERO = 2;

function consistencyScore(brakeVarPct: number | null, throttleVarPct: number | null): number | null {
  const parts = [brakeVarPct, throttleVarPct].filter((v): v is number => v != null);
  if (parts.length === 0) return null;
  const mean = parts.reduce((a, b) => a + b, 0) / parts.length;
  return Math.max(0, Math.min(100, 100 * (1 - mean / VAR_PCT_FOR_ZERO)));
}

function Verdict({ brakeVarPct, throttleVarPct }: { brakeVarPct: number | null; throttleVarPct: number | null }) {
  const score = consistencyScore(brakeVarPct, throttleVarPct);
  if (score == null) {
    return <span className="text-app-caption text-app-text-dim">—</span>;
  }
  const tone =
    score >= 80
      ? "border-(--severity-nominal)/30 bg-(--severity-nominal)/10 text-(--severity-nominal)"
      : score >= 55
        ? "border-(--severity-caution)/30 bg-(--severity-caution)/10 text-(--severity-caution)"
        : "border-(--severity-critical)/30 bg-(--severity-critical)/10 text-(--severity-critical)";
  return <span className={`text-app-caption px-1.5 py-0.5 rounded-full border font-mono tabular-nums ${tone}`}>{score.toFixed(0)}</span>;
}

/**
 * Segment-by-segment ledger: focus/best lap min speed, spread vs the worst lap
 * in the stint, brake-point variance across the stint, an input sparkline for
 * the zone, estimated time loss, and a verdict pill. Uses track segment data
 * resolved for Track Focus.
 */
export function SegmentLedger({ traces, primaryLapId, cornerFracs, corners, cursorFrac, onCursorFrac, onHoverPoints, onHoverRange, visibleRange }: SegmentLedgerProps) {
  // When the track has no segment metadata, fall back to detecting apex zones
  // from the best lap's speed trace (as the mockup did from raw telemetry).
  const effective = useMemo(() => {
    if (corners.length > 0 || traces.length === 0) return { corners, fracs: cornerFracs };
    const bestTrace = traces.find((t) => t.lapId === primaryLapId) ?? traces[0];
    const detected = detectCorners(bestTrace);
    return { corners: detected.corners, fracs: detected.fracs };
  }, [traces, primaryLapId, cornerFracs, corners]);

  const rows = useMemo(() => buildRows(traces, primaryLapId, effective.fracs, effective.corners), [traces, primaryLapId, effective]);
  const scopedRows = useMemo(() => {
    if (!visibleRange) return rows;
    return rows.filter((row) => row.corner.distanceEnd >= visibleRange.start && row.corner.distanceStart <= visibleRange.end);
  }, [rows, visibleRange]);

  // Clicking a row pins its brake/throttle overlay on the track; hovering
  // another row previews it, and leaving falls back to the pinned corner
  // (or nothing). Clicking the pinned row again clears it.
  const [pinnedFrac, setPinnedFrac] = useState<number | null>(null);
  const pointsFor = (frac: number) => {
    const row = rows.find((r) => r.frac === frac);
    return row ? { brake: row.brakeOnsets, throttle: row.throttleOnsets } : null;
  };

  if (effective.corners.length === 0 || traces.length === 0) {
    return <div className="text-app-text-dim text-sm">{m.trackfocus_no_segments()}</div>;
  }

  return (
    <div className="space-y-2">
      <h2 className="text-app-subtext font-semibold text-app-text">{m.trackfocus_segment_ledger()}</h2>
        <Table className="w-full min-w-0 text-app-detail text-app-compact [&_th]:px-2 [&_th]:py-1.5 [&_td]:px-2 [&_td]:py-1.5 [&_tbody]:divide-y [&_tbody]:divide-app-border/40">
          <THead>
            <TRow className="border-b border-app-border">
              {["Segment", "Speed range", "Δ worst", "Brake pt var", "Throttle pt var", "Consistency"].map((h) => (
                <TH key={h} className="whitespace-nowrap px-2 py-1.5 text-left">
                  {h}
                </TH>
              ))}
            </TRow>
          </THead>
          <TBody>
            {scopedRows.map((r) => {
              const isActive = cursorFrac != null && Math.abs(cursorFrac - r.frac) < ZONE_HALF_WIDTH;
              return (
                <TRow
                  key={r.corner.index}
                  onClick={() => {
                    onCursorFrac(r.frac);
                    const nextPinned = pinnedFrac === r.frac ? null : r.frac;
                    setPinnedFrac(nextPinned);
                    onHoverRange?.(nextPinned == null ? null : { startFrac: r.corner.distanceStart, endFrac: r.corner.distanceEnd });
                  }}
                  onMouseEnter={() => {
                    onHoverPoints?.({ brake: r.brakeOnsets, throttle: r.throttleOnsets });
                    onHoverRange?.({ startFrac: r.corner.distanceStart, endFrac: r.corner.distanceEnd });
                  }}
                  onMouseLeave={() => {
                    onHoverPoints?.(pinnedFrac == null ? null : pointsFor(pinnedFrac));
                    const pinned = pinnedFrac == null ? null : rows.find((row) => row.frac === pinnedFrac);
                    onHoverRange?.(pinned ? { startFrac: pinned.corner.distanceStart, endFrac: pinned.corner.distanceEnd } : null);
                  }}
                  className={`group/row relative transition-colors ${pinnedFrac === r.frac || isActive ? "bg-app-accent/10" : "hover:bg-app-surface-hover/50"}`}
                >
                  <TD className="whitespace-nowrap px-2 py-1.5 font-semibold text-app-text">
                    {r.corner.label}
                  </TD>
                  <TD
                    className="px-2 py-1.5 text-app-text-secondary"
                    title={
                      r.minSpeedBest != null && r.medianSpeedBest != null && r.topSpeedBest != null
                        ? m.trackfocus_segment_speeds({ min: r.minSpeedBest.toFixed(0), median: r.medianSpeedBest.toFixed(0), max: r.topSpeedBest.toFixed(0) })
                        : undefined
                    }
                  >
                    {r.minSpeedBest != null && r.medianSpeedBest != null && r.topSpeedBest != null ? (
                      <div className="flex items-center gap-2">
                        <span className="w-8 text-right font-mono tabular-nums text-app-caption text-app-text-dim shrink-0">{r.minSpeedBest.toFixed(0)}</span>
                        <div className="w-32 shrink-0">
                          <SetupRangeBar min={r.minSpeedBest} max={r.topSpeedBest} median={r.medianSpeedBest} values={[r.minSpeedBest, r.medianSpeedBest, r.topSpeedBest]} showMedianLabel />
                        </div>
                        <span className="w-14 text-left font-mono tabular-nums text-app-caption text-app-text-dim shrink-0">{r.topSpeedBest.toFixed(0)} km/h</span>
                      </div>
                    ) : (
                      <span className="font-mono text-app-text">—</span>
                    )}
                  </TD>
                  <TD className="px-2 py-1.5 text-right font-mono tabular-nums text-app-text-secondary">
                    <span className={deltaColor(r.deltaBest)}>{r.deltaBest != null ? `${r.deltaBest >= 0 ? "+" : ""}${r.deltaBest.toFixed(1)}` : "—"}</span>
                  </TD>
                  <TD className="px-2 py-1.5 text-right font-mono tabular-nums text-app-text-secondary">
                    <span className={brakeVarColor(r.brakeVarPct)}>{r.brakeVarPct != null ? `±${r.brakeVarPct.toFixed(1)}%` : "—"}</span>
                  </TD>
                  <TD className="px-2 py-1.5 text-right font-mono tabular-nums text-app-text-secondary">
                    <span className={brakeVarColor(r.throttleVarPct)}>{r.throttleVarPct != null ? `±${r.throttleVarPct.toFixed(1)}%` : "—"}</span>
                  </TD>
                  <TD className="px-2 py-1.5 text-app-text-secondary">
                    <Verdict brakeVarPct={r.brakeVarPct} throttleVarPct={r.throttleVarPct} />
                  </TD>
                </TRow>
              );
            })}
          </TBody>
        </Table>
    </div>
  );
}

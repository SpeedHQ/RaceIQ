import type { LapMetrics } from "@raceiq/backend-core/lap-analysis/metrics";
import { LAP_METRICS_ALGO_VERSION } from "@raceiq/backend-core/lap-analysis/metrics";
import { STATIC_LAP_ANALYSIS_VERSION } from "@raceiq/backend-core/lap-analysis/insights";
import type { AnalystOutput } from "@raceiq/backend-core/ai/output-schema";
import { aiLanguageInstruction } from "@raceiq/shared/integrations/ai/language";
import type { PromptSectors } from "./analyst-prompt";
import type { SetupValidationContext } from "@raceiq/backend-core/ai/schemas";

export const lapEvidenceVersion = `5:${STATIC_LAP_ANALYSIS_VERSION}:${LAP_METRICS_ALGO_VERSION}`;

export interface LapEvidence {
  facts: Record<string, unknown>;
  critical: string[];
  detectorStatus: string;
  measured: Record<string, AnalystOutput["handling"][number]>;
}

export function buildLapEvidence(lap: { id: number; lapTime: number; isValid: boolean; lapNumber: number }, context: SetupValidationContext, metrics: LapMetrics | null, sectors?: PromptSectors): LapEvidence {
  const facts: Record<string, unknown> = {
    lap: { lapId: lap.id, raceLapNumber: lap.lapNumber, seconds: lap.lapTime, valid: lap.isValid, game: context.gameId, car: context.carModel, track: context.trackName },
  };
  if (context.setupSnapshot && typeof context.setupSnapshot === "object") {
    const controls = Object.entries(context.setupSnapshot).filter(([, value]) => typeof value === "number" && Number.isFinite(value));
    if (controls.length) facts.setup = Object.fromEntries(controls);
  }
  sectors?.times.forEach((seconds, i) => { facts[`sector-${i + 1}`] = { seconds, startFraction: sectors.sectorStarts[i] }; });
  for (const [i, segment] of (metrics?.segmentStats ?? []).entries()) {
    if (segment.type !== "corner" || !(segment.timeSec > 0)) continue;
    facts[`corner-${i + 1}`] = { name: segment.name, number: segment.number, seconds: segment.timeSec, minSpeedKmh: segment.stats.minSpeedDist == null ? undefined : Math.round(segment.stats.minSpeed), brakeOnLapM: segment.stats.brakeOnDist, fullThrottleLapM: segment.stats.fullThrottleDist };
  }
  const critical: string[] = [];
  const measured: LapEvidence["measured"] = {};
  for (const insight of metrics?.insights ?? []) {
    const { id, frameIndices, severity, label, detail, evidenceSource, timeLossS } = insight;
    const count = (insight.occurrencePackets ?? frameIndices).length;
    const key = `alert-${id}`;
    if (/^tire-(?:core-)?overheat-(?:FL|FR|RL|RR)$/.test(id) || id === "driving-abs-activation" || id === "driving-traction-control-activation" || id === "driving-low-pedal-window") {
      facts[key] = { severity, detail, count };
      measured[key] = { label, value: severity, assessment: severity === "critical" ? "critical" : "warning", detail: `${detail} [${key}]` };
      continue;
    }
    facts[key] = { severity, detail, label, count, evidenceSource, estimatedLossS: timeLossS };
    if (severity === "critical") critical.push(key);
  }
  if (metrics?.unavailableDetectors) facts.unavailableDetectors = metrics.unavailableDetectors;
  return { facts, critical, measured, detectorStatus: !metrics ? "unavailable" : metrics.insights.length ? "findings" : metrics.unavailableDetectors ? "no findings" : "no findings; per-channel coverage unknown" };
}

export function lapEvidencePrompt(evidence: LapEvidence, unit: string, temperatureUnit: string, language: string) {
  const facts = { ...evidence.facts, detectorStatus: evidence.detectorStatus };
  const required = evidence.critical.length ? ` Required findings: ${evidence.critical.join(", ")}.` : "";
  return `Report directly from these measurements. Square brackets are only for exact top-level citation keys. Cite the verdict and each detail, corner issue and setup symptom.${required} Give one justified experiment. Empty sections are valid. Only if essential, request alert occurrences, telemetry or racing-line evidence with read_report_windows, or synchronized driver inputs with get_lap_window. Never assign a corner from proximity, infer seconds lost from offset, add overlapping loss estimates, or assume an unavailable detector found nothing. Preserve inference qualifiers. RaceIQ displays tyre heat, aid intervention and longest low-pedal interval separately; don't repeat or contradict them. Use ${unit} units and °${temperatureUnit}. ${aiLanguageInstruction(language, { json: true })}\n${JSON.stringify(facts)}`;
}

export function attachMeasuredFindings(report: AnalystOutput, evidence: LapEvidence, lapId: number): AnalystOutput {
  const referencesMeasured = (text: string) => [...text.matchAll(/\[([^[\]]+)\]/g)].some(([, id]) => Object.hasOwn(evidence.measured, id));
  const keep = (item: Record<string, string>) => !Object.values(item).some(referencesMeasured);
  const verdict = referencesMeasured(report.verdict)
    ? Object.entries(evidence.measured).filter(([id]) => report.verdict.includes(`[${id}]`)).map(([, item]) => item.detail).join(" ")
    : report.verdict;
  const normalize = (text: string) => text.replaceAll(`[${lapId}]`, "[lap]");
  const warningDetails = Object.entries(evidence.facts).flatMap(([key, fact]) => {
    if (!key.startsWith("alert-") || key in evidence.measured || !fact || typeof fact !== "object" || !("severity" in fact) || fact.severity !== "warning" || !("detail" in fact) || typeof fact.detail !== "string") return [];
    const cited = `[${key}]`;
    if (verdict.includes(cited) || [...report.handling, ...report.pace, ...report.technique].some(item => keep(item) && item.detail.includes(cited))) return [];
    return [{ label: "label" in fact ? String(fact.label) : key.slice(6), assessment: "warning" as const, value: "warning", detail: `${fact.detail} ${cited}` }];
  });
  return {
    ...report, verdict: normalize(verdict),
    pace: report.pace.filter(keep).map(item => ({ ...item, detail: normalize(item.detail) })),
    handling: [...Object.values(evidence.measured).filter(item => item.value !== "info"), ...report.handling.filter(keep).map(item => ({ ...item, detail: normalize(item.detail) })), ...warningDetails],
    corners: report.corners.filter(keep).filter(item => [...item.issue.matchAll(/\[(corner-\d+)\]/g)].some(([, key]) => {
      const fact = evidence.facts[key];
      return fact && typeof fact === "object" && "name" in fact && fact.name === item.name;
    })).map(item => ({ ...item, issue: normalize(item.issue) })),
    technique: [...Object.values(evidence.measured).filter(item => item.value === "info").map(item => ({ tip: item.label, detail: item.detail })), ...report.technique.filter(keep).map(item => ({ ...item, detail: normalize(item.detail) }))],
    setup: report.setup.filter(keep).map(item => ({ ...item, symptom: normalize(item.symptom) })),
  };
}

export function hasGroundedReferences(report: AnalystOutput, evidence: LapEvidence) {
  const cited = new Set<string>();
  const observations = [report.verdict, ...report.pace.map(x => x.detail), ...report.handling.map(x => x.detail), ...report.corners.map(x => x.issue), ...report.technique.map(x => x.detail), ...report.setup.map(x => x.symptom)];
  for (const text of observations) {
    const refs = [...text.matchAll(/\[([^[\]]+)\]/g)];
    if (!refs.length) return false;
    for (const [, id] of refs) {
      if (id !== "detectorStatus" && !Object.hasOwn(evidence.facts, id) && !Object.hasOwn(evidence.measured, id)) return false;
      cited.add(id);
    }
  }
  return evidence.critical.every(id => cited.has(id));
}

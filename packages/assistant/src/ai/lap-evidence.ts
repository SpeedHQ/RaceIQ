import type { LapMetrics } from "@raceiq/backend-core/lap-analysis/metrics";
import { LAP_METRICS_ALGO_VERSION } from "@raceiq/backend-core/lap-analysis/metrics";
import { STATIC_LAP_ANALYSIS_VERSION } from "@raceiq/backend-core/lap-analysis/insights";
import type { AnalystOutput } from "@raceiq/backend-core/ai/output-schema";
import { aiLanguageInstruction } from "@raceiq/shared/integrations/ai/language";
import type { PromptSectors } from "./analyst-prompt";
import type { SetupValidationContext } from "@raceiq/backend-core/ai/schemas";

export const lapEvidenceVersion = `1:${STATIC_LAP_ANALYSIS_VERSION}:${LAP_METRICS_ALGO_VERSION}`;

export interface LapEvidence {
  facts: Record<string, unknown>;
  critical: string[];
  detectorStatus: string;
  measured: Record<string, AnalystOutput["handling"][number]>;
}

export function buildLapEvidence(lap: { lapTime: number; isValid: boolean; lapNumber: number; telemetry: readonly { DistanceTraveled: number }[] }, context: SetupValidationContext, metrics: LapMetrics | null, sectors?: PromptSectors): LapEvidence {
  const facts: Record<string, unknown> = {
    lap: { number: lap.lapNumber, seconds: lap.lapTime, valid: lap.isValid, game: context.gameId, car: context.carModel, track: context.trackName },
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
    const { id, frameIndices, severity, label, category, detail, evidenceSource, timeLossS } = insight;
    const distance = lap.telemetry[frameIndices[0]]?.DistanceTraveled - lap.telemetry[0]?.DistanceTraveled;
    const key = `alert-${id}`;
    if (/^tire-(?:core-)?overheat-(?:FL|FR|RL|RR)$/.test(id) || id === "driving-abs-activation" || id === "driving-traction-control-activation" || id === "driving-low-pedal-window") {
      measured[key] = { label, value: severity, assessment: severity === "critical" ? "critical" : "warning", detail: `${detail} [${key}]` };
      continue;
    }
    facts[key] = { detector: id, severity, label, category, detail, evidenceSource, estimatedLossS: timeLossS, firstLapM: Number.isFinite(distance) ? Math.round(distance) : undefined };
    if (severity === "critical") critical.push(key);
  }
  if (metrics?.unavailableDetectors) facts.unavailableDetectors = metrics.unavailableDetectors;
  return { facts, critical, measured, detectorStatus: !metrics ? "unavailable" : metrics.insights.length ? "findings" : metrics.unavailableDetectors ? "no findings" : "no findings; per-channel coverage unknown" };
}

export function lapEvidencePrompt(evidence: LapEvidence, unit: string, temperatureUnit: string, language: string) {
  const facts = { ...evidence.facts, detectorStatus: evidence.detectorStatus };
  const required = evidence.critical.length ? ` Required findings: ${evidence.critical.join(", ")}.` : "";
  return `Explain the supplied facts. Cite only the exact top-level keys below in square brackets, e.g. [lap], in the verdict and each detail, corner issue and setup symptom.${required} Give one justified next-lap experiment. Empty sections are valid. Only use supplied corner names. No comparison lap. Do not infer relative pace or causes from coincidence. Unavailable detectors did not assess the lap. Missing findings never prove clean driving. RaceIQ displays tyre heat, aid intervention and the longest low-pedal interval separately; do not diagnose or rule them out. Preserve inference qualifiers. Never add overlapping loss estimates. Use ${unit} units and °${temperatureUnit}. ${aiLanguageInstruction(language, { json: true })}\n${JSON.stringify(facts)}`;
}

export function attachMeasuredFindings(report: AnalystOutput, evidence: LapEvidence, lapId: number): AnalystOutput {
  const referencesMeasured = (text: string) => [...text.matchAll(/\[([^\[\]]+)\]/g)].some(([, id]) => Object.hasOwn(evidence.measured, id));
  const keep = (item: Record<string, string>) => !Object.values(item).some(referencesMeasured);
  const verdict = referencesMeasured(report.verdict)
    ? Object.entries(evidence.measured).filter(([id]) => report.verdict.includes(`[${id}]`)).map(([, item]) => item.detail).join(" ")
    : report.verdict;
  const normalize = (text: string) => text.replaceAll(`[${lapId}]`, "[lap]");
  return {
    ...report, verdict: normalize(verdict),
    pace: report.pace.filter(keep).map(item => ({ ...item, detail: normalize(item.detail) })),
    handling: [...Object.values(evidence.measured).filter(item => item.value !== "info"), ...report.handling.filter(keep).map(item => ({ ...item, detail: normalize(item.detail) }))],
    corners: report.corners.filter(keep).map(item => ({ ...item, issue: normalize(item.issue) })),
    technique: [...Object.values(evidence.measured).filter(item => item.value === "info").map(item => ({ tip: item.label, detail: item.detail })), ...report.technique.filter(keep).map(item => ({ ...item, detail: normalize(item.detail) }))],
    setup: report.setup.filter(keep).map(item => ({ ...item, symptom: normalize(item.symptom) })),
  };
}

export function hasGroundedReferences(report: AnalystOutput, evidence: LapEvidence) {
  const cited = new Set<string>();
  const observations = [report.verdict, ...report.pace.map(x => x.detail), ...report.handling.map(x => x.detail), ...report.corners.map(x => x.issue), ...report.technique.map(x => x.detail), ...report.setup.map(x => x.symptom)];
  for (const text of observations) {
    const refs = [...text.matchAll(/\[([^\[\]]+)\]/g)];
    if (!refs.length) return false;
    for (const [, id] of refs) {
      if (id !== "detectorStatus" && !Object.hasOwn(evidence.facts, id) && !Object.hasOwn(evidence.measured, id)) return false;
      cited.add(id);
    }
  }
  return evidence.critical.every(id => cited.has(id));
}

import type { LapMetrics } from "@raceiq/backend-core/lap-analysis/metrics";
import { LAP_METRICS_ALGO_VERSION } from "@raceiq/backend-core/lap-analysis/metrics";
import { STATIC_LAP_ANALYSIS_VERSION } from "@raceiq/backend-core/lap-analysis/insights";
import type { AnalystOutput } from "@raceiq/backend-core/ai/output-schema";
import { aiLanguageInstruction } from "@raceiq/shared/integrations/ai/language";
import type { PromptSectors } from "./analyst-prompt";
import type { SetupValidationContext } from "@raceiq/backend-core/ai/schemas";

export const lapEvidenceVersion = `5:${STATIC_LAP_ANALYSIS_VERSION}:${LAP_METRICS_ALGO_VERSION}`;

export function isCurrentLapReport(report: Pick<AnalystOutput, "evidenceVersion">): boolean {
  return report.evidenceVersion === lapEvidenceVersion;
}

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
    const { id, severity, label, detail, evidenceSource, timeLossS } = insight;
    const count = insight.occurrencePackets.length;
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

const isEvidenceKey = (evidence: LapEvidence, id: string) => id === "detectorStatus" || Object.hasOwn(evidence.facts, id) || Object.hasOwn(evidence.measured, id);
const evidenceCitations = (text: string, evidence: LapEvidence) => [...text.matchAll(/\[([^[\]]+)\]/g)].map(([, id]) => id).filter(id => isEvidenceKey(evidence, id));

export function attachMeasuredFindings(report: AnalystOutput, evidence: LapEvidence, lapId: number): AnalystOutput {
  const citations = (text: string) => evidenceCitations(text, evidence);
  const measuredCitations = (text: string) => [...new Set(citations(text).filter(id => Object.hasOwn(evidence.measured, id)))];
  const keep = (item: Record<string, string>) => !Object.values(item).some(text => measuredCitations(text).length > 0);
  const normalize = (text: string) => text.replaceAll(`[${lapId}]`, "[lap]");
  const verdict = normalize(report.verdict).split(/(?<=[.!?])\s+/).map(sentence => {
    const ids = measuredCitations(sentence);
    return ids.length ? ids.map(id => evidence.measured[id].detail).join(" ") : sentence;
  }).join(" ");
  const grounded = (text: string) => citations(text).length > 0;
  const pace = report.pace.map(item => ({ ...item, detail: normalize(item.detail) })).filter(item => keep(item) && grounded(item.detail));
  const handling = report.handling.map(item => ({ ...item, detail: normalize(item.detail) })).filter(item => keep(item) && grounded(item.detail));
  const corners = report.corners.map(item => ({ ...item, issue: normalize(item.issue) })).filter(keep).filter(item => [...item.issue.matchAll(/\[(corner-\d+)\]/g)].some(([, key]) => {
    const fact = evidence.facts[key];
    return fact && typeof fact === "object" && "name" in fact && fact.name === item.name;
  }));
  const technique = report.technique.map(item => ({ ...item, detail: normalize(item.detail) })).filter(item => keep(item) && grounded(item.detail));
  const setup = report.setup.map(item => ({ ...item, symptom: normalize(item.symptom) })).filter(item => keep(item) && grounded(item.symptom));
  const cited = new Set([verdict, ...pace.map(x => x.detail), ...handling.map(x => x.detail), ...corners.map(x => x.issue), ...technique.map(x => x.detail), ...setup.map(x => x.symptom)].flatMap(citations));
  const alertDetails = Object.entries(evidence.facts).flatMap(([key, fact]) => {
    if (!key.startsWith("alert-") || key in evidence.measured || cited.has(key) || !fact || typeof fact !== "object" || !("severity" in fact) || (fact.severity !== "warning" && fact.severity !== "critical") || !("detail" in fact) || typeof fact.detail !== "string") return [];
    const severity = fact.severity === "critical" ? "critical" as const : "warning" as const;
    return [{ label: "label" in fact ? String(fact.label) : key.slice(6), assessment: severity, value: severity, detail: `${fact.detail} [${key}]` }];
  });
  return {
    ...report, verdict, pace, corners, setup,
    handling: [...Object.values(evidence.measured).filter(item => item.value !== "info"), ...handling, ...alertDetails],
    technique: [...Object.values(evidence.measured).filter(item => item.value === "info").map(item => ({ tip: item.label, detail: item.detail })), ...technique],
  };
}

export function hasGroundedReferences(report: AnalystOutput, evidence: LapEvidence) {
  const cited = new Set<string>();
  const observations = [report.verdict, ...report.pace.map(x => x.detail), ...report.handling.map(x => x.detail), ...report.corners.map(x => x.issue), ...report.technique.map(x => x.detail), ...report.setup.map(x => x.symptom)];
  for (const text of observations) {
    const refs = evidenceCitations(text, evidence);
    if (!refs.length) return false;
    for (const id of refs) cited.add(id);
  }
  return evidence.critical.every(id => cited.has(id));
}

export function stripCitations(report: AnalystOutput, evidence: LapEvidence): AnalystOutput {
  const strip = (text: string) => text.replace(/\s*\[([^[\]]+)\]/g, (token, id: string) => isEvidenceKey(evidence, id) ? "" : token).trim();
  return {
    ...report, verdict: strip(report.verdict),
    pace: report.pace.map(item => ({ ...item, detail: strip(item.detail) })),
    handling: report.handling.map(item => ({ ...item, detail: strip(item.detail) })),
    corners: report.corners.map(item => ({ ...item, issue: strip(item.issue) })),
    technique: report.technique.map(item => ({ ...item, detail: strip(item.detail) })),
    setup: report.setup.map(item => ({ ...item, symptom: strip(item.symptom) })),
  };
}

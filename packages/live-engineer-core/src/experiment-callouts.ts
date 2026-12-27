import type { ExperimentRunView, RunGameId } from "@raceiq/shared/racing/experiments/run";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { RACE_ENGINEER_EXPERIMENT_SEGMENT_PREFIX, experimentVoiceSessionId, type LiveEngineerVoiceLineMessageV3 } from "../contracts/engineer-contracts";
import { CALLOUT_LOCALES } from "./callout-locales";
import type { ExperimentLines } from "./callout-locales/types";

const EXPERIMENT_GAME: RunGameId = "ac-evo";
const LINE_LIFETIME_MS = 60_000;

export type ExperimentCalloutEvent =
  | { kind: "updated" | "started" | "lap-counted" | "lap-rejected" | "target-reached"; run: ExperimentRunView }
  | { kind: "setup-found"; experimentId: number; gameId: RunGameId; fileName: string };

export interface ExperimentCalloutOptions {
  emit: (line: LiveEngineerVoiceLineMessageV3) => void;
  settings: () => { raceEngineer: boolean; lapCounted: boolean };
  language: () => LiveEngineerCalloutLanguage;
}

function startedLine(run: ExperimentRunView, lines: ExperimentLines): string {
  return [run.version && lines.version(run.version.label), lines.cleanLaps(run.targetLaps)].filter(Boolean).join(" ");
}

function rejectedLine(run: ExperimentRunView, lines: ExperimentLines): string {
  return lines.rejected[run.lastLap?.reason ?? "unknown"] ?? lines.rejected.unknown;
}

function countedLine(run: ExperimentRunView, lines: ExperimentLines, lapCounted: boolean): string | null {
  // The lap that reaches the target is announced by "target-reached".
  return lapCounted && run.cleanLaps !== run.targetLaps ? lines.lapCounted(run.cleanLaps, run.targetLaps) : null;
}

function experimentLine(event: ExperimentCalloutEvent, lines: ExperimentLines, lapCounted: boolean): string | null {
  if (event.kind === "setup-found") return lines.setupFound;
  const { run } = event;
  switch (event.kind) {
    case "updated":
      return null;
    case "started":
      return startedLine(run, lines);
    case "lap-rejected":
      return rejectedLine(run, lines);
    case "target-reached":
      return lines.targetReached(run.cleanLaps);
    case "lap-counted":
      return countedLine(run, lines, lapCounted);
  }
}

function voiceLine(event: ExperimentCalloutEvent, text: string, sequence: number): LiveEngineerVoiceLineMessageV3 {
  const run = event.kind === "setup-found" ? null : event.run;
  const runId = run?.id ?? null;
  const revision = run?.revision ?? 0;
  const decisionId = `experiment/${runId ?? "setup"}/${revision}/${event.kind}/${sequence}`;
  return {
    type: "live-engineer-voice-line",
    protocolVersion: 3,
    gameId: EXPERIMENT_GAME,
    deliveryId: `${decisionId}/automatic`,
    decisionId,
    family: "race-engineer",
    mode: "automatic",
    priority: "low",
    sourceSequence: sequence,
    sessionId: experimentVoiceSessionId(runId),
    timelineEpoch: revision,
    createdSessionTimeMs: 0,
    expiresSessionTimeMs: LINE_LIFETIME_MS,
    sentAtUnixMs: Date.now(),
    segmentIds: [`${RACE_ENGINEER_EXPERIMENT_SEGMENT_PREFIX}${event.kind}`],
    text,
  };
}

export function createExperimentCallouts(options: ExperimentCalloutOptions): (event: ExperimentCalloutEvent) => void {
  let sequence = 0;
  return (event) => {
    if ((event.kind === "setup-found" ? event.gameId : event.run.gameId) !== EXPERIMENT_GAME) return;
    const settings = options.settings();
    if (!settings.raceEngineer) return;
    const text = experimentLine(event, CALLOUT_LOCALES[options.language()].experiment, settings.lapCounted);
    if (text === null) return;
    options.emit(voiceLine(event, text, ++sequence));
  };
}

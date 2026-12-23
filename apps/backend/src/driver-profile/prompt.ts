import type { DriverPaceWindow, DriverProfileOverview, DriverTrait } from "@raceiq/shared/racing/driver-profile/overview";

interface DriverProfilerPromptContext {
  overview: DriverProfileOverview;
  /** Settings language, e.g. "en". Passed through to the output-language line. */
  language?: string;
}

function traitLine(trait: DriverTrait): string {
  const parts = [`- ${trait.id}: ${trait.current.score}/100 from ${trait.current.samples} ${trait.sampleUnit}`];
  if (trait.delta !== null) parts.push(`previous 90 days ${trait.previous.score}/100, change ${trait.delta}`);
  if (trait.topDetector) {
    parts.push(`largest contributor ${trait.topDetector.label} in ${trait.topDetector.lapsAffected} of ${trait.topDetector.lapsChecked} laps`);
  }
  if (trait.id === "trail-braking") parts.push("descriptive only: a higher or lower number is neither better nor worse");
  return parts.join("; ");
}

function paceLine(label: string, window: DriverPaceWindow): string | null {
  if (window.paceLaps === 0 && window.cleanRate === null) return null;
  const parts = [`${label}: ${window.paceLaps} pace laps`];
  if (window.medianPacePct !== null) parts.push(`median gap to own best ${window.medianPacePct.toFixed(1)}%`);
  if (window.cleanRate !== null) parts.push(`clean rate ${(window.cleanRate * 100).toFixed(1)}%`);
  return parts.join("; ");
}

export function buildDriverProfilerPrompt({ overview, language }: DriverProfilerPromptContext): string {
  const traits = overview.traits.filter((trait) => trait.current.score !== null).map(traitLine);
  const faults = overview.faults.map((fault) => {
    const loss = fault.medianTimeLossS === null ? "" : `; median measured loss ${fault.medianTimeLossS.toFixed(2)} s per affected lap`;
    return `- ${fault.id}: ${fault.lapsAffected} of ${fault.lapsChecked} checked laps${loss}`;
  });
  const pace = [
    paceLine("Last 90 days", overview.pace.current),
    paceLine("Previous 90 days", overview.pace.previous),
    overview.pace.paceDirection === "unavailable" ? null : `Pace direction: ${overview.pace.paceDirection}.`,
  ].filter((line) => line !== null);

  const parts = [
    "# DRIVER OVERVIEW: LAST 90 DAYS",
    "These measurements cover the selected game's last 90 days, compared with the 90 days before. They are the complete evidence base; anything not listed was not measured.",
    `Analysed laps across both periods: ${overview.coverage.analysedLaps} of ${overview.coverage.eligibleLaps}.`,
    "## Traits",
    ...(traits.length ? traits : ["No trait has enough evidence."]),
    ...(overview.strength ? [`Strength: ${overview.strength}.`] : []),
    ...(overview.next ? [`Next focus: ${overview.next}.`] : []),
    "## Faults, most important first",
    ...(faults.length ? faults : [overview.coverage.currentAnalysedLaps === 0 ? "No laps from the last 90 days have been analysed, so faults are unknown." : "No faults were found."]),
    "## Pace",
    ...(pace.length ? pace : ["No pace evidence."]),
    "",
    "## YOUR TASK",
    "Return a strict JSON object with exactly headline, summary and advice.",
    "headline: one clear headline about the last 90 days, 1-80 characters.",
    "summary: 2-3 sentences about the last 90 days using only the evidence above, 1-600 characters.",
    "advice: 0-3 items. Each faultId must be copied exactly from the faults above and used at most once; action is one thing to try, 1-240 characters. Use an empty array when there are no faults.",
    "Do not invent scores, times, corners, cars or tracks. Do not change the fault order, Strength or Next focus.",
    "Output JSON only, with no markdown fences or prose outside the object.",
  ];

  if (language && language !== "en") {
    parts.push(`Write all prose in language code "${language}". Keep faultId values unchanged.`);
  }

  return parts.join("\n");
}

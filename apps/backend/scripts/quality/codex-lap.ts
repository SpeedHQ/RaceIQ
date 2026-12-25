// Explicit developer command. No HTTP route, shared assistant setting or account fallback.
import { initDb } from "@raceiq/db/init";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getGame } from "@raceiq/shared/games/registry";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getOrComputeLapMetrics } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { getAnalystJsonSchema, sanitizeAnalystOutput } from "@raceiq/game-sdk/ai/schemas";
import { linkedTuneSetupForLap, setupContextForLap } from "@raceiq/assistant/ai/lap-setup-context";
import { cornerInputSummary } from "@raceiq/assistant/ai/driver-inputs";
import {
  attachMeasuredFindings, buildLapEvidence, hasGroundedReferences, lapEvidencePrompt, stripCitations,
} from "@raceiq/assistant/ai/lap-evidence";
import { initServerGameAdapters } from "../../src/games/init";
import { resolveLapCorners } from "../../src/tracks/corner-resolution";
import { findCodexExecutable } from "../../src/ai/codex/executable";
import { codexSupervisor } from "../../src/ai/codex/supervisor";

const [mode, lapArg, model = "gpt-6-luna", ...extra] = Bun.argv.slice(2);
const lapId = Number(lapArg);
if (!["--preview", "--send"].includes(mode ?? "") || !Number.isSafeInteger(lapId) || lapId < 1 ||
    !["gpt-6-luna", "gpt-6.1-sol"].includes(model) || extra.length) {
  console.error("Usage: bun run codex:lap (--preview|--send) LAP_ID [gpt-6-luna|gpt-6.1-sol]");
  console.error("--send submits the displayed lap evidence to ChatGPT using your Codex CLI account.");
  process.exit(2);
}

await initDb();
initGameAdapters();
initServerGameAdapters();
const lap = await getLapById(lapId);
if (!lap?.telemetry.length) throw new Error("No recorded telemetry for this lap.");
const context = setupContextForLap(lap, getGame, await linkedTuneSetupForLap(lap));
const evidence = buildLapEvidence(lap, context, await getOrComputeLapMetrics(lapId));
const corners = await resolveLapCorners(lap.trackId, lap.gameId, lap.telemetry, { saveDetected: false });
evidence.facts.driverInputs = cornerInputSummary(lap.telemetry, corners).trim();
const settings = loadSettings();
const prompt = lapEvidencePrompt(evidence, settings.unit, settings.temperatureUnit, settings.language);
if (mode === "--preview") {
  console.log(prompt);
} else {
  const executable = findCodexExecutable("");
  if (!executable) throw new Error("Install and sign in to Codex CLI 0.164.0 first.");
  const stop = () => { void codexSupervisor.stop(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const result = await codexSupervisor.run({
      command: [executable], model, prompt, schema: getAnalystJsonSchema(),
      ...(model === "gpt-6-luna" ? { effort: "medium" } : {}),
    });
    const parsed = sanitizeAnalystOutput(result.text, context);
    const report = parsed.success ? attachMeasuredFindings(parsed.data, evidence, lapId) : null;
    if (!report || !hasGroundedReferences(report, evidence)) throw new Error("Unverified lap report discarded.");
    console.log(JSON.stringify({ lapId, model, analysis: stripCitations(report, evidence), usage: result.usage }, null, 2));
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await codexSupervisor.stop();
  }
}

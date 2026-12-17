import { useLiveEngineerDevHost } from "./host";
import { useMemo, useState } from "react";
import { Button } from "./bindings";
import { useDevSpeechAudio, type SpeechClip } from "./DevSpeechAudio";
import { DevLiveTtsSwitch } from "./DevLiveTtsSwitch";
import { useDevSpeechLiveTts } from "./dev-live-tts";
import { DevLapTimeComparison } from "./DevLapTimeComparison";
import { formatLiveEngineerDeltaText } from "@raceiq/live-engineer-core/contracts/time-text";
import fullLineCatalog from "@raceiq/live-engineer-core/contracts/full-lines.json";

const relations = ["fastest-in-class", "setting-race-pace", "within-class-pace", "off-class-pace", "outlier-lap"] as const;
type SentenceExample =
  | { kind: "pace"; id: string; relation: (typeof relations)[number]; scope: "class" | "overall"; label: string }
  | { kind: "opponent-lap-pace" | "preview-line" | "lap-time"; id: string; label: string };
const sentenceExamples = fullLineCatalog
  .filter((line) => line.kind !== "spotter")
  .map((line) => ({ kind: line.kind, id: line.lineId, relation: line.relation, scope: line.scope, label: line.spokenText })) as readonly SentenceExample[];
const groupLabel = (segmentId: string): string => {
  if (segmentId.startsWith("phrase.exact")) return "Exact response";
  if (segmentId.startsWith("phrase.scope") || segmentId === "phrase.from" || segmentId === "phrase.off") return "Context";
  if (segmentId.startsWith("unit.")) return "Timing units";
  if (segmentId === "race-engineer.flag-change" || segmentId === "race-engineer.flags-cleared" || (segmentId.startsWith("race-engineer.") && segmentId.endsWith("-flag"))) return "Flags";
  if (segmentId.startsWith("race-engineer.damage-")) return "Damage";
  return "Pace phrases";
};
type RenderedPace = { segmentIds?: string[]; voiceLine?: { segmentIds?: string[] }; text?: string; [key: string]: unknown };
const stateDefinitions = [
  { id: "fastest-in-class", label: "Fastest", detail: "Benchmark beaten", priority: "high", next: "setting-race-pace", color: "text-app-signal-cyan" },
  { id: "setting-race-pace", label: "Race pace", detail: "Setting benchmark", priority: "normal", next: "within-class-pace", color: "text-app-text" },
  { id: "within-class-pace", label: "Within pace", detail: "Small delta", priority: "low", next: "off-class-pace", color: "text-app-text" },
  { id: "off-class-pace", label: "Off pace", detail: "Recoverable delta", priority: "normal", next: "outlier-lap", color: "text-app-signal-amber" },
  { id: "outlier-lap", label: "Outlier", detail: "Large delta", priority: "high", next: "fastest-in-class", color: "text-app-signal-red" },
] as const;
const scenarioStates = [
  { id: "cross-finish", label: "Cross finish line", detail: "Lap completed", priority: "normal", color: "text-app-signal-cyan" },
  { id: "lap-invalidated", label: "Lap invalidated", detail: "Lap time rejected", priority: "critical", color: "text-app-signal-amber" },
  { id: "damage-detected", label: "Damage detected", detail: "Car condition changed", priority: "critical", color: "text-app-signal-red" },
  { id: "opponent-ahead", label: "Opponent ahead", detail: "Car in front within gap", priority: "high", color: "text-app-signal-amber" },
  { id: "opponent-behind", label: "Opponent behind", detail: "Car behind within gap", priority: "high", color: "text-app-signal-amber" },
  { id: "three-wide-left", label: "Three wide · left", detail: "2+ cars left", priority: "high", color: "text-app-signal-red" },
  { id: "three-wide-right", label: "Three wide · right", detail: "2+ cars right", priority: "high", color: "text-app-signal-red" },
  { id: "fuel-low", label: "Fuel low", detail: "Less than two laps", priority: "high", color: "text-app-signal-amber" },
  { id: "fuel-critical", label: "Fuel critical", detail: "Less than one lap", priority: "critical", color: "text-app-signal-red" },
  { id: "pit-this-lap", label: "Pit this lap", detail: "Strategy instruction", priority: "high", color: "text-app-signal-amber" },
  { id: "pit-pit-pit", label: "Pit pit pit", detail: "Immediate pit instruction", priority: "critical", color: "text-app-signal-red" },
] as const;
type ScenarioState = (typeof scenarioStates)[number]["id"];
export const scenarioVoiceText = (activeStates: readonly ScenarioState[]): { state: ScenarioState; text: string; lineId?: string } | null => {
  const state = activeStates.find((candidate) => ["fuel-critical", "pit-pit-pit", "fuel-low", "pit-this-lap", "damage-detected", "lap-invalidated", "opponent-ahead", "opponent-behind"].includes(candidate));
  if (!state) return null;
  const lineId = state === "pit-this-lap" || state === "pit-pit-pit" ? state : undefined;
  return {
    state,
    text: (
      {
        "fuel-low": "Fuel is low.",
        "fuel-critical": "Fuel is critical.",
        "pit-this-lap": "Pit this lap.",
        "pit-pit-pit": "Pit pit pit.",
        "lap-invalidated": "Lap invalidated.",
        "damage-detected": "Damage detected.",
        "opponent-ahead": "Opponent ahead.",
        "opponent-behind": "Opponent behind.",
      } as Partial<Record<ScenarioState, string>>
    )[state]!,
    ...(lineId ? { lineId } : {}),
  };
};
type EngineEvent = { state: (typeof relations)[number]; outcome: "selected"; at: string };

const stateDefinitionFor = (state: (typeof relations)[number]) => stateDefinitions.find((item) => item.id === state)!;

const sampleDeltaText = (deltaMs: number): string => formatLiveEngineerDeltaText(deltaMs);
export function DevRaceEngineerSpeechPanel() {
  const { authenticatedFetch } = useLiveEngineerDevHost();
  const [relation, setRelation] = useState<(typeof relations)[number]>("within-class-pace");
  const [voiceMode, setVoiceMode] = useState<"automatic" | "exact-response">("automatic");
  const [sampleDeltaMs, setSampleDeltaMs] = useState(300);
  const [renderedSentenceText, setRenderedSentenceText] = useState<Record<string, string>>({});
  const [engineState, setEngineState] = useState<(typeof relations)[number]>("within-class-pace");
  const [engineEvents, setEngineEvents] = useState<EngineEvent[]>([]);
  const [engineBusy, setEngineBusy] = useState(false);
  const [activeScenarioStates, setActiveScenarioStates] = useState<ScenarioState[]>(["cross-finish"]);
  const [scenarioOutput, setScenarioOutput] = useState("No voice trigger selected.");
  const [scenarioDecision, setScenarioDecision] = useState("Waiting for trigger");
  const audio = useDevSpeechLiveTts(useDevSpeechAudio(false), { radioStatic: true });
  const groups = useMemo(() => {
    const grouped = new Map<string, SpeechClip[]>();
    for (const clip of audio.visibleLines) {
      const label = groupLabel(clip.segmentId);
      grouped.set(label, [...(grouped.get(label) ?? []), clip]);
    }
    return [...grouped.entries()];
  }, [audio.visibleLines]);
  const debugStateJson = JSON.stringify(
    {
      activeStates: activeScenarioStates,
      paceState: engineState,
      sampleDeltaMs,
      voiceMode,
      decision: scenarioDecision,
      output: scenarioOutput,
      events: engineEvents,
      catalog: audio.catalog ? { model: audio.catalog.model, validation: audio.catalog.validation, clips: audio.catalog.fullLines.length } : null,
      capturedAt: new Date().toISOString(),
    },
    null,
    2,
  );
  const copyDebugState = async () => {
    await navigator.clipboard.writeText(debugStateJson);
  };
  const renderPace = async (nextRelation: (typeof relations)[number], scope: "class" | "overall" = "class"): Promise<RenderedPace> => {
    const response = await authenticatedFetch("/api/dev/live-engineer/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        relation: nextRelation,
        scope,
        playerLapNumber: 1,
        playerLapTimeMs: 60_000 + sampleDeltaMs,
        benchmarkLapTimeMs: 60_000,
        deltaMs: sampleDeltaMs,
        benchmarkKind: "session-best",
        voiceMode,
      }),
    });
    return (await response.json()) as RenderedPace;
  };
  const segmentIdsFor = (rendered: RenderedPace): string[] | undefined => rendered.segmentIds ?? rendered.voiceLine?.segmentIds;
  const previewPace = async () => {
    const isCurrent = audio.beginPreview();
    const rendered = await renderPace(relation);
    if (!isCurrent()) return;
    audio.setResult(rendered);
    const segmentIds = segmentIdsFor(rendered);
    if (segmentIds) await audio.playSegments("pace", segmentIds);
  };
  const testState = async (nextState: (typeof relations)[number]) => {
    const isCurrent = audio.beginPreview();
    setEngineState(nextState);
    setRelation(nextState);
    setEngineBusy(true);
    const rendered = await renderPace(nextState);
    setEngineBusy(false);
    if (!isCurrent()) return;
    audio.setResult(rendered);
    const segmentIds = segmentIdsFor(rendered);
    if (segmentIds) await audio.playSegments(`pace-state-${nextState}`, segmentIds);
    setEngineEvents((events) =>
      [{ state: nextState, outcome: "selected" as const, at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) }, ...events].slice(0, 4),
    );
  };
  const toggleScenarioState = (state: ScenarioState) => {
    setActiveScenarioStates((active) => (active.includes(state) ? active.filter((item) => item !== state) : [...active, state]));
  };
  const testScenario = async () => {
    const isCurrent = audio.beginPreview();
    setEngineBusy(true);
    const side = activeScenarioStates.includes("three-wide-left") ? "left" : activeScenarioStates.includes("three-wide-right") ? "right" : null;
    const special = scenarioVoiceText(activeScenarioStates);
    const rendered = special
      ? { text: special.text, segmentIds: [`race-engineer.${special.state}`] }
      : side
        ? ((await (
            await authenticatedFetch("/api/dev/live-engineer/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ state: `three-wide-${side}`, overlapCount: 2 }) })
          ).json()) as RenderedPace)
        : activeScenarioStates.includes("cross-finish")
          ? ((await (
              await authenticatedFetch("/api/dev/live-engineer/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "lap-time", lapTimeMs: 92_417 }) })
            ).json()) as RenderedPace)
          : await renderPace(engineState);
    setEngineBusy(false);
    if (!isCurrent()) return;
    audio.setResult(rendered);
    setScenarioOutput(rendered.text ?? "No voice line emitted.");
    setScenarioDecision(
      special
        ? `${scenarioStates.find((item) => item.id === special.state)?.label} wins priority`
        : side
          ? `Three-wide ${side} wins priority over lap boundary`
          : activeScenarioStates.includes("cross-finish")
            ? "Lap boundary selected"
            : `${engineState} pace candidate selected`,
    );
    const lineId = typeof rendered.lineId === "string" ? rendered.lineId : undefined;
    if (lineId) await audio.playFullLine(`scenario-${lineId}`, lineId);
    else {
      const segmentIds = segmentIdsFor(rendered);
      if (segmentIds?.length) await audio.playSegments(`scenario-${special?.state ?? side ?? (activeScenarioStates.includes("cross-finish") ? "finish" : engineState)}`, segmentIds);
    }
  };
  const playSentence = async (example: (typeof sentenceExamples)[number]) => {
    const isCurrent = audio.beginPreview();
    if (example.kind === "preview-line") {
      const rendered = (await (
        await authenticatedFetch("/api/dev/live-engineer/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "preview-line", lineId: example.id }) })
      ).json()) as RenderedPace & { lineId?: string };
      if (!isCurrent()) return;
      audio.setResult(rendered);
      if (rendered.text) setRenderedSentenceText((previous) => ({ ...previous, [example.id]: rendered.text! }));
      if (rendered.lineId) await audio.playFullLine(`qwen-sentence-${example.id}`, rendered.lineId);
      return;
    }
    const rendered =
      example.kind === "lap-time"
        ? ((await (
            await authenticatedFetch("/api/dev/live-engineer/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "lap-time", lapTimeMs: 92_417 }) })
          ).json()) as RenderedPace)
        : example.kind === "opponent-lap-pace"
          ? ((await (
              await authenticatedFetch("/api/dev/live-engineer/preview", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  kind: "opponent-lap-pace",
                  deltaMs: example.id === "opponent-faster-last-lap" ? 300 : -300,
                  voiceMode,
                }),
              })
            ).json()) as RenderedPace)
          : await renderPace((example as Extract<SentenceExample, { kind: "pace" }>).relation, (example as Extract<SentenceExample, { kind: "pace" }>).scope);
    if (!isCurrent()) return;
    audio.setResult(rendered);
    if (rendered.text) setRenderedSentenceText((previous) => ({ ...previous, [example.id]: rendered.text! }));
    const segmentIds = segmentIdsFor(rendered);
    if (segmentIds) await audio.playQwenSegments(`qwen-sentence-${example.id}`, segmentIds);
  };
  const selectedDefinition = stateDefinitionFor(engineState);
  return (
    <div className="h-full overflow-y-auto p-6">
      <DevLapTimeComparison audio={audio} />
      <section className="mt-6 rounded border border-app-border p-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="font-semibold">Scenario state machine</h3>
            <p className="mt-1 text-xs text-app-text-muted">Activate multiple telemetry states, then trigger voice to see arbitration and output.</p>
          </div>
          <span
            className={`rounded-full border px-2 py-1 text-xs font-semibold uppercase tracking-wide ${engineBusy ? "border-app-signal-amber text-app-signal-amber" : "border-app-signal-cyan text-app-signal-cyan"}`}
          >
            {engineBusy ? "Evaluating" : "Engine online"}
          </span>
        </div>
        <div className="mt-4"><DevLiveTtsSwitch /></div>
        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div>
            <div className="grid gap-2 sm:grid-cols-3">
              {scenarioStates.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => toggleScenarioState(item.id)}
                  className={`rounded border px-3 py-3 text-left transition-colors ${activeScenarioStates.includes(item.id) ? "border-app-accent bg-app-accent/15" : "border-app-border bg-app-surface-alt hover:border-app-accent/60"}`}
                  aria-pressed={activeScenarioStates.includes(item.id)}
                >
                  <span className={`block text-xs font-semibold ${item.color}`}>{item.label}</span>
                  <span className="mt-1 block text-xs text-app-text-muted">{item.detail}</span>
                  <span className="mt-2 block text-xs uppercase tracking-wide text-app-text-muted">
                    {item.priority} priority · {activeScenarioStates.includes(item.id) ? "active" : "inactive"}
                  </span>
                </button>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <select aria-label="Pace candidate" value={engineState} onChange={(event) => setEngineState(event.target.value as (typeof relations)[number])}>
                {relations.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
              <Button onClick={() => void testScenario()} disabled={engineBusy || audio.catalog === null}>
                Trigger voice
              </Button>
              <Button variant="outline" onClick={() => void testState(engineState)} disabled={engineBusy || audio.catalog === null}>
                Test pace only
              </Button>
              <Button variant="outline" onClick={audio.stop}>
                Stop
              </Button>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-4">
              <div className="rounded border border-app-border bg-app-surface-alt p-3">
                <div className="text-xs uppercase tracking-wide text-app-text-muted">Active inputs</div>
                <div className="mt-1 font-semibold">{activeScenarioStates.length || "None"}</div>
              </div>
              <div className="rounded border border-app-accent/50 bg-app-accent/5 p-4 sm:col-span-2">
                <div className="text-xs uppercase tracking-wide text-app-text-muted">Decision</div>
                <div className="mt-2 min-h-12 text-lg font-semibold leading-tight">{scenarioDecision}</div>
              </div>
              <div className="rounded border border-app-border bg-app-surface-alt p-3">
                <div className="text-xs uppercase tracking-wide text-app-text-muted">Pace priority</div>
                <div className={`mt-1 font-semibold ${selectedDefinition.color}`}>{selectedDefinition.priority}</div>
              </div>
              <div className="rounded border border-app-border bg-app-surface-alt p-3">
                <div className="text-xs uppercase tracking-wide text-app-text-muted">Trace</div>
                <div className="mt-1 font-semibold">{engineEvents.length} events</div>
              </div>
            </div>
          </div>
          <aside aria-label="Scenario output and logic diagram" className="rounded border border-app-border bg-app-surface-alt p-3">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-app-text-muted">Would say</h4>
            <div className="mt-2 min-h-16 rounded border border-app-accent/50 bg-app-accent/5 p-3 text-sm font-semibold">{scenarioOutput}</div>
            <h4 className="mt-4 text-xs font-semibold uppercase tracking-wide text-app-text-muted">Arbitration path</h4>
            <div className="mt-2 space-y-1 text-xs">
              <div className={`rounded border px-2 py-2 ${activeScenarioStates.includes("cross-finish") ? "border-app-accent bg-app-accent/15" : "border-app-border"}`}>
                Cross finish → lap-time candidate
              </div>
              <div className="pl-3 text-app-text-muted">↓</div>
              <div className={`rounded border px-2 py-2 ${activeScenarioStates.some((item) => item.startsWith("three-wide")) ? "border-app-signal-red bg-app-signal-red/10" : "border-app-border"}`}>
                Three-wide → spotter candidate · high priority
              </div>
              <div className="pl-3 text-app-text-muted">↓</div>
              <div className="rounded border border-app-border px-2 py-2">Priority arbitration → voice line</div>
            </div>
          </aside>
        </div>
        <div className="mt-4 border-t border-app-border pt-3">
          <div className="flex items-center justify-between text-xs uppercase tracking-wide text-app-text-muted">
            <span>Pace state candidates</span>
            <span>click to select fallback</span>
          </div>
          <div className="mt-2 grid gap-2 sm:grid-cols-5">
            {stateDefinitions.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setEngineState(item.id);
                  setRelation(item.id);
                }}
                className={`rounded border px-2 py-2 text-left text-xs ${engineState === item.id ? "border-app-accent bg-app-accent/15" : "border-app-border"}`}
                aria-pressed={engineState === item.id}
              >
                <span className="block font-semibold">{item.label}</span>
                <span className="text-app-text-muted">{item.priority}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="mt-4 rounded border border-app-border bg-app-surface-alt p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-app-text-muted">Debug state JSON</h3>
              <p className="mt-1 text-xs text-app-text-muted">Copy this snapshot when reporting state-machine behavior.</p>
            </div>
            <Button variant="outline" size="app-sm" onClick={() => void copyDebugState()}>
              Copy JSON
            </Button>
          </div>
          <pre className="mt-3 max-h-64 overflow-auto rounded border border-app-border bg-app-surface p-3 text-xs leading-relaxed text-app-text">{debugStateJson}</pre>
        </div>
      </section>
      <div className="mt-6 flex flex-wrap items-end gap-2">
        <select aria-label="Relation" value={relation} onChange={(event) => setRelation(event.target.value as (typeof relations)[number])}>
          {relations.map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
        <select aria-label="Voice mode" value={voiceMode} onChange={(event) => setVoiceMode(event.target.value as "automatic" | "exact-response")}>
          <option value="automatic">Automatic</option>
          <option value="exact-response">Exact pace</option>
        </select>
        <label className="flex flex-col gap-1 text-xs text-app-text-muted">
          Sample delta (ms)
          <input
            aria-label="Sample delta (ms)"
            type="number"
            min="1"
            step="100"
            value={sampleDeltaMs}
            onChange={(event) => setSampleDeltaMs(Math.max(1, Number(event.target.value) || 1))}
            className="h-9 w-32 rounded border border-app-border bg-app-surface px-2 text-sm text-app-text"
          />
          <span>{sampleDeltaText(sampleDeltaMs)}</span>
        </label>
        <Button onClick={() => void previewPace()}>Preview pace</Button>
        <Button onClick={audio.stop}>Stop</Button>
      </div>
      <p className="mt-3 text-xs text-app-text-muted">
        {audio.catalog
          ? `${audio.visibleLines.length} Qwen clips · ${audio.catalog.model ?? "Qwen"} · validation ${audio.catalog.validation ? "passed" : "pending"} · ${audio.catalog.fullLines.length} Qwen full lines`
          : "Loading Qwen audio catalog…"}
      </p>
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section className="mt-6 space-y-5">
          <div>
            <h3 className="font-semibold">Sentences</h3>
            <p className="mt-1 text-xs text-app-text-muted">Complete examples sent to drivers, including lap-time deltas.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {sentenceExamples.map((example) => (
                <div key={example.id} className="flex items-center justify-between gap-3 rounded border border-app-border bg-app-surface-alt p-3">
                  <div>
                    <div className="font-medium">{renderedSentenceText[example.id] ?? example.label.replace("point three seconds", sampleDeltaText(sampleDeltaMs))}</div>
                    <div className="mt-1 text-xs text-app-text-muted">
                      {example.kind === "lap-time"
                        ? "completed lap time · sample 1:32.417"
                        : example.kind === "opponent-lap-pace"
                          ? "opponent lap pace · sample delta 0.300s"
                          : example.kind === "preview-line"
                            ? "dev preview line"
                            : `${"relation" in example ? example.relation : ""} · sample delta ${sampleDeltaText(sampleDeltaMs)}`}
                    </div>
                  </div>
                  <Button variant="app-outline" size="app-sm" aria-label={`Play Qwen sentence: ${example.label}`} onClick={() => void playSentence(example)}>
                    Play Qwen
                  </Button>
                </div>
              ))}
            </div>
          </div>
          <div>
            <h3 className="font-semibold">Individual Qwen clips</h3>
            <p className="mt-1 text-xs text-app-text-muted">Atomic Qwen voice clips used to build complete sentences.</p>
            <div className="mt-3 space-y-5">
              {groups.map(([label, clips]) => (
                <div key={label}>
                  <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-app-text-muted">{label}</h4>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {clips.map((clip) => (
                      <div key={clip.segmentId} className="flex items-center gap-3 rounded border border-app-border bg-app-surface-alt p-3">
                        <div className="min-w-0 flex-1">
                          <div className="font-medium truncate">{clip.spokenText || clip.segmentId}</div>
                          <div className="mt-1 text-xs text-app-text-muted">
                            {clip.segmentId} · {clip.durationMs} ms
                          </div>
                        </div>
                        <Button
                          variant="app-outline"
                          size="icon-sm"
                          aria-label={`Play Qwen clip: ${clip.spokenText || clip.segmentId}`}
                          onClick={() => void audio.playQwenClip(`qwen-clip-${clip.segmentId}`, clip.segmentId)}
                        >
                          <span aria-hidden="true">Q</span>
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
        {audio.result && (
          <aside className="order-first h-fit self-start rounded border border-app-border bg-app-surface-alt p-4 lg:sticky lg:top-4 lg:order-last lg:max-h-[calc(100vh-2rem)] lg:overflow-auto">
            <h3 className="font-semibold">Render JSON</h3>
            <pre className="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(audio.result, null, 2)}</pre>
          </aside>
        )}
      </div>
    </div>
  );
}

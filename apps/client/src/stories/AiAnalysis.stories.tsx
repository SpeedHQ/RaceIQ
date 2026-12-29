import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { AnalysisDisplay, CornerActionMarkdown, AnalysisModalShell, ReportButton, SetupList, type AnalysisData, type Segment } from "@raceiq/assistant-ui/ui";
import { InputsReport, InputsReportRunning } from "@/components/comparison/InputsReport";
import type { InputsAnalysis } from "@/components/comparison/compare-ai-types";
import { CornerFocusProvider, type CornerFocusController } from "@raceiq/client-platform/stores/corner-focus";
import { cornerReferences, type CornerAction, type TurnIdentity } from "@raceiq/lap-replay-contracts";

// Fixed, deterministic analysis for a Forza lap at Spa. Covers every section
// AnalysisDisplay renders (pace, handling, problem corners, braking, throttle,
// coaching, setup) plus the usage/actions bar, so the stories exercise the
// full card rather than a happy-path subset.
const analysis: AnalysisData = {
  verdict: "Strong sector 1, but you're losing roughly 0.9s through the middle sector — mostly late throttle out of the slow corners and an over-slow entry into T4 (Les Combes).",
  pace: [
    { label: "Top speed", value: "287 km/h", assessment: "good", detail: "Reached on the Kemmel straight, in line with the car's potential." },
    { label: "Min corner speed", value: "78 km/h", assessment: "warning", detail: "La Source is 6 km/h slower than your best lap on this setup." },
    { label: "Sector 2 delta", value: "+0.91s", assessment: "critical", detail: "Almost all the lap deficit lives between Les Combes and Stavelot." },
  ],
  handling: [
    { label: "Entry balance", value: "Understeer", assessment: "warning", detail: "Front washes wide on turn-in at Les Combes and Rivage." },
    { label: "Exit traction", value: "Stable", assessment: "good", detail: "No meaningful wheelspin on corner exit — throttle can come in earlier." },
  ],
  corners: [
    { name: "La Source", issue: "Braking 12 m too early, then coasting to the apex.", fix: "Carry the brake deeper and release progressively into the apex.", severity: "major" },
    { name: "Les Combes", issue: "Entry speed 9 km/h low, so the car is never loaded on turn-in.", fix: "Trail brake to the apex instead of braking in a straight line.", severity: "moderate" },
    { name: "Stavelot", issue: "Small lift mid-corner unsettles the rear.", fix: "Hold a steady 40% throttle through the middle of the corner.", severity: "minor" },
  ],
  braking: [
    { corner: "La Source", assessment: "critical", brakePoint: "-12 m", detail: "Earliest brake point of the lap; costs 0.31s on its own." },
    { corner: "Les Combes", assessment: "warning", brakePoint: "-4 m", detail: "Slightly early, and the release is abrupt." },
    { corner: "Bus Stop", assessment: "good", brakePoint: "+1 m", detail: "Well judged — repeatable across all laps in the session." },
  ],
  throttle: [
    { corner: "La Source", assessment: "warning", throttlePoint: "+0.4s", detail: "Full throttle arrives late onto the Kemmel straight." },
    { corner: "Pouhon", assessment: "good", throttlePoint: "-0.1s", detail: "Confident, progressive application through the double-left." },
  ],
  coaching: [
    { tip: "Brake later into La Source", detail: "Move the brake point 10 m later and keep the car rolling to the apex." },
    { tip: "Trail brake into Les Combes", detail: "Carrying brake pressure to the apex keeps the front loaded and kills the understeer." },
    { tip: "Commit through Stavelot", detail: "Hold a steady throttle rather than lifting — the rear is stable enough." },
  ],
  setup: [
    { component: "Front anti-roll bar", symptom: "Entry understeer at Les Combes and Rivage", fix: "Soften the front bar", current: "28.5", target: "24.0", direction: "decrease" },
    { component: "Rear wing", symptom: "Low top speed on Kemmel", fix: "Trim rear downforce", current: "8", target: "6", direction: "decrease" },
    { component: "Front tyre pressure", symptom: "Front tyres over temperature after three laps", fix: "Drop cold pressure", current: "2.05", target: "1.95", direction: "decrease" },
  ],
};

// Named segments let the TrackCards resolve to a lap fraction, so cards render
// in their clickable state exactly as they do in the app.
const segments: Segment[] = [
  { type: "corner", name: "La Source", startFrac: 0.01, endFrac: 0.05 },
  { type: "corner", name: "Les Combes", startFrac: 0.28, endFrac: 0.34 },
  { type: "corner", name: "Rivage", startFrac: 0.4, endFrac: 0.44 },
  { type: "corner", name: "Pouhon", startFrac: 0.55, endFrac: 0.6 },
  { type: "corner", name: "Stavelot", startFrac: 0.68, endFrac: 0.72 },
  { type: "corner", name: "Bus Stop", startFrac: 0.93, endFrac: 0.97 },
];

const usage = { inputTokens: 18432, outputTokens: 1204, costUsd: 0.0631, durationMs: 8420, model: "claude-sonnet-5" };

const meta: Meta = {
  title: "AI/Analysis",
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div style={{ padding: "2rem", background: "var(--app-bg)", minHeight: "100vh" }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;

const idleReport = { report: null, outdated: null, loading: false, deleting: false, error: null, remove: async () => {} };
const reportButton = {
  report: idleReport, configured: true, runLabel: "Analyse Lap", runningLabel: "Generating analysis…", onRun: () => {},
  finished: { openLabel: "Lap analysis", deleteLabel: "Delete lap analysis", deleteConfirmation: "Delete this analysis?", onOpen: () => {} },
};

export const ReportReady: StoryObj = { render: () => <ReportButton {...reportButton} /> };

export const ReportWithoutProvider: StoryObj = { render: () => <ReportButton {...reportButton} configured={false} /> };

export const ReportRunning: StoryObj = { render: () => <ReportButton {...reportButton} report={{ ...idleReport, loading: true }} /> };

export const ReportFailed: StoryObj = { render: () => <ReportButton {...reportButton} report={{ ...idleReport, error: "The model did not answer in time." }} /> };

export const ReportOutdated: StoryObj = { render: () => <ReportButton {...reportButton} report={{ ...idleReport, report: analysis, outdated: {} }} /> };

const compareReport: InputsAnalysis = {
  verdict: "Lap A wins through the fast middle of the lap. It gives time back at T3, where it brakes early and waits for the throttle.",
  segments: [
    { name: "T3", type: "corner", deltaSeconds: 0.16, throttle: "Back on the throttle later, and more slowly.", brake: "Brakes earlier and holds a little brake to the apex.", steering: "Turns in earlier, then needs a second input.", action: "Brake where lap B does, then turn in once.", severity: "major" },
    { name: "T9", type: "corner", deltaSeconds: -0.43, throttle: "At full throttle earlier.", brake: "Releases the brake sooner.", steering: "One clean input.", severity: "moderate" },
    { name: "Kemmel straight", throttle: "Similar on both laps.", brake: "No braking.", steering: "Similar on both laps.", severity: "minor" },
  ],
  coaching: [
    { tip: "Brake later into T3", detail: "It is the largest loss on this lap." },
    { tip: "Open the steering sooner out of T3", detail: "The throttle can then stay down." },
  ],
};

/** The report on two laps, as the Summary of a comparison shows it. */
export const CompareReport: StoryObj = {
  render: () => (
    <div className="@container/report w-[1200px] max-w-full">
      <InputsReport analysis={compareReport} outdated={null} error={null} disabled={false} isNew={false} onRegenerate={() => {}} onDelete={() => {}} />
    </div>
  ),
};

export const CompareReportRunning: StoryObj = { render: () => <div className="w-[600px]"><InputsReportRunning /></div> };

/** The analysis tab body, as rendered inside the modal. */
export const Display: StoryObj = {
  render: () => (
    <div className="w-[600px]">
      <AnalysisDisplay analysis={analysis} segments={segments} usage={usage} onJumpToFrac={() => {}} onExport={() => {}} onRegenerate={() => {}} onClear={() => {}} />
    </div>
  ),
};

/** The setup tab body, with a linked tune. */
export const SetupTab: StoryObj = {
  render: () => (
    <div className="w-[600px]">
      <SetupList setup={analysis.setup} hasTune lookupSegs={segments} onJumpToFrac={() => {}} />
    </div>
  ),
};

/** Setup with no linked tune — values are estimated, so the note shows. */
export const SetupTabWithoutTune: StoryObj = {
  render: () => (
    <div className="w-[600px]">
      <SetupList setup={analysis.setup} lookupSegs={segments} onJumpToFrac={() => {}} />
    </div>
  ),
};

/** The report button plus the tabbed report it opens. */
export const ReportOpens: StoryObj = {
  render: () => {
    const [open, setOpen] = useState(true);
    const [tab, setTab] = useState("analysis");
    return (
      <>
        <ReportButton {...reportButton} report={{ ...idleReport, report: analysis }} finished={{ ...reportButton.finished, onOpen: () => setOpen(true) }} />
        {open && (
          <AnalysisModalShell
            subtitle="Porsche 911 GT3 R · Spa-Francorchamps"
            onClose={() => setOpen(false)}
            tabs={[
              { key: "analysis", label: "AI Analysis" },
              { key: "setup", label: "Setup", badge: analysis.setup.length },
            ]}
            activeTab={tab}
            onTabChange={setTab}
          >
            {tab === "setup" ? (
              <SetupList setup={analysis.setup} hasTune lookupSegs={segments} onJumpToFrac={() => {}} />
            ) : (
              <AnalysisDisplay analysis={analysis} segments={segments} usage={usage} onJumpToFrac={() => {}} onExport={() => {}} onRegenerate={() => {}} onClear={() => setOpen(false)} />
            )}
          </AnalysisModalShell>
        )}
      </>
    );
  },
};

function spanOf(text: string, phrase: string) {
  const start = text.indexOf(phrase);
  return { start, end: start + phrase.length };
}

const cornerActions: CornerAction[] = [
  { id: "a1", cornerKey: "les-combes", label: "T4 (Les Combes)", target: "solo", path: "verdict", span: spanOf(analysis.verdict, "T4 (Les Combes)") },
];

const turns: TurnIdentity[] = [
  { key: "t4", number: 4, name: "Les Combes" },
  { key: "t8", number: 8, name: "Pouhon" },
];

/** Replay controller stand-in: records the last focus request so clicks are visible. */
function FocusRecorder({ children }: { children: React.ReactNode }) {
  const [active, setActive] = useState<CornerAction | null>(null);
  const [loop, setLoop] = useState(false);
  const controller: CornerFocusController = {
    focus: (action, options) => {
      setActive(action);
      setLoop(options.loop);
      return true;
    },
    clear: () => setActive(null),
    active: null,
    running: active !== null,
    turns,
    target: "solo",
    enabled: true,
  };
  return (
    <CornerFocusProvider value={controller}>
      {children}
      <p className="mt-3 text-app-compact text-app-text-secondary" data-testid="focus-readout">
        {active ? `Focused ${active.label} (${active.target})${loop ? " — looping" : ""}` : "Click a corner reference in the verdict. Shift-click loops."}
      </p>
    </CornerFocusProvider>
  );
}

/** Corner names in AI text render as links; clicking focuses the replay on that corner. */
export const ActionableCornerReferences: StoryObj = {
  render: () => (
    <div className="w-[600px]">
      <FocusRecorder>
        <AnalysisDisplay analysis={{ ...analysis, actions: cornerActions }} segments={segments} usage={usage} onJumpToFrac={() => {}} />
      </FocusRecorder>
    </div>
  ),
};

const chatReply = "Your **T4 (Les Combes)** entry is the biggest loss: trail brake deeper there. Compare it with T8 (Pouhon), where the car is already well balanced.";

/** Chat reply: corner names in assistant markdown become links; other markdown is untouched. */
export const ChatCornerReferences: StoryObj = {
  render: () => (
    <div className="w-[22rem]">
      <FocusRecorder>
        <CornerActionMarkdown text={chatReply} actions={cornerReferences(chatReply, turns, "solo")} />
      </FocusRecorder>
    </div>
  ),
};

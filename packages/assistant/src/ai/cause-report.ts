import type {
  CauseEvidence, LapCauseTrees, SetupDirection, SideEffectId, SkipReason, SymptomCause, SymptomCauseTree,
} from "@raceiq/shared/racing/tuning/causes";
import { changeSideEffects } from "@raceiq/backend-core/ai/tune-cause-catalog";

const MAX_TREES = 12;

const SIDE_EFFECTS: Record<SideEffectId, string> = {
  "less-rear-stability-braking": "The rear is less stable under braking.",
  "less-front-braking": "The front tires do less of the braking.",
  "slower-steering-response": "The car responds more slowly to steering.",
  "less-rear-response": "The rear responds more slowly.",
  "less-high-speed-stability": "The car is less stable at high speed.",
  "less-top-speed": "Top speed is lower.",
  "more-high-speed-understeer": "The car understeers more in fast corners.",
  "more-exit-oversteer": "The car oversteers more on corner exit.",
  "more-entry-understeer": "The car understeers more on corner entry.",
  "longer-braking": "Braking distances get longer.",
  "harsher-over-kerbs": "The car is harsher over kerbs.",
  "slower-warm-up": "The tires warm up more slowly.",
};

const SKIPPED: Record<SkipReason, string> = {
  "channel-unavailable": "this game does not send it",
  "not-enough-corners": "too few corners to compare",
  "not-enough-laps": "not enough laps in the stint",
  mixed: "measured, but no clear pattern",
  "target-unknown": "no known target for this game",
};

const EFFECTS: Record<CauseEvidence["effect"], string> = { supports: "for", contradicts: "against", neutral: "measured" };

const words = (id: string) => id.replaceAll("-", " ");
const rounded = (value: number) => String(Number(value.toFixed(3)));

/** What a change makes worse, in words; empty for a pair the cause catalog does not know. */
export function changeWarnings(component: string, direction: SetupDirection): string[] {
  return changeSideEffects(component, direction).map((effect) => SIDE_EFFECTS[effect]);
}

function evidenceText({ id, finding, effect, values }: CauseEvidence): string {
  const measured = values.map(({ value, unit, reference }) => `${rounded(value)} ${unit}${reference === null ? "" : ` vs ${rounded(reference)}`}`).join(", ");
  return `${EFFECTS[effect]}: ${words(id)} ${words(finding)} (${measured})`;
}

function changeText(cause: SymptomCause): string {
  if (cause.category === "driver") return "driving cause, not a setup change";
  const { component, direction, intent, noIntentReason, sideEffects } = cause.change;
  if (component === null) return "no setup change known";
  const proposal = intent ? `engine proposes ${intent.magnitude} for ${intent.scope === "symptom" ? "this symptom" : "the whole lap"}` : `engine: ${words(noIntentReason ?? "not-proposed")}`;
  return `${component} ${direction} (${proposal}). Gets worse: ${sideEffects.map((effect) => SIDE_EFFECTS[effect]).join(" ")}`;
}

function treeText({ kind, corner, verdict, causes, undecidedBy, unavailable }: SymptomCauseTree): string {
  const heading = `${corner ?? "Whole lap"}: ${words(kind)} [${verdict === "ranked" ? "best fit first" : "inconclusive, no order"}]`;
  return [
    heading,
    ...causes.map((cause) => `  - ${words(cause.id)}. ${cause.evidence.map(evidenceText).join("; ")}. ${changeText(cause)}`),
    ...(undecidedBy.length > 0 ? [`  Missing evidence: ${undecidedBy.map(({ id, reason }) => `${words(id)} (${SKIPPED[reason]})`).join("; ")}`] : []),
    ...(unavailable.length > 0 ? [`  Cannot be checked in this game: ${unavailable.map(({ id, missing }) => `${words(id)} (needs ${words(missing)})`).join("; ")}`] : []),
  ].join("\n");
}

/** Competing causes per symptom for the setup engineer; null when the lap has none to explain. */
export function formatCauseReport(causes: LapCauseTrees): string | null {
  if (!causes.available || causes.trees.length === 0) return null;
  const shown = causes.trees.slice(0, MAX_TREES);
  const hidden = causes.trees.length - shown.length;
  return [
    "POSSIBLE CAUSES (what fits each symptom, not proof)",
    ...shown.map(treeText),
    ...(hidden > 0 ? [`${hidden} more symptoms are not listed here.`] : []),
  ].join("\n");
}

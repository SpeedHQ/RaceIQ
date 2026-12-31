import { tryGetGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type {
  CauseChange, CauseEvidence, EvidenceId, SetupDirection, SkippedEvidence, SymptomCause, SymptomCauseTree, SymptomTreeKind, UnavailableCause,
} from "@raceiq/shared/racing/tuning/causes";
import { inferArchitecture } from "@raceiq/game-lmu-metadata/setups/capabilities";
import { knownComponents } from "@raceiq/game-sdk/setups/rules/catalog";
import { type CauseRow, CAUSES, type EvidenceRule, TREE_KINDS } from "./tune-cause-catalog";
import { bottomingWheels, type CauseInput, type EvidenceContext, MEASURE, type Measurement, symptomEvidence, type TreeSubject } from "./tune-cause-evidence";
import { isEnergyShort, PRESSURE_DELTA_WARN } from "./tune-issues";
import { cornerPhaseFrames, cornerSymptomId, type CornerSymptom, lapSymptomId, type Phase, type PhaseSymptom, supportsBottoming } from "./tune-symptoms";
import type { TireCorner } from "./tune-tire-symptoms";

const RULE_SCORE = 2;
const RANKED_LEAD = 2;
const LMU_HYPERCAR = 0;

/** Finds the tune engine's own change for a knob; never builds one. */
export type CauseIntentLookup = (
  symptomIds: readonly string[], component: string, direction: SetupDirection,
) => Pick<CauseChange, "intent" | "noIntentReason">;

type Outcome = ReturnType<(typeof MEASURE)[EvidenceId]>;

const UNDERSTEER_TREES: Record<Phase, SymptomTreeKind> = { entry: "entry-understeer", mid: "mid-understeer", exit: "power-understeer" };
const OVERSTEER_TREES: Record<Phase, SymptomTreeKind> = { entry: "entry-oversteer", mid: "mid-oversteer", exit: "exit-oversteer" };
const FRONT: readonly TireCorner[] = ["FL", "FR"];
const REAR: readonly TireCorner[] = ["RL", "RR"];

function balanceSubject(corner: CornerSymptom, phase: PhaseSymptom): TreeSubject[] {
  const { balance } = phase;
  if (balance === "neutral") return [];
  const symptomIds: [string] = [cornerSymptomId(corner.index, phase.phase, balance)];
  const fastMid = phase.phase === "mid" && corner.speedBand === "fast";
  return balance === "understeer"
    ? [{ kind: fastMid ? "fast-understeer" : UNDERSTEER_TREES[phase.phase], flag: balance, symptomIds, at: { corner, phase }, wheels: FRONT }]
    : [{ kind: fastMid ? "fast-oversteer" : OVERSTEER_TREES[phase.phase], flag: balance, symptomIds, at: { corner, phase }, wheels: REAR }];
}

function slideSubjects(corner: CornerSymptom, phase: PhaseSymptom): TreeSubject[] {
  const balance = balanceSubject(corner, phase);
  if (!phase.wheelspin) return balance;
  const spin = cornerSymptomId(corner.index, phase.phase, "wheelspin");
  const shared = phase.balance === "oversteer" ? balance.flatMap(({ symptomIds }) => symptomIds) : [];
  const wheelspin: TreeSubject = { kind: "exit-wheelspin", flag: "wheelspin", symptomIds: [spin, ...shared], at: { corner, phase }, wheels: REAR };
  return phase.balance === "oversteer" ? [wheelspin] : [...balance, wheelspin];
}

function phaseSubjects(corner: CornerSymptom, phase: PhaseSymptom, frames: EvidenceContext["frames"]): TreeSubject[] {
  const subjects = slideSubjects(corner, phase);
  const lockedFronts = phase.lockupWheels?.filter((wheel) => FRONT.includes(wheel)) ?? [];
  if (lockedFronts.length > 0) {
    subjects.push({ kind: "front-lockup", flag: "brake-lockup", symptomIds: [cornerSymptomId(corner.index, phase.phase, "brake-lockup")], at: { corner, phase }, wheels: lockedFronts });
  }
  if (phase.bottoming) {
    const wheels = bottomingWheels(frames.get(corner.index)?.[phase.phase] ?? []);
    subjects.push({ kind: "bump-instability", flag: "bottoming", symptomIds: [cornerSymptomId(corner.index, phase.phase, "bottoming")], at: { corner, phase }, wheels });
  }
  return subjects;
}

/** One lap-wide tree for every wheel that shows the symptom, worst wheel first. */
function wheelSubject(kind: SymptomTreeKind, flag: "tyre-pressure" | "tyre-temp", wheels: readonly TireCorner[]): TreeSubject[] {
  const [first, ...rest] = wheels.map((wheel) => lapSymptomId(flag, wheel));
  return first === undefined ? [] : [{ kind, flag, symptomIds: [first, ...rest], at: null, wheels }];
}

function lapSubjects({ gameId, symptoms: { aggregate } }: CauseInput): TreeSubject[] {
  const { tyrePressure, tyreTemp, energy } = aggregate;
  // The pressure target is ACC's, so a delta in another game means nothing.
  const high = gameId === "acc" && tyrePressure
    ? [...FRONT, ...REAR].filter((wheel) => tyrePressure[wheel] > PRESSURE_DELTA_WARN).sort((a, b) => tyrePressure[b] - tyrePressure[a])
    : [];
  const cold = (tyreTemp?.corners ?? []).filter(({ thermal }) => thermal === "cold").sort((a, b) => a.coreTempC - b.coreTempC);
  return [
    ...wheelSubject("pressure-high", "tyre-pressure", high),
    ...wheelSubject("tyres-cold", "tyre-temp", cold.map(({ corner }) => corner)),
    ...(energy && isEnergyShort(energy)
      ? [{ kind: "energy-shortfall", flag: "energy-shortfall", symptomIds: [lapSymptomId("energy-shortfall")], at: null, wheels: [] } satisfies TreeSubject]
      : []),
  ];
}

function hasArchitecture(row: CauseRow, { packets }: CauseInput): boolean {
  if (row.category === "driver" || !row.architecture) return true;
  const lmu = packets[0]?.lmu;
  return lmu !== undefined && row.architecture === inferArchitecture({
    className: lmu.vehicleClass === LMU_HYPERCAR ? "Hypercar" : null, carId: lmu.carId || null, carName: lmu.carName,
  });
}

function evidenceEffect(rule: EvidenceRule, { finding }: Measurement): CauseEvidence["effect"] {
  if (rule.supports?.includes(finding)) return "supports";
  return rule.contradicts?.includes(finding) ? "contradicts" : "neutral";
}

const EFFECT_SCORE: Record<CauseEvidence["effect"], number> = { supports: RULE_SCORE, contradicts: -RULE_SCORE, neutral: 0 };

/** Whether the lap shows what the cause cannot do without. */
function requirement(rules: readonly EvidenceRule[], measure: (id: EvidenceId) => Outcome): "met" | "unmet" | { missing: EvidenceId } {
  for (const { id, required } of rules) {
    if (!required) continue;
    const outcome = measure(id);
    if ("reason" in outcome) return outcome.reason === "channel-unavailable" ? { missing: id } : "unmet";
    if (required !== "any" && !required.includes(outcome.finding)) return "unmet";
  }
  return "met";
}

interface CandidateCause { cause: SymptomCause; skipped: SkippedEvidence[] }

function weigh(row: CauseRow, rules: readonly EvidenceRule[], symptom: Measurement, measure: (id: EvidenceId) => Outcome, changeOf: (row: CauseRow) => CauseChange): CandidateCause {
  const evidence: [CauseEvidence, ...CauseEvidence[]] = [{ id: "symptom", effect: "neutral", ...symptom }];
  const skipped: SkippedEvidence[] = [];
  for (const rule of rules) {
    const outcome = measure(rule.id);
    if ("reason" in outcome) skipped.push({ id: rule.id, reason: outcome.reason });
    else evidence.push({ id: rule.id, effect: evidenceEffect(rule, outcome), ...outcome });
  }
  const base = { id: row.id, score: evidence.reduce((sum, { effect }) => sum + EFFECT_SCORE[effect], 0), evidence };
  return {
    cause: row.category === "driver" ? { ...base, category: row.category } : { ...base, category: row.category, change: changeOf(row) },
    skipped,
  };
}

function changeFor(row: CauseRow, { symptomIds, wheels: [wheel] }: TreeSubject, known: ReadonlySet<string>, intentFor: CauseIntentLookup): CauseChange {
  const knob = row.category === "driver" ? null : row.knob;
  const component = knob && wheel ? knob.names(wheel).find((name) => known.has(name)) : undefined;
  if (!knob || !component) {
    return { component: null, direction: null, intent: null, noIntentReason: known.size === 0 ? "game-not-supported" : "not-proposed", sideEffects: [] };
  }
  return { component, direction: knob.direction, ...intentFor(symptomIds, component, knob.direction), sideEffects: [...knob.sideEffects] };
}

/** Skipped evidence of the leading causes, or what would test an alternative when nothing was skipped. */
function undecided(leaders: readonly CandidateCause[], verdict: SymptomCauseTree["verdict"], subject: TreeSubject, measure: (id: EvidenceId) => Outcome): SkippedEvidence[] {
  const byId = new Map(leaders.flatMap(({ skipped }) => skipped).map((entry) => [entry.id, entry]));
  if (verdict === "ranked" || byId.size > 0) return [...byId.values()];
  const id: EvidenceId = subject.at ? "speed-spread" : "stint-spread";
  const outcome = measure(id);
  return [{ id, reason: "reason" in outcome ? outcome.reason : "mixed" }];
}

function rank(candidates: readonly CandidateCause[]): { verdict: SymptomCauseTree["verdict"]; ordered: readonly CandidateCause[]; leaders: readonly CandidateCause[] } {
  const ordered = candidates.toSorted((a, b) => b.cause.score - a.cause.score);
  const [best, second] = ordered;
  if (best && second && best.cause.score - second.cause.score >= RANKED_LEAD) return { verdict: "ranked", ordered, leaders: [best, second] };
  const leaders = candidates.filter(({ cause }) => best !== undefined && best.cause.score - cause.score < RANKED_LEAD);
  return { verdict: "inconclusive", ordered: candidates, leaders };
}

function weighCauses(context: EvidenceContext, measure: (id: EvidenceId) => Outcome, changeOf: (row: CauseRow) => CauseChange): { candidates: CandidateCause[]; unavailable: UnavailableCause[] } {
  const { input, subject } = context;
  const symptom = symptomEvidence(context);
  const candidates: CandidateCause[] = [];
  const unavailable: UnavailableCause[] = [];
  for (const row of CAUSES) {
    if (!row.trees.includes(subject.kind) || !hasArchitecture(row, input)) continue;
    const rules = row.evidence.filter(({ only }) => !only || only.includes(subject.kind));
    const state = requirement(rules, measure);
    if (state === "met") candidates.push(weigh(row, rules, symptom, measure, changeOf));
    else if (state !== "unmet" && row.category !== "hybrid") unavailable.push({ id: row.id, missing: state.missing });
  }
  return { candidates, unavailable };
}

function buildTree(context: EvidenceContext, known: ReadonlySet<string>, intentFor: CauseIntentLookup): SymptomCauseTree {
  const { subject } = context;
  const outcomes = new Map<EvidenceId, Outcome>();
  const measure = (id: EvidenceId): Outcome => {
    const outcome = outcomes.get(id) ?? MEASURE[id](context);
    outcomes.set(id, outcome);
    return outcome;
  };
  const { candidates, unavailable } = weighCauses(context, measure, (row) => changeFor(row, subject, known, intentFor));
  const { verdict, ordered, leaders } = rank(candidates);
  return {
    id: subject.symptomIds[0],
    kind: subject.kind,
    symptomIds: subject.symptomIds,
    corner: subject.at?.corner.label ?? null,
    distanceFrac: subject.at?.corner.distanceFrac ?? null,
    verdict,
    causes: ordered.map(({ cause }) => cause),
    undecidedBy: undecided(leaders, verdict, subject, measure),
    unavailable,
  };
}

function unmeasurableKinds({ gameId, packets, symptoms }: CauseInput, { slipAngle, slipRatio }: EvidenceContext["channels"]): SymptomTreeKind[] {
  const missing = new Set<SymptomTreeKind>();
  if (slipAngle.source === "unavailable") {
    for (const kind of [...Object.values(UNDERSTEER_TREES), ...Object.values(OVERSTEER_TREES), "fast-understeer", "fast-oversteer"] as const) missing.add(kind);
  }
  if (slipRatio.source === "unavailable") missing.add("front-lockup").add("exit-wheelspin");
  if (!packets.some(supportsBottoming)) missing.add("bump-instability");
  if (gameId !== "acc") missing.add("pressure-high");
  if (!symptoms.aggregate.tyreTemp) missing.add("tyres-cold");
  return TREE_KINDS.filter((kind) => missing.has(kind));
}

/** Explains every symptom the tune engine emitted; it never looks for new ones. */
export function buildCauseTrees(input: CauseInput, intentFor: CauseIntentLookup): { trees: SymptomCauseTree[]; unmeasurable: SymptomTreeKind[] } {
  const channels = resolveAnalysisTelemetry(tryGetGame(input.gameId));
  const known = new Set(knownComponents(input.gameId, input.carModel));
  const frames = new Map(input.corners.flatMap((corner) => {
    const phases = cornerPhaseFrames(input.packets, corner);
    return phases ? [[corner.index, phases] as const] : [];
  }));
  const subjects = [
    ...input.symptoms.corners.flatMap((corner) => corner.phases.flatMap((phase) => phaseSubjects(corner, phase, frames))),
    ...lapSubjects(input),
  ];
  const place = ({ at }: TreeSubject) => (at ? at.corner.distanceFrac ?? 1 : 2);
  subjects.sort((a, b) => place(a) - place(b) || TREE_KINDS.indexOf(a.kind) - TREE_KINDS.indexOf(b.kind));
  return {
    trees: subjects.map((subject) => buildTree({ input, subject, channels, frames }, known, intentFor)),
    unmeasurable: unmeasurableKinds(input, channels),
  };
}

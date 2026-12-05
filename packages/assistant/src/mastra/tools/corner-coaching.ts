import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { resolveScopedLap } from "./lap-scope";
import { getLatestChatTurnText } from "../../ai/chat-message-context";

const inputSchema = z.object({ lapId: z.number().int().positive().optional(), kinds: z.array(z.enum(["brake", "line"])).min(1).max(2) });
type Candidate = { evidenceId: string; actionId: string | null };
type Lookup = { available: false; reason: string } | { available: true; targetLap: number; kind: "brake" | "line"; corners: Candidate[] };
type Reader = (lapId: number, kind: "brake" | "line") => Promise<Lookup>;
const selections = new WeakMap<object, { candidates: Candidate[]; selected: boolean }>();
const readers = new WeakMap<object, Reader>();

export function setCornerCoachingReader(context: object, read: Reader) {
  readers.set(context, read);
}

export const cornerAnswerRules = `For brake-point and driven-line questions, use this turn's get_corner_coaching result before recommending a marker or line change. For a pace question with a segment overview, answer about largestLoss only. A negative delta is a gain, never a loss. If rankedLosses is empty, report no measured loss in the timed segments. Do not substitute a different corner or reference lap.
Describe where the gap first grows using the distance window, speed and pedal readings for both laps. For a straight check precedingCornerExit first. A difference is an observation, not proof of cause. Give one test tied to the measured local difference and one observable next-lap check. Use a measured corner instruction only if its corner, reference and phase support that difference. When no local difference supports a change, state what was measured and what remains unknown; do not prescribe a change.
For focus or improvement questions, explicitly compare the two driven lines using largestLoss.drivenLine. State the measured lateral separation in metres, the phase, and whether the quicker reference ran wider, tighter or similarly there. Treat a supported width change as one test, not an ideal line or proof it caused the gap. If the gap starts before that phase, say so. With similar lines, focus on the measured inputs instead. An empty phases list means no reliable offset: say width advice is unavailable, not that the lines matched.
Label practiceComparison rows as practice comparisons involving an invalid lap, not valid benchmarks.
Separate two findings: detector describes a pedal sequence, not a cause or prescription; instruction comes from a measured comparison. An absent detector does not cancel an instruction. For an instruction, lead with its corner, phase (entry, apex or exit), action, direction and metres. Cite both driver-visible lap numbers and their segment times. For coasting, check coast duration and exit speed next lap. A measured gap is not a promised gain.
Return the tool's experiment, not an alternative drill. When instruction is null the experiment is a control lap: repeat the same path and marker unchanged and check the specified observable. This also applies when the driver explicitly asks for an experiment or proposes a direction. Do not trial an unsupported change even tentatively. For fastest or joint-fastest, say which applies among measured eligible laps. For unranked, explain why comparison is unavailable. Never compare a lap to itself. Use the driver's language.`;
const paceQuestion = /\b(?:where|how|what)\s+(?:(?:can|could|should|do)\s+(?:i|we)\s+|to\s+)(?:improve|(?:go|get|drive|lap)\s+(?:faster|quicker)|(?:find|gain|save)\s+(?:lap\s+)?time)|\b(?:losing|lose|lost)\s+(?:(?:the|my|most|more|of)\s+)*time\b/i;
export function isGeneralPaceQuestion(text: string) {
  return paceQuestion.test(text);
}
const cornerCoachingTools: readonly string[] = ["get_corner_coaching", "select_corner_action"];
export function cornerCoachingStep(context: Parameters<typeof getLatestChatTurnText>[0], step: number, tools: readonly string[]) {
  const selection = context && selections.get(context);
  if (step > 0 && selection) {
    return selection.selected
      ? { toolChoice: "auto" as const, activeTools: tools.filter(tool => !cornerCoachingTools.includes(tool)) }
      : { toolChoice: "required" as const, activeTools: ["select_corner_action"] };
  }
  if (step !== 0) return;
  const text = getLatestChatTurnText(context);
  if (/\b(?:setup|bias|pressure|offset measurement)\b/i.test(text)) return;
  if (paceQuestion.test(text) || /\b(?:brak(?:e|ing) (?:earlier|later|point|marker)|where should i brake|go (?:wider|tighter)|(?:line|braking) drill|(?:wider|tighter) line|(?:fastest|quickest|quicker) (?:measured )?(?:corners?|segments?)|(?:corner|segment) times?)\b/i.test(text)) {
    return { toolChoice: "required" as const, activeTools: ["get_corner_coaching"] };
  }
}

export const getCornerCoachingTool = createTool({
  id: "get_corner_coaching",
  description: "For general pace questions request both kinds [\"brake\", \"line\"] in one call. For focused questions request only the relevant kind. Results are ordered by requested kind. Prioritize a measured time gap with a supported instruction; cite the corner, both lap numbers, times, direction and distance. Reference laps can differ by corner. Report samePatternLaps out of quickerLaps if measured. First-brake-application means onset, never release. Distinguish no quicker measured corner, unavailable timing and no comparable lap. Coasting alone does not establish early braking. Test exit speed and repeatability; never promise the observed gain. Explain in the driver's language.",
  inputSchema,
  execute: async ({ lapId, kinds }, context) => {
    const requestContext = context?.requestContext;
    const id = resolveScopedLap(requestContext, lapId);
    const read = requestContext && readers.get(requestContext);
    const results = [];
    for (const kind of new Set(kinds)) {
      const result = read ? await read(id, kind) : { available: false as const, reason: "Corner coaching unavailable in this request." };
      results.push({ ...result, kind });
    }
    const candidates = results.flatMap(result => result.available ? result.corners : []);
    if (requestContext && candidates.length) {
      const prior = selections.get(requestContext);
      if (prior) prior.candidates.push(...candidates);
      else selections.set(requestContext, { candidates, selected: false });
    }
    return results;
  },
});

export const selectCornerActionTool = createTool({
  id: "select_corner_action",
  description: "Select one or more exact evidenceId/actionId pairs from this turn's lookup in a single call. Select only rows relevant to the question. For broad pace questions lead with the largest supported gap. For a single drill select one row. Select null only for a measured no-change row. Use the returned rows to answer; do not show internal IDs.",
  inputSchema: z.object({ actions: z.array(z.object({ evidenceId: z.string(), actionId: z.string().nullable() }).strict()).min(1) }).strict(),
  execute: async ({ actions }, context) => {
    const selection = context?.requestContext && selections.get(context.requestContext);
    if (!selection) throw Error("No matching action and evidence in this request");
    const rows = actions.map(({ evidenceId, actionId }) => {
      const row = selection.candidates.find(candidate => candidate.evidenceId === evidenceId && candidate.actionId === actionId);
      if (!row) throw Error("No matching action and evidence in this request");
      return row;
    });
    selection.selected = true;
    return rows;
  },
});

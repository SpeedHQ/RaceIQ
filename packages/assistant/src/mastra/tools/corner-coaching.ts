import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { resolveScopedLap } from "./lap-scope";
import { getLatestChatTurnText } from "../../ai/chat-message-context";

const inputSchema = z.object({ lapId: z.number().int().positive().optional(), kind: z.enum(["brake", "line"]) });
type Reader = (lapId: number, kind: "brake" | "line") => Promise<unknown>;
const readers = new WeakMap<object, Reader>();

export function setCornerCoachingReader(context: object, read: Reader) {
  readers.set(context, read);
}

export const cornerAnswerRules = `For pace, brake-point and driven-line questions, use this turn's get_corner_coaching result before recommending a change. For an open question prioritize the actionable corner with the largest measured gap. Consistency, symptoms and track guides do not override a matched instruction.
Separate two findings: detector describes a pedal sequence, not a cause or prescription; instruction comes from a measured comparison. An absent detector does not cancel an instruction. For an instruction, lead with its corner, phase (entry, apex or exit), action, direction and metres. Cite both driver-visible lap numbers and their segment times. For coasting, check coast duration and exit speed next lap. A measured gap is not a promised gain.
Return the tool's experiment, not an alternative drill. When instruction is null the experiment is a control lap: repeat the same path and marker unchanged and check the specified observable. This also applies when the driver explicitly asks for an experiment or proposes a direction. Do not trial an unsupported change even tentatively. For fastest or joint-fastest, say which applies among measured eligible laps. For unranked, explain why comparison is unavailable. Never compare a lap to itself. Use the driver's language.`;
const paceQuestion = /\b(?:where|how|what)\s+(?:(?:can|could|should|do)\s+(?:i|we)\s+|to\s+)(?:improve|(?:go|get|drive|lap)\s+(?:faster|quicker)|(?:find|gain|save)\s+(?:lap\s+)?time)\b/i;
export function cornerCoachingStep(context: Parameters<typeof getLatestChatTurnText>[0], step: number) {
  if (step !== 0) return;
  const text = getLatestChatTurnText(context);
  if (/\b(?:setup|bias|pressure|offset measurement)\b/i.test(text)) return;
  if (paceQuestion.test(text) || /\b(?:brak(?:e|ing) (?:earlier|later|point|marker)|where should i brake|go (?:wider|tighter)|(?:line|braking) drill|(?:wider|tighter) line|(?:fastest|quickest|quicker) (?:measured )?(?:corners?|segments?)|(?:corner|segment) times?)\b/i.test(text)) {
    return { toolChoice: "required" as const, activeTools: ["get_corner_coaching"] };
  }
}

export const getCornerCoachingTool = createTool({
  id: "get_corner_coaching",
  description: "For general pace questions inspect all measured corners on the target lap. Prioritize a measured time gap with a supported instruction; cite the corner, both lap numbers, times, direction and distance. If this kind has no instruction, check the other kind before recommending a change. Reference laps can differ by corner. Report samePatternLaps out of quickerLaps if measured. First-brake-application means onset, never release. Distinguish no quicker measured corner, unavailable timing and no comparable lap. Coasting alone does not establish early braking. Test exit speed and repeatability; never promise the observed gain. Explain in the driver's language.",
  inputSchema,
  execute: async ({ lapId, kind }, context) => {
    const requestContext = context?.requestContext;
    const id = resolveScopedLap(requestContext, lapId);
    const read = requestContext && readers.get(requestContext);
    return read ? read(id, kind) : { available: false, reason: "Corner coaching unavailable in this request." };
  },
});

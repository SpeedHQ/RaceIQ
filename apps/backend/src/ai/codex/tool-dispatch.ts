import { z } from "zod";

const Call = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  callId: z.string().min(1).max(256),
  tool: z.string().min(1).max(128),
  namespace: z.string().nullish(),
  arguments: z.unknown(),
}).strict();

type ToolResult = { success: boolean; contentItems: Array<{ type: "inputText"; text: string }> };
type Tool = { access: "read" | "experiment" | "engineer" | "coach"; input: z.ZodType; execute(input: unknown, signal: AbortSignal): Promise<string> };
const failure = (): ToolResult => ({ success: false, contentItems: [{ type: "inputText", text: "Tool request rejected or failed." }] });

type Role = "chat" | "engineer" | "coach";

function authorizedTool(tool: Tool, name: string, role: Role): boolean {
  if (name === "apply_changes" && role !== "engineer") return false;
  if (name === "record_drill" && role !== "coach") return false;
  if (role === "chat" && tool.access !== "read") return false;
  if (tool.access === "engineer" && role !== "engineer") return false;
  return tool.access !== "coach" || role === "coach";
}

async function executeTool(tool: Tool, input: unknown, signal: AbortSignal): Promise<ToolResult> {
  try {
    if (signal.aborted) return failure();
    const text = await tool.execute(input, signal);
    if (signal.aborted || typeof text !== "string" || Buffer.byteLength(text) > 512 * 1024) return failure();
    return { success: true, contentItems: [{ type: "inputText", text }] };
  } catch { return failure(); }
}

/** One instance per turn. Domain writes still require their own durable idempotency. */
export function createCodexToolDispatcher(options: {
  threadId: string;
  turnId: () => string | undefined;
  role: "chat" | "engineer" | "coach";
  tools: Readonly<Record<string, Tool>>;
}): (params: unknown, signal: AbortSignal) => Promise<ToolResult> {
  const calls = new Map<string, { fingerprint: string; result: Promise<ToolResult> }>();
  return async (params, signal) => {
    const parsed = Call.safeParse(params);
    if (!parsed.success || signal.aborted || !Object.hasOwn(params as object, "arguments")) return failure();
    const call = parsed.data;
    const currentTurn = options.turnId();
    if (call.threadId !== options.threadId || !currentTurn || call.turnId !== currentTurn || call.namespace != null) return failure();
    const tool = Object.hasOwn(options.tools, call.tool) ? options.tools[call.tool] : undefined;
    if (!tool || !authorizedTool(tool, call.tool, options.role)) return failure();
    const input = tool.input.safeParse(call.arguments);
    if (!input.success) return failure();
    const fingerprint = JSON.stringify([call.tool, call.arguments]);
    const existing = calls.get(call.callId);
    if (existing) return existing.fingerprint === fingerprint ? existing.result : failure();
    if (calls.size >= 1024) return failure();
    const result = executeTool(tool, input.data, signal);
    calls.set(call.callId, { fingerprint, result });
    return result;
  };
}

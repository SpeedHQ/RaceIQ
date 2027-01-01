import { spyOn } from "bun:test";

interface ScriptedCall { name: string; args: Record<string, unknown> }
/** Tool calls the model makes together, or its closing text. */
type ScriptedStep = ScriptedCall[] | string;

interface ModelRequest { messages: { role: string }[]; tools?: { function: { name: string } }[] }

function completion(step: ScriptedStep): Response {
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const body = typeof step === "string"
    ? chunk({ role: "assistant", content: step }, null) + chunk({}, "stop")
    : chunk({
      role: "assistant",
      tool_calls: step.map(({ name, args }, index) => ({ index, id: crypto.randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) } })),
    }, null) + chunk({}, "tool_calls");
  return new Response(`${body}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

/** Stands in for an OpenAI-compatible model that answers each request with the next step, and records what it received. */
export function scriptModel(steps: (ScriptedStep | Promise<ScriptedStep>)[]) {
  const requests: ModelRequest[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (!init?.body) return new Response("", { status: 404 });
    requests.push(JSON.parse(String(init.body)) as ModelRequest);
    return completion(await (steps[requests.length - 1] ?? "Done."));
  }) as typeof fetch);
  return { requests, restore: () => spy.mockRestore() };
}

import { AnalystOutputSchema } from "@raceiq/backend-core/ai/output-schema";

export async function freshLapReport(server: URL, lapId: number, model: string) {
  const response = await fetch(new URL(`/api/laps/${lapId}/analyse?regenerate=true`, server), {
    method: "POST", headers: { Origin: server.origin }, redirect: "error", signal: AbortSignal.timeout(300000),
  });
  if (!response.ok) throw new Error(`Lap report: HTTP ${response.status}`);
  const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
  const error = events.find(event => event.type === "error");
  if (error) throw new Error(error.message ?? "Report generation failed");
  const result = events.findLast(event => event.type === "result");
  if (!result || result.cached !== false || result.usage?.model !== model) throw new Error("No fresh report from the requested model");
  return { usage: result.usage, report: AnalystOutputSchema.parse(JSON.parse(result.analysis)) };
}

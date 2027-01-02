import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { analyzeLapIssues } from "@raceiq/experiments/lap-issues";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

const IssueShape = z.object({
  kind: z.string(),
  severity: z.string(),
  corner: z.string().optional(),
  detail: z.string(),
  lapNumber: z.number().optional(),
});

const MAX_ISSUE_LAPS = 8;
const MIN_TELEMETRY_FRAMES = 30;

type SessionLap = Pick<LapMeta, "id" | "lapNumber" | "lapTime" | "isValid">;
interface LapIssues { lapId: number; lapNumber: number; issues: TuneIssue[] }

const failed = (error: string) => ({ ok: false, error, laps: [] });

async function findLapIssues({ id, lapNumber }: SessionLap): Promise<LapIssues | null> {
  const lap = await getLapById(id);
  if (!lap || lap.telemetry.length < MIN_TELEMETRY_FRAMES) return null;
  const issues = await analyzeLapIssues(lap.telemetry);
  return { lapId: id, lapNumber, issues: issues.map((issue) => ({ ...issue, lapNumber })) };
}

async function checkLap(sessionLaps: readonly SessionLap[], lapId: number) {
  const meta = sessionLaps.find(({ id }) => id === lapId);
  if (!meta) return failed(`Lap ${lapId} is not in this session.`);
  const found = await findLapIssues(meta);
  return found ? { ok: true, laps: [found] } : failed(`Lap ${lapId} has no analysable telemetry.`);
}

async function checkSession(sessionLaps: readonly SessionLap[]) {
  const analysable = sessionLaps.filter(({ isValid, lapTime }) => isValid && lapTime > 0);
  const laps: LapIssues[] = [];
  for (const meta of analysable.slice(0, MAX_ISSUE_LAPS)) {
    const found = await findLapIssues(meta);
    if (found) laps.push(found);
  }
  if (laps.length === 0) return failed("No valid lap with telemetry to check, so nothing is known about the setup yet.");
  return { ok: true, truncated: analysable.length > MAX_ISSUE_LAPS, laps };
}

export function createSetupIssuesTool(resolveLaps: (context: { get(key: string): unknown } | undefined) => readonly SessionLap[]) {
  return createTool({
    id: "get-setup-issues",
    description:
      "Read-only. Detect setup-relevant symptoms such as understeer, oversteer, brake lockup, " +
      "suspension bottoming, and tyre-pressure issues. These are not confirmed setup faults; driver inputs can also cause them. " +
      "Pass lapId for one lap; omit it to scan every analysable lap in the session (capped, newest matter most). " +
      "Rejects a lapId that isn't in this session.",
    inputSchema: z.object({ lapId: z.number().int().positive().optional() }),
    outputSchema: z.object({
      ok: z.boolean(),
      error: z.string().optional(),
      truncated: z.boolean().optional(),
      laps: z.array(z.object({
        lapId: z.number(),
        lapNumber: z.number(),
        issues: z.array(IssueShape),
      })).default([]),
    }),
    execute: async ({ lapId }, execCtx) => {
      const sessionLaps = resolveLaps(execCtx?.requestContext);
      try {
        return lapId == null ? await checkSession(sessionLaps) : await checkLap(sessionLaps, lapId);
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error));
      }
    },
  });
}

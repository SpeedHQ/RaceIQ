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

export function createSetupIssuesTool(resolveLaps: (context: { get(key: string): unknown } | undefined) => readonly Pick<LapMeta, "id" | "lapNumber" | "lapTime" | "isValid">[]) {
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
    execute: async (inputData, execCtx) => {
      const sessionLaps = resolveLaps(execCtx?.requestContext);

      const issuesForLap = async (meta: (typeof sessionLaps)[number]) => {
        const lap = await getLapById(meta.id);
        if (!lap || lap.telemetry.length < MIN_TELEMETRY_FRAMES) return null;
        const issues = await analyzeLapIssues(lap.telemetry);
        return issues.map((issue) => ({ ...issue, lapNumber: meta.lapNumber }));
      };

      try {
        if (inputData.lapId != null) {
          const meta = sessionLaps.find((l) => l.id === inputData.lapId);
          if (!meta) return { ok: false, error: `Lap ${inputData.lapId} is not in this session.`, laps: [] };
          const issues = await issuesForLap(meta);
          if (issues == null) return { ok: false, error: `Lap ${inputData.lapId} has no analysable telemetry.`, laps: [] };
          return { ok: true, laps: [{ lapId: meta.id, lapNumber: meta.lapNumber, issues }] };
        }

        const analysable = sessionLaps.filter((l) => l.isValid && l.lapTime > 0);
        const truncated = analysable.length > MAX_ISSUE_LAPS;
        const scoped = analysable.slice(0, MAX_ISSUE_LAPS);
        const laps: { lapId: number; lapNumber: number; issues: TuneIssue[] }[] = [];
        for (const meta of scoped) {
          const issues = await issuesForLap(meta);
          if (issues != null) laps.push({ lapId: meta.id, lapNumber: meta.lapNumber, issues });
        }
        if (laps.length === 0) return { ok: false, error: "No valid lap with telemetry to check, so nothing is known about the setup yet.", laps: [] };
        return { ok: true, truncated, laps };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error), laps: [] };
      }
    },
  });
}

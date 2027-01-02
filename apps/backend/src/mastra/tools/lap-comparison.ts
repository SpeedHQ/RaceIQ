import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { scopedLapNumber } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { compareLaps } from "@raceiq/backend-core/lap-analysis/comparison";
import { detectCorners } from "@raceiq/backend-core/lap-analysis/corners";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";
import type { CleanLapAggregate } from "../../experiments/lap-evidence/aggregate";

type ToolContext = { get(key: string): unknown } | undefined;

export function createCompareLapsTool(isInScope: (context: ToolContext, lapId: number) => boolean) {
  return createTool({
    id: "compare-laps",
    description:
      "Read-only. Head-to-head comparison of two laps in this session: overall time delta and a per-corner " +
      "time-delta breakdown, via the SAME comparison engine the lap-compare view uses. No raw telemetry traces " +
      "returned — just the deltas. Rejects a lapId that isn't in this session.",
    inputSchema: z.object({
      lapId1: z.number().int().positive(),
      lapId2: z.number().int().positive(),
    }),
    outputSchema: z.object({
      ok: z.boolean(),
      error: z.string().optional(),
      lapA: z.object({ lapId: z.number(), lapNumber: z.number(), lapTime: z.number() }).optional(),
      lapB: z.object({ lapId: z.number(), lapNumber: z.number(), lapTime: z.number() }).optional(),
      timeDeltaSec: z.number().optional().describe("Final cumulative delta: positive = lap A slower overall."),
      corners: z.array(z.object({
        label: z.string(),
        deltaSeconds: z.number().describe("Lap A minus lap B in seconds; negative means lap A was faster."),
        timeA: z.number(),
        timeB: z.number(),
      })).optional(),
    }),
    execute: async (inputData, execCtx) => {
      if (inputData.lapId1 === inputData.lapId2) return { ok: false, error: "Cannot compare a lap with itself." };
      const outside = [inputData.lapId1, inputData.lapId2].find((lapId) => !isInScope(execCtx?.requestContext, lapId));
      if (outside !== undefined) return { ok: false, error: `Lap ${outside} is not in this session.` };

      const lapA = await getLapById(inputData.lapId1);
      const lapB = await getLapById(inputData.lapId2);
      if (!lapA || !lapB) return { ok: false, error: "One or both laps could not be loaded." };
      if (lapA.telemetry.length === 0 || lapB.telemetry.length === 0) {
        return { ok: false, error: "One or both laps have no telemetry data." };
      }
      const corners = detectCorners(lapA.telemetry);
      const track = resolveTrack(lapA.gameId, lapA.trackId);
      const result = compareLaps(lapA.telemetry, lapB.telemetry, corners, {
        lapAIsValid: lapA.isValid,
        lapBIsValid: lapB.isValid,
        trackLengthMeters: track.lengthMeters,
      });
      const timeDeltaSec = result.timeDelta.length > 0 ? result.timeDelta[result.timeDelta.length - 1]! : 0;

      return {
        ok: true,
        lapA: { lapId: lapA.id, lapNumber: scopedLapNumber(execCtx?.requestContext, lapA), lapTime: lapA.lapTime },
        lapB: { lapId: lapB.id, lapNumber: scopedLapNumber(execCtx?.requestContext, lapB), lapTime: lapB.lapTime },
        timeDeltaSec,
        corners: result.cornerDeltas.map((c) => ({ label: c.label, deltaSeconds: c.deltaSeconds, timeA: c.timeA, timeB: c.timeB })),
      };
    },
  });
}

export function createLapConsistencyTool(loadAggregate: (context: ToolContext) => Promise<CleanLapAggregate>) {
  return createTool({
    id: "compare-lap-consistency",
    description:
      "Read-only. Get the per-corner racing-line and input consistency across the session's clean lap pool — " +
      "the same data summarised under CONSISTENCY BY CORNER in the context block, in full. Use for a deeper " +
      "on-demand look when deciding whether a slow or twitchy corner is a genuine setup issue or a driving " +
      "inconsistency (LOW TRUST corners point at the driver, not the car).",
    inputSchema: z.object({}),
    outputSchema: z.object({
      available: z.boolean(),
      summary: z.string(),
      corners: z.array(z.object({
        corner: z.string(),
        lateralSpreadM: z.number(),
        brakeVar: z.number(),
        throttleVar: z.number(),
        lowTrust: z.boolean(),
      })).default([]),
    }),
    execute: async (_input, execCtx) => {
      const agg = await loadAggregate(execCtx?.requestContext);
      const corners = agg.consistency.cornerConsistency;
      if (!corners) {
        return {
          available: false,
          summary: "Not enough clean laps (need ≥ 2) to measure line/input consistency.",
          corners: [],
        };
      }
      const lowTrust = corners.filter((c) => c.lowTrust).map((c) => c.corner);
      const summary = lowTrust.length
        ? `Low-trust (driving-inconsistent) corners: ${lowTrust.join(", ")}. Other corners show a trustworthy line/input signal.`
        : "All corners show a consistent line/inputs across the clean laps — deviations reflect the car, not the driver.";
      return { available: true, summary, corners };
    },
  });
}

import { createCompareCornerTool } from "@raceiq/assistant/mastra/tools/compare-corner";
import { resolveLapCorners, resolveLapSegments } from "../../tracks/corner-resolution";

export const compareCornerAcrossLapsTool = createCompareCornerTool({ resolveSegments: resolveLapSegments, resolveCorners: resolveLapCorners });

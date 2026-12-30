import { createContext } from "react";
import uPlot from "uplot";

export type LanePlot = typeof uPlot;

/** The chart class of the telemetry lanes. uPlot needs a canvas, so a test without one provides its own. */
export const LanePlotContext = createContext<LanePlot>(uPlot);

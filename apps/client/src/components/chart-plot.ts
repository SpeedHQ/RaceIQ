import { createContext } from "react";
import uPlot from "uplot";

export type ChartPlot = typeof uPlot;

/** The chart class of the telemetry charts. uPlot needs a canvas, so a test without one provides its own. */
export const ChartPlotContext = createContext<ChartPlot>(uPlot);

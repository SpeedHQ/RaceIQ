import type uPlot from "uplot";
import type { ChartPlot } from "../../src/components/chart-plot";

interface ChartDouble {
  options: uPlot.Options;
  data: uPlot.AlignedData;
  root: HTMLElement;
  over: HTMLElement;
  range: { min: number; max: number } | null;
  hover: (index: number | null) => void;
}

let onPage: ChartDouble[] = [];

function drawChart(options: uPlot.Options, data: uPlot.AlignedData, container: HTMLElement): ChartDouble {
  const root = document.createElement("div"), over = document.createElement("div");
  const cursor: { left: number; top: number; idx: number | null } = { left: -10, top: -10, idx: null };
  root.append(over);
  container.append(root);
  const chart = {
    options, data, root, over, cursor,
    range: null as ChartDouble["range"],
    posToVal: (left: number) => left,
    setScale(_axis: string, range: { min: number; max: number }): void { chart.range = range; },
    setCursor() {},
    setSize() {},
    destroy(): void {
      root.remove();
      onPage = onPage.filter((other) => other !== chart);
    },
    hover(index: number | null): void {
      cursor.idx = index;
      for (const moved of options.hooks!.setCursor!) moved!(chart as never);
    },
  };
  onPage.push(chart);
  for (const ready of options.hooks!.ready!) ready!(chart as never);
  return chart;
}

/** Stands in for uPlot, which needs a canvas. One pixel is one unit of the x axis. */
export const chartDouble = function (...args: Parameters<typeof drawChart>) { return drawChart(...args); } as unknown as ChartPlot;

export const chartsOnPage = (): readonly ChartDouble[] => onPage;
export const chartIn = (container: Element): ChartDouble => onPage.find((chart) => container.contains(chart.root))!;

import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReplayHost } from "../../contracts/host";
import type { ReplaySession, SpectateLap } from "@raceiq/lap-replay-contracts";
import { ReplayProvider } from "../../ui/host";
import { SpectateOverview } from "../../ui/SpectateOverview";
import { createSpectateController } from "../../ui/spectate-replay";

test.each(["raceroom", "f1-2025"] as const)("the %s overview keeps east on the right and south at the bottom", (gameId) => {
  const points = [[10, 10], [20, 14], [31, 18]];
  const lap: SpectateLap = {
    samples: points.map(([x, z], index) => ({
      time: index, distance: index, run: 0,
      values: { "motion.position-x": x!, "motion.position-z": z! },
    })),
    duration: 2, distance: 2, hasProgress: true,
    replay: { lapId: 1, requestedSemanticIds: [], envelopes: [] },
  };
  const host = { m: new Proxy({}, { get: (_, key) => () => String(key) }) } as unknown as ReplayHost;
  const comparison = { lapA: { lapNumber: 2 } } as ReplaySession["comparison"];
  const pair: ReplaySession = { gameId, a: lap, b: null, comparison };
  const controller = createSpectateController(lap, null);
  try {
    const svg = renderToStaticMarkup(<ReplayProvider host={host}>
      <SpectateOverview pair={pair} controller={controller} segments={[]} cornerFocus={{ active: null, running: false, enabled: false, focus: () => false, clear: () => {} }} focus={{ mode: "inputs", legend: [], color: () => "--ch-throttle" }} />
    </ReplayProvider>);
    const projected = svg.match(/<polyline points="([^"]+)"/)?.[1]?.split(" ").map(point => point.split(",").map(Number));
    expect(projected).toHaveLength(3);
    const [[ax, ay], [bx, by], [cx, cy]] = projected! as [number, number][];
    expect(bx).toBeGreaterThan(ax);
    expect(by).toBeGreaterThan(ay);
    expect((bx - ax) * (cy - by) - (by - ay) * (cx - bx)).toBeLessThan(0);
  } finally {
    controller.dispose();
  }
});

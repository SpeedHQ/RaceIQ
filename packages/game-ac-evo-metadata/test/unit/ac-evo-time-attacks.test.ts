import { describe, expect, test } from "bun:test";
import { AC_EVO_FREE_ROAM_MAPS } from "../../src/racing/tracks/catalogs/ac-evo";
import { findAcEvoFreeRoamRoute, getAcEvoFreeRoamRoutes, matchTimeAttackRun, timeAttackRouteFacts, type TimeAttackPathPoint } from "../../src/racing/free-roam/time-attacks";
import type { TimeAttackRoute } from "../../src/racing/free-roam/types";

/** A straight east-bound route: spawn at 0, start at 20, checkpoints at 100 and 200, finish at 300. */
const ROUTE: TimeAttackRoute = {
  id: "ta_straight",
  name: "Straight",
  spawn: { x: 0, z: 0 },
  gates: [
    { kind: "start", x: 20, z: 0, radius: 5 },
    { kind: "checkpoint", x: 100, z: 0, radius: 5 },
    { kind: "checkpoint", x: 200, z: 0, radius: 5 },
    { kind: "finish", x: 300, z: 0, radius: 5 },
  ],
  path: Array.from({ length: 57 }, (_, index) => ({ x: 20 + index * 5, z: 0 })),
  // A 6 m road; left of east-bound travel is -z.
  leftEdge: Array.from({ length: 57 }, (_, index) => ({ x: 20 + index * 5, y: 0, z: -3 })),
  rightEdge: Array.from({ length: 57 }, (_, index) => ({ x: 20 + index * 5, y: 0, z: 3 })),
};
const OTHER: TimeAttackRoute = { ...ROUTE, id: "ta_other", spawn: { x: 5000, z: 5000 } };

/** One frame per metre along `z = offset`, the timer advancing 10 ms per metre. */
const drive = (from: number, to: number, offset = 0, startMs = 0): TimeAttackPathPoint[] =>
  Array.from({ length: to - from + 1 }, (_, index) => ({ x: from + index, z: offset, timeMs: startMs + index * 10 }));

describe("AC EVO Time Attack run matching", () => {
  test("the route is the one whose spawn the run starts at; splits are the timer at each checkpoint", () => {
    expect(matchTimeAttackRun([OTHER, ROUTE], drive(2, 300))).toEqual({ route: ROUTE, splitsMs: [980, 1980] });
  });

  test("a run starting away from every spawn and start gate matches no route", () => {
    expect(matchTimeAttackRun([ROUTE], drive(60, 300))).toBeNull();
    expect(matchTimeAttackRun([ROUTE], [])).toBeNull();
  });

  test("a checkpoint the car never came near has no split; later ones still time", () => {
    // Detour 40 m north around the first checkpoint.
    const path = [...drive(0, 60), ...drive(60, 140, 40, 600), ...drive(140, 300, 0, 1400)];
    expect(matchTimeAttackRun([ROUTE], path)?.splitsMs).toEqual([null, 2000]);
  });

  test("the split is the closest approach on the first pass, not a later return to the gate", () => {
    const back = drive(100, 200, 0, 2000).reverse().map((point, index) => ({ ...point, timeMs: 3000 + index * 10 }));
    const path = [...drive(0, 200), ...back, ...drive(100, 300, 0, 4000)];
    expect(matchTimeAttackRun([ROUTE], path)?.splitsMs).toEqual([1000, 2000]);
  });

  test("frames the game repeats at one position do not end the approach before the gate", () => {
    const path = drive(2, 300).flatMap((point) => [point, { ...point, timeMs: point.timeMs + 5 }]);
    expect(matchTimeAttackRun([ROUTE], path)?.splitsMs).toEqual([980, 1980]);
  });

  test("a race started from a grid slot behind the spawn matches the route whose start gate it crosses first", () => {
    const elsewhere: TimeAttackRoute = { ...OTHER, gates: ROUTE.gates.map((gate) => ({ ...gate, z: 5000 })) };
    expect(matchTimeAttackRun([elsewhere, ROUTE], drive(-60, 300))?.route).toBe(ROUTE);
  });

  test("a start gate reached only after 30 s of run time cannot identify a grid start", () => {
    expect(matchTimeAttackRun([ROUTE], drive(-60, 300, 0, 30_000))).toBeNull();
  });

  test("a stored run resolves to its route and activity on the map", () => {
    const sprint = getAcEvoFreeRoamRoutes(AC_EVO_FREE_ROAM_MAPS[0]!, "sprint-race")[0]!;
    expect(findAcEvoFreeRoamRoute("eifel", sprint.id)).toMatchObject({ kind: "sprint-race", route: { id: sprint.id } });
    expect(findAcEvoFreeRoamRoute("eifel", "ta_meuspath_nurburg_uphill")?.kind).toBe("time-attack");
    expect(findAcEvoFreeRoamRoute("eifel", "ta_nowhere")).toBeUndefined();
    expect(findAcEvoFreeRoamRoute("atlantis", sprint.id)).toBeUndefined();
  });

  test("Eifel ships 11 routes, each starting at its own spawn with a start, checkpoints and a finish", () => {
    const routes = getAcEvoFreeRoamRoutes(AC_EVO_FREE_ROAM_MAPS[0]!, "time-attack");
    expect(routes).toHaveLength(11);
    expect(new Set(routes.map(route => `${route.spawn.x},${route.spawn.z}`)).size).toBe(11);
    for (const { gates } of routes) {
      expect(gates[0]!.kind).toBe("start");
      expect(gates.at(-1)!.kind).toBe("finish");
      expect(gates.slice(1, -1).every(gate => gate.kind === "checkpoint")).toBe(true);
    }
  });

  test("every shipped route has paired road edges at least every few metres, left of travel on the left", () => {
    for (const kind of ["time-attack", "sprint-race"] as const) {
      for (const { id, path, leftEdge, rightEdge } of getAcEvoFreeRoamRoutes(AC_EVO_FREE_ROAM_MAPS[0]!, kind)) {
        expect(leftEdge.length, id).toBeGreaterThanOrEqual(path.length);
        expect(rightEdge, id).toHaveLength(leftEdge.length);
        const middle = (i: number) => ({ x: (leftEdge[i]!.x + rightEdge[i]!.x) / 2, z: (leftEdge[i]!.z + rightEdge[i]!.z) / 2 });
        let leftSide = 0;
        for (let i = 1; i < leftEdge.length; i++) {
          const a = middle(i - 1), b = middle(i);
          const dx = b.x - a.x, dz = b.z - a.z;
          expect(Math.hypot(dx, dz), id).toBeLessThanOrEqual(5);
          const width = Math.hypot(leftEdge[i]!.x - rightEdge[i]!.x, leftEdge[i]!.z - rightEdge[i]!.z);
          expect(width, id).toBeLessThanOrEqual(30);
          // Left of travel in the EVO plan: the cross product of travel and the offset to the left edge is negative.
          if (dx * (leftEdge[i]!.z - b.z) - dz * (leftEdge[i]!.x - b.x) < 0) leftSide++;
        }
        expect(leftSide / (leftEdge.length - 1), id).toBeGreaterThan(0.95);
      }
    }
  });
});

describe("AC EVO Time Attack route facts", () => {
  test("a straight route is one straight; each leg runs gate to gate", () => {
    const facts = timeAttackRouteFacts(ROUTE);
    expect(facts.lengthM).toBe(280);
    expect(facts.segments).toEqual([{ kind: "straight", startM: 0, endM: 280, startIndex: 0, endIndex: 56 }]);
    expect(facts.legs.map(leg => [leg.distanceM, leg.corners, leg.longestStraightM])).toEqual([[80, 0, 80], [100, 0, 100], [100, 0, 100]]);
    // Three legs make three sectors, one checkpoint to the next each.
    expect(facts.sectors.map(sector => [sector.fromGate, sector.toGate, sector.startM, sector.endM])).toEqual([[0, 1, 0, 80], [1, 2, 80, 180], [2, 3, 180, 280]]);
  });

  test("an S bend is two corners of opposite direction, counted on the leg holding their apex, splitting the straights", () => {
    // East 400 m, a 90° bend of radius 50 m one way, north 300 m, a 90° bend the other way, east 400 m.
    const arc = (cx: number, cz: number, from: number, to: number) =>
      Array.from({ length: 16 }, (_, step) => from + ((to - from) * (step + 1)) / 16).map(angle => ({ x: cx + 50 * Math.cos(angle), z: cz + 50 * Math.sin(angle) }));
    const line = (x0: number, z0: number, dx: number, dz: number, metres: number) => Array.from({ length: metres / 5 }, (_, step) => ({ x: x0 + dx * 5 * step, z: z0 + dz * 5 * step }));
    const path = [...line(0, 0, 1, 0, 400), ...arc(400, 50, -Math.PI / 2, 0), ...line(450, 50, 0, 1, 300), ...arc(500, 350, Math.PI, Math.PI / 2), ...line(500, 400, 1, 0, 405)];
    const route: TimeAttackRoute = {
      ...ROUTE,
      gates: [{ kind: "start", x: 0, z: 0, radius: 5 }, { kind: "checkpoint", x: 450, z: 200, radius: 5 }, { kind: "finish", x: 900, z: 400, radius: 5 }],
      path,
    };
    const { segments, legs, lengthM, sectors } = timeAttackRouteFacts(route);
    const corners = segments.filter(segment => segment.kind === "corner");
    expect(corners.map(corner => corner.number)).toEqual([1, 2]);
    expect(corners[0]!.direction).not.toBe(corners[1]!.direction);
    expect(segments.map(segment => segment.kind)).toEqual(["straight", "corner", "straight", "corner", "straight"]);
    expect(segments.at(-1)!.endM).toBeCloseTo(lengthM);
    expect(legs.map(leg => leg.corners)).toEqual([1, 1]);
    expect(legs[0]!.longestStraightM).toBeGreaterThan(350);
    // Two legs cannot make three checkpoint-to-checkpoint sectors.
    expect(sectors).toEqual([]);
  });

  test("sectors cut at the checkpoint nearest each third of the distance, listing the corners in them", () => {
    // Gates at 0, 20, 40, 90, 180, 190 and 280 m along the straight: thirds fall at 93 m and 187 m.
    const route: TimeAttackRoute = { ...ROUTE, gates: [20, 40, 60, 110, 200, 210, 300].map((x, index, all) => ({ kind: index === 0 ? "start" : index === all.length - 1 ? "finish" : "checkpoint", x, z: 0, radius: 5 })) };
    expect(timeAttackRouteFacts(route).sectors.map(sector => [sector.fromGate, sector.toGate])).toEqual([[0, 3], [3, 5], [5, 6]]);
  });

  test("a tight hairpin is a corner even where the circuit detector calls it weak", () => {
    // East 300 m, a 180° hairpin of radius 8 m, back west 300 m: the hairpin trims shorter than a circuit corner may be.
    const hairpin = Array.from({ length: 6 }, (_, step) => ((step + 1) / 7) * Math.PI - Math.PI / 2).map(angle => ({ x: 300 + 8 * Math.cos(angle), z: 8 + 8 * Math.sin(angle) }));
    const path = [
      ...Array.from({ length: 61 }, (_, step) => ({ x: step * 5, z: 0 })),
      ...hairpin,
      ...Array.from({ length: 61 }, (_, step) => ({ x: 300 - step * 5, z: 16 })),
    ];
    const route: TimeAttackRoute = { ...ROUTE, gates: [{ kind: "start", x: 0, z: 0, radius: 5 }, { kind: "finish", x: 0, z: 16, radius: 5 }], path };
    const corners = timeAttackRouteFacts(route).segments.filter(segment => segment.kind === "corner");
    expect(corners).toHaveLength(1);
    expect(corners[0]!.startM).toBeGreaterThan(250);
    expect(corners[0]!.endM).toBeLessThan(380);
  });

  test("one long bend is one corner spanning the bend, even with a short easing mid-corner", () => {
    // East 300 m, 60° at radius 100 m, 20 m straight, another 60° the same way, then 300 m straight.
    const points: { x: number; z: number }[] = [];
    let x = 0;
    let z = 0;
    let heading = 0;
    const drive = (metres: number, radius?: number) => {
      for (let step = 0; step < metres / 5; step++) {
        if (radius) heading += 5 / radius;
        x += 5 * Math.cos(heading);
        z += 5 * Math.sin(heading);
        points.push({ x, z });
      }
    };
    points.push({ x, z });
    drive(300);
    drive((100 * Math.PI) / 3, 100);
    drive(20);
    drive((100 * Math.PI) / 3, 100);
    drive(300);
    const route: TimeAttackRoute = { ...ROUTE, gates: [{ kind: "start", x: 0, z: 0, radius: 5 }, { kind: "finish", ...points.at(-1)!, radius: 5 }], path: points };
    const corners = timeAttackRouteFacts(route).segments.filter(segment => segment.kind === "corner");
    expect(corners).toHaveLength(1);
    // The bend runs from 300 m to about 529 m; the corner covers it within the curvature window.
    expect(corners[0]!.startM).toBeLessThan(320);
    expect(corners[0]!.endM).toBeGreaterThan(510);
  });

  test("a short straight between two corners is shared by them; one at a route end goes to its corner", () => {
    // 20 m straight, 60° left at radius 80 m, 25 m straight, 60° right at radius 80 m, 300 m straight.
    const points = [{ x: 0, z: 0 }];
    let heading = 0;
    const drive = (metres: number, turnPerMetre = 0) => {
      for (let step = 0; step < metres / 5; step++) {
        heading += 5 * turnPerMetre;
        const last = points.at(-1)!;
        points.push({ x: last.x + 5 * Math.cos(heading), z: last.z + 5 * Math.sin(heading) });
      }
    };
    drive(20);
    drive((80 * Math.PI) / 3, -1 / 80);
    drive(25);
    drive((80 * Math.PI) / 3, 1 / 80);
    drive(300);
    const route: TimeAttackRoute = { ...ROUTE, gates: [{ kind: "start", x: 0, z: 0, radius: 5 }, { kind: "finish", ...points.at(-1)!, radius: 5 }], path: points };
    const { segments } = timeAttackRouteFacts(route);
    expect(segments.map(segment => [segment.kind, segment.direction])).toEqual([["corner", "left"], ["corner", "right"], ["straight", undefined]]);
    expect(segments[0]!.startM).toBe(0);
    expect(segments[1]!.startM).toBe(segments[0]!.endM);
  });
});

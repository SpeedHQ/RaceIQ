import { fireEvent, renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { aggregateRacePlanEvidence } from "@raceiq/race-strategy-core/contracts/race-plan-evidence";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { RacePlan, RacePlanGenerationReadiness, RacePlanStintInput, RacePlanSummary } from "@raceiq/shared/racing/strategy/race-plan";
import type { PaceEvidence, RankedPlan } from "@raceiq/shared/racing/strategy/race-time-strategy";

initGameAdapters();

const originalFetch = globalThis.fetch;
type Reply = unknown | ((body: unknown) => unknown);
interface ApiCall { route: string; query: Record<string, string>; body: unknown }

export function restoreApi() {
  globalThis.fetch = originalFetch;
}

/** Answers `"METHOD /path"` routes; a function reply may return a `Response` or a promise. Unknown routes answer 404. */
export function fakeApi(routes: Record<string, Reply>) {
  const calls: ApiCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
    const route = `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}`;
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ route, query: Object.fromEntries(url.searchParams), body });
    if (!(route in routes)) return Response.json({ error: `No fake for ${route}` }, { status: 404 });
    const reply = routes[route];
    const value: unknown = typeof reply === "function" ? await reply(body) : reply;
    return value instanceof Response ? value : Response.json(value);
  }) as typeof fetch;
  return {
    routes,
    calls,
    count: (route: string) => calls.filter((call) => call.route === route).length,
    bodies: (route: string) => calls.filter((call) => call.route === route).map((call) => call.body),
  };
}

export const failure = (status = 503) => Response.json({ error: "Controlled failure" }, { status });

export const gameId = "fm-2023" as const;
export const carId = "639";
export const trackId = "5";
export const catalog = {
  cars: [{ id: carId, name: "Test Car" }, { id: "642", name: "Other Car" }],
  tracks: [{ id: trackId, name: "Test Ring", variant: "Full" }, { id: "6", name: "Other Ring", variant: "Short" }],
};

export function historyRate(value: number, unit: MetricRate["unit"]): MetricRate {
  return { value, unit, eligibleLaps: 6, source: "history", provisional: false, unavailableReason: null };
}

export function stintSummary(overrides: Partial<StintSummary> = {}): StintSummary {
  return {
    id: "stint-1", sessionId: 7, driverKey: "local-player", ordinal: 1, status: "completed", gameId, trackId, carId, pi: 800,
    compounds: ["soft", "soft", "soft", "soft"],
    compatibility: {
      fuelSemanticVersion: "fuel-v1", tireSemanticVersions: ["tire-v1", "tire-v1", "tire-v1", "tire-v1"], setupKey: null,
      conditions: { weather: "dry", airTemperatureC: null, trackTemperatureC: null },
    },
    startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:10:00.000Z", firstLapNumber: 1, lastLapNumber: 6,
    boundary: { reason: "pit-visit", confidence: "observed" }, completedLaps: 6,
    fuel: historyRate(0.1, "tankFraction/lap"), tires: [0, 1, 2, 3].map(() => historyRate(0.02, "wearFraction/lap")) as StintSummary["tires"],
    measuredFuelUsed: 0.6, fuelUnit: "tankFraction", fuelCoverage: "complete", averageLapSeconds: 90, paceLaps: 6,
    exclusions: [], algorithmVersion: "planner-ui-test", revision: 1,
    ...overrides,
  } as StintSummary;
}

export const completeReadiness: RacePlanGenerationReadiness = {
  sessionsConsidered: 1, stintsConsidered: 1, completedLaps: 6, fuelLaps: 6, tireLaps: 6, paceLaps: 6, liveStintIncluded: false, exclusions: [], missing: [],
};
export const emptyReadiness: RacePlanGenerationReadiness = {
  sessionsConsidered: 0, stintsConsidered: 0, completedLaps: 0, fuelLaps: 0, tireLaps: 0, paceLaps: 0, liveStintIncluded: false, exclusions: [], missing: ["laps", "fuel", "tires", "pace"],
};

export function evidenceFrom(...sources: StintSummary[]) {
  const baseline = aggregateRacePlanEvidence(sources, "any");
  if (!baseline) throw new Error("The fixture stints do not make a baseline");
  return { baseline, readiness: completeReadiness };
}

export const settingsPace: PaceEvidence = {
  cells: [],
  pitTime: { inLapLossSeconds: 8, outLapLossSeconds: 12, laneLossSeconds: 20, serviceBaseSeconds: 5, fuelSecondsPerUnit: 0, tyreChangeSeconds: 0, energySecondsPerFraction: 0, serviceComposition: "sum", standardError: 6, stops: 0, source: "settings" },
  asOf: "2026-01-01T00:00:00.000Z", backfill: { pending: 0, done: true },
};

export function planStint(endLap: number, overrides: Partial<RacePlanStintInput> = {}): RacePlanStintInput {
  return { endLap, startFuel: 0.5, compounds: ["soft", "soft", "soft", "soft"], sourceSessionId: null, sourceStintId: null, ...overrides };
}

export function rankedPlan(endLaps: number[], overrides: Partial<Omit<RankedPlan, "projection">> & { projection?: Partial<RankedPlan["projection"]> } = {}): RankedPlan {
  const { projection, ...rest } = overrides;
  return {
    stints: endLaps.map((endLap) => planStint(endLap)), conditionsSource: endLaps.map(() => "default" as const),
    projection: { raceSeconds: 1800, laps: endLaps.at(-1)!, stops: endLaps.length - 1, pitSeconds: 25, marginSeconds: 2, confidence: "measured", basis: "race-time", ...projection },
    deltaSeconds: 0, label: `${endLaps.length - 1} stops`, tags: [], stopWindows: [], repairAtStop: endLaps.slice(1).map(() => false),
    ...rest,
  };
}

export function racePlan(overrides: Partial<RacePlan> = {}): RacePlan {
  return {
    id: "plan-1", name: "Alpha", gameId, carId, trackId, pi: 800, totalLaps: 10, raceLength: { mode: "laps" }, weather: "any", fuelUnit: "tankFraction", notes: "",
    generation: { fuelCapacity: 1, fuelReserve: 0, energyReserveFraction: 0 },
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
    stints: overrides.stints ?? [planStint(5), planStint(10)].map((stint) => ({ ...stint, evidence: null })),
  };
}

function planSummary(plan: RacePlan): RacePlanSummary {
  return { id: plan.id, name: plan.name, gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, pi: plan.pi, totalLaps: plan.totalLaps, stintCount: plan.stints.length, weather: plan.weather ?? "any", createdAt: plan.createdAt, updatedAt: plan.updatedAt };
}

export function ownSession(id: number, overrides: Partial<SessionMeta> = {}): SessionMeta {
  return { id, gameId, carId, trackId, ownership: "mine", processing: { state: "ready" }, createdAt: "2026-01-01T00:00:00.000Z", ...overrides } as SessionMeta;
}

/** Everything the strategies page reads before a driver does anything. */
export function pageRoutes(plans: RacePlan[] = [], overrides: Record<string, Reply> = {}): Record<string, Reply> {
  return {
    "GET /api/sessions": [ownSession(7)],
    "GET /api/tracks": catalog.tracks,
    "GET /api/cars": catalog.cars,
    "GET /api/race-plans/summaries": () => ({ plans: plans.map(planSummary) }),
    "GET /api/race-plans/active": { plans: [] },
    ...Object.fromEntries(plans.map((plan) => [`GET /api/race-plans/${plan.id}`, plan])),
    "GET /api/race-plans/generation-evidence": evidenceFrom(stintSummary()),
    "GET /api/race-strategy/pace-evidence": settingsPace,
    "GET /api/sessions/7/stints": { stints: [stintSummary()], processing: false },
    ...overrides,
  };
}

const controlLabels = new Proxy({} as ControlLabels, { get: (_target, name) => () => String(name) });

/** Renders inside a memory router and a query client that already knows the settings. */
export function renderRouted(ui: ReactNode) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  const root = createRootRoute();
  const routeTree = root.addChildren([
    createRoute({ getParentRoute: () => root, path: "/", component: () => <ControlLabelsProvider labels={controlLabels}>{ui}</ControlLabelsProvider> }),
    createRoute({ getParentRoute: () => root, path: "/elsewhere", component: () => null }),
  ]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  return { ...renderWithQueries(<RouterProvider router={router as never} />, queryClient), router };
}

/** Replaces a field's text; React in this document reads typed text on key events of the focused field. */
export function type(field: HTMLElement, value: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.keyUp(field);
}
export const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
export const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

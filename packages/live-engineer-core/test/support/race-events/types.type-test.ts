import {
  allNotBuilt, defineHandler, noData, supported,
  type GameCallouts,
} from "../../../src/race-events/types";

const rainHandler = defineHandler({
  event: "rain-changed", method: "rain intensity bucket",
  requires: ["weather.rain-intensity"], readiness: [], optional: [],
  emits: ["rain-changed"],
  createState: () => ({ bucket: "clear" }),
  run({ frame }, state, emit) {
    const raw = frame.ok<number>("weather.rain-intensity");
    if (raw === undefined) return;
    state.bucket = raw > 0 ? "light" : "clear";
    emit("rain-changed", { intensity: raw, bucket: state.bucket }, ["weather.rain-intensity"]);
  },
});

// fallow-ignore-next-line unused-export -- tsc checks this callout contract at compile time; nothing imports it
export const lmuProof: GameCallouts<"lmu"> = {
  ...allNotBuilt("no-game-branch", "proof"),
  "rain-changed": supported(rainHandler),
};
// fallow-ignore-next-line unused-export -- tsc checks this callout contract at compile time; nothing imports it
export const fmProof: GameCallouts<"fm-2023"> = {
  ...allNotBuilt("no-game-branch", "proof"),
  "rain-changed": noData(rainHandler),
};

defineHandler({
  event: "rain-changed", method: "a", requires: ["weather.rain-intensity"], readiness: [], optional: [], emits: ["rain-changed"],
  createState: () => ({}),
  run({ frame }) {
    // @ts-expect-error (a) undeclared id
    frame.ok("tire.temperature.core");
  },
});

defineHandler({
  event: "rain-changed", method: "b", requires: ["weather.rain-intensity"], readiness: [], optional: [], emits: ["rain-changed"],
  createState: () => ({}),
  run(_input, _state, emit) {
    // @ts-expect-error (b) undeclared variant
    emit("drs-open", { active: true }, []);
  },
});

// fallow-ignore-next-line unused-export -- tsc checks this callout contract at compile time; nothing imports it
export const cFm: GameCallouts<"fm-2023"> = {
  ...allNotBuilt("no-game-branch", "proof"),
  // @ts-expect-error (c) supported on a game missing a required id
  "rain-changed": supported(rainHandler),
};

// fallow-ignore-next-line unused-export -- tsc checks this callout contract at compile time; nothing imports it
export const dLmu: GameCallouts<"lmu"> = {
  ...allNotBuilt("no-game-branch", "proof"),
  // @ts-expect-error (d) noData on a game with every id
  "rain-changed": noData(rainHandler),
};

const drsOpen = defineHandler({
  event: "drs", method: "drs open", requires: ["aero.drs-active"], readiness: [], optional: [], emits: ["drs-open"],
  createState: () => ({}), run() {},
});
const drsClosed = defineHandler({
  event: "drs", method: "drs closed", requires: ["aero.drs-active"], readiness: [], optional: [], emits: ["drs-closed"],
  createState: () => ({}), run() {},
});

// fallow-ignore-next-line unused-export -- tsc checks this callout contract at compile time; nothing imports it
export const eF1: GameCallouts<"f1-2025"> = {
  ...allNotBuilt("no-game-branch", "proof"),
  // @ts-expect-error (e) supported leaves drs-closed unanswered
  drs: supported(drsOpen),
};

defineHandler({
  event: "rain-changed", method: "f", requires: ["weather.rain-intensity"], readiness: [], optional: [], emits: ["rain-changed"],
  createState: () => ({}),
  run({ context }) {
    // @ts-expect-error (f) no simulator on context
    void context.simulator;
  },
});

defineHandler({
  event: "rain-changed", method: "g", requires: ["weather.rain-intensity"], readiness: [], optional: [], emits: ["rain-changed"],
  createState: () => ({}),
  run({ context }) {
    // @ts-expect-error (g) frame-source event has no gapTrend
    void context.gapTrend;
  },
});

const battle = defineHandler({
  event: "battle-ahead", method: "battle", requires: [], readiness: [], optional: [], emits: ["battle-ahead"],
  createState: () => ({}),
  run({ context }) { void context.gapTrend; },
});
// fallow-ignore-next-line unused-export -- tsc checks this callout contract at compile time; nothing imports it
export const hFm: GameCallouts<"fm-2023"> = {
  ...allNotBuilt("no-game-branch", "proof"),
  // @ts-expect-error (h) gap-trend source is null for fm-2023
  "battle-ahead": supported(battle),
};

// fallow-ignore-next-line unused-export -- tsc checks this callout contract at compile time; nothing imports it
export const iF1: GameCallouts<"f1-2025"> = {
  ...allNotBuilt("no-game-branch", "proof"),
  drs: supported(drsOpen, {
    // @ts-expect-error (i) noData for a variant when the game has every id
    "drs-closed": noData(drsClosed),
  }),
};

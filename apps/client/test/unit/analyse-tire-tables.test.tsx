import { fireEvent, renderWithQueries, screen, within } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { ComponentProps } from "react";
import { AnalyseDynamicsPanel } from "../../src/components/analyse/AnalyseDynamicsPanel";
import { AnalyseTireWheelsPanel } from "../../src/components/analyse/AnalyseTireWheelsPanel";

initGameAdapters();

const units = { temp: (celsius: number) => celsius * 2, tempLabel: "°T", thresholds: { cold: 75, warm: 115, hot: 150 } } as never;
const SURFACE = "tire.temperature.surface.representative";
const CORE = "tire.temperature.core";
const CARCASS = "tire.temperature.carcass.representative";

const frameOf = (values: Record<string, unknown>, extra: Partial<SemanticAnalysisFrame> = {}): SemanticAnalysisFrame =>
  ({ values, states: {}, freshness: {}, ...extra });

/** Every row with four wheel cells, by label. */
function wheelRows(): Record<string, string[]> {
  const rows = screen.getAllByRole("row")
    .map((row) => within(row).queryAllByRole("cell").map((cell) => cell.textContent!.trim()))
    .filter((cells) => cells.length === 5);
  return Object.fromEntries(rows.map(([label, ...cells]) => [label, cells]));
}

function wheelsTable(gameId: ComponentProps<typeof AnalyseTireWheelsPanel>["gameId"], values: Record<string, unknown>, wearRate: ComponentProps<typeof AnalyseTireWheelsPanel>["wearRate"] = null) {
  const { unmount } = renderWithQueries(<AnalyseTireWheelsPanel frame={frameOf(values)} gameId={gameId} units={units} wearRate={wearRate} />);
  const rows = wheelRows();
  return { rows, unmount };
}

function dynamics(gameId: ComponentProps<typeof AnalyseDynamicsPanel>["gameId"], frame: SemanticAnalysisFrame) {
  const { unmount } = renderWithQueries(<AnalyseDynamicsPanel frame={frame} gameId={gameId} units={units} />);
  const balanceButton = screen.getByRole("button", { name: /Balance: show explanation/ });
  const valueOf = (label: string) => screen.queryByText(label)?.nextElementSibling?.textContent;
  const seen = {
    rows: screen.queryAllByRole("row").length ? wheelRows() : {},
    balance: balanceButton.nextElementSibling!.textContent,
    brakeBias: valueOf("Brake Bias"),
    migration: valueOf("Brake migration"),
  };
  fireEvent.click(balanceButton);
  const balanceNote = screen.queryByRole("tooltip")?.textContent;
  unmount();
  return { ...seen, balanceNote };
}

test("the wheel table shows each wheel's own reading and a dash where one is missing", () => {
  const values = {
    "tires.wheel-rotation-speed": [-100, 101, null, 103],
    [SURFACE]: [90, 91, 92, null],
    "tires.tire-wear": [0.1, 0.25, 0.5, null],
    "brakes.brake-temp": [0, 510, 300, null],
    "tires.tire-pressure": [24, 24.5, 23.5, 25],
  };
  const measured = wheelsTable("fm-2023", values, { FL: 0.001, FR: 0.002, RL: 0.003, RR: 0.004 });
  expect(measured.rows).toEqual({
    "Rotation /s": ["100.0", "101.0", "—", "103.0"],
    Temp: ["180°T", "182°T", "184°T", "—"],
    Health: ["90.0%", "75.0%", "50.0%", "—"],
    "Wear /s": ["0.100%", "0.200%", "0.300%", "0.400%"],
    Brake: ["0°T", "1020°T", "600°T", "—"],
  });
  expect(screen.getByLabelText("RR Temp: Unavailable")).toBeDefined();
  expect(screen.getByLabelText("FR Temp: 182°T")).toBeDefined();
  measured.unmount();

  expect(wheelsTable("fm-2023", values).rows["Wear /s"]).toEqual(["—", "—", "—", "—"]);
});

test("brake and pressure rows only appear once a front wheel reports a value", () => {
  const reported = wheelsTable("acc", { "brakes.brake-temp": [0, 0, 300, 300], "tires.tire-pressure": [24, 24.5, null, 26] });
  expect(reported.rows.Brake).toBeUndefined();
  expect(reported.rows["Pressure (psi)"]).toEqual(["24.0", "24.5", "—", "26.0"]);
  reported.unmount();
  expect(wheelsTable("acc", { "tires.tire-pressure": [0, 0, 24, 24] }).rows["Pressure (psi)"]).toBeUndefined();
});

test("the wheel table names a temperature after the part of the tire it was measured on", () => {
  const inside = { [SURFACE]: [90, 90, 90, 90], [CARCASS]: [85, 85, 85, 85], [CORE]: [80, 80, 80, 80] };
  const temperatures = (values: Record<string, unknown>) => {
    const { rows, unmount } = wheelsTable("f1-2025", values);
    unmount();
    return Object.entries(rows).filter(([, cells]) => cells.every((cell) => cell.endsWith("°T"))).map(([label, cells]) => [label, cells[0]]);
  };
  expect(temperatures({ [SURFACE]: inside[SURFACE] })).toEqual([["Temp", "180°T"]]);
  expect(temperatures(inside)).toEqual([["Surface", "180°T"], ["Carcass", "170°T"], ["Core", "160°T"]]);
  expect(temperatures({
    ...inside,
    "tire.temperature.surface.inner": [70, 70, 70, 70],
    "tire.temperature.surface.middle": [71, 71, 71, 71],
    "tire.temperature.surface.outer": [72, 72, 72, 72],
  })).toEqual([["Surface", "180°T"], ["Inner", "140°T"], ["Middle", "142°T"], ["Outer", "144°T"], ["Carcass", "170°T"], ["Core", "160°T"]]);
});

test("tire health that is only measured in the pits says so", () => {
  expect(wheelsTable("iracing", { "tires.tire-wear": [0.1, 0.2, 0.3, 0.4] }).rows["Last pit health"]).toEqual(["90.0%", "80.0%", "70.0%", "60.0%"]);
});

const cornering = { "motion.speed": 40, "motion.acceleration-x": -6, "motion.angular-velocity-y": 0.1 };

test("the balance row tells understeer from oversteer and explains which signals it used", () => {
  const pushing = dynamics("fm-2023", frameOf({ ...cornering, "tires.normalized-tire-slip-angle": [0.2, 0.2, 0.05, 0.05] }));
  expect(pushing.balance).toBe("Understeer(+1.43)");
  expect(pushing.balanceNote).toContain("F 11.5° / R 2.9°");
  expect(pushing.balanceNote).toContain("err -0.05 r/s (path 0.15)");
  expect(pushing.balanceNote).toContain("SIGNALS AGREE");

  const sliding = dynamics("fm-2023", frameOf({ ...cornering, "tires.normalized-tire-slip-angle": [0.05, 0.05, 0.2, 0.2] }));
  expect(sliding.balance).toBe("Oversteer(-1.43)");
  expect(sliding.balanceNote).toContain("CONFLICT");

  const yawOnly = dynamics("iracing", frameOf(cornering));
  expect(yawOnly.balance).toBe("Neutral(+0.17)");
  expect(yawOnly.balanceNote).toContain("YAW ONLY");

  expect(dynamics("fm-2023", frameOf({})).balance).toBe("—");
});

test("the dynamics tables show grip, tire state and surface for each wheel", () => {
  const { rows } = dynamics("fm-2023", frameOf({
    "tires.tire-combined-slip": [0.2, 0.456, 1.2, null],
    [SURFACE]: [60, 90, 120, 160],
    "tires.wheel-on-rumble-strip": [1, 0, true, 0],
    "tires.wheel-in-puddle-depth": [0.5, 0.25, 0, 0],
  }));
  expect(rows["Grip Ask"]).toEqual(["20%", "46%", "120%", "—"]);
  expect(rows.Temp).toEqual(["COLD", "OPT", "HOT", "OVER"]);
  expect(rows.Surface).toEqual(["CURB", "WET 25%", "CURB", "—"]);
});

test("the dynamics table leaves out tire temperatures the game marks as missing", () => {
  const values = { [SURFACE]: [90, 90, 90, 90], [CARCASS]: [60, 60, 60, 60], [CORE]: [120, 120, 120, 120] };
  const all = dynamics("f1-2025", frameOf(values)).rows;
  expect([all.Surface?.[0], all.Carcass?.[0], all.Core?.[0]]).toEqual(["OPT", "COLD", "HOT"]);
  const surfaceOnly = dynamics("f1-2025", frameOf(values, { states: { [CARCASS]: "missing", [CORE]: "missing" } })).rows;
  expect(surfaceOnly.Temp).toEqual(["OPT", "OPT", "OPT", "OPT"]);
  expect(surfaceOnly.Carcass).toBeUndefined();
  expect(surfaceOnly.Core).toBeUndefined();
});

test("slip ratio needs a valid reading from the game even when it can be worked out from wheel speed", () => {
  const moving = { "motion.speed": 40, "inputs.steer": 0, "tires.wheel-rotation-speed": [125, 125, 124, 124] };
  const ratios = [0.1, 0.1, 0.1, 0.1];
  const ratioRow = (values: Record<string, unknown>, states = {}) => dynamics("fm-2023", frameOf({ ...moving, ...values }, { states })).rows.Ratio!;
  for (const cell of ratioRow({ "tires.tire-slip-ratio": ratios })) expect(cell).toMatch(/^-?\d+%$/);
  const unavailable = ["—", "—", "—", "—"];
  expect(ratioRow({})).toEqual(unavailable);
  expect(ratioRow({ "tires.tire-slip-ratio": [0.1, null, 0.1, 0.1] })).toEqual(unavailable);
  expect(ratioRow({ "tires.tire-slip-ratio": ratios }, { "tires.tire-slip-ratio": "invalid" })).toEqual(unavailable);
});

test("brake bias and brake migration use the units of each game", () => {
  expect(dynamics("f1-2025", frameOf({ "brakes.brake-bias": 56 })).brakeBias).toBe("56.0%");
  const values = { "brakes.brake-bias": 0.56, "diagnostics.migration": 3 };
  expect(dynamics("lmu", frameOf(values))).toMatchObject({ brakeBias: "56.0%", migration: "3" });
  expect(dynamics("lmu", frameOf(values, { freshness: { "diagnostics.migration": "stale" } })).migration).toBe("—");
  expect(dynamics("lmu", frameOf(values, { states: { "diagnostics.migration": "missing" } })).migration).toBe("—");
  expect(dynamics("fm-2023", frameOf(values)).migration).toBeUndefined();
});

import { render, screen } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { WheelCard } from "../../src/wheel-card";

const HOT = "var(--tire-temperature-hot)";
const CARD: ComponentProps<typeof WheelCard> = {
  label: "FL", temperatureReadings: [{ kind: "surface", value: 95 }], carcassBands: [null, null, null], wear: 0.25, tireStatus: null, outerSide: "left",
  traction: "grip", steerAngle: 0, thresholds: { cold: 60, warm: 80, hot: 100 }, tempFn: (celsius) => celsius, tempUnit: "C",
  onRumble: false, puddleDepth: 0, showWheelState: true, tempCaption: "Temp", healthCaption: "Health", healthAvailable: true,
};
function show(props: Partial<ComponentProps<typeof WheelCard>> = {}) {
  render(<WheelCard {...CARD} {...props} />);
  const card = screen.getByRole("img");
  return {
    card,
    text: () => Array.from(card.querySelectorAll("text"), (line) => line.textContent!.trim()),
    /** Parts of the tire drawn at 95 °C. */
    hotParts: () => card.querySelectorAll(`rect[fill="${HOT}"], path[fill="${HOT}"]`).length,
  };
}

test("one temperature colors the whole tire and is written with the health below it", () => {
  const { card, text, hotParts } = show();
  expect(card.getAttribute("aria-label")).toBe("FL surface: 95°C, Health: 75%");
  expect(text()).toEqual(["Temp 95°C", "Health 75%", "—"]);
  expect(hotParts()).toBe(1);
});

test("with a core the surface temperature moves to both tread edges", () => {
  const { text, hotParts } = show({ temperatureReadings: [{ kind: "surface", value: 95 }, { kind: "core", value: 70 }] });
  expect(text().slice(0, 2)).toEqual(["Temp 95°C", "Core 70°C"]);
  expect(hotParts()).toBe(6);
});

test("a carcass temperature on its own colors the tire and its inner layer", () => {
  expect(show({ temperatureReadings: [{ kind: "carcass", value: 95 }] }).hotParts()).toBe(2);
});

test("carcass bands are drawn one by one", () => {
  expect(show({ temperatureReadings: [], carcassBands: [95, 70, 95] }).hotParts()).toBe(2);
});

const PROFILE: ComponentProps<typeof WheelCard>["temperatureReadings"] = [
  { kind: "surface", value: 88 }, { kind: "outer", value: 95 }, { kind: "middle", value: 85 }, { kind: "inner", value: null }, { kind: "core", value: 70 },
];
test.each([[false], [true]])("a surface profile writes its three bands, then only the layers inside (large text: %p)", (readable) => {
  const { card, text, hotParts } = show({ temperatureReadings: PROFILE, readable });
  expect(card.getAttribute("aria-label")).toBe("FL surface: 88°C, outer: 95°C, middle: 85°C, inner: Unavailable, core: 70°C, Health: 75%");
  expect(text().slice(0, 6)).toEqual(["Surface", "95°C", "85°C", "—", "Core", "70°C"]);
  expect(hotParts()).toBe(4);
});

test("a wheel without data shows dashes", () => {
  expect(show({ temperatureReadings: [{ kind: "surface", value: null }], healthAvailable: false, readable: true }).text()).toEqual(["Temp", "—", "Health", "—", "—"]);
});

test("the traction state is written below the health", () => {
  const locked = { traction: "lockup", tireStatus: { label: "LOCK", color: "red" } } as const;
  expect(show(locked).text()).toContain("LOCK");
});

test("without wheel states the traction line stays empty", () => {
  const { card, text } = show({ traction: "spin", tireStatus: { label: "SPIN", color: "red" }, showWheelState: false });
  expect(text()).not.toContain("SPIN");
  expect(card.querySelectorAll("animate")).toHaveLength(0);
});

test.each([["lockup", 3], ["spin", 2]] as const)("a %s flashes on the tire and turns with the steering, up to 20 degrees", (state, flashes) => {
  const { card } = show({ traction: state, tireStatus: { label: "SLIP", color: "red" }, steerAngle: 45 });
  expect(card.querySelectorAll("animate")).toHaveLength(flashes);
  expect(card.querySelector("g")!.getAttribute("transform")).toStartWith("rotate(20,");
  expect(card.querySelector("g")!.querySelectorAll("animate")).toHaveLength(flashes);
});

test.each([[false, "BRK 310°C"], [true, "310°C"]])("the brake temperature stands beside the tire (large text: %p)", (readable, expected) => {
  const { card, text } = show({ brakeTemp: 310, readable });
  expect(text()).toContain(expected);
  expect(card.getAttribute("aria-label")).toBe("FL surface: 95°C, BRK: 310°C, Health: 75%");
});

test("curb and puddle lines go below the state and stay inside the card", () => {
  const { card, text } = show({ onRumble: true, puddleDepth: 0.4, readable: true });
  expect(text().slice(-2)).toEqual(["CURB", "WET 40%"]);
  const lines = Array.from(card.querySelectorAll("text"), (line) => Number(line.getAttribute("y")));
  expect(lines).toEqual([...lines].sort((a, b) => a - b));
  expect(lines.at(-1)!).toBeLessThan(Number(card.getAttribute("height")));
});

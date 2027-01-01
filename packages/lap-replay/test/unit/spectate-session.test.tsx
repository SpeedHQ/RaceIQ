import { fireEvent, screen, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { openSpectate } from "../support/spectate-session";

afterEach(() => {
  mock.restore();
  localStorage.clear();
});

const slider = () => screen.getByRole("slider", { name: "Replay position" });
const corner = (name: string) => within(screen.getByRole("group", { name: "Circuit segment map" })).getByRole("button", { name: new RegExp(`^${name};`) });

test("Space plays from the position slider and stays with every other focused control", async () => {
  const { clock, press } = await openSpectate();
  const playing = () => clock().playing === "true";
  await press(slider(), "[Space>2/]");
  expect(playing()).toBe(true);
  await press(slider(), "[Space]");
  expect(playing()).toBe(false);

  expect(screen.getByRole("toolbar", { name: "Follow car A direction" }).getAttribute("aria-orientation")).toBe("vertical");
  for (const name of ["Follow car A direction", "Lock cars to same track position"]) {
    const control = screen.getByRole("switch", { name });
    const before = control.getAttribute("aria-checked");
    await press(control, "[Space]");
    expect(control.getAttribute("aria-checked")).not.toBe(before);
    expect(playing()).toBe(false);
    await press(control, "[Space]");
    expect(control.getAttribute("aria-checked")).toBe(before);
  }

  await press(screen.getByRole("button", { name: "Play replay" }), "[Space]");
  expect(playing()).toBe(true);
  await press(screen.getByRole("button", { name: "Pause replay" }), "[Space]");
  expect(playing()).toBe(false);
});

test("Space on a focused map marker jumps to that corner and leaves playback paused", async () => {
  const { clock, press, frame } = await openSpectate();
  await press(corner("Turn 2"), "[Space]");
  await frame(performance.now() + 5000);
  expect(Number(clock().aDistance)).toBeCloseTo(300, 1);
  expect(clock().playing).toBe("false");
});

test("choosing another corner during a jump turns the replay around at once, and pausing stops it there", async () => {
  const { clock, user, frame, time } = await openSpectate();
  const start = performance.now();
  await user.click(corner("Main straight"));
  expect(clock().seeking).toBe("true");
  await frame(start + 400);
  const turned = time();
  expect(turned).toBeGreaterThan(0);
  expect(turned).toBeLessThan(9);
  await user.click(corner("Turn 1"));
  expect(time()).toBeLessThan(9);
  await frame(performance.now() + 5000);
  expect(time()).toBeCloseTo(0, 2);
  expect(clock()).toMatchObject({ seeking: "false", playing: "false" });
});

test("a sector mark jumps to that split of lap A", async () => {
  const { user, time } = await openSpectate({ lapA: { sectorTimes: [3.5, 4, 4.5] } });
  await user.click(screen.getByRole("button", { name: /^S2 / }));
  expect(time()).toBeCloseTo(7.5, 3);
});

test("locked cars stand at the same place on the track; unlocked, lap B runs on its own clock at the same replay time", async () => {
  const { clock, user, seek, time, lock } = await openSpectate();
  const lapASpeed = 50, lapBSpeed = 49;
  const lapB = () => Number(clock().bTime);
  seek(6);
  expect(clock().positionLock).toBe("true");
  expect(lapB()).toBeCloseTo(6 * lapASpeed / lapBSpeed, 3);
  await user.click(lock());
  expect(clock().positionLock).toBe("false");
  expect(time()).toBe(6);
  expect(lapB()).toBeCloseTo(6, 3);
  await user.click(lock());
  expect(time()).toBe(6);
  expect(lapB()).toBeCloseTo(6 * lapASpeed / lapBSpeed, 3);
});

test("two compared laps each show their tires", async () => {
  await openSpectate({ docked: ["spectate-2d-panel"], lapA: { tyreCompound: "hard" }, lapB: { tyreCompound: "wet" } });
  expect(await screen.findByRole("heading", { name: /^A — .*Hard$/ })).toBeDefined();
  expect(screen.getByRole("heading", { name: /^B — .*Wet$/ })).toBeDefined();
});

test("leaving the replay and coming back keeps its place and does not start it", async () => {
  const { clock, seek, show, time } = await openSpectate();
  seek(7);
  show(false);
  expect(screen.queryByRole("slider")).toBeNull();
  show(true);
  expect(time()).toBeCloseTo(7, 1);
  expect(clock().playing).toBe("false");
});

test("the position slider spans the whole lap and leaves Home and End to the browser", async () => {
  const { clock, time, seek } = await openSpectate();
  const input = slider() as HTMLInputElement;
  for (const [key, end] of [["End", input.max], ["Home", input.min]] as const) {
    expect(fireEvent.keyDown(input, { key, code: key })).toBe(true);
    seek(Number(end));
    expect(time()).toBeCloseTo(key === "End" ? 12 : 0, 3);
  }
  expect(clock().playing).toBe("false");
});

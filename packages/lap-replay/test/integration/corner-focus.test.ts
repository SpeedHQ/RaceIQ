import { describe, expect, test } from "bun:test";
import { startCornerFocus } from "../../ui/corner-focus";
import { fakeController } from "../support/corner-focus";

describe("corner focus", () => {
  test("seeks to entry, plays, and pauses at exit without looping", async () => {
    const fake = fakeController();
    let exited = 0;
    const handle = startCornerFocus(fake.controller, { ranges: [{ start: 200, end: 400 }], loop: false, onExit: () => { exited++; } });
    expect(handle?.entry).toBe(200);
    expect(handle?.exit).toBe(400);
    expect(fake.calls).toEqual(["seek:200", "play"]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.driveTo(399);
    expect(fake.calls).toEqual(["seek:200", "play"]);
    fake.driveTo(401);
    expect(fake.calls).toContain("pause");
    expect(exited).toBe(1);
  });

  test("loops back to entry instead of pausing", async () => {
    const fake = fakeController();
    startCornerFocus(fake.controller, { ranges: [{ start: 100, end: 200 }], loop: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.driveTo(205);
    expect(fake.calls.filter((call) => call.startsWith("seek:"))).toEqual(["seek:100", "seek:100"]);
    expect(fake.calls).not.toContain("pause");
  });
});

describe("corner focus cancellation", () => {
  test("an external seek past the exit cancels without pausing", async () => {
    const fake = fakeController();
    let cancelled = 0;
    let exited = 0;
    startCornerFocus(fake.controller, { ranges: [{ start: 100, end: 200 }], loop: false, onExit: () => { exited++; }, onCancel: () => { cancelled++; } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.externalSeek(500);
    expect(cancelled).toBe(1);
    expect(exited).toBe(0);
    expect(fake.calls).not.toContain("pause");
    fake.externalSeek(600);
    expect(cancelled).toBe(1);
  });

  test("an external seek stops a looping focus from snapping back", async () => {
    const fake = fakeController();
    startCornerFocus(fake.controller, { ranges: [{ start: 100, end: 200 }], loop: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.externalSeek(500);
    expect(fake.calls.filter((call) => call.startsWith("seek:"))).toEqual(["seek:100"]);
  });

  test("loop restarts do not cancel", async () => {
    const fake = fakeController();
    let cancelled = 0;
    startCornerFocus(fake.controller, { ranges: [{ start: 100, end: 200 }], loop: true, onCancel: () => { cancelled++; } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.driveTo(205);
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.driveTo(210);
    expect(fake.calls.filter((call) => call.startsWith("seek:"))).toEqual(["seek:100", "seek:100", "seek:100"]);
    expect(cancelled).toBe(0);
  });
});

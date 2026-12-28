import { describe, expect, test } from "bun:test";
import { startCornerFocus } from "../../ui/corner-focus";
import { fakeController } from "../support/corner-focus-session";

describe("linked corner focus playback", () => {
  test("keeps playing until A and B each pass their own exit", async () => {
    const fake = fakeController(100, 120);
    const handle = startCornerFocus(fake.controller, {
      ranges: [{ start: 100, end: 200 }, { start: 120, end: 260 }],
      loop: false,
      primary: "a",
      primaryExit: 200,
      exits: [{ side: "b", distance: 260 }],
    });
    expect(handle?.entry).toBe(100);
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.drive(250, 250);
    expect(fake.calls).not.toContain("pause");
    fake.drive(199, 270);
    expect(fake.calls).not.toContain("pause");
    fake.drive(200, 260);
    expect(fake.calls).toContain("pause");
  });

  test("B exit controls a B-only focus", async () => {
    const fake = fakeController(100, 120);
    startCornerFocus(fake.controller, {
      ranges: [{ start: 600, end: 700 }],
      loop: false,
      primary: "b",
      primaryExit: 700,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.drive(700, 699);
    expect(fake.calls).not.toContain("pause");
    fake.drive(700, 700);
    expect(fake.calls).toContain("pause");
  });
});

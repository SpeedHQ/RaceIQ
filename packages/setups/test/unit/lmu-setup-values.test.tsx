import { screen } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { button, openEditor, spin } from "../support/lmu-editor";
import { LmuSetupApi } from "../support/lmu-setup-api";

afterEach(() => mock.restore());

test("a value refuses what LMU cannot store, and an emptied one returns on leaving the field", async () => {
  LmuSetupApi.install("base.svm");
  const { user } = await openEditor();
  const wing = spin("Wing, rear");
  expect(wing.getAttribute("aria-description")).toBe("8.5 deg");
  await user.click(button("Raise Wing, rear"));
  expect([wing.value, wing.getAttribute("aria-description")]).toEqual(["8", "8 (+1)"]);
  await user.clear(wing);
  expect(wing.value).toBe("");
  await user.tab();
  expect(wing.value).toBe("8");
  await user.clear(wing);
  await user.type(wing, "-1");
  await user.tab();
  expect(wing.value).toBe("8");
  await user.clear(wing);
  await user.type(wing, "5");
  await user.tab();
  expect(wing.value).toBe("5");
  expect(button("Lower Rear brake duct blanking").disabled).toBe(true);
  expect(screen.getByText("Fixed by the car")).toBeDefined();
  expect(screen.getByText(/Fuel carried is derived/)).toBeDefined();
  expect(screen.queryByRole("spinbutton", { name: /Fuel Carried/ })).toBeNull();
});

test("pointing at a setting lights up its part of the car", async () => {
  LmuSetupApi.install("base.svm");
  const { user } = await openEditor();
  const lit = () => screen.getByLabelText("Lit parts").textContent;
  await user.hover(spin("Tyre pressure, front left"));
  expect(lit()).toBe("wheelFL");
  await user.hover(spin("Wing, rear"));
  expect(lit()).toBe("rearWing");
});

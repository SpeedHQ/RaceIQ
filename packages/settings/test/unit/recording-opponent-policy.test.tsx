import { screen, userEvent, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, spyOn, test } from "bun:test";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { RecordingRetentionControls } from "../../ui/settings/RecordingRetentionControls";
import { renderSettings } from "../support/settings-page";

let restore = () => {};
afterEach(() => restore());

/** A settings server holding `recordLmuOpponents`; `status` is what it answers to a save. */
function openPolicy(status = 200) {
  let stored = { ...DEFAULT_DISPLAY_SETTINGS };
  const saves: unknown[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json(stored);
    const change = JSON.parse(String(init.body)) as object;
    saves.push(change);
    if (status !== 200) return Response.json({ error: "Controlled settings save failure" }, { status });
    stored = { ...stored, ...change };
    return Response.json(stored);
  }) as typeof globalThis.fetch);
  restore = () => fetch.mockRestore();
  renderSettings(<RecordingRetentionControls />);
  const preference = () => screen.getByRole("switch", { name: "Record opponent data (LMU)" });
  const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  return { saves, preference, save, user: userEvent.setup() };
}

test("LMU opponent recording defaults on, waits for Save and sends only what changed", async () => {
  const { saves, preference, save, user } = openPolicy();
  expect(screen.getByText("Changes apply to the next recording session.")).toBeDefined();
  expect(preference().getAttribute("aria-checked")).toBe("true");
  expect(save().disabled).toBe(true);

  for (const enabled of [false, true]) {
    preference().focus();
    await user.keyboard(" ");
    expect(preference().getAttribute("aria-checked")).toBe(String(enabled));
    expect(saves).toHaveLength(enabled ? 1 : 0);
    await user.click(save());
    await waitFor(() => expect(saves.at(-1)).toEqual({ recordLmuOpponents: enabled }));
    await waitFor(() => expect(save().disabled).toBe(true));
    expect(preference().getAttribute("aria-checked")).toBe(String(enabled));
  }
});

test("a failed save returns LMU opponent recording to the saved choice and says so", async () => {
  const { saves, preference, save, user } = openPolicy(503);
  preference().focus();
  await user.keyboard(" ");
  await user.click(save());
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Save failed"));
  expect(saves).toEqual([{ recordLmuOpponents: false }]);
  expect(preference().getAttribute("aria-checked")).toBe("true");
  expect(save().disabled).toBe(true);
});

test("automatic opponent removal is off by default and saves the chosen age", async () => {
  const { saves, save, user } = openPolicy();
  const removal = screen.getByRole("switch", { name: "Automatically remove opponent data" });
  expect(removal.getAttribute("aria-checked")).toBe("false");
  await user.click(removal);
  await user.selectOptions(screen.getByLabelText("Remove opponent data after"), "7");
  await user.click(save());
  await waitFor(() => expect(saves).toEqual([{ opponentRemovalEnabled: true, opponentRemovalAgeDays: 7 }]));
});

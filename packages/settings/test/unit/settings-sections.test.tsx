import { answerRequests, fireEvent, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { AboutSection } from "../../ui/settings/AboutSection";
import { ConnectionSection } from "../../ui/settings/connection/ConnectionSection";
import { DiagnosticsSection } from "../../ui/settings/DiagnosticsSection";
import { GeneralSection } from "../../ui/settings/general/GeneralSection";
import { SoundSection } from "../../ui/settings/sound/SoundSection";
import { SpeedSection } from "../../ui/settings/speed/SpeedSection";
import { WheelSection } from "../../ui/settings/wheel/WheelSection";
import { renderSettings, savedSettings } from "../support/settings-page";

const METRIC = "Metric (km/h, m, kg)";
const IMPERIAL = "Imperial (mph, ft, lb)";

beforeEach(() => localStorage.clear());
afterEach(() => mock.restore());

test("General lists the languages and names the startup switch", async () => {
  const { user } = renderSettings(<GeneralSection />);
  await user.click(screen.getByLabelText("Language"));
  expect(screen.getByRole("option", { name: /English/ })).toBeDefined();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("switch", { name: "Launch on Login" })).toBeDefined();
});

test("Connection saves the refresh rate and frame cap, refuses a bad port and opens the game guides", async () => {
  const saved = savedSettings({ udpPort: 5301 });
  const calls = answerRequests(saved.routes);
  const { user } = renderSettings(<ConnectionSection />, saved.settings);
  await user.selectOptions(screen.getByLabelText("Live Refresh Rate"), "30");
  await user.selectOptions(screen.getByLabelText("3D Render Frame Cap"), "45");
  await waitFor(() => expect(saved.settings).toMatchObject({ wsRefreshRate: "30", renderFpsCap: 45 }));

  const port = screen.getByLabelText("UDP Port");
  await user.clear(port);
  await user.type(port, "1000");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByText("Port must be between 1024-65535")).toBeDefined();
  expect(calls.some(({ body }) => body && "udpPort" in body)).toBe(false);
  await user.clear(port);
  await user.type(port, "5400");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("button", { name: "Saved" })).toBeDefined();
  expect(saved.settings.udpPort).toBe(5400);

  await user.click(screen.getByRole("button", { name: "How to enable Data Out in Forza Motorsport" }));
  expect(screen.getByText("Forza Motorsport (2023) — Data Out Setup")).toBeDefined();
  await user.click(screen.getByRole("button", { name: "How to enable UDP Telemetry in F1 2025" }));
  expect(screen.getByText("EA Sports F1 2025 — UDP Telemetry Setup")).toBeDefined();
});

test("Wheel keeps the chosen picture and only a rotation in range", async () => {
  answerRequests({ "GET /api/wheels": () => [{ id: "gt", name: "GT", src: "/wheels/GT.svg" }] });
  const { user } = renderSettings(<WheelSection />);
  await user.click(await screen.findByRole("button", { name: /GT/ }));
  expect(localStorage.getItem("forza-wheel-style")).toBe("/wheels/GT.svg");
  const rotation = screen.getByLabelText("Steering Wheel Rotation (degrees)");
  for (const degrees of ["540", "90"]) {
    await user.clear(rotation);
    await user.type(rotation, degrees);
  }
  expect(localStorage.getItem("forza-steer-lock")).toBe("540");
});

test("Sound keeps the switch, the custom sound and the volume", async () => {
  const calls = answerRequests({});
  const { user } = renderSettings(<SoundSection />);
  const blip = screen.getByRole("switch", { name: "Sector blip sounds" });
  for (const on of ["false", "true"]) {
    await user.click(blip);
    expect(blip.getAttribute("aria-checked")).toBe(on);
    expect(localStorage.getItem("forza-sound-enabled")).toBe(on);
  }
  expect(screen.queryByLabelText("Sound URL")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Custom URL" }));
  await user.type(screen.getByLabelText("Sound URL"), "/sounds/beep-2.mp3");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(localStorage.getItem("forza-sound-url")).toBe("/sounds/beep-2.mp3");
  await waitFor(() => expect(calls.map(({ path }) => path)).toContain("/sounds/beep-2.mp3"));
  fireEvent.change(document.getElementById("sound-volume") as HTMLInputElement, { target: { value: "25" } });
  expect(localStorage.getItem("forza-sound-volume")).toBe("0.25");
});

test("Units show the saved choice and save both units together", async () => {
  const saved = savedSettings({ unit: "metric", temperatureUnit: "C" });
  const calls = answerRequests(saved.routes);
  const { user, unmount } = renderSettings(<SpeedSection />, saved.settings);
  const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
  expect([pressed(METRIC), pressed(IMPERIAL), pressed("°C"), pressed("°F")]).toEqual(["true", "false", "true", "false"]);
  await user.click(screen.getByRole("button", { name: IMPERIAL }));
  await user.click(screen.getByRole("button", { name: "°F" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("button", { name: "Saved" })).toBeDefined();
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ unit: "imperial", temperatureUnit: "F" });
  unmount();
  renderSettings(<SpeedSection />, saved.settings);
  expect([pressed(METRIC), pressed(IMPERIAL), pressed("°C"), pressed("°F")]).toEqual(["false", "true", "false", "true"]);
});

test("Diagnostics downloads a dated archive and names a failure", async () => {
  let works = true;
  answerRequests({ "GET /api/diagnostics": () => works ? new Response("zip") : new Response("", { status: 500 }) });
  const downloads: string[] = [];
  spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
  spyOn(URL, "createObjectURL").mockReturnValue("blob:diagnostics");
  spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const { user } = renderSettings(<DiagnosticsSection />);
  await user.click(screen.getByRole("button", { name: "Download Diagnostics" }));
  await waitFor(() => expect(downloads).toHaveLength(1));
  expect(downloads[0]).toMatch(/^raceiq-diagnostics-.*\.zip$/);
  works = false;
  await user.click(await screen.findByRole("button", { name: "Download Diagnostics" }));
  expect(await screen.findByText("Server returned 500")).toBeDefined();
});

test("About shows the running version, and a failed lookup is announced", async () => {
  answerRequests({ "GET /api/version": () => ({ current: "1.2.3", latest: null, updateAvailable: false, checked: true }) });
  const { unmount } = renderSettings(<AboutSection />);
  expect(await screen.findByText("v1.2.3")).toBeDefined();
  unmount();
  mock.restore();
  answerRequests({});
  renderSettings(<AboutSection />);
  expect((await screen.findByRole("alert")).textContent).toBe(m.update_failed());
});

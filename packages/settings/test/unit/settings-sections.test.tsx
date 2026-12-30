import { act, answerRequests, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { AboutSection } from "../../ui/settings/AboutSection";
import { ConnectionSection } from "../../ui/settings/connection/ConnectionSection";
import { DiagnosticsSection } from "../../ui/settings/DiagnosticsSection";
import { GeneralSection } from "../../ui/settings/general/GeneralSection";
import { SoundSection } from "../../ui/settings/sound/SoundSection";
import { SpeedSection } from "../../ui/settings/speed/SpeedSection";
import { WheelSection } from "../../ui/settings/wheel/WheelSection";
import { openSettingsPage, renderSettings, savedSettings } from "../support/settings-page";

const METRIC = "Metric (km/h, m, kg)";
const IMPERIAL = "Imperial (mph, ft, lb)";

const releaseFlags = featureFlags();
beforeEach(() => localStorage.clear());
afterEach(() => {
  mock.restore();
  setFeatureFlags(releaseFlags);
});

const section = (name: string) => screen.findByRole("region", { name });
const settingsList = () => within(screen.getByRole("navigation", { name: "Settings" }));
const search = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Search settings" });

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

test("the address chooses the section, and back returns to the one before", async () => {
  answerRequests({});
  const { user, router, address } = await openSettingsPage("/settings/speed");
  expect(within(await section("Units")).getByRole("button", { name: METRIC })).toBeDefined();
  expect(settingsList().getByRole("link", { current: "page" }).textContent).toBe("Units");
  await user.click(settingsList().getByRole("link", { name: "Sound" }));
  await section("Sound");
  expect(address()).toBe("/settings/sound");
  await act(async () => router.history.back());
  await section("Units");
  expect(address()).toBe("/settings/speed");
});

test("settings without a section show General", async () => {
  answerRequests({});
  const { address } = await openSettingsPage("/settings");
  await section("General");
  expect(settingsList().getByRole("link", { current: "page" }).textContent).toBe("General");
  expect(address()).toBe("/settings");
});

test.each(["nonsense", "live-engineer", "online"])("the address of a section that is not there, %s, opens General", async (id) => {
  setFeatureFlags({ ...releaseFlags, liveSpotterEngineer: false, leaderboard: false });
  answerRequests({});
  const { address } = await openSettingsPage(`/settings/${id}`);
  await section("General");
  expect(address()).toBe("/settings/general");
  expect(screen.queryByRole("link", { name: "Race Engineer" })).toBeNull();
});

test("a search result opens its section and moves focus to the setting", async () => {
  answerRequests({});
  const { user, address } = await openSettingsPage("/settings/general");
  await section("General");
  await user.type(search(), "connection udp port");
  await user.click(settingsList().getByRole("link", { name: /^UDP Port/ }));
  const connection = await section("Connection");
  await waitFor(() => expect(document.activeElement?.id).toStartWith("setting-"));
  expect(connection.contains(document.activeElement)).toBe(true);
  expect(address()).toBe(`/settings/connection#${document.activeElement!.id}`);
  expect(search().value).toBe("");
});

test("a search without a match says so, and Escape brings the sections back", async () => {
  setFeatureFlags({ ...releaseFlags, liveSpotterEngineer: false });
  answerRequests({});
  const { user } = await openSettingsPage("/settings/general");
  await section("General");
  for (const text of ["zzzz", "Voice packs"]) {
    await user.clear(search());
    await user.type(search(), text);
    expect(settingsList().queryByRole("link")).toBeNull();
    expect(settingsList().getByRole("status").textContent).toBe("No results");
  }
  await user.keyboard("{Escape}");
  expect(search().value).toBe("");
  expect(settingsList().getByRole("link", { name: "Units" })).toBeDefined();
});

test("Related shows the saved values of nearby sections and links to them", async () => {
  localStorage.setItem("forza-sound-enabled", "false");
  answerRequests({});
  const { user, address } = await openSettingsPage("/settings/general", { unit: "imperial", temperatureUnit: "F" });
  const related = within(await section("Related"));
  expect(related.getAllByRole("link").map((link) => link.textContent)).toEqual(["Units Imperial, °F", "Sound Sector blips off", "Updates Not checked yet"]);
  await user.click(related.getByRole("link", { name: /^Units/ }));
  await section("Units");
  expect(address()).toBe("/settings/speed");
});

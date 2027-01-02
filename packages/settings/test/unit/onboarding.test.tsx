import { act, answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { getLocale } from "@raceiq/client-platform/runtime";
import { applyLocale } from "@raceiq/client-platform/format/locale";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GamePackStatus, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { OnboardingModal } from "../../ui/onboarding/OnboardingModal";
import { renderAccessPage } from "../support/access-page";
import { savedSettings } from "../support/settings-page";

initGameAdapters();

const PACK = "/api/live-engineer/voice-pack";
const ENGINEER_STEP = 7;
const FINISH_STEP = 11;
const flags = featureFlags();
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const preview = () => within(screen.getByRole("group", { name: "Preview" }));
const features = () => screen.getAllByRole("listitem").map((item) => item.textContent);

function serveWizard({ installed = false, settings = {}, routes = {} }: { installed?: boolean; settings?: Record<string, unknown>; routes?: Record<string, unknown> } = {}) {
  let hasPack = installed;
  const saved = savedSettings(settings);
  const calls = answerRequests({
    ...saved.routes,
    "GET /api/wheels": () => [{ id: "gt", name: "GT", src: "/wheels/GT.svg" }],
    [`GET ${PACK}`]: () => ({ state: hasPack ? "ready" : "download-required", installedVersion: hasPack ? "3" : null, requiredVersion: "3", installing: false }),
    [`POST ${PACK}/install`]: () => { hasPack = true; return { state: "ready", installedVersion: "3", requiredVersion: "3", installing: false }; },
    "GET /api/live-engineer/voices": () => ({ language: "en", selectedVoiceId: hasPack ? "amy" : null, voices: hasPack ? [{ voiceId: "amy", displayName: "Amy", source: "pack", gender: "female" }] : [] }),
    ...routes,
  } as Parameters<typeof answerRequests>[0]);
  return { calls, open: (step: number, auth = {}) => renderAccessPage(() => <OnboardingModal initialStep={step} />, () => auth, settings) };
}

beforeEach(() => { setFeatureFlags({ ...flags, liveSpotterEngineer: true }); });
afterEach(() => {
  mock.restore();
  setFeatureFlags(flags);
  act(() => { telemetryStore.setState((state) => ({ ...state, udpPps: 0, packetsPerSec: 0, lastUdpAt: 0, versionInfo: null })); });
});

test("the welcome screen names RaceIQ and lists what it does, without a feature that is switched off", async () => {
  const { open } = serveWizard();
  const page = await open(0);
  expect(await screen.findByRole("heading", { level: 1, name: "RaceIQ" })).toBeDefined();
  expect(screen.getByText("The complete sim racing companion.")).toBeDefined();
  expect(features()).toEqual(["Live telemetry", "Lap analysis", "Race Engineer", "Overlays"]);
  page.unmount();
  setFeatureFlags({ ...flags, liveSpotterEngineer: false });
  await open(0);
  await screen.findByRole("heading", { level: 1, name: "RaceIQ" });
  expect(features()).toEqual(["Live telemetry", "Lap analysis", "Overlays"]);
});

test.each([["before", true], ["after", false]] as const)("a language chosen %s access is set up changes the wizard at once", async (_when, pending) => {
  const { calls, open } = serveWizard();
  const { user } = await open(0, { pending });
  try {
    await user.click(await screen.findByRole("combobox", { name: "Language" }));
    await user.click(await screen.findByRole("option", { name: /^Deutsch/ }));
    expect(await screen.findByRole("button", { name: "Loslegen" })).toBeDefined();
    expect(getLocale()).toBe("de");
    expect(calls.filter(({ method }) => method === "PUT").map(({ body }) => body)).toEqual(pending ? [] : [{ language: "de" }]);
  } finally {
    act(() => applyLocale("en"));
  }
});

test("each step takes focus, says where it is, and Back keeps the answer", async () => {
  const { open } = serveWizard();
  const { user } = await open(0);
  await user.click(await screen.findByRole("button", { name: "Get Started" }));
  expect(button("Next").disabled).toBe(true);
  await user.click(screen.getByRole("button", { name: /^Stay offline/ }));
  await user.click(button("Continue offline"));
  const title = screen.getByRole("heading", { name: "What's your name?" });
  expect(document.activeElement).toBe(title);
  expect(document.getElementById(title.getAttribute("aria-describedby")!)?.textContent).toBe("2 of 11");
  await user.type(screen.getByLabelText("Driver name"), "Ada");
  expect(preview().getByText("Ada")).toBeDefined();
  await user.click(button("Next"));
  await user.click(button("Back"));
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Driver name").value).toBe("Ada"));
});

test("signing in from the desktop app opens the browser", async () => {
  Reflect.set(window, "isTauri", true);
  const opened = spyOn(window, "open").mockReturnValue(null);
  try {
    const { calls, open } = serveWizard({ routes: { "POST /api/auth/discord/start": { authorizationUrl: "https://online.example/sign-in" } } });
    const { user } = await open(1);
    await user.click(await screen.findByRole("button", { name: /^Sign in.*leaderboard/ }));
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(opened).toHaveBeenCalledWith("https://online.example/sign-in", "_blank"));
    expect(calls.find(({ path }) => path === "/api/auth/discord/start")?.body).toMatchObject({ desktop: true });
  } finally {
    Reflect.deleteProperty(window, "isTauri");
  }
});

test("without online features the first step only asks how this PC is protected", async () => {
  setFeatureFlags({ ...flags, leaderboard: false });
  const { user } = await serveWizard().open(1);
  expect(await screen.findByRole("heading", { name: "Access & security" })).toBeDefined();
  expect(screen.queryByRole("button", { name: /Discord/ })).toBeNull();
  await user.click(button("Next"));
  expect(screen.getByRole("heading", { name: "What's your name?" })).toBeDefined();
});

test("without online features a Discord session goes through setup without the sharing step", async () => {
  setFeatureFlags({ ...flags, leaderboard: false });
  const { user } = await serveWizard().open(1, { method: "discord" });
  expect(await screen.findByRole("heading", { name: "Access & security" })).toBeDefined();
  await user.click(button("Next"));
  await user.type(screen.getByLabelText("Driver name"), "Ada");
  expect(button("Next").disabled).toBe(false);
  await user.click(button("Back"));
  expect(screen.getByRole("heading", { name: "Access & security" })).toBeDefined();
});

test("a signed-in driver is not asked for a name", async () => {
  const { user } = await serveWizard().open(1, { method: "discord" });
  await user.click(await screen.findByRole("button", { name: "Next" }));
  expect(screen.getByRole("heading", { name: "Which games do you play?" })).toBeDefined();
  await user.click(button("Back"));
  expect(screen.queryByRole("heading", { name: "What's your name?" })).toBeNull();
});

test("the units preview follows the choice", async () => {
  const { user } = await serveWizard({ settings: { unit: "metric", temperatureUnit: "C" } }).open(5);
  expect(await screen.findByText("km/h")).toBeDefined();
  expect(preview().getByText("Example")).toBeDefined();
  await user.click(screen.getByRole("button", { name: /^Imperial/ }));
  expect(await preview().findByText("mph")).toBeDefined();
  await user.click(button("°F"));
  expect(await preview().findByText("219°F")).toBeDefined();
});

test("the Race Engineer can be skipped until something is turned on, and a voice can be chosen once the pack is there", async () => {
  const { calls, open } = serveWizard({ settings: { radioRaceEngineerEnabled: false, radioSpotterEnabled: false } });
  const { user } = await open(ENGINEER_STEP);
  expect(await screen.findByRole("button", { name: "Skip for now" })).toBeDefined();
  expect(preview().getByText("Radio is off")).toBeDefined();
  const voice = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Voice" });
  expect(voice().disabled).toBe(true);
  expect(screen.getByText("Install the voice pack to choose one.")).toBeDefined();
  await user.click(screen.getByRole("switch", { name: "Spotter" }));
  expect(await screen.findByRole("button", { name: "Next" })).toBeDefined();
  expect(preview().getByText("Spotter, needs the voice pack")).toBeDefined();
  expect(calls.some(({ path }) => path === `${PACK}/install`)).toBe(false);
  await user.click(await screen.findByRole("button", { name: "Install package" }));
  await waitFor(() => expect(voice().disabled).toBe(false));
  expect(await preview().findByText("Amy, Spotter")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Install package" })).toBeNull();
});

test("a failed voice pack install is reported and does not block setup", async () => {
  const { open } = serveWizard({ routes: { [`POST ${PACK}/install`]: () => Response.json({ error: "down" }, { status: 503 }) } });
  const { user } = await open(ENGINEER_STEP);
  const install = await screen.findByRole<HTMLButtonElement>("button", { name: "Install package" });
  await waitFor(() => expect(install.disabled).toBe(false));
  await user.click(install);
  expect(await screen.findByRole("alert")).toBeDefined();
  await waitFor(() => expect(button("Install package").disabled).toBe(false));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^(Next|Skip for now)$/ }).disabled).toBe(false);
});

test("the last step helps with a game until its telemetry arrives", async () => {
  const { user } = await serveWizard({ settings: { udpPort: 5400 } }).open(FINISH_STEP);
  expect(await screen.findByText("Waiting for game data...")).toBeDefined();
  await user.click(button("Forza Motorsport 2023"));
  expect(preview().getByText(/5400$/)).toBeDefined();
  act(() => { telemetryStore.setState((state) => ({ ...state, udpPps: 60, lastUdpAt: 1 })); });
  expect(await screen.findByText("Receiving telemetry!")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Forza Motorsport 2023" })).toBeNull();
  expect(preview().getByText("60")).toBeDefined();
});

test("a returning driver reads why setup is shown, and finds the earlier answers", async () => {
  const { calls, open } = serveWizard({ settings: { driverName: "Ada", unit: "imperial", temperatureUnit: "F", hiddenGames: ["acc"], onboardingComplete: true } });
  const { user } = await open(0, { onboardingComplete: true, setupDue: true });
  expect(await screen.findByRole("heading", { name: "Welcome to RaceIQ 1.0" })).toBeDefined();
  expect(screen.getByText(/laps and settings are kept/)).toBeDefined();
  await user.click(button("Get Started"));
  await user.click(screen.getByRole("button", { name: /^Stay offline/ }));
  await user.click(button("Continue offline"));
  expect(screen.getByLabelText<HTMLInputElement>("Driver name").value).toBe("Ada");
  await user.click(button("Next"));
  expect((await screen.findByRole("switch", { name: "Assetto Corsa Competizione" })).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("switch", { name: "Le Mans Ultimate" }).getAttribute("aria-checked")).toBe("true");
  await user.click(button("Next"));
  await screen.findByRole("heading", { name: "Choose your steering wheel" });
  await user.click(button("Next"));
  expect(preview().getByText("mph")).toBeDefined();
  expect(calls.filter(({ method }) => method === "PUT").map(({ body }) => body)).toEqual([{ driverName: "Ada" }, { gamesChosen: true, hiddenGames: ["acc"] }]);
});

test("a returning driver whose recordings did not all move sees the notice and can go on", async () => {
  const migration = {
    directory: "C:/RaceIQ/sessions", destinationDirectory: "C:/RaceIQ/sessions", fileCount: 2, sessionCount: 2,
    progress: { status: "partial", phase: null, done: 2, total: 2, migrated: 1, failed: 1, error: null },
  };
  const { open } = serveWizard({ settings: { onboardingComplete: true }, routes: { "GET /api/storage/layout-migration": () => migration } });
  const { user } = await open(0, { onboardingComplete: true, setupDue: true });
  expect(await screen.findByRole("alert")).toBeDefined();
  await user.click(button("Get Started"));
  expect(button("Back")).toBeDefined();
});

test("steps after the games follow the downloads and never wait for them", async () => {
  const show = (...packs: GamePackStatus[]) => act(() => telemetryStore.actions.setVersionInfo({ packs } as unknown as VersionInfo));
  const pack = (gameId: GamePackStatus["gameId"], state: GamePackStatus["state"], extra: Partial<GamePackStatus> = {}): GamePackStatus => ({ gameId, state, progress: null, error: null, usingOlderVersion: false, ...extra });
  await serveWizard().open(5);
  await screen.findByRole("heading", { name: "Which units do you use?" });
  const line = () => screen.queryByText(/track maps and car images/i);
  expect(line()).toBeNull();
  show(pack("lmu", "downloading", { progress: { receivedBytes: 42, totalBytes: 100 } }), pack("acc", "ready"));
  expect(line()?.textContent).toBe("Downloading track maps and car images. 1 of 2 games ready.");
  expect(screen.getByText("Le Mans Ultimate: 42%")).toBeDefined();
  expect(button("Next").disabled).toBe(false);
  show(pack("lmu", "failed", { error: "network" }), pack("acc", "ready"));
  expect(line()?.textContent).toContain("RaceIQ tries again by itself.");
  expect(button("Next").disabled).toBe(false);
  show(pack("lmu", "ready"), pack("acc", "ready"));
  expect(line()?.textContent).toBe("Track maps and car images are ready.");
  show();
  expect(line()).toBeNull();
});

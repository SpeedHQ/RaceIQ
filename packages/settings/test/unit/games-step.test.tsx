import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getAllGames } from "@raceiq/shared/games/registry";
import { OnboardingModal } from "../../ui/onboarding/OnboardingModal";
import { holdAnswers, renderAccessPage } from "../support/access-page";
import { savedSettings } from "../support/settings-page";

initGameAdapters();
afterEach(() => mock.restore());

const GAMES_STEP = 3;
const INSTALLS = "/api/replay/game-installs";
const allExcept = (...chosen: string[]) => getAllGames().map(({ id }) => id as string).filter((id) => !chosen.includes(id));

async function openStep(detected: string[], initial: Record<string, unknown> = {}, routes: Parameters<typeof answerRequests>[0] = {}) {
  const saved = savedSettings({ hiddenGames: [], ...initial });
  answerRequests({
    ...saved.routes,
    ...Object.fromEntries(getAllGames().map(({ id }) => [`GET ${INSTALLS}/${id}`, () => ({ directory: null, source: null, detected: detected.includes(id) })])),
    ...routes,
  });
  const { user } = await renderAccessPage(() => <OnboardingModal initialStep={GAMES_STEP} />, () => ({}), saved.settings);
  await screen.findByRole("heading", { name: "Which games do you play?" });
  return { user, settings: saved.settings };
}
const game = (name: string) => screen.getByRole("switch", { name });
const isOn = (name: string) => game(name).getAttribute("aria-checked") === "true";
const next = () => screen.getByRole<HTMLButtonElement>("button", { name: "Next" });

test("installed games are picked, and Next hides the rest", async () => {
  const { user, settings } = await openStep(["lmu"]);
  await waitFor(() => expect(isOn("Le Mans Ultimate")).toBe(true));
  expect(isOn("F1 2025")).toBe(false);
  await user.click(next());
  await screen.findByRole("button", { name: "Back" });
  await waitFor(() => expect(settings.hiddenGames).toEqual(allExcept("lmu")));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Which games do you play?" })).toBeNull());

  await user.click(screen.getByRole("button", { name: "Back" }));
  await screen.findByRole("heading", { name: "Which games do you play?" });
  expect(isOn("Le Mans Ultimate")).toBe(true);
  expect(isOn("F1 2025")).toBe(false);
});

test("without an installed game one must be picked", async () => {
  const { user } = await openStep([]);
  expect(next().disabled).toBe(true);
  expect(screen.getByText("Choose at least one game.")).toBeDefined();
  await user.click(game("F1 2025"));
  expect(next().disabled).toBe(false);
  expect(screen.queryByText("Choose at least one game.")).toBeNull();
});

test("an earlier choice wins over installed games", async () => {
  await openStep(["lmu"], { hiddenGames: allExcept("f1-2025") });
  await waitFor(() => expect(screen.getByText("Found")).toBeDefined());
  expect(isOn("F1 2025")).toBe(true);
  expect(isOn("Le Mans Ultimate")).toBe(false);
});

test("a finished setup without hidden games shows every game picked", async () => {
  await openStep([], { onboardingComplete: true });
  expect(getAllGames().every(({ displayName }) => isOn(displayName))).toBe(true);
});

test("an install found late does not undo what the driver picked", async () => {
  const saved = savedSettings({ hiddenGames: [] });
  answerRequests({ ...saved.routes, [`GET ${INSTALLS}/lmu`]: () => ({ directory: null, source: null, detected: true }) });
  const answer = holdAnswers(`${INSTALLS}/lmu`);
  const { user } = await renderAccessPage(() => <OnboardingModal initialStep={GAMES_STEP} />, () => ({}), saved.settings);
  await screen.findByRole("heading", { name: "Which games do you play?" });
  await user.click(game("Le Mans Ultimate"));
  await user.click(game("Le Mans Ultimate"));
  answer();
  await screen.findByText("Found");
  expect(isOn("Le Mans Ultimate")).toBe(false);
});

test("a choice that cannot be saved keeps the step open and says so", async () => {
  const { user, settings } = await openStep(["lmu"], {}, { "PUT /api/settings": () => Response.json({ error: "disk" }, { status: 500 }) });
  await waitFor(() => expect(isOn("Le Mans Ultimate")).toBe(true));
  await user.click(next());
  expect((await screen.findByRole("alert")).textContent).toBe("Save failed");
  expect(screen.getByRole("heading", { name: "Which games do you play?" })).toBeDefined();
  expect(settings.hiddenGames).toEqual([]);
});

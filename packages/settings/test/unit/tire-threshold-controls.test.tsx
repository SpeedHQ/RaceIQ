import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getAllGames } from "@raceiq/shared/games/registry";
import { TireThresholdControls } from "../../ui/settings/TireThresholdControls";
import { renderSettings, savedSettings } from "../support/settings-page";

initGameAdapters();
afterEach(() => { mock.restore(); });

const seeded = { "fm-2023": { "unrelated-seed": { cliffPct: 51, deadPct: 19 } } };

function AllGames() {
  return getAllGames().map(({ id }) => <section key={id} aria-label={id}><TireThresholdControls gameId={id} /></section>);
}

function openThresholds() {
  let shown = within(document.body);
  const server = savedSettings({ tireThresholdOverrides: seeded });
  const routes: Parameters<typeof answerRequests>[0] = { ...server.routes };
  const calls = answerRequests(routes);
  const { user } = renderSettings(<AllGames />, { tireThresholdOverrides: seeded });
  const field = (name: string) => shown.getByLabelText<HTMLInputElement>(name);
  const button = (name: string) => shown.getByRole<HTMLButtonElement>("button", { name });
  const fill = async (cliff: string, dead: string) => {
    for (const [name, value] of [["Cliff health (%)", cliff], ["Dead health (%)", dead]] as const) {
      await user.clear(field(name));
      await user.type(field(name), value);
    }
  };
  const choose = async (game: string, compound: string) => {
    shown = within(screen.getByRole("region", { name: game }));
    await user.selectOptions(shown.getByLabelText("Tire compound"), compound);
  };
  const values = () => [field("Cliff health (%)").value, field("Dead health (%)").value];
  const saved = () => server.settings.tireThresholdOverrides as Record<string, Record<string, unknown> | undefined>;
  return { user, server, routes, calls, button, fill, choose, values, saved };
}

test("saved thresholds stay with their game and compound, and Reset removes only that compound", async () => {
  const { user, button, fill, choose, values, saved } = openThresholds();
  await choose("f1-2025", "soft");
  await fill("43", "0");
  await user.click(button("Save"));
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Tire thresholds saved."));
  expect(saved()).toEqual({ ...seeded, "f1-2025": { soft: { cliffPct: 43, deadPct: 0 } } });

  for (const game of ["acc", "ac-evo"]) {
    for (const [compound, cliff, dead] of [["dry_compound", "45", "15"], ["wet_compound", "70", "30"]] as const) {
      await choose(game, compound);
      await fill(cliff, dead);
      await user.click(button("Save"));
      await waitFor(() => expect(saved()[game]?.[compound]).toEqual({ cliffPct: Number(cliff), deadPct: Number(dead) }));
      await waitFor(() => expect(button("Reset selected compound").disabled).toBe(false));
    }
  }

  await choose("f1-2025", "soft");
  await waitFor(() => expect(values()).toEqual(["43", "0"]));
  await user.click(button("Reset selected compound"));
  await waitFor(() => expect(saved()["f1-2025"]).toBeUndefined());
  expect(Object.keys(saved()).sort()).toEqual(["ac-evo", "acc", "fm-2023"]);
  expect(saved()["fm-2023"]).toEqual(seeded["fm-2023"]);
});

test("a failed save says so and keeps the typed values, and impossible values cannot be saved", async () => {
  const { user, routes, button, fill, choose, values, saved } = openThresholds();
  routes["PUT /api/settings"] = () => Response.json({ error: "Injected save failure" }, { status: 500 });
  await choose("f1-2025", "soft");
  await fill("44", "10");
  await user.click(button("Save"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not save"));
  expect(values()).toEqual(["44", "10"]);
  expect(saved()).toEqual(seeded);

  await fill("20", "20");
  expect(screen.getByRole("alert").textContent).toContain("Enter values from 0 to 100");
  expect(button("Save").disabled).toBe(true);
});

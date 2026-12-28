import { answerRequests, screen } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { AccSetupBrowser } from "../../src/components/acc/AccSetupBrowser";
import { F125SetupBrowser } from "../../src/components/f1/F125SetupBrowser";
import { renderPage } from "../support/app-page";

afterEach(() => mock.restore());

const f1Setup = (author: string, weather: string) => ({ team: "Ferrari", author, lapTime: "1:20.500", sessionType: "Race", inputDevice: "Wheel", weather, provider: "Guide", setup: { frontWing: 25 } });
const accSetup = (author: string) => ({ name: `${author} setup`, author, carModel: "amr_v8", trackName: "Monza", lapTime: "1:47.250" });

for (const { game, Page, path, car } of [
  { game: "F1 2025", Page: F125SetupBrowser, path: "/f125/setups", car: "Ferrari" },
  { game: "ACC", Page: AccSetupBrowser, path: "/acc/setups", car: "Aston Martin V8" },
]) {
  test(`${game}: the catalogue lists provider setups by author, car and track, and offers no way to change them`, async () => {
    answerRequests({
      "GET /api/f1-25/setups": () => [{ trackSlug: "monza", trackName: "Monza", trackId: "11", setups: [f1Setup("First", "Dry"), f1Setup("Second", "Wet")] }],
      "GET /api/acc/setups": () => [accSetup("First"), accSetup("Second")],
      "GET /api/acc/cars": () => [{ model: "amr_v8", name: "Aston Martin V8" }],
    });
    const { user, container } = await renderPage(Page, { path });
    expect(await screen.findByText("1–2 of 2 · page 1/1")).toBeDefined();
    expect(container.textContent).toContain(car);
    await user.type(screen.getByPlaceholderText(/search author/i), "second");
    expect(screen.getByText("1–1 of 1 · page 1/1")).toBeDefined();
    await user.click(screen.getAllByText(/^Second/)[0]!);
    expect(screen.queryByRole("button", { name: /new tune|import|edit|delete|duplicate|clone/i })).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    for (const [field, option] of [[0, /Monza/], [1, new RegExp(car)]] as const) {
      await user.click(screen.getAllByRole("combobox")[field]!);
      expect(await screen.findByRole("option", { name: option })).toBeDefined();
      await user.keyboard("{Escape}");
    }
  });
}

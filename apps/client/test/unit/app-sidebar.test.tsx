import { screen, waitFor, within } from "@raceiq/test-dom";
import { gameIdForPathname } from "@raceiq/client-platform/routes/game-routes";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { afterEach, expect, test } from "bun:test";
import { AppSidebar } from "../../src/components/AppSidebar";
import { renderPage } from "../support/app-page";

function openSidebar(path: string, { hiddenGames = [] as string[] } = {}) {
  const noop = () => undefined;
  const Sidebar = () => <AppSidebar connected forzaReceiving={false} hiddenGames={hiddenGames} mobile={false} onShowUpdate={noop} packetsPerSec={0} updateAvailable={false} />;
  return renderPage(Sidebar, { path, gameId: gameIdForPathname(path) });
}

const releaseFlags = featureFlags();
afterEach(() => setFeatureFlags(releaseFlags));

const hrefs = () => screen.getAllByRole("link").map((link) => link.getAttribute("href"));

test("a game page links every page of its game, and only those the game supports", async () => {
  const fm23 = await openSidebar("/fm23/tracks");
  for (const page of ["", "/sessions", "/compare", "/driver", "/chats", "/tracks", "/cars", "/setups", "/raw"]) expect(hrefs()).toContain(`/fm23${page}`);
  expect(hrefs()).not.toContain("/fm23/experiments");
  fm23.unmount();
  await openSidebar("/iracing/tracks");
  expect(hrefs()).toContain("/iracing/sessions");
  expect(hrefs()).not.toContain("/iracing/setups");
  expect(hrefs()).not.toContain("/iracing/experiments");
});

test("choosing another game opens the same page of that game, and hidden games are not offered", async () => {
  const { user, address } = await openSidebar("/fm23/sessions", { hiddenGames: ["acc"] });
  await user.click(screen.getByRole("combobox", { name: "Games" }));
  const list = within(await screen.findByRole("listbox"));
  expect(list.queryByRole("option", { name: "Assetto Corsa Competizione" })).toBeNull();
  await user.click(list.getByRole("option", { name: "F1 2025" }));
  await waitFor(() => expect(address()).toBe("/f125/sessions"));
});

test("overlay pages list the overlay pages instead of games", async () => {
  setFeatureFlags({ ...releaseFlags, gameOverlays: false });
  const overlays = await openSidebar("/overlays/dashboards");
  expect(hrefs()).toEqual(expect.arrayContaining(["/", "/overlays/dashboards", "/overlays/streaming"]));
  expect(hrefs()).not.toContain("/overlays/game");
  expect(hrefs()).not.toContain("/fm23");
  overlays.unmount();
  setFeatureFlags({ ...releaseFlags, gameOverlays: true });
  const withGame = await openSidebar("/overlays/dashboards");
  expect(hrefs()).toContain("/overlays/game");
  withGame.unmount();
  await openSidebar("/");
  expect(hrefs()).toContain("/fm23");
  expect(hrefs()).not.toContain("/overlays/streaming");
});

test("Settings lists the games and stays the current page on every section", async () => {
  for (const path of ["/settings", "/settings/sound"]) {
    const page = await openSidebar(path);
    expect(hrefs()).toContain("/fm23");
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
    page.unmount();
  }
});

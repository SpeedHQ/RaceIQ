import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { Fm23TuneBrowser } from "../../ui/tune/fm23/Fm23TuneBrowser";
import { openPage, pickFile } from "../support/setups-page";

afterEach(() => mock.restore());

const settings = {
  tires: { frontPressure: 1.9, rearPressure: 1.9 }, gearing: { finalDrive: 3.5 }, alignment: { frontCamber: -1 }, antiRollBars: { front: 20, rear: 20 },
  springs: { frontRate: 100, rearRate: 100 }, damping: { frontRebound: 8 }, aero: { frontDownforce: 100 }, differential: { rearAccel: 60 }, brakes: { balance: 50 },
};
const community = { id: "community-1", name: "Road America Circuit", author: "Guide", category: "circuit", carId: "2860", trackId: null, description: "", settings };

async function openFm23() {
  const own: { id: number; name: string }[] = [];
  const add = (name: string) => {
    const tune = { id: own.length + 1, name, author: "Me", category: "circuit", carId: "2860", trackId: null, description: "", settings, bestLapTime: null, lapStats: { lapCount: 0, tracks: [] } };
    own.push(tune);
    return tune;
  };
  const calls = answerRequests({
    "GET /api/tunes": () => own,
    "GET /api/catalog/tunes": () => [community],
    "POST /api/tunes": ({ body }) => add(body!.name),
    "POST /api/tunes/clone/community-1": () => add(`${community.name} (copy)`),
    "POST /api/tunes/1/duplicate": () => add(`${own[0]!.name} (copy)`),
    "POST /api/tunes/community/refresh": () => ({ synced: true, count: 1, version: null }),
  });
  const page = await openPage(Fm23TuneBrowser, "/fm23/setups");
  await screen.findByRole("heading", { name: community.name });
  const input = page.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  return { ...page, calls, created: () => calls.filter(({ method, path }) => method === "POST" && path === "/api/tunes").map(({ body }) => body!), load: (name: string, content: unknown) => pickFile(input, page.user, name, JSON.stringify(content)) };
}

test("a JSON file becomes a setup of yours, with the units it names", async () => {
  const { load, created } = await openFm23();
  await load("circuit.json", { name: "Imported", author: "Friend", carId: "2861", category: "wet", unitSystem: "imperial", settings });
  expect(await screen.findByText("Imported")).toBeDefined();
  expect(created()[0]).toMatchObject({
    gameId: "fm-2023", name: "Imported", author: "Friend", carId: "2861", category: "wet", unitSystem: "imperial",
    settings: { tires: settings.tires, springs: { frontRate: 100, unit: "lb/in" }, aero: { frontDownforce: 100, unit: "lb" } },
  });
  await load("no name.json", settings);
  await waitFor(() => expect(created()).toHaveLength(2));
  expect(created()[1]).toMatchObject({ name: "no name", unitSystem: "metric" });
});

test("duplicating your setup adds the copy to the list", async () => {
  const { user, load } = await openFm23();
  await load("circuit.json", { name: "Imported", settings });
  await user.click(await screen.findByRole("button", { name: /^Imported/ }));
  await user.click(screen.getByRole("button", { name: m.tune_duplicate() }));
  expect(await screen.findByText("Imported (copy)")).toBeDefined();
});

test("a JSON file without every section adds nothing", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const { load, created } = await openFm23();
  await load("broken.json", { ...settings, brakes: undefined });
  await waitFor(() => expect(logged).toHaveBeenCalled());
  expect(String(logged.mock.calls[0]![1])).toContain("Missing section: brakes");
  expect(created()).toEqual([]);
});

test("a cloned community setup joins your list, and refresh asks for the newest catalogue", async () => {
  const { user, calls } = await openFm23();
  await user.click(screen.getByRole("button", { name: m.browser_clone_garage() }));
  expect(await screen.findByText(`${community.name} (copy)`)).toBeDefined();
  const lists = () => calls.filter(({ path }) => path === "/api/catalog/tunes").length;
  const before = lists();
  await user.click(screen.getByRole("button", { name: m.setup_refresh_button() }));
  await waitFor(() => expect(lists()).toBe(before + 1));
  expect(calls.some(({ path }) => path === "/api/tunes/community/refresh")).toBe(true);
});

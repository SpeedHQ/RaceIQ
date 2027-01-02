import { fireEvent, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { AccTrackSetups } from "../../ui/track/acc/AccTrackSetups";
import { F125SetupsWithGuide } from "../../ui/track/f1/F125TrackSetups";
import { renderPages, serve } from "../support/tracks-page";

let server: ReturnType<typeof serve>;
afterEach(() => server.restore());

const rowsNamed = (author: string) => screen.getAllByRole("button").filter((row) => row.textContent?.includes(author));

test("each ACC setup by the same author for the same car opens its own download", async () => {
  const accSetup = (author: string, lapTime: string, file: string) => ({ name: file, carModel: "car-a", trackName: "ring", author, lapTime, downloadUrl: `https://setups.example/${file}` });
  server = serve({
    "/api/acc/setups-by-track": [accSetup("Ada", "1:30.000", "ada"), accSetup("Bea", "", "bea-1"), accSetup("Bea", "", "bea-2")],
    "/api/acc/cars": [],
  });
  const { container, router } = await renderPages("acc", "/setups", { "/setups": () => <AccTrackSetups trackId="1" /> });
  await waitFor(() => expect(rowsNamed("Bea")).toHaveLength(2));
  const opened = () => container.querySelector("a[href^='https://setups.example/']")?.getAttribute("href");
  const addresses = new Set<unknown>();

  for (const [row, file] of [[0, "bea-1"], [1, "bea-2"]] as const) {
    fireEvent.click(rowsNamed("Ada")[0]);
    await waitFor(() => expect(opened()).toBe("https://setups.example/ada"));
    const before = router.state.location.href;
    fireEvent.click(rowsNamed("Bea")[row]);
    await waitFor(() => expect(router.state.location.href).not.toBe(before));
    await waitFor(() => expect(opened()).toBe(`https://setups.example/${file}`));
    addresses.add(router.state.location.href);
  }
  expect(addresses.size).toBe(2);
});

test("each F1 25 setup with the same author and lap time has its own address", async () => {
  const f1Setup = (author: string, lapTime: string, weather: string) => ({ team: "Team", author, lapTime, weather, sessionType: "", inputDevice: "wheel", source: "", provider: "f1laps", setup: {} });
  server = serve({
    "/api/f1-25/tracks": [{ trackSlug: "ring", trackName: "Ring", trackId: "1", setupCount: 3 }],
    "/api/f1-25/setups": { trackSlug: "ring", trackName: "Ring", trackId: "1", setups: [f1Setup("Ada", "1:30.000", "Dry"), f1Setup("Bea", "1:31.000", "Dry"), f1Setup("Bea", "1:31.000", "Wet")] },
  });
  const { router } = await renderPages("f1-2025", "/setups", { "/setups": () => <F125SetupsWithGuide trackId="1" /> });
  await waitFor(() => expect(rowsNamed("Bea")).toHaveLength(2));
  const addresses = new Set<unknown>();

  for (const row of [0, 1]) {
    fireEvent.click(rowsNamed("Ada")[0]);
    await waitFor(() => expect(router.state.location.href).toContain("setup="));
    const before = router.state.location.href;
    fireEvent.click(rowsNamed("Bea")[row]);
    await waitFor(() => expect(router.state.location.href).not.toBe(before));
    addresses.add(router.state.location.href);
  }
  expect(addresses.size).toBe(2);
});

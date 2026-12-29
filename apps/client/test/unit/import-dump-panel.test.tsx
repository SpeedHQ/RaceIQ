import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { ImportDumpPanel } from "../../src/components/dev/ImportDumpPanel";
import { renderPage } from "../support/app-page";

const dump = () => new File(["packets"], "fm-2023-test.riqdump");
const lap = { lapId: 7, sessionId: 40, lapNumber: 1, lapTime: 92.5, isValid: true, carId: "12", trackId: "34" };
const result = { ok: true, filename: "fm-2023-test.riqdump", gameId: "fm-2023", routePrefix: "fm23", packetCount: 2400, elapsedMs: 12, laps: [lap, { ...lap, lapId: 8, lapNumber: 2, trackId: "" }] };

async function choose(file: File) {
  const page = await renderPage(ImportDumpPanel, { path: "/dev/import" });
  await page.user.upload(page.container.querySelector<HTMLInputElement>("#dump-file-input")!, file);
  return page;
}

afterEach(() => mock.restore());

test("imports the chosen dump, lists its laps and opens one in Analyse", async () => {
  const bodies: FormData[] = [];
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(init?.body as FormData);
    return Response.json(result);
  }, { preconnect: fetch.preconnect }));
  const { user, address, queryClient } = await choose(dump());
  queryClient.setQueryData(["laps"], []);
  await user.click(screen.getByRole("button", { name: m.dev_import_button() }));
  expect(await screen.findByText(m.dev_import_complete())).toBeDefined();
  expect((bodies[0].get("file") as File).name).toBe("fm-2023-test.riqdump");
  expect(bodies[0].get("ownership")).toBe("mine");
  expect(screen.getByText("Laps saved").nextElementSibling?.textContent).toBe("2");
  expect(queryClient.getQueryState(["laps"])?.isInvalidated).toBe(true);
  expect((screen.getByRole("button", { name: "Identity unavailable" }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(within(screen.getByText("#1").closest("div")!.parentElement!).getByRole("button", { name: m.dev_open_analyse() }));
  await waitFor(() => expect(address()).toBe("/fm23/sessions/40/replay/7"));
});

test("a rejected dump shows the server's reason and no laps", async () => {
  answerRequests({ "POST /api/dev/import-dump": () => Response.json({ error: "Unknown recording" }, { status: 400 }) });
  const { user } = await choose(dump());
  await user.click(screen.getByRole("button", { name: m.dev_import_button() }));
  expect(await screen.findByText("Unknown recording")).toBeDefined();
  expect(screen.queryByText(m.dev_import_complete())).toBeNull();
});

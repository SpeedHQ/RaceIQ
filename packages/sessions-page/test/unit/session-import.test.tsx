import { act, answerRequests, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { IbtImportPreview } from "../../contracts";
import { SessionImportModal } from "../../ui/SessionImportModal";
import { renderAt } from "../support/sessions-page";

afterEach(() => { mock.restore(); });

const recording = () => new File([new Uint8Array([1])], "drive.bin");
const detected = (format: string, supported = true) => ({ format, supported, gameIds: ["fm-2023"], captureCount: 1, message: null });

async function openImport(routes: Parameters<typeof answerRequests>[0], gameId: GameId = "fm-2023") {
  const calls = answerRequests(routes);
  const onImported = mock((_result: object) => {});
  const { user } = await renderAt("/fm23/sessions", <SessionImportModal gameId={gameId} SetupImport={() => null} onClose={() => undefined} onImported={onImported} />, gameId);
  const zone = () => screen.getByRole("group", { name: "Import session data" });
  const drop = (...files: File[]) => act(async () => { fireEvent.drop(zone(), { dataTransfer: { files, types: ["Files"] } }); });
  return { user, calls, onImported, zone, drop, posts: (path: string) => calls.filter((call) => call.path === path), button: (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name }) };
}

test("a chosen recording is read, imported once, and nothing else is accepted meanwhile", async () => {
  const reading = Promise.withResolvers<object>();
  const importing = Promise.withResolvers<object>();
  const { user, onImported, zone, drop, posts, button } = await openImport({ "POST /api/laps/detect-import": () => reading.promise, "POST /api/laps/import": () => importing.promise });
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const opened = spyOn(input, "click");
  button("Choose file").focus();
  await user.keyboard("{Enter}");
  expect(opened).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.change(input, { target: { files: [recording()] } }); });
  expect(zone().getAttribute("aria-busy")).toBe("true");
  expect(button("Choose file").disabled).toBe(true);
  await drop(new File([], "ignored.bin"));
  expect(zone().textContent).toContain("drive.bin");
  await act(async () => reading.resolve(detected("bin")));
  expect(zone().getAttribute("aria-busy")).toBe("false");

  await user.click(button("Import"));
  expect(zone().getAttribute("aria-busy")).toBe("true");
  await drop(new File([], "ignored.bin"));
  expect(zone().textContent).toContain("drive.bin");
  await act(async () => importing.resolve({ imported: 1 }));
  expect(button("Done")).toBeDefined();
  expect(posts("/api/laps/detect-import")).toHaveLength(1);
  expect(posts("/api/laps/import").map(({ body }) => [((body as FormData).get("file") as File).name, (body as FormData).get("ownership")])).toEqual([["drive.bin", "mine"]]);
  expect(onImported.mock.calls).toEqual([[{ imported: 1 }]]);
});

test("a dropped database takes only its own sidecar, and an unsupported file cannot be imported", async () => {
  const { zone, drop, posts, button } = await openImport({ "POST /api/laps/detect-import": detected("duckdb", false) });
  await drop();
  await drop(new File([], "orphan.wal"));
  expect(posts("/api/laps/detect-import")).toHaveLength(0);
  await drop(new File([], "unrelated.wal"), new File([], "sample.duckdb.WAL"), new File([], "sample.duckdb"));
  await waitFor(() => expect(zone().getAttribute("aria-busy")).toBe("false"));
  expect(zone().textContent).toContain("sample.duckdb + sample.duckdb.WAL");
  const body = posts("/api/laps/detect-import")[0]!.body as FormData;
  expect([body.get("file"), body.get("wal")].map((file) => (file as File).name)).toEqual(["sample.duckdb", "sample.duckdb.WAL"]);
  expect(button("Import").disabled).toBe(true);
});

const ibtPreview = {
  fileName: "drive.ibt", fileSize: 2048, trackName: "Circuito de Navarra", carName: "Fixture car", carClassName: "Unknown class", durationSeconds: 90, recordCount: 5400, tickRate: 60, drivingFrames: 5000, maxSpeedMph: 120,
  candidateLapCount: 1, missingRaceIQVariables: [], missingRequiredVariables: [], canImport: true, reason: null,
} as unknown as IbtImportPreview;

test("an iRacing file shows a preview that keeps the chosen owner; cancel stores nothing, confirm imports", async () => {
  const { user, onImported, drop, posts, button } = await openImport({
    "POST /api/laps/detect-import": detected("ibt"), "POST /api/laps/import-ibt/preview": { token: "staged", preview: ibtPreview }, "POST /api/laps/import-ibt/cancel": { success: true },
    "POST /api/laps/import-ibt/commit": { gameId: "iracing", routePrefix: "iracing", packetCount: 7836, laps: [{ lapId: 1, sessionId: 2 }] },
  }, "iracing");
  await user.click(screen.getByRole("radio", { name: "Others" }));
  await drop(new File([new Uint8Array([1])], "drive.ibt"));
  await user.click(button("Import"));
  const preview = within(await screen.findByRole("dialog", { name: /preview/i }));
  expect(preview.getByText("Circuito de Navarra")).toBeDefined();
  expect(preview.getByText(/No BIN conversion/)).toBeDefined();
  expect(preview.getByRole<HTMLInputElement>("radio", { name: "Others" }).checked).toBe(true);
  await user.click(preview.getByRole("button", { name: "Cancel" }));
  expect(posts("/api/laps/import-ibt/cancel").map(({ body }) => body)).toEqual([{ token: "staged" }]);
  expect(posts("/api/laps/import-ibt/commit")).toHaveLength(0);

  await user.click(button("Import"));
  await user.click(await screen.findByRole("button", { name: "Import 1 lap" }));
  expect(await screen.findByRole("button", { name: "Done" })).toBeDefined();
  expect(posts("/api/laps/import-ibt/commit").map(({ body }) => body)).toEqual([{ token: "staged", ownership: "others" }]);
  expect(onImported.mock.calls).toEqual([[{ imported: 1, packetCount: 7836, gameId: "iracing" }]]);
});

test("a dropped MoTeC archive is staged once and goes straight to its configuration", async () => {
  const { drop, posts } = await openImport({
    "POST /api/laps/detect-import": detected("motec"), "POST /api/laps/stage-motec": { token: "staged", ldName: "stint.ld", ldxName: "stint.ldx" },
    "POST /api/laps/cancel-motec": { success: true }, "GET /api/motec/targets": [], "GET /api/cars": [], "GET /api/tracks": [], "GET /api/tunes": [],
  }, "acc");
  await drop(new File([new Uint8Array([1])], "motec-session.zip"));
  expect(await screen.findByRole("heading", { name: "Import MoTeC log" })).toBeDefined();
  expect(await screen.findByText("stint.ld")).toBeDefined();
  expect(screen.getByText("stint.ldx")).toBeDefined();
  expect(posts("/api/laps/stage-motec")).toHaveLength(1);
});

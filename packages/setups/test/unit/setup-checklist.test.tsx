import { act, answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import type { SetupCandidate } from "../../contracts/start";
import { ChangedSetups } from "../../ui/tunes/run/ChangedSetups";
import { SetupChecklist } from "../../ui/tunes/start/SetupChecklist";
import { experiment, startFiles, version } from "../support/experiment-start";
import { failure, openPage } from "../support/setups-page";

afterEach(() => mock.restore());

const candidate = (fileName: string, extra: Partial<SetupCandidate> = {}): SetupCandidate => ({
  path: `C:\\Setups\\${fileName}`, fileName, trackFolder: "Brands Hatch", modifiedAt: "2026-01-01T00:00:00Z", match: "exact", change: "new", versionId: null, ...extra,
});
const press = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const posts = (calls: ReturnType<typeof answerRequests>) => calls.filter(({ method }) => method === "POST").map(({ path, body }) => ({ path, body }));

test("a saved setup becomes the base, and one from another track is copied first", async () => {
  let candidates: SetupCandidate[] = [];
  const calls = answerRequests({
    "GET /api/experiments/run": () => ({ run: null }),
    "GET /api/tunes/setup-files": () => startFiles,
    "GET /api/experiments/5/setup-candidates": () => ({ candidates }),
    "POST /api/tunes/place-setup": () => ({ absolutePath: "C:\\Setups\\Low drag (2).carsetup", carModel: "Formula One", trackName: "Brands Hatch", fileName: "Low drag (2).carsetup", placed: true }),
    "POST /api/experiments/5/bases": () => ({ id: 31 }),
  });
  const added: number[] = [];
  let withoutBase = 0;
  const { user, queryClient } = await openPage(() => <SetupChecklist experiment={experiment({ headVersionId: null })} onAdded={(id) => added.push(id)} onDriveWithoutBase={() => withoutBase++} />);
  expect(await screen.findByText("Waiting for a saved setup…")).toBeDefined();
  expect(await screen.findByText("C:\\Setups\\Formula One")).toBeDefined();
  await user.click(press("Drive without a base"));
  expect(withoutBase).toBe(1);

  candidates = [candidate("Quali.carsetup"), candidate("Low drag.carsetup", { match: "other-track", trackFolder: "Monza" })];
  await act(() => queryClient.invalidateQueries({ queryKey: ["experiment-setup-candidates", 5] }));
  await user.click(await screen.findByRole("button", { name: "Copy to this track" }));
  expect((await screen.findByRole("status")).textContent).toContain("Low drag (2).carsetup");
  expect(added).toEqual([]);
  await user.click(press("Use as base"));
  await waitFor(() => expect(added).toEqual([31]));
  expect(posts(calls)).toEqual([
    { path: "/api/tunes/place-setup", body: { gameId: "ac-evo", carName: "Formula One", trackName: "Brands Hatch", sourcePath: "C:\\Setups\\Low drag.carsetup" } },
    { path: "/api/experiments/5/bases", body: { setupPath: "C:\\Setups\\Quali.carsetup", label: "v1", setHead: true } },
  ]);
});

const changed = candidate("Quali.carsetup", { change: "modified", versionId: 31 });
const restoredPath = "C:\\Setups\\Quali (2).carsetup";

test("an overwritten setup can be restored, and the new values still saved as a version", async () => {
  let candidates = [changed];
  const calls = answerRequests({
    "GET /api/experiments/5/setup-candidates": () => ({ candidates }),
    "POST /api/experiments/5/versions/31/restore-setup": () => { candidates = []; return { path: restoredPath }; },
    "POST /api/experiments/5/bases": () => ({ id: 32 }),
  });
  const { user } = await openPage(() => <ChangedSetups experimentId={5} versions={[version()]} />);
  expect(await screen.findByText("Quali.carsetup changed since v1 was saved.")).toBeDefined();
  await user.click(press("Restore original"));
  expect((await screen.findByRole("status")).textContent).toContain(restoredPath);
  expect(screen.queryByRole("button", { name: "Restore original" })).toBeNull();
  await user.click(press("Save as new version"));
  await waitFor(() => expect(screen.queryByText(/changed since v1/)).toBeNull());
  expect(posts(calls).at(-1)).toEqual({ path: "/api/experiments/5/bases", body: { setupPath: changed.path, parentVersionId: 31, setHead: true } });
});

test("a failed restore says so and stays offered", async () => {
  answerRequests({
    "GET /api/experiments/5/setup-candidates": () => ({ candidates: [changed] }),
    "POST /api/experiments/5/versions/31/restore-setup": () => failure(500, "disk full"),
  });
  const { user } = await openPage(() => <ChangedSetups experimentId={5} versions={[version()]} />);
  await screen.findByText(/changed since v1/);
  await user.click(press("Restore original"));
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(press("Restore original").disabled).toBe(false);
});

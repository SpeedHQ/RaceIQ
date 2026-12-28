import { act, answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { StorageSection } from "../../ui/settings/StorageSection";
import { renderSettings, savedSettings } from "../support/settings-page";

const realSetInterval = globalThis.setInterval;
const timers = new Map<number, () => void>();

beforeEach(() => {
  timers.clear();
  globalThis.setInterval = Object.assign((handler: () => void, delay?: number, ...args: unknown[]) => {
    if (delay === 5_000 || delay === 30_000) timers.set(delay, handler);
    return realSetInterval(handler, delay, ...args);
  }, realSetInterval);
  spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  globalThis.setInterval = realSetInterval;
  mock.restore();
});

const stats = (totalBytes: number, files = 1) => ({
  total: files, binCount: files, gzCount: 0, totalBytes, binBytes: totalBytes, gzBytes: 0, byGame: {}, diskTotal: 0, diskFree: 0,
});

async function openStorage(routes: Parameters<typeof answerRequests>[0], tab?: "Storage") {
  const calls = answerRequests({
    ...savedSettings().routes,
    "GET /api/cache/status": () => ({ bytesUsed: 0, maxBytes: 1024 * 1024, entries: 0 }),
    "GET /api/storage/session-downsample": () => ({ status: "idle", done: 0, total: 0 }),
    ...routes,
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: StorageSection }),
    history: createMemoryHistory(),
    context: { auth: { pending: false, authenticated: false, protected: false, csrf: null } } as never,
  });
  await router.load();
  const { user } = renderSettings(<RouterProvider router={router} />);
  if (tab) await user.click(await screen.findByRole("tab", { name: tab }));
  return { user, calls };
}

test("no recordings and a failed load are told apart, and the totals return when the server does", async () => {
  let reply = (): Response | object => stats(0, 0);
  await openStorage({ "GET /api/storage/sessions": () => reply() }, "Storage");
  expect(await screen.findByText("No recording files yet.")).toBeDefined();
  expect(screen.queryByText("Failed to load storage stats.")).toBeNull();

  reply = () => Response.json({ error: "down" }, { status: 503 });
  await act(async () => timers.get(30_000)!());
  expect((await screen.findByText("Failed to load storage stats.")).getAttribute("role")).toBe("alert");

  reply = () => stats(2048);
  await act(async () => timers.get(30_000)!());
  await waitFor(() => expect(screen.queryByText("Failed to load storage stats.")).toBeNull());
  expect(screen.getByText("Total size").parentElement!.textContent).toContain("2.0 KB");
  expect(screen.queryByText("No recording files yet.")).toBeNull();
});

test("a compression conflict is announced and can be retried", async () => {
  let attempts = 0;
  const { user } = await openStorage({
    "GET /api/storage/sessions": () => stats(1024),
    "POST /api/storage/compress": () => ++attempts === 1
      ? Response.json({ code: "MOVE_ACTIVE", error: "Recording storage operation is active" }, { status: 409 })
      : { ok: true },
  }, "Storage");
  const compress = await screen.findByRole("button", { name: "Compress now" }) as HTMLButtonElement;
  await waitFor(() => expect(compress.disabled).toBe(false));
  await user.click(compress);
  expect((await screen.findByText("Recording storage operation is active")).getAttribute("role")).toBe("alert");
  expect(compress.disabled).toBe(false);
  await user.click(compress);
  expect(await screen.findByText("Compression complete")).toBeDefined();
  expect(attempts).toBe(2);
});

test("cache and storage totals refresh while settings stay open", async () => {
  let cache = 0;
  let storage = 0;
  const { user } = await openStorage({
    "GET /api/cache/status": () => ({ bytesUsed: ++cache * 1024, maxBytes: 1024 * 1024, entries: cache }),
    "GET /api/storage/sessions": () => stats(++storage * 1024),
  });
  expect(await screen.findByText(/1\.0 KB \/ 1\.0 MB/)).toBeDefined();
  await act(async () => timers.get(5_000)!());
  expect(await screen.findByText(/2\.0 KB \/ 1\.0 MB/)).toBeDefined();

  await user.click(screen.getByRole("tab", { name: "Storage" }));
  const total = async (text: string) => waitFor(() => expect(screen.getByText("Total size").parentElement!.textContent).toContain(text));
  await total("1.0 KB");
  await act(async () => timers.get(30_000)!());
  await total("2.0 KB");
});

test("a cache limit out of range is refused before it is saved", async () => {
  const { user, calls } = await openStorage({});
  const limit = await screen.findByLabelText("Cache size limit (MB)");
  await user.clear(limit);
  await user.type(limit, "8");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByText("Must be 16–2048 MB")).toBeDefined();
  expect(calls.some(({ method }) => method === "PUT")).toBe(false);
});

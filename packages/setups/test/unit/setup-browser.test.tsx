import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { SetupBrowser, type SetupBrowserProps } from "../../ui/tune/browser/SetupBrowser";
import type { TuneRow } from "../../ui/tune/browser/types";
import { choose, failure, openPage } from "../support/setups-page";

afterEach(() => mock.restore());

const row = (id: number, extra: Partial<TuneRow> = {}): TuneRow => ({
  key: `user:${id}`, id: `user-${id}`, dbId: id, name: `Setup ${id}`, author: "First Author", source: "user", category: "circuit",
  carId: "2860", trackId: "5", lapTimeSec: 90 + id, lapTimeRaw: `1:${30 + id}.000`, lapTimeTrack: null, description: "", settings: {}, ...extra,
});
const any = (label: string) => ({ value: "any", label });

function openBrowser(props: Partial<SetupBrowserProps> & { rows: TuneRow[] }) {
  return openPage(() => (
    <SetupBrowser
      carNames={{ 2860: "Alpha GT", 2861: "Beta GT" }}
      trackNames={{ 5: "Suzuka", 6: "Monza" }}
      carOptions={[any("Any car"), { value: "2860", label: "Alpha GT" }, { value: "2861", label: "Beta GT" }]}
      trackOptions={[any("Any track"), { value: "5", label: "Suzuka" }, { value: "6", label: "Monza" }]}
      sources={[{ key: "all", label: "All" }, { key: "community", label: "Community" }, { key: "user", label: "Yours" }]}
      renderSettings={() => <p>Every value</p>}
      {...props}
    />
  ));
}

const shown = () => screen.queryAllByText(/^Setup \d+$/).map((name) => name.textContent);
const pager = () => screen.getByText(/ of \d+ · page /).textContent;

describe("setup list", () => {
  const rows = Array.from({ length: 12 }, (_, id) => row(id, id === 11 ? { author: "Second Author", carId: "2861", trackId: "6", source: "community", dbId: null } : {}));

  test("shows ten setups a page, and every filter starts again at the first page", async () => {
    const { user } = await openBrowser({ rows });
    const next = () => user.click(screen.getByRole("button", { name: m.setup_next_button() }));
    expect(shown()).toHaveLength(10);
    expect(pager()).toBe("1–10 of 12 · page 1/2");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: m.setup_prev_button() }).disabled).toBe(true);
    await next();
    expect(shown()).toEqual(["Setup 10", "Setup 11"]);
    expect(pager()).toBe("11–12 of 12 · page 2/2");

    const author = screen.getByPlaceholderText(m.setup_search_author());
    await user.type(author, "second author");
    expect(shown()).toEqual(["Setup 11"]);
    expect(pager()).toBe("1–1 of 1 · page 1/1");
    await user.clear(author);

    const [track, car] = screen.getAllByRole("combobox") as [HTMLElement, HTMLElement];
    await next();
    await choose(user, track, "Suzuka");
    expect(pager()).toBe("1–10 of 11 · page 1/2");
    await choose(user, track, "Any track");
    await choose(user, car, "Beta GT");
    expect(shown()).toEqual(["Setup 11"]);
    await choose(user, car, "Any car");
    await user.click(screen.getByRole("button", { name: "Community" }));
    expect(shown()).toEqual(["Setup 11"]);
    await user.type(author, "nobody");
    expect(screen.getByText(m.setup_no_matches())).toBeDefined();
    expect(screen.queryByText(/ of \d+ · page /)).toBeNull();
  });

  test("a chosen track sorts by lap time, with setups without a time last", async () => {
    const { user } = await openBrowser({ rows: [row(1, { lapTimeSec: 95 }), row(2, { lapTimeSec: null, lapTimeRaw: null }), row(3, { lapTimeSec: 90 })] });
    expect(shown()).toEqual(["Setup 1", "Setup 2", "Setup 3"]);
    await choose(user, screen.getAllByRole("combobox")[0]!, "Suzuka");
    expect(shown()).toEqual(["Setup 3", "Setup 1", "Setup 2"]);
  });

  test("a read-only catalogue shows the values of a setup and offers no way to change it", async () => {
    const { user, container } = await openBrowser({ rows: rows.slice(9), readOnly: true });
    for (const name of ["Setup 10", "Setup 11"]) {
      await user.click(screen.getByText(name));
      expect(screen.getByText("Every value")).toBeDefined();
      expect(screen.queryByRole("button", { name: /new tune|import|edit|delete|duplicate|clone/i })).toBeNull();
    }
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  test("your own setup can be edited and duplicated, a community one only cloned", async () => {
    const done: string[] = [];
    const { user } = await openBrowser({
      rows: rows.slice(10),
      onEdit: ({ name }) => done.push(`edit ${name}`), onDuplicate: ({ name }) => done.push(`duplicate ${name}`), onClone: ({ name }) => done.push(`clone ${name}`),
    });
    await user.click(screen.getByText("Setup 10"));
    await user.click(screen.getByRole("button", { name: m.common_edit() }));
    await user.click(screen.getByRole("button", { name: m.tune_duplicate() }));
    expect(screen.queryByRole("button", { name: m.browser_clone_garage() })).toBeNull();
    await user.click(screen.getByText("Setup 11"));
    await user.click(screen.getByRole("button", { name: m.browser_clone_garage() }));
    expect(screen.queryByRole("button", { name: m.common_delete() })).toBeNull();
    expect(done).toEqual(["edit Setup 10", "duplicate Setup 10", "clone Setup 11"]);
  });
});

describe("deleting a setup", () => {
  const unused = { sessions: [], assignments: [] };

  async function askDelete(usage: Parameters<typeof answerRequests>[0][string], onDelete: (row: TuneRow) => Promise<void> = async () => {}) {
    const deleted: number[] = [];
    answerRequests({ "GET /api/tunes/1/usage": usage });
    const { user } = await openBrowser({ rows: [row(1)], onDelete: async (target) => { await onDelete(target); deleted.push(target.dbId!); } });
    await user.click(screen.getByText("Setup 1"));
    const ask = async () => {
      await user.click(screen.getAllByRole("button", { name: "Delete" })[0]!);
      const dialog = within(await screen.findByRole("dialog", { name: "Delete setup?" }));
      return { dialog, remove: dialog.getByRole<HTMLButtonElement>("button", { name: "Delete" }), cancel: () => user.click(dialog.getByRole("button", { name: "Cancel" })) };
    };
    return { user, deleted, ask };
  }

  test("a setup in use lists its sessions and lap numbers, and cancelling keeps it", async () => {
    const { user, deleted, ask } = await askDelete(() => ({
      sessions: [
        { sessionId: 7, gameId: "fm-2023", createdAt: "2026-01-02 10:00:00", laps: [{ id: 70, lapNumber: 1 }, { id: 71, lapNumber: 4 }] },
        { sessionId: 9, gameId: "fm-2023", createdAt: "2026-01-03 10:00:00", laps: [{ id: 90, lapNumber: 2 }] },
      ],
      assignments: [],
    }));
    const { dialog, cancel } = await ask();
    expect((await dialog.findByText(/recordings will not be deleted/i)).textContent).toMatch(/in use/i);
    const sessions = [7, 9].map((id) => dialog.getByText(new RegExp(`^Session ${id} ·`)).parentElement!.textContent);
    expect(sessions[0]).toEndWith("Linked lap numbers: 1, 4");
    expect(sessions[1]).toEndWith("Linked lap numbers: 2");
    expect(dialog.queryByText(/not linked to sessions or laps/i)).toBeNull();
    await cancel();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleted).toEqual([]);

    await user.click((await ask()).remove);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleted).toEqual([1]);
  });

  test("an unused setup still asks first", async () => {
    const { user, deleted, ask } = await askDelete(() => unused);
    const { dialog, remove } = await ask();
    expect(await dialog.findByText(/not linked to sessions or laps/i)).toBeDefined();
    expect(deleted).toEqual([]);
    await user.click(remove);
    await waitFor(() => expect(deleted).toEqual([1]));
  });

  test("nothing is deleted while its use is unknown, and a failed deletion can be retried", async () => {
    const answer = Promise.withResolvers<object>();
    let usage: () => Response | object | Promise<object> = () => answer.promise;
    let works = false;
    const { user, deleted, ask } = await askDelete(() => usage(), async () => { if (!works) throw new Error("Deletion temporarily unavailable"); });
    const waiting = await ask();
    expect(waiting.remove.disabled).toBe(true);
    answer.resolve(unused);
    await waitFor(() => expect(waiting.remove.disabled).toBe(false));
    await waiting.cancel();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    usage = () => failure(503, "Usage service unavailable");
    const unknown = await ask();
    expect(await unknown.dialog.findByRole("alert")).toBeDefined();
    expect(unknown.remove.disabled).toBe(true);
    await unknown.cancel();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    usage = () => unused;
    const { dialog, remove } = await ask();
    await waitFor(() => expect(remove.disabled).toBe(false));
    await user.click(remove);
    expect((await dialog.findByText("Deletion temporarily unavailable")).getAttribute("role")).toBe("alert");
    expect(deleted).toEqual([]);
    works = true;
    await user.click(remove);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleted).toEqual([1]);
  });
});

import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { SetupBrowser, type SetupBrowserProps } from "../../ui/tune/browser/SetupBrowser";
import type { TuneRow } from "../../ui/tune/browser/types";
import { choose, failure, openPage } from "../support/setups-page";

afterEach(() => mock.restore());

const row = (id: number, extra: Partial<TuneRow> = {}): TuneRow => ({
  key: `user:${id}`, id: `user-${id}`, dbId: id, name: `Setup ${id}`, author: "First Author", source: "user", category: "circuit",
  carId: "2860", trackId: "5", lapTimeSec: 90 + id, lapTimeRaw: `1:${30 + id}.000`, lapTimeTrack: null, description: "", lapStats: { lapCount: 0, tracks: [] }, settings: {}, carImageId: null, outlineTrackId: null, ...extra,
});
const any = (label: string) => ({ value: "any", label });

function openBrowser(props: Partial<SetupBrowserProps> & { rows: TuneRow[] }) {
  return openPage(() => (
    <SetupBrowser
      gameId="fm-2023"
      carNames={{ 2860: "Alpha GT", 2861: "Beta GT" }}
      trackNames={{ 5: "Suzuka", 6: "Monza" }}
      carOptions={[any("Any car"), { value: "2860", label: "Alpha GT" }, { value: "2861", label: "Beta GT" }]}
      trackOptions={[any("Any track"), { value: "5", label: "Suzuka" }, { value: "6", label: "Monza" }]}
      sources={[{ key: "all", label: "All" }, { key: "community", label: "Community" }, { key: "user", label: "Yours" }]}
      settings={(row) => [{ title: "Values", rows: [{ label: "Every value", value: row.name }] }]}
      {...props}
    />
  ));
}

const list = () => within(screen.getByRole("region", { name: m.tab_setups() }));
const details = () => within(screen.getByRole("region", { name: m.setup_details() }));
const shown = () => list().queryAllByText(/^Setup \d+$/).map((name) => name.textContent);
const pick = (id: number) => list().getByText(`Setup ${id}`);
const pager = () => screen.getByText(/ of \d+ · page /).textContent;

describe("setup list", () => {
  const beta = { author: "Second Author", carId: "2861", trackId: "6", source: "community", dbId: null } as const;
  const rows = [...Array.from({ length: 52 }, (_, id) => row(id)), row(60, beta)];

  test("shows fifty setups of the car a page, and a filter starts again at the first page", async () => {
    const { user } = await openBrowser({ rows });
    expect(shown()).toHaveLength(50);
    expect(pager()).toBe("1–50 of 52 · page 1/2");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: m.setup_prev_button() }).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: m.setup_next_button() }));
    expect(shown()).toEqual(["Setup 50", "Setup 51"]);
    await choose(user, screen.getByRole("combobox", { name: m.label_track() }), "Suzuka");
    expect(pager()).toBe("1–50 of 52 · page 1/2");
  });

  test("filters by name or author, track, car and source, and lists only cars that match", async () => {
    const { user } = await openBrowser({ rows: rows.slice(50) });
    const cars = () => within(screen.getByRole("group", { name: m.label_cars() })).getAllByRole("button").map((car) => car.textContent);
    expect(cars()).toEqual(["Alpha GT2 setups", "Beta GT1 setup"]);
    const search = screen.getByPlaceholderText(m.setup_search_name_author());
    await user.type(search, "second author");
    expect(cars()).toEqual(["Beta GT1 setup"]);
    expect(shown()).toEqual(["Setup 60"]);
    await user.clear(search);
    await user.type(search, "setup 51");
    expect(shown()).toEqual(["Setup 51"]);
    await user.clear(search);
    const [track, car] = [m.label_track(), m.label_car()].map((name) => screen.getByRole("combobox", { name })) as [HTMLElement, HTMLElement];
    await choose(user, track, "Monza");
    expect(shown()).toEqual(["Setup 60"]);
    await choose(user, track, "Any track");
    await choose(user, car, "Beta GT");
    expect(shown()).toEqual(["Setup 60"]);
    await choose(user, car, "Any car");
    await user.click(screen.getByRole("button", { name: "Community" }));
    expect(shown()).toEqual(["Setup 60"]);
    await user.type(search, "nobody");
    expect(screen.getByText(m.setup_no_matches())).toBeDefined();
    expect(screen.queryByRole("region", { name: m.setup_details() })).toBeNull();
  });

  test("a chosen track sorts by lap time, with setups without a time last", async () => {
    const { user } = await openBrowser({ rows: [row(1, { lapTimeSec: 95 }), row(2, { lapTimeSec: null, lapTimeRaw: null }), row(3, { lapTimeSec: 90 })] });
    expect(shown()).toEqual(["Setup 1", "Setup 2", "Setup 3"]);
    await choose(user, screen.getByRole("combobox", { name: m.label_track() }), "Suzuka");
    expect(shown()).toEqual(["Setup 3", "Setup 1", "Setup 2"]);
  });

  test("the first setup is shown until another is chosen, and again once that one is filtered out", async () => {
    const { user } = await openBrowser({ rows: rows.slice(49) });
    const open = () => details().getByRole("heading", { level: 2 }).textContent;
    expect(open()).toBe("Setup 49");
    await user.click(pick(51));
    expect(open()).toBe("Setup 51");
    expect(pick(51).closest("button")!.getAttribute("aria-pressed")).toBe("true");
    await user.type(screen.getByPlaceholderText(m.setup_search_name_author()), "setup 50");
    expect(open()).toBe("Setup 50");
  });

  test("a catalogue shows the values of a setup and offers no way to change it", async () => {
    const { container } = await openBrowser({ rows: rows.slice(51) });
    expect(details().getByText("Every value")).toBeDefined();
    expect(screen.queryByRole("button", { name: /new setup|import|edit|delete|duplicate|clone/i })).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  test("your own setup can be edited and duplicated, a community one only cloned", async () => {
    const done: string[] = [];
    const { user } = await openBrowser({
      rows: [row(10), row(11, { source: "community", dbId: null })],
      onEdit: ({ name }) => done.push(`edit ${name}`), onDuplicate: ({ name }) => done.push(`duplicate ${name}`), onClone: ({ name }) => done.push(`clone ${name}`),
    });
    await user.click(pick(10));
    await user.click(screen.getByRole("button", { name: m.common_edit() }));
    await user.click(screen.getByRole("button", { name: m.tune_duplicate() }));
    expect(screen.queryByRole("button", { name: m.browser_clone_garage() })).toBeNull();
    await user.click(pick(11));
    await user.click(screen.getByRole("button", { name: m.browser_clone_garage() }));
    expect(screen.queryByRole("button", { name: m.common_delete() })).toBeNull();
    expect(done).toEqual(["edit Setup 10", "duplicate Setup 10", "clone Setup 11"]);
  });
});

describe("your laps with a setup", () => {
  const driven = (tracks: NonNullable<TuneRow["lapStats"]>["tracks"]) => row(1, { lapStats: { lapCount: tracks.reduce((sum, { lapCount }) => sum + lapCount, 0), tracks } });
  const suzuka = { trackId: "5", lapCount: 7, bestLapTime: 87.94, sectorTimes: [28.116, 22.871, 36.953] };

  test("the list adds up every track, the details show each with its own time and sectors", async () => {
    await openBrowser({ rows: [driven([suzuka, { trackId: "6", lapCount: 4, bestLapTime: 101.5, sectorTimes: null }])] });
    expect(list().getByText(/11 laps/)).toBeDefined();
    expect(details().getByText(m.setup_fastest_lap_track({ track: "Suzuka" }))).toBeDefined();
    for (const time of ["28.116", "22.871", "36.953"]) expect(details().getByText(time)).toBeDefined();
    const other = details().getByRole("listitem");
    expect(other.textContent).toContain("Monza");
    expect(other.textContent).toContain("1:41.500");
    expect(other.textContent).toContain("4 laps");
  });

  test("sectors that were not recorded are left out, and a setup without laps says so", async () => {
    await openBrowser({ rows: [driven([{ ...suzuka, sectorTimes: null }])] });
    expect(details().getByText(m.setup_fastest_lap())).toBeDefined();
    expect(details().queryByText(m.review_sector({ sector: 1 }))).toBeNull();
  });

  test("no laps and unknown laps are told apart", async () => {
    const { user } = await openBrowser({ rows: [row(1), row(2, { lapStats: null })] });
    expect(details().getByText(m.review_no_laps_yet())).toBeDefined();
    await user.click(pick(2));
    expect(details().queryByText(m.review_no_laps_yet())).toBeNull();
  });
});

describe("settings that are loaded", () => {
  test("only the selected setup is asked for, and a failure can be retried", async () => {
    const asked: string[] = [];
    let works = false;
    const { user } = await openBrowser({
      rows: [row(1), row(2)],
      settings: ({ name }) => ({
        queryKey: ["values", name],
        queryFn: async () => {
          asked.push(name);
          if (!works) throw new Error("File is gone");
          return "7.5";
        },
        toGroups: (value) => [{ title: "Aero", rows: [{ label: "Wing", value: value as string }] }],
      }),
    });
    expect((await details().findByRole("alert")).textContent).toContain("File is gone");
    works = true;
    await user.click(details().getByRole("button", { name: m.label_retry() }));
    expect(await details().findByText("7.5")).toBeDefined();
    expect(new Set(asked)).toEqual(new Set(["Setup 1"]));
  });
});

describe("comparing setups", () => {
  const wings = ["5", "7", "5", "9", "6"];
  const rows = [...wings.map((_, index) => row(index + 1)), row(6, { carId: "2861" })];
  const settings: SetupBrowserProps["settings"] = ({ dbId }) => [{ title: "Aero", rows: [{ label: "Wing", value: wings[dbId! - 1] ?? "0", unit: "deg" }, { label: "Gurney", value: "On" }] }];
  const toggle = () => screen.getByRole<HTMLButtonElement>("button", { name: m.lmu_setup_ws_compare() });
  const compared = () => within(screen.getByRole("region", { name: m.setup_compared() }));
  const cells = (label: RegExp) => within(compared().getByRole("rowheader", { name: label }).closest("tr")!).getAllByRole("cell").map((cell) => cell.textContent);

  test("two setups show their values, the difference, and can hide what is equal", async () => {
    const { user } = await openBrowser({ rows, settings });
    await user.click(toggle());
    expect(compared().getByText(m.setup_compare_hint())).toBeDefined();
    await user.click(pick(2));
    expect(cells(/^Wing/)).toEqual(["5", "7", "+2"]);
    expect(cells(/^Gurney/)).toEqual(["On", "On", ""]);
    expect(compared().getByText(m.setup_compare_difference_one({ count: 2 }))).toBeDefined();
    await user.click(compared().getByRole("button", { name: m.setup_compare_differences_only() }));
    expect(compared().queryByRole("rowheader", { name: /^Gurney/ })).toBeNull();
    await user.click(compared().getByRole("button", { name: m.setup_compare_remove({ name: "Setup 1" }) }));
    expect(compared().getByText(m.setup_compare_hint())).toBeDefined();
  });

  test("at most four are picked, without a difference column", async () => {
    const { user } = await openBrowser({ rows, settings });
    await user.click(toggle());
    for (const id of [2, 3, 4]) await user.click(pick(id));
    expect(cells(/^Wing/)).toEqual(["5", "7", "5", "9"]);
    expect(pick(5).closest("button")!.disabled).toBe(true);
    await user.click(pick(1));
    expect(cells(/^Wing/)).toEqual(["7", "5", "9"]);
    expect(pick(5).closest("button")!.disabled).toBe(false);
  });

  test("another car clears the picks, and a car with one setup has nothing to compare", async () => {
    const { user } = await openBrowser({ rows, settings });
    const car = (name: RegExp) => screen.getByRole("button", { name });
    await user.click(toggle());
    await user.click(car(/^Beta GT/));
    expect(toggle().disabled).toBe(true);
    expect(screen.queryByRole("region", { name: m.setup_compared() })).toBeNull();
    await user.click(car(/^Alpha GT/));
    expect(compared().queryAllByRole("article")).toEqual([]);
  });
});

describe("deleting a setup", () => {
  const unused = { sessions: [], assignments: [] };

  async function askDelete(usage: Parameters<typeof answerRequests>[0][string], onDelete: (row: TuneRow) => Promise<void> = async () => {}) {
    const deleted: number[] = [];
    answerRequests({ "GET /api/tunes/1/usage": usage });
    const { user } = await openBrowser({ rows: [row(1)], onDelete: async (target) => { await onDelete(target); deleted.push(target.dbId!); } });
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

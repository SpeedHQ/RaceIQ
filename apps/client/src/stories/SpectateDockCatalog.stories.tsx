import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, waitFor, within } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { availableDockWidgets, dockWidgetKeys, dockWidgetPanelId, SpectateWorkspace } from "@raceiq/lap-replay/ui";
import type { ReplaySession, SpectateController } from "@raceiq/lap-replay-contracts";
import type { DisplaySettings, ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import { LapReplayHostProvider } from "../features/lap-replay-host";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { useStoryApi } from "./story-api";
import { createStoryController, ERS_CHANNELS, lapA, lapB, lapWithout, segments, session, TRACK_LENGTH } from "./fixtures/spectate-laps";

const STORAGE_KEY = "spectate-dock-story";
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
const fullPair = session(lapB);
const noErsPair = session(lapWithout(lapB, ERS_CHANNELS), lapWithout(lapA, ERS_CHANNELS));

/** Saved panel layouts live in the query cache so Done and Esc are observable without a settings server. */
const NO_LAYOUTS: Record<string, ReplayPanelLayout> = {};
const layoutStore = {
  get: () => queryClient.getQueryData<DisplaySettings>(queryKeys.settings)?.panelLayouts ?? NO_LAYOUTS,
  set: (panelLayouts: Record<string, ReplayPanelLayout>) => { queryClient.setQueryData<DisplaySettings>(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, panelLayouts }); },
  subscribe: (listener: () => void) => queryClient.getQueryCache().subscribe(listener),
};

function StoryHost({ children }: { children: ReactNode }) {
  useStoryApi(() => ({
    fetch: (request) => new URL(request.url).pathname.startsWith("/api/settings/panel-layouts/") ? Response.json({}) : new Response(null, { status: 404 }),
  }));
  return children;
}

function Placeholder({ label, controller }: { label: string; controller: SpectateController }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return <div className="flex h-full flex-col gap-1 p-4 text-sm"><strong>{label}</strong><span className="text-app-text-muted">{Math.round(snapshot.a?.distance ?? 0)} m</span></div>;
}

function DockStory({ pair = fullPair }: { pair?: ReplaySession }) {
  const controller = useMemo(createStoryController, []);
  const [distance, setDistance] = useState(300);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(["spectate-telemetry-panel"]));
  const toggle = (id: string) => (next: boolean) => setOpen((current) => {
    const updated = new Set(current);
    if (next) updated.add(id);
    else updated.delete(id);
    return updated;
  });
  const saved = useSyncExternalStore(layoutStore.subscribe, layoutStore.get)[STORAGE_KEY];
  const activePage = saved?.activePage ? saved.pages?.[saved.activePage - 1] : saved;
  const panel = (id: string, label: string) => ({ id, label, open: open.has(id), width: 320, toggle: toggle(id) });
  return (
    <div className="flex h-[720px] w-full flex-col">
      <SpectateWorkspace storageKey={STORAGE_KEY} dock={{ pair, controller, segments }} panels={[
        { ...panel("spectate-telemetry-panel", m.spectate_telemetry()), content: <Placeholder label={m.spectate_telemetry()} controller={controller} /> },
        { ...panel("spectate-data-panel", m.analyse_tab_data()), content: <Placeholder label={m.analyse_tab_data()} controller={controller} /> },
        { ...panel("spectate-ai-panel", m.label_ai_analysis()), pinned: true, content: <Placeholder label={m.label_ai_analysis()} controller={controller} /> },
      ]}>
        <div className="flex-1 bg-app-surface" />
      </SpectateWorkspace>
      <div className="flex shrink-0 items-center gap-4 border-t border-app-border p-3 text-sm text-app-text-muted">
        <label className="flex w-80 flex-col gap-1">
          {m.spectate_seek()}
          <input type="range" min={0} max={TRACK_LENGTH - 1} step={10} value={distance}
            onChange={(event) => { const next = Number(event.currentTarget.value); setDistance(next); controller.seek(next); }} />
        </label>
        <output aria-label="Saved layout" className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs">{JSON.stringify(activePage?.docked ?? null)}</output>
      </div>
    </div>
  );
}

const meta = {
  component: DockStory,
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><StoryHost><Story /></StoryHost></LapReplayHostProvider></QueryClientProvider>],
  beforeEach: () => {
    layoutStore.set({});
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem("spectate-analytics-open");
    localStorage.removeItem(`${STORAGE_KEY}-desktop`);
  },
} satisfies Meta<typeof DockStory>;
export default meta;
type Story = StoryObj<typeof meta>;
type PlayContext = Parameters<NonNullable<Story["play"]>>[0];

async function chooseAction({ canvas, canvasElement, userEvent }: PlayContext, name: RegExp) {
  await userEvent.click(await canvas.findByRole("button", { name: "Actions" }));
  await userEvent.click(await within(canvasElement.ownerDocument.body).findByRole("menuitem", { name }));
}

const activeTab = (canvasElement: HTMLElement) => canvasElement.querySelector("[data-dock-pages] [aria-pressed=\"true\"]")!.textContent;
const tabLabels = (canvasElement: HTMLElement) => [...canvasElement.querySelectorAll("[data-dock-page]")].map((tab) => tab.textContent);
const saved = (canvas: PlayContext["canvas"]) => canvas.getByRole("status", { name: "Saved layout" });
const clickDone = (canvasElement: HTMLElement, userEvent: PlayContext["userEvent"]) => userEvent.click(canvasElement.querySelector<HTMLElement>("[data-dock-done]")!);

export const AddAndSave: Story = {
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    await chooseAction(context, /^Edit dock/);
    await expect(await canvas.findByRole("region", { name: "Add widgets" })).toBeVisible();
    await expect(activeTab(canvasElement)).toBe("Overview copy");
    await userEvent.click(canvas.getByRole("button", { name: "Add Braking" }));
    await expect(canvas.queryByRole("button", { name: "Add Braking" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Remove Braking" })).toBeVisible();
    await clickDone(canvasElement, userEvent);
    await expect(canvas.queryByRole("region", { name: "Add widgets" })).toBeNull();
    await expect(saved(canvas)).toHaveTextContent("spectate-analytics-braking");
  },
};

export const ResetPanelLayout: Story = {
  beforeEach: () => {
    const docked = ["spectate-data-panel", "spectate-telemetry-panel"];
    layoutStore.set({ [STORAGE_KEY]: { widths: { "spectate-data-panel": 280 }, railWidth: 600, docked, order: docked, name: "My page", knownPresets: ["classic"] } });
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const titleBars = () => [...canvasElement.querySelectorAll("[data-panel-titlebar]")].map((bar) => bar.getAttribute("data-panel-titlebar"));
    await expect(titleBars()).toEqual(["spectate-data-panel", "spectate-telemetry-panel"]);
    (await canvas.findByRole("button", { name: "Actions" })).focus();
    await userEvent.keyboard("{Enter}");
    (await within(canvasElement.ownerDocument.body).findByRole("menuitem", { name: "Reset panel layout" })).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(titleBars()).toEqual(["spectate-telemetry-panel", "spectate-data-panel"]));
    await expect(layoutStore.get()[STORAGE_KEY]).toMatchObject({ widths: {}, railWidth: null, name: "My page" });
    await expect(canvasElement.querySelector("[data-dock-status]")).toHaveTextContent("Panel layout reset");
    await expect(activeTab(canvasElement)).toBe("My page");
  },
};

export const RemoveReturnsCard: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    await chooseAction(context, /^Edit dock/);
    await userEvent.click(await canvas.findByRole("button", { name: "Remove Data" }));
    await expect(canvas.getByRole("button", { name: "Add Data" })).toBeVisible();
  },
};

export const EscapeDiscards: Story = {
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    const body = within(canvasElement.ownerDocument.body);
    await chooseAction(context, /^Edit dock/);
    await userEvent.click(await canvas.findByRole("button", { name: "Add Grip" }));
    await userEvent.keyboard("{Escape}");
    await expect(await body.findByRole("alertdialog")).toBeVisible();
    await userEvent.click(canvasElement.ownerDocument.querySelector<HTMLElement>("[data-dock-discard-confirm]")!);
    await expect(canvas.queryByRole("region", { name: "Add widgets" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Remove Grip" })).toBeNull();
    await expect(saved(canvas)).toHaveTextContent("null");
  },
};

export const EditBuiltInCopies: Story = {
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    await expect(activeTab(canvasElement)).toBe("Overview");
    const before = tabLabels(canvasElement);
    await chooseAction(context, /^Edit dock/);
    await expect(await canvas.findByRole("region", { name: "Add widgets" })).toBeVisible();
    await expect(activeTab(canvasElement)).toBe("Overview copy");
    await expect(tabLabels(canvasElement)[1]).toBe("Overview copy");
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-dock-cancel]")!);
    await expect(canvas.queryByRole("region", { name: "Add widgets" })).toBeNull();
    await expect(canvasElement.ownerDocument.querySelector("[data-dock-discard]")).toBeNull();
    await expect(tabLabels(canvasElement)).toEqual(before);
    await expect(activeTab(canvasElement)).toBe("Overview");
    await expect(saved(canvas)).toHaveTextContent("null");
  },
};

export const DiscardPrompt: Story = {
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    const body = within(canvasElement.ownerDocument.body);
    await chooseAction(context, /^Edit dock/);
    await userEvent.click(await canvas.findByRole("button", { name: "Add Grip" }));
    await userEvent.keyboard("{Escape}");
    await expect(await body.findByRole("alertdialog")).toBeVisible();
    await expect(canvasElement.ownerDocument.querySelector("[data-dock-discard-keep]")).toHaveFocus();
  },
};

export const AddMovesFocus: Story = {
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    await chooseAction(context, /^Edit dock/);
    await userEvent.click(await canvas.findByRole("button", { name: "Add Braking" }));
    await expect(canvasElement.querySelector("[data-dock-status]")).toHaveTextContent("Added Braking");
    const focused = canvasElement.ownerDocument.activeElement!;
    await expect(focused.hasAttribute("data-dock-add")).toBe(true);
    await expect(focused.getAttribute("data-dock-add")).not.toBe("spectate-analytics-braking");
  },
};

export const EmptyPage: Story = {
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    await chooseAction(context, /^New page/);
    await expect(await canvas.findByRole("region", { name: "Add widgets" })).toBeVisible();
    await clickDone(canvasElement, userEvent);
    await expect(canvas.queryByRole("region", { name: "Add widgets" })).toBeNull();
    const empty = canvasElement.querySelector<HTMLElement>("[data-dock-empty]")!;
    await expect(empty).toBeVisible();
    await userEvent.click(empty.querySelector<HTMLElement>("[data-dock-empty-action]")!);
    await expect(await canvas.findByRole("region", { name: "Add widgets" })).toBeVisible();
  },
};

export const RenameAndMove: Story = {
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    await chooseAction(context, /^New page/);
    await expect(await canvas.findByRole("region", { name: "Add widgets" })).toBeVisible();
    await clickDone(canvasElement, userEvent);
    await chooseAction(context, /^Rename page/);
    await waitFor(() => expect(canvasElement.querySelector("[data-dock-page-name]")).not.toBeNull());
    const input = canvasElement.querySelector<HTMLInputElement>("[data-dock-page-name]")!;
    await expect(input).toHaveFocus();
    await userEvent.clear(input);
    await userEvent.keyboard("Lap notes{Enter}");
    await expect(activeTab(canvasElement)).toBe("Lap notes");
    const before = tabLabels(canvasElement).indexOf("Lap notes");
    await chooseAction(context, /^Move page left/);
    await expect(tabLabels(canvasElement).indexOf("Lap notes")).toBe(before - 1);
    await expect(activeTab(canvasElement)).toBe("Lap notes");
  },
};

export const ManyPages: Story = {
  beforeEach: () => {
    const page = { widths: {}, railWidth: null, docked: [] as string[] };
    layoutStore.set({ [STORAGE_KEY]: { ...page, name: "Page 1", pages: Array.from({ length: 19 }, (_, index) => ({ ...page, name: `Page ${index + 2}` })), activePage: 0 } });
  },
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    await waitFor(() => expect(canvasElement.querySelector("[data-dock-pages-more]")).not.toBeNull());
    const more = canvasElement.querySelector<HTMLElement>("[data-dock-pages-more]")!;
    await expect(more).toBeVisible();
    await expect(more).toHaveAccessibleName("More pages");
    await expect(Number(more.textContent)).toBeGreaterThan(0);
    await userEvent.click(await canvas.findByRole("button", { name: "Actions" }));
    const item = await within(canvasElement.ownerDocument.body).findByRole("menuitem", { name: /^New page/ });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveTextContent("The dock holds up to 20 pages");
  },
};

export const EveryPanelDocked: Story = {
  beforeEach: () => {
    layoutStore.set({ [STORAGE_KEY]: { widths: {}, railWidth: null, docked: ["spectate-telemetry-panel", "spectate-data-panel", ...dockWidgetKeys.filter((widget) => availableDockWidgets(fullPair).has(widget)).map((widget) => dockWidgetPanelId("spectate", widget))] } });
  },
  play: async (context) => {
    await chooseAction(context, /^Edit dock/);
    await expect(await context.canvas.findByText("Every panel is already in the dock.")).toBeVisible();
  },
};

export const PagesSwitch: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const corners = await canvas.findByRole("button", { name: "Corner phases" });
    await userEvent.click(corners);
    await expect(corners).toHaveAttribute("aria-pressed", "true");
    await expect(await canvas.findByRole("region", { name: /^Braking/ })).toBeVisible();
    await expect(canvasElement.querySelector("[data-panel-titlebar=\"spectate-analytics-braking\"]")).not.toBeNull();
    await expect(canvasElement.querySelectorAll("[data-panel-toggle]:not([data-panel-toggle=\"spectate-ai-panel\"])")).toHaveLength(0);
  },
};

export const LiveWidget: Story = {
  play: async (context) => {
    const { canvas, userEvent, canvasElement } = context;
    await chooseAction(context, /^Edit dock/);
    await userEvent.click(await canvas.findByRole("button", { name: "Add Braking" }));
    await clickDone(canvasElement, userEvent);
    const live = canvasElement.querySelector("[data-analytics-live] [data-analytics-value=\"a\"]")!;
    const before = live.textContent;
    const slider = canvasElement.querySelector<HTMLInputElement>("input[type=range]")!;
    slider.focus();
    for (let step = 0; step < 20; step++) await userEvent.keyboard("{ArrowRight}");
    await expect(live.textContent).not.toBe(before);
  },
};

export const DeletePageUndo: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const active = () => canvasElement.querySelector("[data-dock-pages] [aria-pressed=\"true\"]")!.textContent;
    const name = active();
    const menu = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole("button", { name: "Actions" }));
    await userEvent.click(await menu.findByRole("menuitem", { name: "Delete page" }));
    await expect(await canvas.findByText(/^Deleted/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Undo" }));
    await expect(canvas.queryByText(/^Deleted/)).toBeNull();
    await expect(active()).toBe(name);
  },
};

export const EditModeKeepsPageTabs: Story = {
  play: async (context) => {
    const { canvas, canvasElement } = context;
    const before = tabLabels(canvasElement).length;
    await chooseAction(context, /^New page/);
    await expect(await canvas.findByRole("region", { name: "Add widgets" })).toBeVisible();
    await expect(tabLabels(canvasElement)).toHaveLength(before + 1);
    await expect(activeTab(canvasElement)).toBe(`Page ${before + 1}`);
  },
};

export const NoErsGame: Story = {
  render: () => <DockStory pair={noErsPair} />,
  play: async (context) => {
    const { canvas } = context;
    await chooseAction(context, /^Edit dock/);
    await expect(await canvas.findByRole("region", { name: "Add widgets" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Add Braking" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Add ERS" })).toBeNull();
  },
};

export const CurrentPage: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Car now" }));
    await expect(await canvas.findByRole("region", { name: /^G-force circle/ })).toBeVisible();
    await expect(canvas.getByText("What is the car doing right now?")).toBeVisible();
    await expect(await canvas.findByRole("region", { name: /^Springs & tires/ })).toBeVisible();
    const throttle = canvasElement.querySelector("section#spectate-live-inputs [data-live-value=\"a\"]")!;
    const before = throttle.textContent;
    const slider = canvasElement.querySelector<HTMLInputElement>("input[type=range]")!;
    slider.focus();
    for (let step = 0; step < 12; step++) await userEvent.keyboard("{ArrowRight}");
    await expect(throttle.textContent).not.toBe(before);
  },
};

export const SectionPlotPage: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Balance" }));
    await expect(await canvas.findByRole("region", { name: /^G-G plot/ })).toBeVisible();
    await expect(canvasElement.querySelector("section#spectate-segment-gg [data-segment-points]")?.getAttribute("data-segment-points")).not.toBe("0");
  },
};

export const CatalogCategories: Story = {
  play: async (context) => {
    const { canvas, canvasElement, userEvent } = context;
    await chooseAction(context, /^Edit dock/);
    const catalog = await canvas.findByRole("region", { name: "Add widgets" });
    const sections = [...catalog.querySelectorAll("[data-dock-category-section]")].map((section) => section.getAttribute("data-dock-category-section"));
    await expect(sections).toContain("live");
    await expect(sections).not.toContain("pages");
    await expect(canvas.getByRole("button", { name: /^Live/ })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^Segment plots/ }));
    await expect(catalog.querySelectorAll("[data-dock-category-section]")).toHaveLength(1);
    await userEvent.click(canvas.getByRole("button", { name: /^All/ }));
    await userEvent.type(canvas.getByRole("searchbox", { name: "Search widgets" }), "slip");
    await expect([...canvasElement.querySelectorAll("[data-dock-card]")].map((card) => card.getAttribute("data-dock-card"))).toEqual(["spectate-live-wheel-slip", "spectate-segment-slip-lateral", "spectate-analytics-slip"]);
  },
};

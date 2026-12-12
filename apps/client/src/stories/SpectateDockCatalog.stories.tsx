import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, within } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { availableDockWidgets, dockWidgetKeys, dockWidgetPanelId, ReplayProvider, SpectateWorkspace, useReplayHost } from "@raceiq/lap-replay/ui";
import type { ReplaySession, ReplayPanelLayout, SpectateController } from "@raceiq/lap-replay/contracts";
import { LapReplayHostProvider } from "../features/lap-replay-host";
import { DEFAULT_DISPLAY_SETTINGS } from "../stores/telemetry";
import { queryKeys } from "../hooks/query-keys";
import { createStoryController, ERS_CHANNELS, lapA, lapB, lapWithout, segments, session, TRACK_LENGTH } from "./fixtures/spectate-laps";

const STORAGE_KEY = "spectate-dock-story";
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
const fullPair = session(lapB);
const noErsPair = session(lapWithout(lapB, ERS_CHANNELS), lapWithout(lapA, ERS_CHANNELS));

/** Saved panel layouts live in memory so Done and Esc are observable without a settings server. */
const layoutStore = (() => {
  let layouts: Record<string, ReplayPanelLayout> = {};
  const listeners = new Set<() => void>();
  return {
    get: () => layouts,
    set: (next: Record<string, ReplayPanelLayout>) => { layouts = next; for (const listener of listeners) listener(); },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
})();

function useStoryPanelLayout(key: string) {
  const layouts = useSyncExternalStore(layoutStore.subscribe, layoutStore.get);
  const save = useCallback((layout: ReplayPanelLayout) => layoutStore.set({ ...layoutStore.get(), [key]: layout }), [key]);
  return { layout: layouts[key], loaded: true, save };
}


function StoryHost({ children }: { children: ReactNode }) {
  const base = useReplayHost();
  const host = useMemo(() => ({ ...base, usePanelLayout: useStoryPanelLayout }), [base]);
  return <ReplayProvider host={host}>{children}</ReplayProvider>;
}

function Placeholder({ label, controller }: { label: string; controller: SpectateController }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return <div className="flex h-full flex-col gap-1 p-4 text-sm"><strong>{label}</strong><span className="text-app-text-muted">{Math.round(snapshot.a?.distance ?? 0)} m</span></div>;
}

function DockStory({ pair = fullPair }: { pair?: ReplaySession }) {
  const m = useReplayHost().m;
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
        <output aria-label="Saved layout" className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs">{JSON.stringify(saved?.docked ?? null)}</output>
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

export const AddAndSave: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit dock" }));
    await expect(await canvas.findByRole("region", { name: "Add to dock" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Add Braking" }));
    await expect(canvas.queryByRole("button", { name: "Add Braking" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Remove Braking" })).toBeVisible();
    await userEvent.click(canvas.getAllByRole("button", { name: "Done" })[0]!);
    await expect(canvas.queryByRole("region", { name: "Add to dock" })).toBeNull();
    await expect(canvas.getByRole("status", { name: "Saved layout" })).toHaveTextContent("spectate-analytics-braking");
  },
};

export const RemoveReturnsCard: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit dock" }));
    await userEvent.click(canvas.getByRole("button", { name: "Remove Data" }));
    await expect(canvas.getByRole("button", { name: "Add Data" })).toBeVisible();
  },
};

export const EscapeDiscards: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit dock" }));
    await userEvent.click(canvas.getByRole("button", { name: "Add Grip" }));
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("region", { name: "Add to dock" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Remove Grip" })).toBeNull();
    await expect(canvas.getByRole("status", { name: "Saved layout" })).toHaveTextContent("null");
  },
};

export const EveryPanelDocked: Story = {
  beforeEach: () => {
    layoutStore.set({ [STORAGE_KEY]: { widths: {}, railWidth: null, docked: ["spectate-telemetry-panel", "spectate-data-panel", ...dockWidgetKeys.filter((widget) => availableDockWidgets(fullPair).has(widget)).map((widget) => dockWidgetPanelId("spectate", widget))] } });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit dock" }));
    await expect(await canvas.findByText("Every panel is already in the dock.")).toBeVisible();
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
  play: async ({ canvas, userEvent, canvasElement }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit dock" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Add Braking" }));
    await userEvent.click(canvas.getAllByRole("button", { name: "Done" })[0]!);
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
  play: async ({ canvas, canvasElement, userEvent }) => {
    const menu = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole("button", { name: "Actions" }));
    await userEvent.click(await menu.findByRole("menuitem", { name: "New page" }));
    await expect(canvasElement.querySelector("[data-dock-page-name]")).not.toBeNull();
    const tabs = canvasElement.querySelectorAll<HTMLButtonElement>("[data-dock-page]");
    await expect(tabs.length).toBeGreaterThan(0);
    const target = tabs[0]!.dataset.dockPage!;
    await userEvent.click(tabs[0]!);
    await expect(canvasElement.querySelector(`[data-dock-page="${target}"]`)).toHaveAttribute("aria-pressed", "true");
  },
};

export const NoErsGame: Story = {
  render: () => <DockStory pair={noErsPair} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit dock" }));
    await expect(await canvas.findByRole("region", { name: "Add to dock" })).toBeVisible();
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

export const SegmentPage: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Section" }));
    await expect(await canvas.findByRole("region", { name: /^G-G plot/ })).toBeVisible();
    await expect(canvasElement.querySelector("section#spectate-segment-gg [data-segment-points]")?.getAttribute("data-segment-points")).not.toBe("0");
    await expect(canvasElement.querySelector("section#spectate-segment-histograms [data-histogram=\"throttle\"]")).not.toBeNull();
  },
};

export const CatalogCategories: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit dock" }));
    const catalog = await canvas.findByRole("region", { name: "Add to dock" });
    await expect(catalog.querySelectorAll("[data-dock-category-section]")).toHaveLength(5);
    await userEvent.click(canvas.getByRole("button", { name: /^Segment plots/ }));
    await expect(catalog.querySelectorAll("[data-dock-category-section]")).toHaveLength(1);
    await userEvent.click(canvas.getByRole("button", { name: /^All/ }));
    await userEvent.type(canvas.getByRole("searchbox", { name: "Search widgets" }), "slip");
    await expect([...canvasElement.querySelectorAll("[data-dock-card]")].map((card) => card.getAttribute("data-dock-card"))).toEqual(["spectate-live-wheel-slip", "spectate-segment-slip-lateral", "spectate-analytics-slip"]);
  },
};

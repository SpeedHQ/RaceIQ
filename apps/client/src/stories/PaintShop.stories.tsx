import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { type ComponentProps, type ReactNode, useState } from "react";
import { expect, fn, screen, waitFor } from "storybook/test";
import type { PaintChange, PaintDesign, PaintDocument, PaintLayer, SavedCar } from "@raceiq/paint-shop/contracts";
import {
  AddLayerBar, BasePaintEditor, CarStageView, DesignPicker, LayerEditor, LayerList, NewDesignForm, PaintShopPage, PaintToolCall, type PaintShopSelection,
} from "@raceiq/paint-shop/ui";
import colors from "./fixtures/paint-shop-colors.json";
import { useSettingsQueryClient } from "./settings-query-client";
import { useStoryApi } from "./story-api";

const CAR = "ks_aston_martin_vantage_gt3_evo";
const DESIGNS = "/api/paint-shop/designs";

const stripe: PaintLayer = {
  id: "stripe-1", kind: "stripe", name: "Centre stripe", color: colors.stripe, opacity: 1, finish: "gloss",
  placement: { side: "top", x: 0.5, y: 0.5, width: 1, height: 0.35, rotation: 0, mirror: "none" },
};
const number: PaintLayer = {
  id: "number-1", kind: "number", name: "Door number", number: "27", color: colors.number, plate: colors.plate, opacity: 1, finish: "gloss",
  placement: { side: "left", x: 0.52, y: 0.4, width: 0.5, height: 0.5, rotation: 0, mirror: "readable" },
};
const text: PaintLayer = {
  id: "text-1", kind: "text", name: "Sponsor", text: "RaceIQ", color: colors.text, outline: colors.outline, opacity: 0.9, finish: "satin",
  placement: { side: "left", x: 0.75, y: 0.5, width: 1.1, height: 0.22, rotation: 0, mirror: "readable" },
};
const shape: PaintLayer = {
  id: "shape-1", kind: "shape", name: "Arrow", shape: "chevron", color: colors.arrow, opacity: 1, finish: "metallic",
  placement: { side: "right", x: 0.3, y: 0.35, width: 0.8, height: 0.4, rotation: 12, mirror: "exact" },
};
const image: PaintLayer = {
  id: "image-1", kind: "image", name: "Team logo", assetId: "logo", opacity: 1, finish: "gloss",
  placement: { side: "front", x: 0.5, y: 0.6, width: 0.3, height: 0.2, rotation: 0, mirror: "none" },
};

const savedDesign = (layers: PaintLayer[], id = "design-1", name = "Team colours"): PaintDesign => ({
  id, carId: CAR, name, revision: 3, canUndo: true, updatedAt: "2026-01-01T00:00:00.000Z",
  document: { base: { color: colors.body, finish: "gloss" }, layers },
});

/** Shows the paint as flat blocks, because the real car comes from the installed game. */
const paintedBlocks: NonNullable<ComponentProps<typeof PaintShopPage>["createStage"]> = async (host) => {
  const board = document.createElement("div");
  board.dataset.testid = "painted-blocks";
  board.className = "absolute inset-8 flex flex-wrap content-center justify-center gap-4 rounded-3xl p-6";
  host.append(board);
  return {
    surface: { positions: new Float32Array(3), normals: new Float32Array([0, 0, -1]), uvs: new Float32Array(2), min: [-2, 0, -1], max: [2, 1.2, 1] },
    show({ base, layers }: PaintDocument) {
      board.style.backgroundColor = base.color;
      board.replaceChildren(...layers.map((layer) => {
        const block = document.createElement("div");
        block.className = "rounded px-4 py-2 font-semibold";
        block.style.backgroundColor = layer.kind === "image" ? colors.image : layer.color;
        block.style.opacity = String(layer.opacity);
        block.textContent = layer.name;
        return block;
      }));
    },
    look() {},
    pick: () => null,
    exportSheets: async () => ({ color: new Blob(), roughness: new Blob(), metalness: new Blob(), clearcoat: new Blob() }),
    dispose: () => board.remove(),
  };
};

type LayerChange = Exclude<PaintChange, { type: "set_base_paint" | "undo" }>;

function changedLayers(layers: PaintLayer[], change: LayerChange): PaintLayer[] {
  if (change.type === "add_layer") return [...layers, { ...change.layer, id: `layer-${layers.length + 1}` }];
  if (change.type === "remove_layer") return layers.filter(({ id }) => id !== change.layerId);
  if (change.type === "reorder_layers") return change.layerIds.flatMap((id) => layers.filter((layer) => layer.id === id));
  const patched = (layer: PaintLayer) => ({ ...layer, ...change.patch, placement: { ...layer.placement, ...change.patch.placement } }) as PaintLayer;
  return layers.map((layer) => layer.id === change.layerId ? patched(layer) : layer);
}

/** Enough of the server to keep an edit in a story. */
function changedDocument(document: PaintDocument, change: PaintChange): PaintDocument {
  if (change.type === "undo") return document;
  if (change.type === "set_base_paint") return { ...document, base: change.base };
  return { ...document, layers: changedLayers(document.layers, change) };
}

interface StoryServer {
  designs: PaintDesign[];
  carModel?: () => Response | Promise<Response>;
  listDesigns?: () => Response | Promise<Response>;
  change?: () => Response;
  savedCars?: () => Response | Promise<Response>;
  exportLivery?: () => Response | Promise<Response>;
}

function paintApi({ designs, carModel, listDesigns, change, savedCars, exportLivery }: StoryServer) {
  let saved = designs;
  const changes = async (request: Request, id: string) => {
    if (change) return change();
    const body = await request.json() as { change: PaintChange };
    const current = saved.find((design) => design.id === id)!;
    const next = { ...current, revision: current.revision + 1, document: changedDocument(current.document, body.change) };
    saved = saved.map((design) => design.id === id ? next : design);
    return Response.json({ design: next, ...(body.change.type === "add_layer" && { layer: next.document.layers.at(-1) }) });
  };
  const create = async (request: Request) => {
    const { name } = await request.json() as { name: string };
    const design = { ...savedDesign([], `design-${saved.length + 1}`, name), revision: 0, canUndo: false };
    saved = [design, ...saved];
    return Response.json(design, { status: 201 });
  };
  const list = () => listDesigns?.() ?? Response.json({ designs: saved });
  const routes: Record<string, (request: Request) => Response | Promise<Response>> = {
    "/api/ac-evo/cars": () => Response.json([{ id: CAR, name: "Aston Martin Vantage GT3 Evo" }, { id: "ks_volkswagen_golf_gti_mk8", name: "Volkswagen Golf GTI Mk8" }]),
    "/api/replay/evo-scene/car.glb": () => carModel?.() ?? new Response(new ArrayBuffer(8)),
    [DESIGNS]: (request) => request.method === "POST" ? create(request) : list(),
  };
  const designRoutes: Record<string, ((request: Request, id: string) => Response | Promise<Response>) | undefined> = {
    changes,
    chat: () => Response.json({ messages: [] }),
    "saved-cars": savedCars,
    export: exportLivery,
  };
  const designResponse = (request: Request, pathname: string) => {
    const [id, part] = pathname.slice(DESIGNS.length + 1).split("/");
    return designRoutes[part ?? ""]?.(request, id!) ?? Response.json({ error: "Not part of this story" }, { status: 503 });
  };
  return {
    async fetch(request: Request): Promise<Response> {
      const { pathname } = new URL(request.url);
      return routes[pathname]?.(request) ?? designResponse(request, pathname);
    },
  };
}

function StoryScope({ server, children }: { server: StoryServer; children: ReactNode }) {
  useStoryApi(() => paintApi(server));
  const queryClient = useSettingsQueryClient();
  const [router] = useState(() => createRouter({ routeTree: createRootRoute({ component: () => <>{children}</> }), history: createMemoryHistory() }));
  return <QueryClientProvider client={queryClient}><div className="min-h-screen bg-app-bg p-4 text-app-text"><RouterProvider router={router} /></div></QueryClientProvider>;
}

function PageStory({ car = CAR, createStage = paintedBlocks }: { car?: string | null; createStage?: typeof paintedBlocks }) {
  const [selection, setSelection] = useState<PaintShopSelection>({ carId: car, designId: null });
  return <PaintShopPage selection={selection} onSelectionChange={setSelection} createStage={createStage} />;
}

const page = (server: StoryServer, props: ComponentProps<typeof PageStory> = {}) => () => <StoryScope server={server}><PageStory {...props} /></StoryScope>;
const part = (children: ReactNode) => () => <StoryScope server={{ designs: [] }}><div className="max-w-sm">{children}</div></StoryScope>;
const never = () => new Promise<Response>(() => {});

const meta = {
  component: PaintShopPage,
  args: { selection: { carId: CAR, designId: null }, onSelectionChange: fn() },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof PaintShopPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** No AI provider is set up in these stories, so the chat asks for one while painting by hand works. */
export const Painting: Story = {
  render: page({ designs: [savedDesign([stripe, number, text, shape]), savedDesign([], "design-2", "Endurance")] }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Door number/ }));
    const field = canvas.getByRole("textbox", { name: "Number" });
    await userEvent.clear(field);
    await userEvent.type(field, "64");
    await userEvent.tab();
    await expect(field).toHaveValue("64");
    await userEvent.click(await canvas.findByRole("button", { name: "Remove Arrow" }));
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Remove Arrow" })).not.toBeInTheDocument());
  },
};

export const Phone: Story = {
  render: page({ designs: [savedDesign([stripe, number])] }),
  globals: { viewport: { value: "iphone14" } },
};

export const NoCarPicked: Story = { render: page({ designs: [] }, { car: null }) };

export const LoadingCar: Story = { render: page({ designs: [savedDesign([stripe])], carModel: never }) };

export const LoadingDesigns: Story = { render: page({ designs: [], listDesigns: never }) };

export const NoDesigns: Story = {
  render: page({ designs: [] }),
  play: async ({ canvas, userEvent }) => {
    const create = await canvas.findByRole("button", { name: "Create design" });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    await expect(await canvas.findByRole("combobox", { name: "Design" })).toHaveDisplayValue("Design 1");
  },
};

export const GameNotInstalled: Story = {
  render: page({ designs: [savedDesign([stripe])], carModel: () => Response.json({ error: "No installed EVO car" }, { status: 404 }) }),
};

export const UnsupportedCar: Story = { render: page({ designs: [] }, { car: "ks_volkswagen_golf_gti_mk8", createStage: async () => undefined }) };

export const CarFailed: Story = {
  render: page({ designs: [savedDesign([stripe])], carModel: () => Response.json({ error: "Cannot decode" }, { status: 422 }) }),
};

export const DesignsFailed: Story = { render: page({ designs: [], listDesigns: () => Response.json({ error: "Broken" }, { status: 500 }) }) };

const savedCar = (digit: number, changes: Partial<SavedCar> = {}): SavedCar => ({
  id: `${digit}`.repeat(8) + "-0000-0000-0000-000000000000", savedAt: `2026-01-0${digit}T18:30:00.000Z`, takesLivery: true, otherLivery: null, ...changes,
});
const garage = (...savedCars: SavedCar[]) => () => Response.json({ savedCars });
const exportPage = (server: Omit<StoryServer, "designs">) => page({ designs: [savedDesign([stripe, number])], ...server });

const openExport: NonNullable<Story["play"]> = async ({ canvas, userEvent }) => {
  const open = await canvas.findByRole("button", { name: "Use in game" });
  await waitFor(() => expect(open).toBeEnabled());
  await userEvent.click(open);
  await expect(await screen.findByRole("dialog", { name: "Use in game" })).toBeVisible();
};
const startExport: NonNullable<Story["play"]> = async (context) => {
  await openExport(context);
  const start = await screen.findByRole("button", { name: "Export" });
  await waitFor(() => expect(start).toBeEnabled());
  await context.userEvent.click(start);
};

export const ExportCars: Story = {
  render: exportPage({ savedCars: garage(savedCar(4, { takesLivery: false }), savedCar(3, { otherLivery: "weekend-league-livery" }), savedCar(1)) }),
  play: async (context) => {
    await openExport(context);
    const [unusable, newest, older] = await screen.findAllByRole("radio");
    await expect(unusable).toBeDisabled();
    await expect(newest).toBeChecked();
    await expect(screen.getByText(/weekend-league-livery/)).toBeVisible();
    await context.userEvent.click(older!);
    await expect(older).toBeChecked();
    await expect(screen.queryByText(/weekend-league-livery/)).not.toBeInTheDocument();
    await context.userEvent.click(newest!);
  },
};
export const ExportCarsPhone: Story = { ...ExportCars, globals: { viewport: { value: "iphone14" } } };

export const ExportNoSavedCar: Story = {
  render: exportPage({ savedCars: garage() }),
  play: async (context) => {
    await openExport(context);
    await expect(await screen.findByText(/usually called Single Colour/)).toBeVisible();
    await expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
  },
};

export const ExportNoPlainCar: Story = { render: exportPage({ savedCars: garage(savedCar(2, { takesLivery: false })) }), play: openExport };

export const ExportCarsLoading: Story = { render: exportPage({ savedCars: never }), play: openExport };

export const ExportCarsFailed: Story = {
  render: exportPage({ savedCars: () => Response.json({ error: "Broken" }, { status: 500 }) }),
  play: openExport,
};

export const Exporting: Story = {
  render: exportPage({ savedCars: garage(savedCar(1)), exportLivery: never }),
  play: async (context) => {
    await startExport(context);
    await expect(await screen.findByRole("button", { name: "Exporting…" })).toBeDisabled();
  },
};

export const ExportDone: Story = {
  render: exportPage({ savedCars: garage(savedCar(1)), exportLivery: () => Response.json({ folder: "raceiq-1" }, { status: 201 }) }),
  play: async (context) => {
    await startExport(context);
    await expect(await screen.findByText(/Restart the game/)).toBeVisible();
  },
};

export const ExportRefused: Story = {
  render: exportPage({ savedCars: garage(savedCar(1)), exportLivery: () => Response.json({ error: "Disk full", code: "export_failed" }, { status: 503 }) }),
  play: async (context) => {
    await startExport(context);
    await expect(await screen.findByText(/could not be written/)).toBeVisible();
  },
};

const newerDesign = (): PaintDesign => ({ ...savedDesign([stripe]), revision: 9, document: { base: { color: colors.newerBody, finish: "matte" }, layers: [stripe] } });
export const ChangedElsewhere: Story = {
  render: page({ designs: [savedDesign([stripe, number])], change: () => Response.json({ error: "Stale", code: "stale_revision", design: newerDesign() }, { status: 409 }) }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Remove Door number" }));
    await expect(await canvas.findByText(/changed somewhere else/)).toBeVisible();
  },
};

const list = { onSelect: fn(), onReorder: fn(), onRemove: fn() };
export const Layers: Story = {
  render: part(<LayerList layers={[stripe, number, image]} selectedId="number-1" disabled={false} {...list} />),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Move Door number up" }));
    await expect(list.onReorder).toHaveBeenCalledWith(["stripe-1", "image-1", "number-1"]);
    await expect(canvas.getByRole("button", { name: "Move Team logo up" })).toBeDisabled();
  },
};
export const LayersEmpty: Story = { render: part(<LayerList layers={[]} selectedId={null} disabled={false} {...list} />) };

const editing = { onChange: fn(), onSettle: fn() };
export const EditStripe: Story = { render: part(<LayerEditor layer={stripe} {...editing} />) };
export const EditShape: Story = { render: part(<LayerEditor layer={shape} {...editing} />) };
export const EditText: Story = { render: part(<LayerEditor layer={text} {...editing} />) };
export const EditImage: Story = { render: part(<LayerEditor layer={image} {...editing} />) };
export const EditNumber: Story = {
  render: part(<LayerEditor layer={number} {...editing} />),
  play: async ({ canvas, userEvent }) => {
    editing.onChange.mockClear();
    const field = await canvas.findByRole("textbox", { name: "Number" });
    await userEvent.clear(field);
    await expect(editing.onChange).not.toHaveBeenCalled();
    await expect(field).toBeInvalid();
    await userEvent.type(field, "8");
    await expect(editing.onChange).toHaveBeenLastCalledWith({ number: "8" });
  },
};

const baseChanged = fn();
export const BasePaint: Story = {
  render: part(<BasePaintEditor base={{ color: colors.body, finish: "gloss" }} onChange={baseChanged} onSettle={fn()} />),
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(await canvas.findByRole("combobox", { name: "Finish" }), "matte");
    await expect(baseChanged).toHaveBeenCalledWith({ color: colors.body, finish: "matte" });
  },
};

const added = fn();
export const AddLayer: Story = {
  render: part(<AddLayerBar side="left" disabled={false} onAdd={added} />),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Number" }));
    await expect(added).toHaveBeenCalledWith(expect.objectContaining({ kind: "number", placement: expect.objectContaining({ side: "left", mirror: "readable" }) }));
  },
};
export const AddLayerDisabled: Story = { render: part(<AddLayerBar side="left" disabled onAdd={fn()} />) };

const deleted = fn();
export const Designs: Story = {
  render: part(<DesignPicker designs={[savedDesign([]), savedDesign([], "design-2", "Endurance")]} design={savedDesign([])} canCreate onPick={fn()} onCreate={fn()} onDelete={deleted} />),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Delete Team colours" }));
    await expect(deleted).not.toHaveBeenCalled();
  },
};
export const NewDesign: Story = { render: part(<NewDesignForm initialName="Design 3" disabled={false} onCreate={fn()} onCancel={fn()} />) };

export const CarView: Story = {
  render: part(<CarStageView car={{ status: "failed", setHost: fn(), retry: fn() }} onLook={fn()} onPoint={fn()} />),
};

export const ToolResults: Story = {
  render: part(
    <>
      <PaintToolCall toolName="add_layer" onPainted={fn()} />
      <PaintToolCall toolName="set_base_paint" result={{ ok: true }} onPainted={fn()} />
      <PaintToolCall toolName="add_layer" result={{ ok: true, feedback: { warnings: ["mostly_off_body"] } }} onPainted={fn()} />
      <PaintToolCall toolName="get_design" result={{ ok: true }} onPainted={fn()} />
      <PaintToolCall toolName="update_layer" result={{ ok: false, code: "misses_car", error: "The layer misses the car." }} onPainted={fn()} />
    </>,
  ),
};

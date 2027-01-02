import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { getChatMemory } from "@raceiq/assistant/ai/chat-agent";
import * as settingsModule from "@raceiq/runtime-config/settings";
import { newDesign, postJson, readDesign, sendChange, sponsor, withGame } from "../support/paint-api";
import { scriptModel } from "../support/scripted-model";

const settings = { ...settingsModule.loadSettings(), chatProvider: "openai-compatible", chatModel: "fake", localEndpoint: "http://127.0.0.1:1234/v1" } as ReturnType<typeof settingsModule.loadSettings>;
let saved = settings;
const app = withGame({ loadSettings: () => saved });

let settingsSpy: { mockRestore(): void };
let model: ReturnType<typeof scriptModel> | undefined;
beforeEach(() => {
  saved = settings;
  settingsSpy = spyOn(settingsModule, "loadSettings").mockImplementation(() => saved);
});
afterEach(() => {
  model?.restore();
  settingsSpy.mockRestore();
});

async function ask(designId: string, text: string, steps: Parameters<typeof scriptModel>[0]) {
  model = scriptModel(steps);
  const response = await postJson(app, `/designs/${designId}/chat`, { messages: [{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] }] });
  const stream = await response.text();
  const outputs = stream.split("\n").filter(line => line.startsWith("data: {"))
    .map(line => JSON.parse(line.slice(6)) as { type: string; output?: Record<string, unknown> })
    .filter(event => event.type === "tool-output-available").map(event => event.output!);
  return { status: response.status, outputs, requests: model.requests };
}

const stripe = (name: string) => ({ name: "add_layer", args: { layer: { kind: "stripe", name, color: "#d01020", placement: { side: "top", x: 0.5, y: 0.5, width: 1, height: 0.3 } } } });

test("the model receives exactly the eight paint tools, and its edits stack in the order it made them", async () => {
  const design = await newDesign(app);
  const { status, outputs, requests } = await ask(design.id, "Blue with two stripes", [
    [{ name: "list_zones", args: {} }, { name: "set_base_paint", args: { base: { color: "#1040c0", finish: "satin" } } }, stripe("Wide"), stripe("Narrow")],
    "Painted it blue with two stripes.",
  ]);
  expect(status).toBe(200);
  for (const { tools } of requests) {
    expect(tools!.map(tool => tool.function.name).toSorted()).toEqual(
      ["add_layer", "get_design", "list_zones", "remove_layer", "reorder_layers", "set_base_paint", "undo", "update_layer"],
    );
  }
  expect(outputs.map(({ ok }) => ok)).toEqual([true, true, true, true]);
  const painted = await readDesign(app, design.id);
  expect(painted).toMatchObject({ revision: 3, document: { base: { color: "#1040c0" }, layers: [{ name: "Wide" }, { name: "Narrow" }] } });
  const history = await (await app.request(`/api/paint-shop/designs/${design.id}/chat`)).json() as { messages: { role: string }[] };
  expect(history.messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
});

test("the driver's page is told about an AI edit it has not seen, and the AI keeps the driver's edit", async () => {
  const opened = await newDesign(app);
  const driver = (await sendChange(app, opened, { type: "add_layer", layer: sponsor() })).body.design;
  await ask(opened.id, "Make it red", [[{ name: "set_base_paint", args: { base: { color: "#d01020", finish: "gloss" } } }]]);
  const current = await readDesign(app, opened.id);
  expect(current).toMatchObject({ revision: 2, document: { base: { color: "#d01020" }, layers: [{ text: "RACEIQ" }] } });
  const late = await sendChange(app, driver, { type: "undo" });
  expect(late).toMatchObject({ status: 409, body: { code: "stale_revision" } });
  expect(late.body.design).toEqual(current);
});

test("an edit the AI gets wrong is refused and changes nothing", async () => {
  const design = await newDesign(app);
  const { outputs } = await ask(design.id, "Remove the logo", [[
    { name: "remove_layer", args: { layerId: "missing" } },
    { name: "set_base_paint", args: { base: { color: "blue", finish: "gloss" } } },
  ]]);
  expect(outputs).toContainEqual(expect.objectContaining({ ok: false, code: "layer_not_found" }));
  expect(outputs.filter(({ ok }) => ok === true)).toEqual([]);
  expect(await readDesign(app, design.id)).toEqual(design);
});

test("a model that fills in every field can still move a layer", async () => {
  const opened = await newDesign(app);
  const { design, layer } = (await sendChange(app, opened, { type: "add_layer", layer: sponsor() })).body;
  const everyField = { name: "Sponsor", opacity: 1, finish: "gloss", color: "#ffffff", text: "RACEIQ", outline: "#000000", shape: "rectangle", number: "0", plate: "#000000", assetId: "none" };
  const { outputs } = await ask(design.id, "Move the logo back", [[
    { name: "update_layer", args: { layerId: layer!.id, patch: { ...everyField, placement: { x: 0.6 } } } },
    { name: "update_layer", args: { layerId: layer!.id, patch: { number: "7" } } },
  ]]);
  expect(outputs).toMatchObject([{ ok: true }, { ok: false, code: "invalid_change" }]);
  const [moved] = (await readDesign(app, design.id)).document.layers;
  expect(moved).toEqual({ ...layer!, outline: "#000000", placement: { ...layer!.placement, x: 0.6 } } as typeof moved);
});

test("fields a model leaves blank keep their value", async () => {
  const opened = await newDesign(app);
  const { design, layer } = (await sendChange(app, opened, { type: "add_layer", layer: sponsor() })).body;
  const { outputs } = await ask(design.id, "Show the sponsor on both sides", [[
    { name: "update_layer", args: { layerId: layer!.id, patch: { name: null, text: null, color: null, shape: null, placement: { side: null, x: null, width: null, mirror: "readable" } } } },
  ]]);
  expect(outputs).toMatchObject([{ ok: true }]);
  const [mirrored] = (await readDesign(app, design.id)).document.layers;
  expect(mirrored).toEqual({ ...layer!, placement: { ...layer!.placement, mirror: "readable" } } as typeof mirrored);
});

test("a model that puts the layer's kind in `shape` can still change its number", async () => {
  const opened = await newDesign(app);
  const placement = { side: "left", x: 0.5, y: 0.4, width: 0.5, height: 0.3 } as const;
  const { design, layer } = (await sendChange(app, opened, { type: "add_layer", layer: { kind: "number", name: "Door number", number: "01", color: "#ffffff", plate: null, opacity: 1, finish: "gloss", placement: { ...placement, rotation: 0, mirror: "none" } } })).body;
  const { outputs } = await ask(design.id, "Change the number to 7", [[
    { name: "update_layer", args: { layerId: layer!.id, patch: { assetId: null, color: "#ffffff", name: "Door number", number: "7", outline: null, plate: null, shape: "number", text: "" } } },
  ]]);
  expect(outputs).toMatchObject([{ ok: true }]);
  expect((await readDesign(app, design.id)).document.layers).toEqual([{ ...layer!, number: "7" } as never]);
});

test("a new layer without a kind or name gets them from its content, and an unclear one is refused", async () => {
  const design = await newDesign(app);
  const look = { color: "#ffffff", finish: "gloss", placement: { side: "left", x: 0.5, y: 0.4, width: 0.5, height: 0.3, rotation: 0, mirror: "none" } };
  const add = (layer: Record<string, unknown>) => ({ name: "add_layer", args: { layer: { ...look, ...layer } } });
  const { outputs } = await ask(design.id, "Paint a livery", [[
    add({ shape: "rectangle", text: "" }), add({ shape: "rectangle", text: "VELOX" }), add({ shape: "number", number: "27", text: "" }), add({ shape: "star" }), add({ text: "VELOX", number: "27" }),
  ]]);
  expect(outputs.map(({ ok }) => ok === true)).toEqual([true, true, true, false, false]);
  expect((await readDesign(app, design.id)).document.layers).toMatchObject([
    { kind: "shape", shape: "rectangle", name: "rectangle" }, { kind: "text", text: "VELOX", name: "VELOX" }, { kind: "number", number: "27", name: "27" },
  ]);
});

test("clearing the chat keeps the design, and deleting the design deletes its chat", async () => {
  const design = await newDesign(app);
  const path = `/api/paint-shop/designs/${design.id}`;
  const thread = () => getChatMemory().getThreadById({ threadId: `paint-design-${design.id}` });
  await ask(design.id, "Hello", ["Hi."]);
  expect(await (await app.request(`${path}/chat`, { method: "DELETE" })).json()).toEqual({ ok: true });
  expect(await (await app.request(`${path}/chat`)).json()).toEqual({ messages: [], answering: false });
  model?.restore();
  await ask(design.id, "Hello again", ["Hi."]);
  expect(await thread()).not.toBeNull();
  expect((await app.request(path, { method: "DELETE" })).status).toBe(204);
  expect(await thread()).toBeNull();
});

test("deleting a design while the AI answers leaves no chat behind", async () => {
  const design = await newDesign(app);
  const gate = Promise.withResolvers<string>();
  const answer = ask(design.id, "Take your time", [gate.promise]);
  while (!model?.requests.length) await Bun.sleep(5);
  expect((await app.request(`/api/paint-shop/designs/${design.id}`, { method: "DELETE" })).status).toBe(204);
  gate.resolve("Painted.");
  await answer;
  expect(await getChatMemory().getThreadById({ threadId: `paint-design-${design.id}` })).toBeNull();
});

test("the chat answers with the Paint Shop model when one is set, and with the AI Chat model otherwise", async () => {
  const design = await newDesign(app);
  const modelsAsked = async () => {
    const { status, requests } = await ask(design.id, "Hello", ["Hi."]);
    model?.restore();
    return { status, models: [...new Set(requests.map((request) => (request as unknown as { model: string }).model))] };
  };
  expect(await modelsAsked()).toEqual({ status: 200, models: ["fake"] });
  saved = { ...settings, paintShopProvider: "openai-compatible", paintShopModel: "painter" };
  expect(await modelsAsked()).toEqual({ status: 200, models: ["painter"] });
  saved = { ...saved, chatProvider: "", chatModel: "" };
  expect(await modelsAsked()).toEqual({ status: 200, models: ["painter"] });
});

test("without an AI provider the chat says so and manual edits still work", async () => {
  const manual = withGame({ loadSettings: () => ({ ...settings, chatProvider: "" }) as unknown as typeof settings });
  const design = await newDesign(manual);
  const response = await postJson(manual, `/designs/${design.id}/chat`, { messages: [] });
  expect([response.status, await response.json()]).toEqual([400, { error: expect.stringContaining("No AI provider") }]);
  expect((await sendChange(manual, design, { type: "add_layer", layer: sponsor() })).status).toBe(200);
});

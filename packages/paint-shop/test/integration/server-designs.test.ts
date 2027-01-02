import { describe, expect, test } from "bun:test";
import { PREVIEW_MAX_BYTES, type DesignSummary, type PaintDesign } from "../../contracts";
import { newDesign, postJson, readDesign, sendChange, sponsor, withGame, withoutGame } from "../support/paint-api";

const app = withGame();
const blue = { type: "set_base_paint", base: { color: "#1040c0", finish: "metallic" } };

function png(width: number, height: number, bytes = 64) {
  const image = new Uint8Array(bytes);
  image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(image.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return image;
}

function upload(bytes: Uint8Array<ArrayBuffer>) {
  const body = new FormData();
  body.set("file", new File([bytes], "logo.png", { type: "image/png" }));
  return app.request("/api/paint-shop/assets", { method: "POST", body });
}

const previewPath = (id: string) => `/api/paint-shop/designs/${id}/preview`;

function putPreview(id: string, file: Uint8Array<ArrayBuffer> | undefined, revision: number | string = 0) {
  const body = new FormData();
  if (file) body.set("file", new File([file], "preview.png", { type: "image/png" }));
  body.set("revision", String(revision));
  return app.request(previewPath(id), { method: "PUT", body });
}

async function gallery(...wanted: PaintDesign[]) {
  const { designs } = await (await app.request("/api/paint-shop/gallery")).json() as { designs: DesignSummary[] };
  return designs.filter(({ id }) => wanted.some(design => design.id === id));
}

const summary = ({ id, carId, name, updatedAt }: PaintDesign, previewRevision: number | null): DesignSummary => ({ id, carId, name, updatedAt, previewRevision });

async function refusal(pending: Response | Promise<Response>) {
  const response = await pending;
  return [response.status, (await response.json() as { code: string }).code];
}

describe("paint designs", () => {
  test("a new design is white gloss and is found again after a restart", async () => {
    const response = await postJson(app, "/designs", { carId: "box", name: "Endurance" });
    expect(response.status).toBe(201);
    const design = await response.json() as PaintDesign;
    expect(design).toMatchObject({ carId: "box", name: "Endurance", revision: 0, canUndo: false, document: { base: { color: "#ffffff", finish: "gloss" }, layers: [] } });
    const { body } = await sendChange(app, design, { type: "add_layer", layer: sponsor() });

    const restarted = withGame();
    expect(await readDesign(restarted, design.id)).toEqual(body.design);
    expect(body.design).toMatchObject({ revision: 1, document: { layers: [{ text: "RACEIQ" }] } });
  });

  test("the gallery lists the designs of every car, newest first, and a picture does not reorder them", async () => {
    const first = await newDesign(app, "repeating", "First");
    const second = await newDesign(app, "box", "Second");
    expect(await gallery(first, second)).toEqual([summary(second, null), summary(first, null)]);

    expect((await putPreview(first.id, png(640, 360))).status).toBe(204);
    expect(await gallery(first, second)).toEqual([summary(second, null), summary(first, 0)]);
  });

  test("a deleted design is gone", async () => {
    const { id } = await newDesign(app);
    expect((await app.request(`/api/paint-shop/designs/${id}`, { method: "DELETE" })).status).toBe(204);
    for (const [path, method] of [["", "GET"], ["", "DELETE"], ["/chat", "GET"], ["/chat", "DELETE"]]) {
      const response = await app.request(`/api/paint-shop/designs/${id}${path}`, { method });
      expect([response.status, (await response.json() as { code: string }).code]).toEqual([404, "design_not_found"]);
    }
  });

  test("without the game, saved designs open and take a new base colour, but no new layer", async () => {
    const placed = (await sendChange(app, await newDesign(app), { type: "add_layer", layer: sponsor() })).body;
    const offline = withoutGame();
    expect(await readDesign(offline, placed.design.id)).toEqual(placed.design);
    expect(await sendChange(offline, placed.design, { type: "add_layer", layer: sponsor() }))
      .toMatchObject({ status: 503, body: { code: "car_unavailable", error: expect.stringContaining("Assetto Corsa EVO") } });
    const recoloured = await sendChange(offline, placed.design, { type: "update_layer", layerId: placed.layer!.id, patch: { color: "#ff0000" } });
    expect(recoloured).toMatchObject({ status: 200, body: { design: { revision: 2 }, layer: { color: "#ff0000" } } });
    expect((await sendChange(offline, recoloured.body.design, blue)).body.design.document.base.color).toBe("#1040c0");
    expect((await postJson(offline, "/designs", { carId: "box", name: "New" })).status).toBe(503);
  });

  test("a car without a paint slot is refused", async () => {
    const response = await postJson(app, "/designs", { carId: "unpaintable", name: "Golf" });
    expect([response.status, (await response.json() as { code: string }).code]).toEqual([422, "car_not_paintable"]);
  });

  test("a refused change leaves the design as it was", async () => {
    const { design, layer } = (await sendChange(app, await newDesign(app), { type: "add_layer", layer: sponsor() })).body;
    const refusals: [Record<string, unknown>, number, string][] = [
      [{ type: "update_layer", layerId: "missing", patch: { opacity: 0.5 } }, 404, "layer_not_found"],
      [{ type: "remove_layer", layerId: "missing" }, 404, "layer_not_found"],
      [{ type: "set_base_paint", base: { color: "blue", finish: "gloss" } }, 422, "invalid_change"],
      [{ type: "update_layer", layerId: layer!.id, patch: { shape: "ellipse" } }, 422, "invalid_change"],
      [{ type: "reorder_layers", layerIds: [] }, 422, "invalid_change"],
      [{ type: "reorder_layers", layerIds: [layer!.id, layer!.id] }, 422, "invalid_change"],
      [{ type: "add_layer", layer: sponsor({ x: 0.02, y: 0.98, width: 0.05, height: 0.05 }) }, 422, "misses_car"],
      [{ type: "add_layer", layer: { kind: "image", name: "Logo", assetId: "missing", placement: sponsor().placement } }, 404, "asset_not_found"],
    ];
    for (const [change, status, code] of refusals) expect(await sendChange(app, design, change)).toMatchObject({ status, body: { code } });
    expect(await readDesign(app, design.id)).toEqual(design);
  });

  test("a change made on an old revision gets the current design back", async () => {
    const opened = await newDesign(app);
    const current = (await sendChange(app, opened, blue)).body.design;
    const late = await sendChange(app, opened, { type: "set_base_paint", base: { color: "#c01010", finish: "matte" } });
    expect(late).toMatchObject({ status: 409, body: { code: "stale_revision" } });
    expect(late.body.design).toEqual(current);
    expect(await readDesign(app, opened.id)).toEqual(current);
  });

  test("of several changes sent together on one revision, exactly one is saved", async () => {
    const design = await newDesign(app);
    const results = await Promise.all(["#111111", "#222222", "#333333"].map(color =>
      sendChange(app, design, { type: "set_base_paint", base: { color, finish: "gloss" } })));
    expect(results.map(({ status }) => status).toSorted()).toEqual([200, 409, 409]);
    expect((await readDesign(app, design.id)).revision).toBe(1);
  });

  test("moving a layer keeps its rotation and mirror", async () => {
    const added = (await sendChange(app, await newDesign(app), { type: "add_layer", layer: sponsor({ rotation: 10, mirror: "readable" }) })).body;
    const moved = await sendChange(app, added.design, { type: "update_layer", layerId: added.layer!.id, patch: { placement: { x: 0.6 } } });
    expect(moved.body.layer!.placement).toEqual({ ...added.layer!.placement, x: 0.6 });
  });

  test("undo steps back through the changes one at a time and stops at the first document", async () => {
    let design = await newDesign(app);
    for (const change of [blue, { type: "add_layer", layer: sponsor() }]) design = (await sendChange(app, design, change)).body.design;
    design = (await sendChange(app, design, { type: "undo" })).body.design;
    expect(design).toMatchObject({ revision: 3, canUndo: true, document: { base: { color: "#1040c0" }, layers: [] } });
    design = (await sendChange(app, design, { type: "undo" })).body.design;
    expect(design).toMatchObject({ revision: 4, canUndo: false, document: { base: { color: "#ffffff" } } });
    expect(await sendChange(app, design, { type: "undo" })).toMatchObject({ status: 422, body: { code: "nothing_to_undo" } });
  });

  test("keeps fifty undo steps", async () => {
    let design = await newDesign(app);
    const shade = (step: number) => `#0000${step.toString(16).padStart(2, "0")}`;
    for (let step = 1; step <= 52; step++) design = (await sendChange(app, design, { type: "set_base_paint", base: { color: shade(step), finish: "gloss" } })).body.design;
    for (let step = 0; step < 50; step++) design = (await sendChange(app, design, { type: "undo" })).body.design;
    expect(design).toMatchObject({ canUndo: false, document: { base: { color: shade(2) } } });
  });

  test("warns when much of a layer hangs off the car, and when the livery sheet repeats areas", async () => {
    const hanging = await sendChange(app, await newDesign(app), { type: "add_layer", layer: sponsor({ y: 1, height: 1 }) });
    const { paintedPercent, clippedPercent, warnings } = hanging.body.feedback!;
    expect(paintedPercent).toBeGreaterThan(30);
    expect(paintedPercent).toBeLessThan(50);
    expect(clippedPercent).toBe(100 - paintedPercent);
    expect(warnings).toEqual(["mostly_off_body"]);
    const whole = await sendChange(app, await newDesign(app), { type: "add_layer", layer: sponsor() });
    expect(whole.body.feedback).toEqual({ paintedPercent: 100, clippedPercent: 0, warnings: [] });
    const repeating = await sendChange(app, await newDesign(app, "repeating"), { type: "add_layer", layer: sponsor() });
    expect(repeating).toMatchObject({ status: 200, body: { design: { revision: 1 }, feedback: { warnings: ["livery_repeats"] } } });
  });
});

describe("gallery pictures", () => {
  test("a picture comes back unchanged, and one of an older revision is ignored", async () => {
    const design = await newDesign(app);
    expect(await refusal(app.request(previewPath(design.id)))).toEqual([404, "design_not_found"]);

    const [newer, older, retaken] = [png(1024, 576), png(320, 180), png(640, 360)];
    for (const [picture, revision, kept] of [[newer, 2, newer], [older, 1, newer], [retaken, 2, retaken]] as const) {
      expect((await putPreview(design.id, picture, revision)).status).toBe(204);
      const stored = await app.request(previewPath(design.id));
      expect(stored.headers.get("Content-Type")).toBe("image/png");
      expect(stored.headers.get("Cache-Control")).toContain("immutable");
      expect(new Uint8Array(await stored.arrayBuffer())).toEqual(kept);
      expect(await gallery(design)).toEqual([summary(design, 2)]);
    }
  });

  test("refuses other files, pictures over 1 MB or 1024 pixels, and a missing file or revision", async () => {
    const design = await newDesign(app);
    const text = new TextEncoder().encode("not a picture");
    for (const file of [text, png(10, 10, PREVIEW_MAX_BYTES + 1), png(10, 10, 2 * PREVIEW_MAX_BYTES), png(1025, 10), png(10, 1025), undefined]) {
      expect(await refusal(putPreview(design.id, file))).toEqual([422, "unsupported_image"]);
    }
    expect(await refusal(putPreview(design.id, png(10, 10), "latest"))).toEqual([422, "invalid_change"]);
    expect(await gallery(design)).toEqual([summary(design, null)]);
  });

  test("deleting a design removes its picture, and a late one is not kept", async () => {
    const design = await newDesign(app);
    await putPreview(design.id, png(640, 360));
    expect((await app.request(`/api/paint-shop/designs/${design.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await refusal(app.request(previewPath(design.id)))).toEqual([404, "design_not_found"]);
    expect(await refusal(putPreview(design.id, png(640, 360), 1))).toEqual([404, "design_not_found"]);
    expect(await refusal(app.request(previewPath(design.id)))).toEqual([404, "design_not_found"]);
    expect(await gallery(design)).toEqual([]);
  });
});

describe("paint images", () => {
  test("an uploaded image comes back unchanged and can be placed", async () => {
    const bytes = png(640, 320);
    const response = await upload(bytes);
    expect(response.status).toBe(201);
    const { assetId, ...size } = await response.json() as { assetId: string; width: number; height: number };
    expect(size).toEqual({ width: 640, height: 320 });
    const stored = await app.request(`/api/paint-shop/assets/${assetId}`);
    expect(stored.headers.get("Content-Type")).toBe("image/png");
    expect(stored.headers.get("Cache-Control")).toContain("immutable");
    expect(new Uint8Array(await stored.arrayBuffer())).toEqual(bytes);
    const placed = await sendChange(app, await newDesign(app), { type: "add_layer", layer: { kind: "image", name: "Logo", assetId, placement: sponsor().placement } });
    expect(placed).toMatchObject({ status: 200, body: { layer: { assetId } } });
  });

  test("refuses other files, images over 8 MB or 8192 pixels and a request without a file", async () => {
    const empty = app.request("/api/paint-shop/assets", { method: "POST", body: new FormData() });
    const responses = [upload(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")), upload(png(10, 10, 8 * 1024 * 1024 + 1)), upload(png(10, 10, 9 * 1024 * 1024)), upload(png(8193, 10)), empty];
    for (const response of await Promise.all(responses)) {
      expect([response.status, (await response.json() as { code: string }).code]).toEqual([422, "unsupported_image"]);
    }
    expect((await app.request("/api/paint-shop/assets/missing")).status).toBe(404);
  });
});

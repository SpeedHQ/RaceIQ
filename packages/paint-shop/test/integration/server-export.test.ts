import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPORT_SHEETS, type ExportSheet, type PaintDesign, type PaintError, type SavedCarList } from "../../contracts";
import { readImage } from "../../server/image";
import { newDesign, sendChange, withGame } from "../support/paint-api";

const PLAIN = "content\\cars\\ks_box\\presets\\plain.visualcarpreset";
const RACE = "content\\cars\\ks_box\\presets\\race.visualcarpreset";
const ID = "460e6b2e-4317-5429-b04c-9d0f472c37ae";
const OTHER_ID = "49bffda1-e55b-bc32-fced-dfcdb3bf1483";
const OWN = `raceiq-${ID}`;
const SHEETS = Object.keys(EXPORT_SHEETS) as ExportSheet[];

let savedGames: string;
let liveries: string;
let app: ReturnType<typeof withGame>;

beforeEach(() => {
  savedGames = mkdtempSync(join(tmpdir(), "paint-export-"));
  liveries = join(savedGames, "ExternalLiveries");
  app = withGame({ savedGames, loadCarLivery: async () => ({ model: "ks_box", slots: ["EXT_SKIN", "EXT_SKIN_2"], presets: [PLAIN] }) });
});
afterEach(() => rmSync(savedGames, { recursive: true, force: true }));

function saveCar(id = ID, { model = "ks_box", preset = PLAIN, savedAt = "2026-05-01T10:00:00.000Z", profile = "driver" } = {}) {
  const folder = join(savedGames, "ProfileData", profile, "OpenData", "SavedCars");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${model}_${id}.carfinalstatewithconsumable`);
  writeFileSync(file, Buffer.concat([Buffer.from([0x0a, 0xff, 0x00, preset.length]), Buffer.from(preset), Buffer.from([0x12, 0x80])]));
  utimesSync(file, new Date(savedAt), new Date(savedAt));
}

function png(width: number, height = width, mark = 0) {
  const image = new Uint8Array(64).fill(mark, 24);
  image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(image.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return image;
}

type Sheets = Partial<Record<ExportSheet, Uint8Array<ArrayBuffer>>>;
const sheetsMarked = (mark: number): Sheets => Object.fromEntries(SHEETS.map((sheet, index) => [sheet, png(1024, 1024, mark + index)]));

async function exportDesign({ id, revision }: PaintDesign, sheets = sheetsMarked(1), savedCarId = ID) {
  const form = new FormData();
  form.set("savedCarId", savedCarId);
  form.set("revision", String(revision));
  for (const sheet of SHEETS) {
    const bytes = sheets[sheet];
    if (bytes) form.set(sheet, new File([bytes], "../../outside.png"));
  }
  const response = await app.request(`/api/paint-shop/designs/${id}/export`, { method: "POST", body: form });
  return { status: response.status, body: await response.json() as Partial<PaintError & { folder: string }> };
}

async function savedCars({ id }: PaintDesign) {
  const response = await app.request(`/api/paint-shop/designs/${id}/saved-cars`);
  return (await response.json() as SavedCarList).savedCars;
}

function addForeignLivery(folder: string, json: string) {
  mkdirSync(join(liveries, folder), { recursive: true });
  writeFileSync(join(liveries, folder, "external_livery.json"), json);
}

function expectExported(mark: number) {
  const folder = join(liveries, OWN);
  expect(readdirSync(folder).toSorted()).toEqual([...Object.values(EXPORT_SHEETS), "EXT_Skin_D.png", "external_livery.json"].toSorted());
  const written = sheetsMarked(mark);
  for (const sheet of SHEETS) expect(new Uint8Array(readFileSync(join(folder, EXPORT_SHEETS[sheet])))).toEqual(written[sheet]!);
  expect(readImage(readFileSync(join(folder, "EXT_Skin_D.png")))).toMatchObject({ mediaType: "image/png", width: 256, height: 256 });
}

const workFolders = () => readdirSync(savedGames).filter(name => name.startsWith("."));

describe("saved cars", () => {
  test("lists the design's cars from every profile, newest first", async () => {
    saveCar(ID, { savedAt: "2026-05-01T10:00:00.000Z" });
    saveCar(OTHER_ID.toUpperCase(), { model: "KS_Box", preset: RACE, savedAt: "2026-05-02T10:00:00.000Z", profile: "second" });
    saveCar("00000000-0000-0000-0000-000000000000", { model: "ks_box_evo" });
    saveCar("not-a-guid");
    writeFileSync(join(savedGames, "ProfileData", "notes.txt"), "");
    expect(await savedCars(await newDesign(app))).toEqual([
      { id: OTHER_ID, savedAt: "2026-05-02T10:00:00.000Z", takesLivery: false, otherLivery: null },
      { id: ID, savedAt: "2026-05-01T10:00:00.000Z", takesLivery: true, otherLivery: null },
    ]);
  });

  test("finds the preset whatever its letter case", async () => {
    saveCar(ID, { preset: PLAIN.toUpperCase() });
    expect(await savedCars(await newDesign(app))).toMatchObject([{ takesLivery: true }]);
  });

  test("without a saved car the list is empty and nothing is exported", async () => {
    const design = await newDesign(app);
    expect(await savedCars(design)).toEqual([]);
    expect(await exportDesign(design)).toMatchObject({ status: 404, body: { code: "saved_car_not_found" } });
    expect(readdirSync(savedGames)).toEqual([]);
  });

  test("names a livery from elsewhere that is made for the car, past unreadable ones", async () => {
    saveCar();
    addForeignLivery("broken", "{");
    addForeignLivery("empty", "null");
    addForeignLivery("another-car", JSON.stringify({ car_guid: OTHER_ID }));
    const design = await newDesign(app);
    expect((await exportDesign(design)).status).toBe(201);
    expect(await savedCars(design)).toMatchObject([{ id: ID, otherLivery: null }]);
    addForeignLivery("downloaded", `\uFEFF${JSON.stringify({ car_guid: ID.toUpperCase(), materials: [] })}`);
    expect(await savedCars(design)).toMatchObject([{ id: ID, otherLivery: "downloaded" }]);
  });

  test("reports a missing design and a missing game", async () => {
    const design = await newDesign(app);
    app = withGame({ savedGames, loadCarLivery: async () => undefined });
    const statuses = await Promise.all([design.id, "missing"].map(async id => {
      const response = await app.request(`/api/paint-shop/designs/${id}/saved-cars`);
      return [response.status, (await response.json() as PaintError).code];
    }));
    expect(statuses).toEqual([[503, "car_unavailable"], [404, "design_not_found"]]);
  });
});

describe("livery export", () => {
  test("writes the game's livery file and the four sheets unchanged", async () => {
    saveCar();
    expect(await exportDesign(await newDesign(app))).toEqual({ status: 201, body: { folder: OWN } });
    expectExported(1);
    const base = {
      base_color_replacement_texture_path: "EXT_Skin_C.png",
      roughness_replacement_texture_path: "EXT_Skin_R.png",
      metalness_replacement_texture_path: "EXT_Skin_M.png",
      clearcoat_replacement_texture_path: "EXT_Skin_CC.png",
    };
    expect(readFileSync(join(liveries, OWN, "external_livery.json")).toString("latin1")).toBe(JSON.stringify({
      car_guid: ID, materials: [{ batch_name: "EXT_SKIN", base, splat_map_replacement_texture_path: "EXT_Skin_D.png" }, { batch_name: "EXT_SKIN_2", base, splat_map_replacement_texture_path: "EXT_Skin_D.png" }],
    }));
    expect(workFolders()).toEqual([]);
  });

  test("a second export replaces its own livery and leaves another one for the same car alone", async () => {
    saveCar();
    const foreign = JSON.stringify({ car_guid: ID, materials: [] });
    addForeignLivery("downloaded", foreign);
    const design = await newDesign(app);
    await exportDesign(design, sheetsMarked(1));
    writeFileSync(join(liveries, OWN, "stale.png"), "");
    expect((await exportDesign(design, sheetsMarked(20))).status).toBe(201);
    expectExported(20);
    expect(readdirSync(liveries).toSorted()).toEqual(["downloaded", OWN]);
    expect(readdirSync(join(liveries, "downloaded"))).toEqual(["external_livery.json"]);
    expect(readFileSync(join(liveries, "downloaded", "external_livery.json"), "utf8")).toBe(foreign);
    expect(workFolders()).toEqual([]);
  });

  test("simultaneous exports for one saved car leave one complete livery", async () => {
    saveCar();
    const design = await newDesign(app);
    const results = await Promise.all([1, 20].map(mark => exportDesign(design, sheetsMarked(mark))));
    expect(results.map(({ status }) => status)).toEqual([201, 201]);
    expectExported(readFileSync(join(liveries, OWN, EXPORT_SHEETS.color))[24]!);
    expect(workFolders()).toEqual([]);
  });

  test("a failed replacement keeps the previous livery complete", async () => {
    saveCar();
    const design = await newDesign(app);
    await exportDesign(design, sheetsMarked(1));
    const rename = fs.rename;
    const failing = spyOn(fs, "rename").mockImplementation((from, to) =>
      String(from).endsWith(".tmp") ? Promise.reject(new Error(`Locked: ${String(to)}`)) : rename(from, to));
    const reported = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { status, body } = await exportDesign(design, sheetsMarked(20));
      expect([status, body.code]).toEqual([503, "export_failed"]);
      expect(JSON.stringify(body)).not.toContain(OWN);
      expect(reported).toHaveBeenCalled();
    } finally {
      failing.mockRestore();
      reported.mockRestore();
    }
    expectExported(1);
    expect(workFolders()).toEqual([]);
  });

  test("a livery that a cut off export moved away comes back, and its half-written files go", async () => {
    saveCar();
    const design = await newDesign(app);
    await exportDesign(design, sheetsMarked(1));
    await fs.rename(join(liveries, OWN), join(savedGames, `.${OWN}.old`));
    mkdirSync(join(savedGames, `.${OWN}.tmp`));
    await savedCars(design);
    expectExported(1);
    expect(workFolders()).toEqual([]);
  });

  test("a file in the place of the livery folder is kept and nothing is left behind", async () => {
    saveCar();
    mkdirSync(liveries);
    writeFileSync(join(liveries, OWN), "driver's file");
    const reported = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await exportDesign(await newDesign(app))).toMatchObject({ status: 503, body: { code: "export_failed" } });
    } finally {
      reported.mockRestore();
    }
    expect(readFileSync(join(liveries, OWN), "utf8")).toBe("driver's file");
    expect(workFolders()).toEqual([]);
  });

  test("refuses a car that shows no livery, one of another model and an id that is a path", async () => {
    saveCar(ID, { preset: RACE });
    saveCar(OTHER_ID, { model: "ks_bax" });
    const design = await newDesign(app);
    expect(await exportDesign(design)).toMatchObject({ status: 422, body: { code: "car_takes_no_livery" } });
    for (const id of [OTHER_ID, "../../escape", ""]) {
      expect(await exportDesign(design, sheetsMarked(1), id)).toMatchObject({ status: 404, body: { code: "saved_car_not_found" } });
    }
    expect(existsSync(liveries)).toBe(false);
  });

  test("an export of an old revision gets the current design back", async () => {
    saveCar();
    const opened = await newDesign(app);
    const current = (await sendChange(app, opened, { type: "set_base_paint", base: { color: "#1040c0", finish: "matte" } })).body.design;
    expect(await exportDesign(opened)).toMatchObject({ status: 409, body: { code: "stale_revision", design: current } });
    expect(existsSync(liveries)).toBe(false);
  });

  test("refuses sheets the game cannot load", async () => {
    saveCar();
    const design = await newDesign(app);
    const good = sheetsMarked(1);
    const webp = new Uint8Array(30);
    webp.set(new TextEncoder().encode("RIFF____WEBPVP8X"));
    webp.set([0xff, 0x03, 0x00, 0xff, 0x03, 0x00], 24);
    const refused: Sheets[] = [
      { ...good, clearcoat: undefined },
      { ...good, roughness: new TextEncoder().encode("not an image") },
      { ...good, roughness: webp },
      { ...good, metalness: png(1024, 512) },
      { ...good, metalness: png(2048) },
      ...[128, 1000, 8192].map(side => Object.fromEntries(SHEETS.map(sheet => [sheet, png(side)]))),
    ];
    for (const sheets of refused) expect(await exportDesign(design, sheets)).toMatchObject({ status: 422, body: { code: "unsupported_image" } });
    expect(existsSync(liveries)).toBe(false);
  });
});

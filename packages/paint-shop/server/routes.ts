import { zValidator } from "@hono/zod-validator";
import { Effect } from "effect";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { ChangeRequestSchema, CreateDesignSchema, EXPORT_SHEETS, PREVIEW_MAX_BYTES, PREVIEW_MAX_SIDE, type ExportSheet, type PaintError, type PaintErrorCode } from "../contracts";
import { paintShopAgent, type PaintShopAgent } from "./agent/paint-shop-agent";
import type { CarLiveryLoader } from "./car-livery";
import { deletePaintChat, isAnswering, PaintChatBody, readPaintChat, sendPaintChat } from "./chat";
import type { PaintFailure } from "./failure";
import { readImage } from "./image";
import { createLiveryExport, MAX_EXPORT_BYTES, readLiverySheets } from "./livery-export";
import { createPaintShop } from "./paint-shop";
import type { CarGlbLoader } from "./painted-car";
import { insertAsset, listDesigns, readAsset, readDesign, readPreview, removeDesign, savePreview } from "./store";

const DESIGNS = "/api/paint-shop/designs";
const ASSETS = "/api/paint-shop/assets";
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Room for the multipart headers around an image. */
const MULTIPART_HEADROOM = 64 * 1024;

const STATUS = {
  design_not_found: 404, layer_not_found: 404, asset_not_found: 404, saved_car_not_found: 404,
  stale_revision: 409,
  misses_car: 422, invalid_change: 422, nothing_to_undo: 422, car_not_paintable: 422, unsupported_image: 422,
  car_takes_no_livery: 422,
  car_unavailable: 503, export_failed: 503,
} as const satisfies Record<PaintErrorCode, number>;

const refused = (c: Context) => ({ code, message, design }: PaintFailure) =>
  c.json<PaintError, (typeof STATUS)[PaintErrorCode]>({ error: message, code, ...(design && { design }) }, STATUS[code]);

const unsupportedImage = (c: Context) =>
  c.json<PaintError, 422>({ error: "Use a PNG, JPEG or WebP image of 8 MB at most.", code: "unsupported_image" }, 422);

const unsupportedPreview = (c: Context) =>
  c.json<PaintError, 422>({ error: "Use a PNG, JPEG or WebP picture of 1 MB and 1024 pixels a side at most.", code: "unsupported_image" }, 422);

const unsupportedSheets = (c: Context) =>
  c.json<PaintError, 422>({ error: "Send four square PNG images of one size, 256 to 4096 pixels a side and 32 MB each at most.", code: "unsupported_image" }, 422);

const sendImage = (c: Context) => ({ bytes, mediaType }: { bytes: Uint8Array; mediaType: string }) =>
  c.body(new Uint8Array(bytes), 200, {
    "Content-Type": mediaType, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
  });

type Checked = { success: true } | { success: false; error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } };

function invalid(result: Checked, c: Context) {
  if (result.success) return;
  const error = result.error.issues.map(({ path, message }) => path.length ? `${path.join(".")}: ${message}` : message).join("; ");
  return c.json<PaintError, 422>({ error, code: "invalid_change" }, 422);
}

const DesignParam = zValidator("param", z.object({ id: z.string().min(1).max(200) }));

const FormRevision = z.string().regex(/^\d{1,15}$/).transform(Number);

const PreviewForm = z.object({ file: z.instanceof(File), revision: FormRevision });

const ExportForm = z.object({
  savedCarId: z.string(),
  revision: FormRevision,
  ...({
    color: z.instanceof(File), roughness: z.instanceof(File), metalness: z.instanceof(File), clearcoat: z.instanceof(File),
  } satisfies Record<ExportSheet, z.ZodType<File>>),
});

type PaintShopOverrides = Partial<{ loadCarGlb: CarGlbLoader; loadCarLivery: CarLiveryLoader; savedGames: string; agent: PaintShopAgent; loadSettings: typeof loadSettings }>;

export function createPaintShopRoutes(overrides: PaintShopOverrides = {}) {
  const shop = createPaintShop(overrides.loadCarGlb);
  const liveries = createLiveryExport(overrides.loadCarLivery, overrides.savedGames);
  const chat = { shop, agent: overrides.agent ?? paintShopAgent, loadSettings: overrides.loadSettings ?? loadSettings };

  return new Hono()
    .get("/api/paint-shop/gallery", async c => c.json({ designs: await Effect.runPromise(listDesigns()) }))
    .post(DESIGNS, zValidator("json", CreateDesignSchema, invalid), c => {
      const { carId, name } = c.req.valid("json");
      return Effect.runPromise(shop.createDesign(carId, name).pipe(Effect.match({ onSuccess: design => c.json(design, 201), onFailure: refused(c) })));
    })
    .get(`${DESIGNS}/:id`, DesignParam, c =>
      Effect.runPromise(readDesign(c.req.valid("param").id).pipe(Effect.match({ onSuccess: ({ design }) => c.json(design, 200), onFailure: refused(c) }))))
    .delete(`${DESIGNS}/:id`, DesignParam, c => {
      const { id } = c.req.valid("param");
      return Effect.runPromise(removeDesign(id).pipe(
        Effect.tap(() => Effect.option(deletePaintChat(id))),
        Effect.match({ onSuccess: () => c.body(null, 204), onFailure: refused(c) }),
      ));
    })
    .put(`${DESIGNS}/:id/preview`, DesignParam, bodyLimit({ maxSize: PREVIEW_MAX_BYTES + MULTIPART_HEADROOM, onError: unsupportedPreview }), zValidator("form", PreviewForm, (result, c) => {
      if (!result.success && result.error.issues.some(({ path }) => path[0] === "file")) return unsupportedPreview(c);
      return invalid(result, c);
    }), async c => {
      const { file, revision } = c.req.valid("form");
      if (file.size > PREVIEW_MAX_BYTES) return unsupportedPreview(c);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const image = readImage(bytes);
      if (!image || Math.max(image.width, image.height) > PREVIEW_MAX_SIDE) return unsupportedPreview(c);
      return Effect.runPromise(savePreview(c.req.valid("param").id, revision, bytes, image).pipe(
        Effect.match({ onSuccess: () => c.body(null, 204), onFailure: refused(c) }),
      ));
    })
    .get(`${DESIGNS}/:id/preview`, DesignParam, c =>
      Effect.runPromise(readPreview(c.req.valid("param").id).pipe(Effect.match({ onSuccess: sendImage(c), onFailure: refused(c) }))))
    .post(`${DESIGNS}/:id/changes`, DesignParam, zValidator("json", ChangeRequestSchema, invalid), c => {
      const { baseRevision, change } = c.req.valid("json");
      return Effect.runPromise(shop.change(c.req.valid("param").id, change, baseRevision).pipe(
        Effect.match({ onSuccess: result => c.json(result, 200), onFailure: refused(c) }),
      ));
    })
    .post(ASSETS, bodyLimit({ maxSize: MAX_IMAGE_BYTES + MULTIPART_HEADROOM, onError: unsupportedImage }), zValidator("form", z.object({ file: z.instanceof(File) }), (result, c) => {
      if (!result.success) return unsupportedImage(c);
    }), async c => {
      const { file } = c.req.valid("form");
      if (file.size > MAX_IMAGE_BYTES) return unsupportedImage(c);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const image = readImage(bytes);
      return image ? c.json(await Effect.runPromise(insertAsset(bytes, image)), 201) : unsupportedImage(c);
    })
    .get(`${ASSETS}/:id`, DesignParam, c =>
      Effect.runPromise(readAsset(c.req.valid("param").id).pipe(Effect.match({ onSuccess: sendImage(c), onFailure: refused(c) }))))
    .get(`${DESIGNS}/:id/saved-cars`, DesignParam, c =>
      Effect.runPromise(liveries.savedCars(c.req.valid("param").id).pipe(Effect.match({ onSuccess: savedCars => c.json({ savedCars }, 200), onFailure: refused(c) }))))
    .post(`${DESIGNS}/:id/export`, DesignParam, bodyLimit({ maxSize: MAX_EXPORT_BYTES, onError: unsupportedSheets }), zValidator("form", ExportForm, (result, c) => {
      if (!result.success && result.error.issues.some(({ path }) => String(path[0]) in EXPORT_SHEETS)) return unsupportedSheets(c);
      return invalid(result, c);
    }), async c => {
      const { savedCarId, revision, ...files } = c.req.valid("form");
      const sheets = await readLiverySheets(files);
      if (!sheets) return unsupportedSheets(c);
      return Effect.runPromise(liveries.exportDesign(c.req.valid("param").id, { savedCarId, revision, sheets }).pipe(
        Effect.match({ onSuccess: result => c.json(result, 201), onFailure: refused(c) }),
      ));
    })
    .get(`${DESIGNS}/:id/chat`, DesignParam, c => {
      const { id } = c.req.valid("param");
      return Effect.runPromise(readDesign(id).pipe(
        Effect.andThen(readPaintChat(id)),
        Effect.match({ onSuccess: messages => c.json({ messages, answering: isAnswering(id) }, 200), onFailure: refused(c) }),
      ));
    })
    .post(`${DESIGNS}/:id/chat`, DesignParam, zValidator("json", PaintChatBody, invalid), c =>
      Effect.runPromise(readDesign(c.req.valid("param").id).pipe(Effect.matchEffect({
        onSuccess: ({ design }) => sendPaintChat(c, design, c.req.valid("json"), chat),
        onFailure: failure => Effect.succeed(refused(c)(failure)),
      }))))
    .delete(`${DESIGNS}/:id/chat`, DesignParam, c => {
      const { id } = c.req.valid("param");
      return Effect.runPromise(readDesign(id).pipe(Effect.matchEffect({
        onSuccess: () => deletePaintChat(id).pipe(Effect.match({
          onSuccess: () => c.json({ ok: true }, 200),
          onFailure: () => c.json({ error: "Could not clear chat history. Retry." }, 500),
        })),
        onFailure: failure => Effect.succeed(refused(c)(failure)),
      })));
    });
}

export type PaintShopRoutes = ReturnType<typeof createPaintShopRoutes>;

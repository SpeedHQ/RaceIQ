import { and, desc, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { db } from "@raceiq/db";
import { paintAssets, paintDesigns } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { PaintDocumentSchema, type PaintDesign, type PaintDocument } from "../contracts";
import type { PaintImage } from "./image";
import { PaintFailure } from "./failure";

const BLANK: PaintDocument = { base: { color: "#ffffff", finish: "gloss" }, layers: [] };

/** A document with the ones it replaced, oldest first. */
export interface PaintHistory {
  document: PaintDocument;
  undo: PaintDocument[];
}

interface StoredDesign extends PaintHistory {
  design: PaintDesign;
}

function storedDesign(row: typeof paintDesigns.$inferSelect): StoredDesign {
  const document = PaintDocumentSchema.parse(JSON.parse(row.document));
  const undo = PaintDocumentSchema.array().parse(JSON.parse(row.undo));
  const { id, carId, name, revision, updatedAt } = row;
  return { document, undo, design: { id, carId, name, revision, canUndo: undo.length > 0, document, updatedAt } };
}

const write = <T>(operation: () => Promise<T>) => Effect.promise(() => withDatabaseWrite(operation, undefined, "paint-shop.write"));

export const listDesigns = (carId: string) => Effect.promise(async () =>
  (await db.select().from(paintDesigns).where(eq(paintDesigns.carId, carId))
    .orderBy(desc(paintDesigns.updatedAt), desc(sql`rowid`))).map(row => storedDesign(row).design));

export const readDesign = (id: string) => Effect.gen(function* () {
  const [row] = yield* Effect.promise(async () => db.select().from(paintDesigns).where(eq(paintDesigns.id, id)));
  if (!row) return yield* new PaintFailure({ code: "design_not_found", message: "This design no longer exists." });
  return storedDesign(row);
});

export const insertDesign = (carId: string, name: string) => Effect.gen(function* () {
  const [row] = yield* write(async () => db.insert(paintDesigns).values({
    id: crypto.randomUUID(), carId, name, revision: 0,
    document: JSON.stringify(BLANK), undo: "[]", updatedAt: new Date().toISOString(),
  }).returning());
  return storedDesign(row!).design;
});

export const staleRevision = (design: PaintDesign) =>
  new PaintFailure({ code: "stale_revision", message: "The design changed in the meantime.", design });

/** Saves `next` only while the design is still at the revision `current` was read at. */
export const saveRevision = ({ design: { id, revision } }: StoredDesign, next: PaintHistory) => Effect.gen(function* () {
  const [row] = yield* write(async () => db.update(paintDesigns).set({
    revision: revision + 1,
    document: JSON.stringify(next.document), undo: JSON.stringify(next.undo), updatedAt: new Date().toISOString(),
  }).where(and(eq(paintDesigns.id, id), eq(paintDesigns.revision, revision))).returning());
  if (row) return storedDesign(row).design;
  return yield* staleRevision((yield* readDesign(id)).design);
});

export const removeDesign = (id: string) => Effect.gen(function* () {
  const removed = yield* write(async () => db.delete(paintDesigns).where(eq(paintDesigns.id, id)).returning({ id: paintDesigns.id }));
  if (!removed.length) return yield* new PaintFailure({ code: "design_not_found", message: "This design no longer exists." });
});

export const insertAsset = (bytes: Uint8Array, { mediaType, width, height }: PaintImage) => Effect.gen(function* () {
  const id = crypto.randomUUID();
  yield* write(async () => db.insert(paintAssets).values({
    id, mediaType, width, height, bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), createdAt: new Date().toISOString(),
  }));
  return { assetId: id, width, height };
});

const assetNotFound = () => new PaintFailure({ code: "asset_not_found", message: "This image no longer exists. Upload it again." });

export const requireAsset = (id: string) => Effect.gen(function* () {
  const found = yield* Effect.promise(async () => db.select({ id: paintAssets.id }).from(paintAssets).where(eq(paintAssets.id, id)));
  if (!found.length) return yield* assetNotFound();
});

export const readAsset = (id: string) => Effect.gen(function* () {
  const [row] = yield* Effect.promise(async () =>
    db.select({ mediaType: paintAssets.mediaType, bytes: paintAssets.bytes }).from(paintAssets).where(eq(paintAssets.id, id)));
  return row ?? (yield* assetNotFound());
});

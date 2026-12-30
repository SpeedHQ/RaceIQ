import { answerRequests } from "@raceiq/test-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSVM, type SvmDocument, type SvmEdit, writeSVM } from "@raceiq/game-lmu-metadata/setups/svm";
import type { LmuSetupContent, LmuSetupFile, LmuSetupListing } from "../../ui/queries/lmu-setups";
import { failure } from "./setups-page";

export const lmuFixture = new Uint8Array(readFileSync(join(import.meta.dirname, "../../../game-lmu-metadata/test/fixtures/SECTORFLOW_DRY_LMP3DKR_FUJ_0904_V2_Q.svm")));

export function lmuDocument(bytes: Uint8Array): SvmDocument {
  const parsed = parseSVM(bytes);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.document;
}

export const lmuCar = lmuDocument(lmuFixture);

/** An LMU setups folder in memory: it lists, reads and saves like the server, and refuses a name that is taken. */
export class LmuSetupApi {
  static install(...args: ConstructorParameters<typeof LmuSetupApi>): LmuSetupApi {
    return new LmuSetupApi(...args);
  }

  baseDir: string | null = "C:/LMU/UserData/player/Settings";
  tracks: LmuSetupListing["tracks"] = [];
  refuseSave: string | null = null;
  /** Paths whose content waits for a promise, and those already answered. */
  readonly slow = new Map<string, Promise<void>>();
  readonly answered: string[] = [];
  readonly files = new Map<string, Uint8Array>();
  readonly calls = answerRequests({
    "GET /api/lmu/setups": () => ({ baseDir: this.baseDir, tracks: this.tracks, files: this.listed(), error: null }),
    "GET /api/lmu/setup-content": async ({ search }) => {
      const path = search.get("path")!;
      await this.slow.get(path);
      this.answered.push(path);
      return this.content(path);
    },
    "POST /api/lmu/save-setup": ({ body }) => this.save(body as never),
    "POST /api/experiments": () => ({ id: 9, headVersionId: 1 }),
  });

  constructor(...paths: string[]) { for (const path of paths) this.files.set(path, lmuFixture); }

  get saves() { return this.calls.filter(({ path }) => path === "/api/lmu/save-setup").map(({ body }) => body!); }

  private listed(): LmuSetupFile[] {
    if (!this.baseDir) return [];
    return [...this.files.keys()].map((path) => {
      const trackFolder = path.split("/").slice(0, -1).join("/");
      return { path, fileName: path.split("/").at(-1)!, trackFolder, trackId: null, trackName: trackFolder, carId: lmuCar.carId, carName: lmuCar.carName, className: lmuCar.className, error: null };
    });
  }

  private content(path: string): LmuSetupContent | Response {
    const bytes = this.files.get(path);
    if (!bytes) return failure(404, "Setup not found");
    return { path, fileName: path.split("/").at(-1)!, contentBase64: Buffer.from(bytes).toString("base64"), sha256: String(Bun.hash(bytes)) };
  }

  private save({ source, fileName, edits }: { source: { kind: "file"; path: string } | { kind: "upload"; contentBase64: string; trackFolder: string }; fileName: string; edits: SvmEdit[] }) {
    if (this.refuseSave) return failure(409, this.refuseSave);
    const folder = source.kind === "file" ? source.path.split("/").slice(0, -1).join("/") : source.trackFolder;
    const path = folder ? `${folder}/${fileName}` : fileName;
    if (this.files.has(path)) return failure(409, "A setup with this name already exists");
    const bytes = source.kind === "file" ? this.files.get(source.path)! : new Uint8Array(Buffer.from(source.contentBase64, "base64"));
    this.files.set(path, writeSVM(lmuDocument(bytes), edits));
    return this.content(path);
  }
}

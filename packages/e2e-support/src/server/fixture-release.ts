import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import type { GameId } from "@raceiq/shared/games/ids";
import { gamePackArchiveName, gamePackTag, type GamePackDescriptor, type GamePackInfo } from "@raceiq/shared/platform/runtime/asset-packs";

type PackFiles = Record<string, string | Uint8Array>;

/** How the release answers a request for one pack. */
type PackDelivery = "good" | "truncated" | "corrupt" | "missing" | "dropped";

type ReleaseContent = Partial<Record<GameId, PackFiles>>;

export interface FixtureRelease {
  /** The first release, which is also the oldest one the server accepts. */
  version: string;
  /** Points a server at these releases instead of GitHub. */
  env: Record<string, string>;
  /** Names of the requested zips, in request order. */
  requests: string[];
  /** Other requests in order: `latest`, or `<tag>/<file>.json`. */
  metadataRequests: string[];
  /** Zips whose connection the app closed before the last byte. */
  closedEarly: string[];
  /** Adds a newer release. Games that `content` leaves out keep their previous zip and content version. */
  publish(version: string, content: ReleaseContent): void;
  deliver(gameId: GameId, delivery: PackDelivery): void;
  /** Sends half of each pack until the returned function runs. */
  hold(gameId: GameId): () => void;
  /** Refuses connections until `goOnline`. */
  goOffline(): Promise<void>;
  goOnline(): Promise<void>;
  close(): Promise<void>;
}

/** A zip without compression. `Bun.Archive` is not available here because Playwright runs in Node, and it refuses unsafe names. */
function storedZip(files: PackFiles): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = Buffer.from(path);
    const body = Buffer.from(content);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x21, 8);
    common.writeUInt32LE(crc32(body), 10);
    common.writeUInt32LE(body.length, 14);
    common.writeUInt32LE(body.length, 18);
    common.writeUInt16LE(name.length, 22);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    common.copy(directory, 6);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, name);
    local.push(Buffer.from("PK\x03\x04", "latin1"), common, name, body);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const count = Object.keys(files).length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

function send(response: ServerResponse, body: Buffer): void {
  response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": body.length }).end(body);
}

/** Sends the second half of a good pack only after `held`. */
async function sendPack(response: ServerResponse, zip: Buffer, delivery: PackDelivery, held: Promise<void> | undefined): Promise<void> {
  const half = zip.subarray(0, zip.length >> 1);
  if (delivery === "missing") {
    response.writeHead(404).end();
    return;
  }
  if (delivery === "truncated") return send(response, half);
  if (delivery === "corrupt") {
    const damaged = Buffer.from(zip);
    damaged[damaged.length >> 1]! ^= 0xff;
    return send(response, damaged);
  }
  response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": zip.length });
  if (delivery === "dropped") {
    response.write(half, () => response.destroy());
    return;
  }
  response.write(half);
  await held;
  response.end(zip.subarray(half.length));
}

function packOf(gameId: GameId, version: string, files: PackFiles): { zip: Buffer; info: GamePackInfo } {
  const zip = storedZip(files);
  return {
    zip,
    info: {
      gameId, packageVersion: version, contentVersion: version, bytes: zip.length,
      unpackedBytes: Object.values(files).reduce((total, body) => total + Buffer.byteLength(body), 0),
      entries: Object.keys(files).length,
      sha256: createHash("sha256").update(zip).digest("hex"),
    },
  };
}

const FIRST_VERSION = "1.0.0";

/** Serves small asset packs over HTTP the way the GitHub releases of the pack repository do. The descriptor is written to `directory`. */
export async function startFixtureRelease(directory: string, content: ReleaseContent): Promise<FixtureRelease> {
  await mkdir(directory, { recursive: true });
  const descriptorFile = join(directory, "asset-packs.json");
  await writeFile(descriptorFile, JSON.stringify({ packageVersion: FIRST_VERSION, sourceCommit: "0".repeat(40) } satisfies GamePackDescriptor));

  /** Keyed by `<tag>/<file>`. */
  const archives = new Map<string, { gameId: GameId; file: string; zip: Buffer }>();
  const metadata = new Map<string, string>();
  const newest = new Map<GameId, ReturnType<typeof packOf>>();
  let latestTag = "";
  function publish(version: string, changed: ReleaseContent): void {
    for (const [gameId, files] of Object.entries(changed) as [GameId, PackFiles][]) newest.set(gameId, packOf(gameId, version, files));
    latestTag = gamePackTag(version);
    for (const [gameId, { zip, info }] of newest) {
      const file = gamePackArchiveName(gameId, version);
      archives.set(`${latestTag}/${file}`, { gameId, file, zip });
      metadata.set(`${latestTag}/${file.replace(/\.zip$/, ".json")}`, JSON.stringify({ ...info, packageVersion: version }));
    }
  }
  publish(FIRST_VERSION, content);

  const requests: string[] = [];
  const metadataRequests: string[] = [];
  const closedEarly: string[] = [];
  const deliveries = new Map<GameId, PackDelivery>();
  const held = new Map<GameId, Promise<void>>();

  function sendMetadata(path: string, response: ServerResponse): void {
    metadataRequests.push(path);
    const body = metadata.get(path);
    if (path === "latest") response.writeHead(302, { Location: `/tag/${latestTag}` }).end();
    else if (body) response.writeHead(200, { "Content-Type": "application/json" }).end(body);
    else response.writeHead(404).end();
  }

  const server = createServer(async (request, response) => {
    const path = (request.url ?? "").replace(/^\/(download\/)?/, "");
    if (!path.endsWith(".zip")) return sendMetadata(path, response);
    const archive = archives.get(path);
    const file = archive?.file ?? path;
    requests.push(file);
    response.on("close", () => { if (!response.writableFinished) closedEarly.push(file); });
    if (!archive) return response.writeHead(404).end();
    return sendPack(response, archive.zip, deliveries.get(archive.gameId) ?? "good", held.get(archive.gameId));
  });
  async function listen(port: number): Promise<number> {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    return (server.address() as AddressInfo).port;
  }
  async function stopListening(): Promise<void> {
    if (!server.listening) return;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  const port = await listen(0);

  return {
    version: FIRST_VERSION,
    env: { RACEIQ_ASSET_PACK_MANIFEST: descriptorFile, RACEIQ_ASSET_PACK_BASE_URL: `http://127.0.0.1:${port}` },
    requests,
    metadataRequests,
    closedEarly,
    publish,
    deliver: (gameId, delivery) => { deliveries.set(gameId, delivery); },
    hold(gameId) {
      const { promise, resolve: release } = Promise.withResolvers<void>();
      held.set(gameId, promise);
      return release;
    },
    goOffline: stopListening,
    async goOnline() { await listen(port); },
    close: stopListening,
  };
}

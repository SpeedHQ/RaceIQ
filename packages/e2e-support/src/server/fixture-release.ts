import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { crc32 } from "node:zlib";
import type { GameId } from "@raceiq/shared/games/ids";

type PackFiles = Record<string, string | Uint8Array>;

/** How the release answers a request for one pack. */
type PackDelivery = "good" | "truncated" | "corrupt" | "missing" | "dropped";

export interface FixtureRelease {
  version: string;
  /** Points a server at this release instead of GitHub. */
  env: Record<string, string>;
  /** File names in request order. */
  requests: string[];
  /** Files whose connection the app closed before the last byte. */
  closedEarly: string[];
  deliver(gameId: GameId, delivery: PackDelivery): void;
  /** Sends half of each pack until the returned function runs. */
  hold(gameId: GameId): () => void;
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

/** Serves small asset packs over HTTP the way a GitHub release does. The manifest is written to `directory`. */
export async function startFixtureRelease(directory: string, content: Partial<Record<GameId, PackFiles>>): Promise<FixtureRelease> {
  const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../package.json"), "utf8")) as { version: string };
  const zips = new Map(Object.entries(content).map(([gameId, files]) => [`${gameId}-pack.zip`, storedZip(files)]));
  const packs = Object.entries(content).map(([gameId, files]) => {
    const file = `${gameId}-pack.zip`;
    const zip = zips.get(file)!;
    return {
      gameId, file, bytes: zip.length,
      unpackedBytes: Object.values(files).reduce((total, body) => total + Buffer.byteLength(body), 0),
      entries: Object.keys(files).length,
      sha256: createHash("sha256").update(zip).digest("hex"),
    };
  });
  await mkdir(directory, { recursive: true });
  const manifestFile = join(directory, "asset-packs.json");
  await writeFile(manifestFile, JSON.stringify({ schemaVersion: 1, version, packs }));

  const requests: string[] = [];
  const closedEarly: string[] = [];
  const deliveries = new Map<string, PackDelivery>();
  const held = new Map<string, Promise<void>>();

  const server = createServer(async (request, response) => {
    const file = (request.url ?? "").slice(1);
    requests.push(file);
    response.on("close", () => { if (!response.writableFinished) closedEarly.push(file); });
    const zip = zips.get(file);
    const delivery = deliveries.get(file) ?? "good";
    if (!zip || delivery === "missing") return response.writeHead(404).end();
    const half = zip.subarray(0, zip.length >> 1);
    if (delivery === "truncated") return send(response, half);
    if (delivery === "corrupt") {
      const damaged = Buffer.from(zip);
      damaged[damaged.length >> 1]! ^= 0xff;
      return send(response, damaged);
    }
    response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": zip.length });
    if (delivery === "dropped") return response.write(half, () => response.destroy());
    response.write(half);
    await held.get(file);
    response.end(zip.subarray(half.length));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port for the fixture release");

  return {
    version,
    env: { RACEIQ_ASSET_PACK_MANIFEST: manifestFile, RACEIQ_ASSET_PACK_BASE_URL: `http://127.0.0.1:${address.port}` },
    requests,
    closedEarly,
    deliver: (gameId, delivery) => { deliveries.set(`${gameId}-pack.zip`, delivery); },
    hold(gameId) {
      const { promise, resolve: release } = Promise.withResolvers<void>();
      held.set(`${gameId}-pack.zip`, promise);
      return release;
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}

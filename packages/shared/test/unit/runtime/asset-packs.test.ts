import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { carImageOwner } from "../../../games/car-image-owner";
import { createAssetPackResolver, olderPackVersions, parseAssetPackManifest, type AssetPackManifest } from "../../../platform/runtime/asset-packs";

const pack = (gameId: AssetPackManifest["packs"][number]["gameId"]) => ({ gameId, file: `${gameId}-pack.zip`, bytes: 10, unpackedBytes: 20, entries: 1, sha256: "a".repeat(64) });
const manifest: AssetPackManifest = { schemaVersion: 1, version: "0.10.0", packs: [pack("lmu"), pack("acc")] };

/** A disk that holds exactly `files`; tests may add more later. */
function resolverWith(files: string[], packs: AssetPackManifest | null = manifest) {
  const paths = files.map((file) => join("packs", file));
  const resolver = createAssetPackResolver(() => packs, "packs", {
    exists: (path) => paths.some((file) => file === path || file.startsWith(join(path, "/"))),
    folders: (path) => [...new Set(paths.filter((file) => file.startsWith(join(path, "/"))).map((file) => file.slice(join(path, "/").length).split(/[\\/]/)[0]!))],
  });
  return { resolver, add: (file: string) => { paths.push(join("packs", file)); } };
}

describe("asset pack files", () => {
  test("the current version wins over an older one, and the newest older one serves until then", () => {
    const { resolver, add } = resolverWith(["lmu/0.9.0/data/a.svg", "lmu/0.8.1/data/a.svg"]);
    expect(resolver.isGamePackReady("lmu")).toBe(false);
    expect(resolver.gamePackFile("lmu", "a.svg")).toBe(join("packs", "lmu/0.9.0/data/a.svg"));

    add("lmu/0.10.0/data/a.svg");

    expect(resolver.isGamePackReady("lmu")).toBe(true);
    expect(resolver.gamePackFile("lmu", "a.svg")).toBe(join("packs", "lmu/0.10.0/data/a.svg"));
  });

  test("a file the installed pack lacks is missing", () => {
    expect(resolverWith(["lmu/0.9.0/data/a.svg"]).resolver.gamePackFile("lmu", "new.svg")).toBeNull();
  });

  test("a track that only another game's pack borrowed is found there", () => {
    const { resolver } = resolverWith(["lmu/0.10.0/borrowed/acc/tracks/spa.track.svg"]);
    expect(resolver.gameTrackSvgFile("acc", "spa")).toBe(join("packs", "lmu/0.10.0/borrowed/acc/tracks/spa.track.svg"));
    expect(resolver.gameTrackSvgFile("acc", "monza")).toBeNull();
  });

  test("the game's own track file wins over a borrowed copy", () => {
    const { resolver } = resolverWith(["lmu/0.10.0/borrowed/acc/tracks/spa.track.svg", "acc/0.10.0/data/tracks/spa.track.svg"]);
    expect(resolver.gameTrackSvgFile("acc", "spa")).toBe(join("packs", "acc/0.10.0/data/tracks/spa.track.svg"));
  });

  test("a bundled build reads the files beside the app", () => {
    const bundled = resolve("assets/a.svg");
    const resolver = createAssetPackResolver(() => null, "packs", { exists: (path) => path === bundled, folders: () => [] });
    expect(resolver.gamePackFile("lmu", "a.svg", "assets")).toBe(bundled);
    expect(resolver.isGamePackReady("lmu")).toBe(true);
  });

  test("a missing result is looked up again once a pack arrives", () => {
    const { resolver, add } = resolverWith([]);
    const cache = resolver.createPackCache<string, string>("lmu");
    const load = () => resolver.gamePackFile("lmu", "a.svg");
    expect(cache.resolve("a", load)).toBeNull();
    add("lmu/0.9.0/data/a.svg");
    expect(cache.resolve("a", load)).toBe(join("packs", "lmu/0.9.0/data/a.svg"));
    add("lmu/0.10.0/data/a.svg");
    expect(cache.resolve("a", load)).toBe(join("packs", "lmu/0.10.0/data/a.svg"));
  });
});

test("older versions compare by number and ignore other folders", () => {
  expect(olderPackVersions(["0.9.0", "0.11.0", "0.10.0", "0.2.12", "notes"], "0.10.0")).toEqual(["0.9.0", "0.2.12"]);
});

test.each([
  ["another app version", { ...manifest, version: "0.9.0" }],
  ["an unknown schema", { ...manifest, schemaVersion: 2 }],
  ["an unknown game", { ...manifest, packs: [{ ...pack("lmu"), gameId: "other" }] }],
  ["a file outside the release", { ...manifest, packs: [{ ...pack("lmu"), file: "../lmu-pack.zip" }] }],
  ["a bad hash", { ...manifest, packs: [{ ...pack("lmu"), sha256: "abc" }] }],
])("a manifest with %s is refused", (_, content) => {
  expect(() => parseAssetPackManifest(JSON.stringify(content), "0.10.0")).toThrow();
});

test.each([
  ["/car-images/acc-1.webp", "acc"],
  ["/car-images/123.webp", "fm-2023"],
  ["/iracing-car-images/1.webp", "iracing"],
  ["/assets/index.js", null],
])("%s belongs to %s", (path, owner) => {
  expect(carImageOwner(path) as string | null).toBe(owner);
});

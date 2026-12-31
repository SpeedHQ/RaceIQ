import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { gameImageOwner } from "../../../games/game-image-owner";
import { createAssetPackResolver, GamePackInfoSchema, type GamePackDescriptor } from "../../../platform/runtime/asset-packs";

const descriptor: GamePackDescriptor = { packageVersion: "1.2.0", sourceCommit: "0".repeat(40) };

/** A disk that holds exactly `files`; tests may add more later. */
function resolverWith(files: string[], packs: GamePackDescriptor | null = descriptor) {
  const paths = files.map((file) => join("packs", file));
  const resolver = createAssetPackResolver(() => packs, "packs", {
    exists: (path) => paths.some((file) => file === path || file.startsWith(join(path, "/"))),
    folders: (path) => [...new Set(paths.filter((file) => file.startsWith(join(path, "/"))).map((file) => file.slice(join(path, "/").length).split(/[\\/]/)[0]!))],
  });
  return { resolver, add: (file: string) => { paths.push(join("packs", file)); } };
}

describe("asset pack files", () => {
  test("the newest installed version serves files, compared by number", () => {
    const { resolver, add } = resolverWith(["lmu/notes/a.svg"]);
    expect(resolver.isGamePackReady("lmu")).toBe(false);
    add("lmu/1.9.0/a.svg");

    expect(resolver.isGamePackReady("lmu")).toBe(true);
    expect(resolver.gamePackFile("lmu", "a.svg")).toBe(join("packs", "lmu/1.9.0/a.svg"));

    add("lmu/1.10.0/a.svg");
    expect(resolver.gamePackFile("lmu", "a.svg")).toBe(join("packs", "lmu/1.10.0/a.svg"));
    expect(resolver.gamePackRoots("lmu")).toEqual([join("packs", "lmu/1.10.0"), join("packs", "lmu/1.9.0")]);
  });

  test("a pack of a later major version, left by a newer app, is not used", () => {
    const { resolver, add } = resolverWith(["lmu/2.0.0/a.svg"]);
    expect(resolver.isGamePackReady("lmu")).toBe(false);
    expect(resolver.gamePackFile("lmu", "a.svg")).toBeNull();
    add("lmu/0.9.0/a.svg");
    expect(resolver.gamePackFile("lmu", "a.svg")).toBe(join("packs", "lmu/0.9.0/a.svg"));
  });

  test("a game that has no pack is always ready", () => {
    expect(resolverWith([]).resolver.isGamePackReady("raceroom")).toBe(true);
  });

  test("a file the installed pack lacks is missing", () => {
    expect(resolverWith(["lmu/0.9.0/a.svg"]).resolver.gamePackFile("lmu", "new.svg")).toBeNull();
  });

  test("a map the newest installed version dropped comes from the older one", () => {
    const { resolver } = resolverWith(["lmu/0.9.0/tracks/old.track.svg", "lmu/0.9.0/tracks/both.track.svg", "lmu/0.10.0/tracks/both.track.svg"]);
    expect(resolver.gameTrackSvgFile("lmu", "old")).toBe(join("packs", "lmu/0.9.0/tracks/old.track.svg"));
    expect(resolver.gamePackFile("lmu", "tracks/both.track.svg")).toBe(join("packs", "lmu/0.10.0/tracks/both.track.svg"));
  });

  test("a track that only another game's pack borrowed is found there", () => {
    const { resolver } = resolverWith(["lmu/0.10.0/borrowed/acc/tracks/spa.track.svg"]);
    expect(resolver.gameTrackSvgFile("acc", "spa")).toBe(join("packs", "lmu/0.10.0/borrowed/acc/tracks/spa.track.svg"));
    expect(resolver.gameTrackSvgFile("acc", "monza")).toBeNull();
  });

  test("the game's own track file wins over a borrowed copy", () => {
    const { resolver } = resolverWith(["lmu/0.10.0/borrowed/acc/tracks/spa.track.svg", "acc/0.10.0/tracks/spa.track.svg"]);
    expect(resolver.gameTrackSvgFile("acc", "spa")).toBe(join("packs", "acc/0.10.0/tracks/spa.track.svg"));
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
    add("lmu/0.9.0/a.svg");
    expect(cache.resolve("a", load)).toBe(join("packs", "lmu/0.9.0/a.svg"));
    add("lmu/0.10.0/a.svg");
    expect(cache.resolve("a", load)).toBe(join("packs", "lmu/0.10.0/a.svg"));
  });
});

const info = { gameId: "lmu", packageVersion: "1.2.0", contentVersion: "1.1.0", bytes: 10, unpackedBytes: 20, entries: 1, sha256: "a".repeat(64) };

test("the information of an unchanged game is accepted", () => {
  expect(GamePackInfoSchema.safeParse(info).success).toBe(true);
});

test.each([
  ["an unknown game", { ...info, gameId: "other" }],
  ["a content version that is a path", { ...info, contentVersion: "../1.0.0" }],
  ["content newer than its release", { ...info, contentVersion: "1.3.0" }],
  ["a bad hash", { ...info, sha256: "abc" }],
  ["a missing field", { ...info, entries: undefined }],
])("pack information with %s is refused", (_, content) => {
  expect(GamePackInfoSchema.safeParse(content).success).toBe(false);
});

test.each([
  ["/game-images/acc/cars/acc-1.webp", "acc"],
  ["/game-images/fm-2023/cars/123.webp", "fm-2023"],
  ["/game-images/iracing/cars/1.webp", "iracing"],
  ["/game-images/ams2/tracks/index.json", "ams2"],
  ["/game-images/gt7/cars/1.webp", null],
  ["/assets/index.js", null],
])("%s belongs to %s", (path, owner) => {
  expect(gameImageOwner(path) as string | null).toBe(owner);
});

import { afterEach, describe, expect, it } from "bun:test";
import { WINDOW_STORAGE_KEY, readSceneMode, readToolbarToggle, readWindowSeconds } from "../../ui/spectate-preferences";

const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function stubStorage(entries: Record<string, string>) {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => entries[key] ?? null },
  });
}

function brokenStorage() {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() { throw new Error("storage blocked"); },
  });
}

afterEach(() => {
  if (original) Object.defineProperty(globalThis, "localStorage", original);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

const MODES = ["solid", "hidden", "wire"] as const;

describe("readSceneMode", () => {
  it("returns a stored valid mode", () => {
    stubStorage({ mode: "wire" });
    expect(readSceneMode("mode", "solid", MODES)).toBe("wire");
  });

  it.each(['{"invalid":true}', "future-mode", ""])("falls back for unknown stored value %p", (stored) => {
    stubStorage({ mode: stored });
    expect(readSceneMode("mode", "solid", MODES)).toBe("solid");
  });

  it("uses the legacy value only when nothing is stored", () => {
    stubStorage({});
    expect(readSceneMode("mode", "solid", MODES, () => "hidden")).toBe("hidden");
    expect(readSceneMode("mode", "solid", MODES, () => undefined)).toBe("solid");
    stubStorage({ mode: "bogus" });
    expect(readSceneMode("mode", "solid", MODES, () => "hidden")).toBe("solid");
  });

  it("falls back when storage throws", () => {
    brokenStorage();
    expect(readSceneMode("mode", "solid", MODES)).toBe("solid");
  });
});

describe("readToolbarToggle", () => {
  it("parses true and false", () => {
    stubStorage({ on: "true", off: "false" });
    expect(readToolbarToggle("on", false)).toBe(true);
    expect(readToolbarToggle("off", true)).toBe(false);
  });

  it.each(["invalid", "1", "TRUE", ""])("uses the default for %p", (stored) => {
    stubStorage({ toggle: stored });
    expect(readToolbarToggle("toggle", true)).toBe(true);
    expect(readToolbarToggle("toggle", false)).toBe(false);
  });

  it("uses the default when missing or storage throws", () => {
    stubStorage({});
    expect(readToolbarToggle("toggle", true)).toBe(true);
    brokenStorage();
    expect(readToolbarToggle("toggle", false)).toBe(false);
  });
});

describe("readWindowSeconds", () => {
  it("restores 5 and defaults everything else to 10", () => {
    stubStorage({ [WINDOW_STORAGE_KEY]: "5" });
    expect(readWindowSeconds()).toBe(5);
    for (const stored of ["10", "invalid", "", "5.0"]) {
      stubStorage({ [WINDOW_STORAGE_KEY]: stored });
      expect(readWindowSeconds()).toBe(10);
    }
    stubStorage({});
    expect(readWindowSeconds()).toBe(10);
  });

  it("defaults to 10 when storage is missing or throws", () => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(readWindowSeconds()).toBe(10);
    brokenStorage();
    expect(readWindowSeconds()).toBe(10);
  });
});

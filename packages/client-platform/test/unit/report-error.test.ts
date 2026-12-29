import { describe, expect, test } from "bun:test";
import { decodeMappings, findMapping, formatSourceFrames, parseSourceFrames } from "@raceiq/client-platform/rpc/error-source";

describe("client reporting", () => {
  test("names the app frame behind library frames", () => {
    const stack = [
      "Error",
      "    at dispatchSetState (http://localhost:5173/node_modules/.vite/deps/react-dom.js?v=1:900:7)",
      "    at Widget (http://localhost:5173/@fs/C:/work/RaceIQ/packages/overlays/ui/Widget.tsx?t=2:47:7)",
      "    at http://localhost:5173/src/main.tsx:3:1",
    ].join("\n");
    expect(formatSourceFrames(parseSourceFrames(stack))).toBe("packages/overlays/ui/Widget.tsx:47:7 (Widget) < apps/client/src/main.tsx:3:1");
    expect(parseSourceFrames("setTotal@http://localhost:5173/src/a.ts:4:2")).toMatchObject([{ name: "setTotal", line: 4, column: 2 }]);
  });

  test("maps generated positions to original lines", () => {
    const lines = decodeMappings(";AAAA;AAUE,IAAC;");
    const at = (line: number, column: number) => findMapping(lines, { url: "", line, column });
    expect(at(2, 1)).toEqual([0, 0, 0]);
    expect(at(3, 3)).toEqual([0, 10, 2]);
    expect(at(3, 9)).toEqual([4, 10, 3]);
    expect(at(4, 1)).toEqual([4, 10, 3]);
    expect(at(1, 1)).toBeUndefined();
  });
});

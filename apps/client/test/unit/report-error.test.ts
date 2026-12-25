import { describe, expect, mock, test } from "bun:test";
import { decodeMappings, findMapping, formatSourceFrames, parseSourceFrames } from "../../src/lib/error-source";

const posts: Array<Record<string, unknown>> = [];
mock.module("../../src/lib/rpc", () => ({
  client: {
    api: {
      "client-log": {
        $post: async ({ json }: { json: Record<string, unknown> }) => { posts.push(json); },
      },
    },
  },
}));

// Load after mock.module so the reporter binds the intentionally mocked RPC transport.
const { reportClientError, setClientErrorReportingEnabled } = await import("../../src/lib/report-error");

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
  test("queues diagnostics until authorized and preserves first occurrence through coalescing", async () => {
    setClientErrorReportingEnabled(false);
    const originalNow = Date.now;
    Date.now = () => 1234;
    reportClientError("test", "message", undefined, "info");
    Date.now = () => 5678;
    reportClientError("test", "message", undefined, "info");
    await new Promise<void>((resolve) => setTimeout(resolve, 550));
    Date.now = originalNow;
    expect(posts).toEqual([]);
    setClientErrorReportingEnabled(true);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ level: "info", occurredAtMs: 1234, message: "message [repeated 2 times]" });
    setClientErrorReportingEnabled(false);
  });
});

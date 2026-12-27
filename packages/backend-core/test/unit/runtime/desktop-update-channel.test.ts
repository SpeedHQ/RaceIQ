import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { createDesktopUpdateChannel, type DesktopUpdateProgress, type DesktopUpdateStatus } from "@raceiq/backend-core/runtime/update/desktop-channel";

function connect(onStatus: (status: DesktopUpdateStatus) => void = () => {}) {
  const toHost = new PassThrough();
  const fromHost = new PassThrough();
  const sent: unknown[] = [];
  let buffered = "";
  toHost.on("data", (chunk) => {
    buffered += chunk.toString();
    const lines = buffered.split("\n");
    buffered = lines.pop()!;
    sent.push(...lines.map((line) => JSON.parse(line)));
  });
  const progress: DesktopUpdateProgress[] = [];
  const channel = createDesktopUpdateChannel(toHost, (message) => progress.push(message));
  channel.listen(fromHost, onStatus);
  const host = (message: object) => fromHost.write(`${JSON.stringify(message)}\n`);
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  return { channel, sent, progress, host, raw: (line: string) => fromHost.write(`${line}\n`), settled };
}

describe("desktop update channel", () => {
  test("asks the host to install, relays download progress, and resolves when installing starts", async () => {
    const { channel, sent, progress, host, settled } = connect();
    let done = false;
    const install = channel.requestInstall("0.26.0").then(() => { done = true; });
    await settled();
    expect(sent).toEqual([{ type: "raceiq-update-install", protocolVersion: 1, version: "0.26.0" }]);

    host({ type: "raceiq-update-progress", stage: "downloading", percent: 40 });
    await settled();
    expect(progress).toEqual([{ type: "update-progress", stage: "downloading", percent: 40 }]);
    expect(done).toBe(false);

    host({ type: "raceiq-update-progress", stage: "installing" });
    await install;
    expect(progress.at(-1)).toEqual({ type: "update-progress", stage: "installing", percent: 100 });
  });

  test("rejects with the host's error and accepts a retry afterwards", async () => {
    const { channel, sent, host, settled } = connect();
    const failed = channel.requestInstall("0.26.0");
    await settled();
    host({ type: "raceiq-update-progress", stage: "error", message: "The desktop update for RaceIQ 0.26.0 is not published yet." });
    await expect(failed).rejects.toThrow("not published yet");

    const retry = channel.requestInstall("0.26.0");
    await settled();
    expect(sent).toHaveLength(2);
    host({ type: "raceiq-update-progress", stage: "installing" });
    await retry;
  });

  test("refuses a second install while one is in progress", async () => {
    const { channel, sent, host, settled } = connect();
    const first = channel.requestInstall("0.26.0");
    await expect(channel.requestInstall("0.26.0")).rejects.toThrow("already being installed");
    await settled();
    expect(sent).toHaveLength(1);
    host({ type: "raceiq-update-progress", stage: "installing" });
    await first;
  });

  test("applies background host checks, with their latest.json notes, without a request", async () => {
    const applied: DesktopUpdateStatus[] = [];
    const { sent, host, settled } = connect((status) => { applied.push(status); });
    host({ type: "raceiq-update-status", version: "0.26.0", notes: "Faster laps", date: "2026-12-01T00:00:00Z" });
    host({ type: "raceiq-update-status", error: "RaceIQ could not check for updates." });
    await settled();
    expect(applied).toEqual([{ version: "0.26.0", notes: "Faster laps", date: "2026-12-01T00:00:00Z" }, { error: "RaceIQ could not check for updates." }]);
    expect(sent).toEqual([]);
  });

  test("asks the host once for concurrent checks and resolves them after the result is applied", async () => {
    let applied: DesktopUpdateStatus | null = null;
    const { channel, sent, host, settled } = connect((status) => { applied = status; });
    const checks = Promise.all([channel.requestCheck(), channel.requestCheck()]).then((results) => {
      expect(applied).toEqual({ version: null });
      return results;
    });
    await settled();
    expect(sent).toEqual([{ type: "raceiq-update-check" }]);
    host({ type: "raceiq-update-status", version: null });
    expect(await checks).toEqual([{ version: null }, { version: null }]);

    const next = channel.requestCheck();
    await settled();
    expect(sent).toHaveLength(2);
    host({ type: "raceiq-update-status", version: "0.26.0" });
    expect(await next).toEqual({ version: "0.26.0" });
  });

  test("ignores host lines that are not protocol messages and keeps listening", async () => {
    const applied: DesktopUpdateStatus[] = [];
    const { progress, host, raw, settled } = connect((status) => { applied.push(status); });
    raw("not json");
    raw(JSON.stringify({ type: "something-else" }));
    host({ type: "raceiq-update-status", version: null });
    await settled();
    expect(progress).toEqual([]);
    expect(applied).toEqual([{ version: null }]);
  });

  test("calls onClose when the host closes stdin", async () => {
    const channel = createDesktopUpdateChannel(new PassThrough(), () => {});
    const fromHost = new PassThrough();
    let closed = 0;
    channel.listen(fromHost, () => {}, () => { closed += 1; });
    fromHost.write(`${JSON.stringify({ type: "raceiq-update-status", version: null })}\n`);
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(0);
    fromHost.end();
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(1);
  });

  test("forwards non-update host messages such as overlay messages and skips non-JSON lines", async () => {
    const channel = createDesktopUpdateChannel(new PassThrough(), () => {});
    const fromHost = new PassThrough();
    const statuses: DesktopUpdateStatus[] = [];
    const other: unknown[] = [];
    channel.listen(fromHost, (status) => statuses.push(status), undefined, (message) => other.push(message));
    fromHost.write('{"type":"overlay-editing","editing":true}\nnot json\n');
    fromHost.write(`${JSON.stringify({ type: "raceiq-update-status", version: null })}\n`);
    await new Promise((resolve) => setImmediate(resolve));
    expect(other).toEqual([{ type: "overlay-editing", editing: true }]);
    expect(statuses).toEqual([{ version: null }]);
  });
});

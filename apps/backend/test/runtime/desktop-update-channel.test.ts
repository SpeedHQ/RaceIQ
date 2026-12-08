import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { createDesktopUpdateChannel, type DesktopUpdateProgress } from "@raceiq/backend-core/runtime/update/desktop-channel";

function connect(check = async () => ({ updateAvailable: false })) {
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
  channel.listen(fromHost, check);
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

  test("answers a tray check with the update status, including check failures", async () => {
    const results = [{ updateAvailable: true }, { updateAvailable: false, error: "RaceIQ could not reach GitHub to check for updates." }];
    const { sent, host, settled } = connect(async () => results.shift()!);
    host({ type: "raceiq-update-check" });
    host({ type: "raceiq-update-check" });
    await settled();
    await settled();
    expect(sent).toEqual([
      { type: "raceiq-update-status", updateAvailable: true },
      { type: "raceiq-update-status", updateAvailable: false, error: "RaceIQ could not reach GitHub to check for updates." },
    ]);
  });

  test("ignores host lines that are not protocol messages and keeps listening", async () => {
    const { sent, progress, host, raw, settled } = connect();
    raw("not json");
    raw(JSON.stringify({ type: "something-else" }));
    host({ type: "raceiq-update-check" });
    await settled();
    await settled();
    expect(progress).toEqual([]);
    expect(sent).toEqual([{ type: "raceiq-update-status", updateAvailable: false }]);
  });

  test("calls onClose when the host closes stdin", async () => {
    const channel = createDesktopUpdateChannel(new PassThrough(), () => {});
    const fromHost = new PassThrough();
    let closed = 0;
    channel.listen(fromHost, async () => ({ updateAvailable: false }), () => { closed += 1; });
    fromHost.write(`${JSON.stringify({ type: "raceiq-update-check" })}\n`);
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(0);
    fromHost.end();
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(1);
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const holder = resolve(import.meta.dir, "../../support/runtime", "data-dir-lock-holder.ts");
const children: Bun.Subprocess[] = [];
const dirs: string[] = [];

function start(dir: string, ...extra: string[]) {
  return startAs({}, dir, ...extra);
}

function startAs(env: Record<string, string>, dir: string, ...extra: string[]) {
  const child = Bun.spawn([process.execPath, holder, dir, ...extra], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  children.push(child);
  return child;
}

async function firstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return text.trim();
}

afterEach(async () => {
  const running = children.splice(0);
  for (const child of running) child.kill();
  await Promise.all(running.map((c) => c.exited));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function deadPid(): Promise<number> {
  const child = Bun.spawn([process.execPath, "-e", ""]);
  await child.exited;
  return child.pid;
}

const desktop = (hostPid: number) => ({ RACEIQ_DESKTOP: "1", RACEIQ_DESKTOP_HOST_PID: String(hostPid) });

function records(output: string): Record<string, unknown>[] {
  return output.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
}

describe("data directory lock", () => {
  test.skipIf(process.platform !== "win32")("a desktop start reports a timeout and leaves an orphan that never finishes running", async () => {
    const dir = mkdtempSync(join(tmpdir(), "raceiq-lock-"));
    dirs.push(dir);
    const orphan = startAs(desktop(await deadPid()), dir, "handler");
    expect(await firstLine(orphan.stdout as ReadableStream<Uint8Array>)).toBe("LOCKED");

    const next = startAs(desktop(process.pid), dir, "handler", "1500");
    expect(await next.exited).toBe(1);
    expect(records(await new Response(next.stdout as ReadableStream<Uint8Array>).text())).toEqual([
      { type: "raceiq-startup-waiting" },
      { type: "raceiq-startup-blocked", reason: "timeout", folder: resolve(dir), owner: process.cwd(), pid: orphan.pid },
    ]);
    expect(orphan.exitCode).toBeNull();
  }, 30_000);

  test("a desktop start names a server that is not an orphan and never asks it to stop", async () => {
    for (const env of [{ RACEIQ_DESKTOP: "" }, desktop(process.pid)]) {
      const dir = mkdtempSync(join(tmpdir(), "raceiq-lock-"));
      dirs.push(dir);
      const owner = startAs(env, dir, "handler");
      const reader = (owner.stdout as ReadableStream<Uint8Array>).getReader();
      expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("LOCKED");

      const next = startAs(desktop(process.pid), dir);
      expect(await next.exited).toBe(1);
      expect(records(await new Response(next.stdout as ReadableStream<Uint8Array>).text())).toEqual([
        { type: "raceiq-startup-blocked", reason: "in-use", folder: resolve(dir), owner: process.cwd(), pid: owner.pid },
      ]);
      expect(await new Response(next.stderr as ReadableStream<Uint8Array>).text()).toContain(`${process.cwd()}, process ${owner.pid}`);
      expect(owner.exitCode).toBeNull();
      const laterOutput = await Promise.race([reader.read(), Bun.sleep(500).then(() => null)]);
      expect(laterOutput).toBeNull();
    }
  }, 30_000);

  test("second holder exits nonzero with the in-use error; first is unaffected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "raceiq-lock-"));
    dirs.push(dir);
    const first = start(dir);
    expect(await firstLine(first.stdout as ReadableStream<Uint8Array>)).toBe("LOCKED");

    const second = start(dir);
    expect(await second.exited).not.toBe(0);
    expect(await new Response(second.stderr as ReadableStream<Uint8Array>).text())
      .toContain(`[Server] Data directory is already in use by another RaceIQ server: ${resolve(dir)}`);
    expect(first.exitCode).toBeNull();
  }, 30_000);

  test("a hard-killed holder does not block the next start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "raceiq-lock-"));
    dirs.push(dir);
    const first = start(dir);
    expect(await firstLine(first.stdout as ReadableStream<Uint8Array>)).toBe("LOCKED");
    first.kill("SIGKILL");
    await first.exited;

    const next = start(dir);
    expect(await firstLine(next.stdout as ReadableStream<Uint8Array>)).toBe("LOCKED");
  }, 30_000);

  test.skipIf(process.platform !== "win32")("pipe shutdown request is acknowledged and fires the handler", async () => {
    const dir = mkdtempSync(join(tmpdir(), "raceiq-lock-"));
    dirs.push(dir);
    const first = start(dir, "handler");
    const reader = (first.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let seen = "";
    const waitFor = async (text: string) => {
      while (!seen.includes(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += decoder.decode(value);
      }
      return seen.includes(text);
    };
    expect(await waitFor("LOCKED")).toBe(true);

    const pipePath = readFileSync(join(dir, ".raceiq-server-pipe"), "utf8");
    expect(pipePath).toMatch(/^\\\\\.\\pipe\\raceiq-data-dir-[0-9a-f]{32}$/);
    const reply = await new Promise<string>((done, fail) => {
      const socket = connect(pipePath);
      let text = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write("ignored\nshutdown\n"));
      socket.on("data", (chunk: string) => { text += chunk; });
      socket.on("end", () => done(text));
      socket.on("error", fail);
    });
    expect(reply).toBe("ok\n");
    expect(await waitFor("SHUTDOWN")).toBe(true);

    const second = start(dir);
    expect(await second.exited).not.toBe(0);
    expect(first.exitCode).toBeNull();
  }, 30_000);
});

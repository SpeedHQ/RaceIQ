import { describe, expect, test } from "bun:test";
import { watch, type FSWatcher } from "node:fs";
import { copyFile, mkdtemp, mkdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getParaglideBuildKey, renameParaglideOutput, withParaglideBuildLock } from "../../dev/paraglide-build";
import { computeParaglideInputHash } from "../../dev/paraglide-cache";

test("Paraglide file installation retries transient Windows locks but stops on permanent errors", async () => {
  let calls = 0;
  await renameParaglideOutput("old", "new", async () => {
    if (++calls < 3) throw Object.assign(new Error("locked"), {code: "EPERM"});
  }, "win32");
  expect(calls).toBe(3);
  calls = 0;
  const missing = Object.assign(new Error("missing"), {code: "ENOENT"});
  await expect(renameParaglideOutput("old", "new", async () => { calls++; throw missing; }, "win32")).rejects.toBe(missing);
  expect(calls).toBe(1);
  calls = 0;
  const locked = Object.assign(new Error("locked"), {code: "EPERM"});
  await expect(renameParaglideOutput("old", "new", async () => { calls++; throw locked; }, "win32")).rejects.toBe(locked);
  expect(calls).toBe(11);
});

test("serializes concurrent Paraglide builds with a shared filesystem lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "paraglide-lock-"));
  let active = 0, maximum = 0;
  const run = () => withParaglideBuildLock(root, async () => {
    active++;
    maximum = Math.max(maximum, active);
    await Promise.resolve();
    active--;
  });
  try {
    await Promise.all([run(), run()]);
    expect(maximum).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Paraglide CLI publishes with a live watcher, rolls back a failed install, and validates its cache", async () => {
  const root = resolve(import.meta.dir, "../../..");
  const fixture = await mkdtemp(join(tmpdir(), "paraglide-build-"));
  const client = join(fixture, "client");
  const output = join(client, "src/paraglide");
  const generatedMessages = join(output, "messages");
  const manifest = join(client, "project.inlang/.cache/raceiq-paraglide-build.json");
  const messages = join(output, "messages.js");
  const runtime = join(output, "runtime.js");
  const obsolete = join(generatedMessages, "obsolete.js");
  let watcher: FSWatcher | undefined;
  let reader: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
  const build = async () => {
    const child = Bun.spawn([process.execPath, join(root, "scripts/dev/paraglide-build.ts"), "--client-root", client], {
      cwd: client, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    return { code, stdout, stderr };
  };
  try {
    await mkdir(generatedMessages, { recursive: true });
    await mkdir(join(client, "messages"));
    // A directory at the manifest path forces publication to fail after output installation.
    await mkdir(manifest, { recursive: true });
    await copyFile(join(root, "package.json"), join(fixture, "package.json"));
    await copyFile(join(root, "bun.lock"), join(fixture, "bun.lock"));
    await symlink(join(root, "node_modules"), join(fixture, "node_modules"), "junction");
    await symlink(join(root, "client/node_modules"), join(client, "node_modules"), "junction");
    await writeFile(join(client, "package.json"), '{"type":"module"}');
    // No remote plugins: exercise the real compiler offline.
    await writeFile(join(client, "project.inlang/settings.json"), '{"baseLocale":"en","locales":["en"],"modules":[]}');
    await writeFile(join(client, "messages/en.json"), "{}");
    await writeFile(messages, "previous output");
    await writeFile(obsolete, "previous obsolete output");

    const directory = await stat(generatedMessages);
    if (process.platform === "win32") {
      watcher = watch(generatedMessages, { persistent: false }, () => {});
      reader = Bun.spawn(["powershell", "-NoProfile", "-Command",
        "$file = [System.IO.File]::Open($env:PARAGLIDE_LOCK_FILE, 'Open', 'Read', 'ReadWrite'); try { [Console]::WriteLine('READY'); [Console]::ReadLine() | Out-Null } finally { $file.Dispose() }"],
        { env: { ...process.env, PARAGLIDE_LOCK_FILE: messages }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      const stdout = reader.stdout.getReader();
      try {
        const ready = await stdout.read();
        expect(new TextDecoder().decode(ready.value)).toContain("READY");
      } finally {
        stdout.releaseLock();
      }
    }
    const failed = await build();
    expect(failed.code).not.toBe(0);
    expect(failed.stdout).toContain("Installing output");
    expect(failed.stderr).toContain("manifest.json");
    expect(await readFile(messages, "utf8")).toBe("previous output");
    expect(await readFile(obsolete, "utf8")).toBe("previous obsolete output");
    expect(await Bun.file(runtime).exists()).toBe(false);
    expect((await stat(manifest)).isDirectory()).toBe(true);

    await rm(manifest, { recursive: true });
    expect(await build()).toMatchObject({ code: 0 });
    if (watcher) expect((await stat(generatedMessages)).ino).toBe(directory.ino);
    expect(await Bun.file(obsolete).exists()).toBe(false);
    expect(await readFile(messages, "utf8")).not.toBe("previous output");
    expect(await Bun.file(join(output, "messages.d.ts")).exists()).toBe(true);
    expect(await Bun.file(join(output, "runtime.d.ts")).exists()).toBe(true);
    const generatedRuntime = await readFile(runtime, "utf8");
    expect(await build()).toMatchObject({ code: 0, stdout: expect.stringContaining("Reusing validated translations") });

    await utimes(messages, 1_700_000_000, 1_700_000_000);
    const unchangedMtime = (await stat(messages)).mtimeMs;
    await writeFile(runtime, "corrupted generated output");
    expect(await build()).toMatchObject({ code: 0, stdout: expect.stringContaining("Compiling translations") });
    expect(await readFile(runtime, "utf8")).toBe(generatedRuntime);
    expect((await stat(messages)).mtimeMs).toBe(unchangedMtime);
  } finally {
    reader?.stdin.end();
    await reader?.exited;
    watcher?.close();
    await rm(fixture, { recursive: true, force: true });
  }
}, 30_000);

describe("Paraglide dev cache", () => {
  test("changes when translation input changes", async () => {
    const base = await computeParaglideInputHash([
      ["messages/en.json", "hello"],
      ["messages/de.json", "hallo"],
    ], "compiler-v1");
    const changed = await computeParaglideInputHash([
      ["messages/en.json", "hello"],
      ["messages/de.json", "guten tag"],
    ], "compiler-v1");

    expect(changed).not.toBe(base);
  });

  test("changes when compiler fingerprint changes", async () => {
    const first = await computeParaglideInputHash([["messages/en.json", "hello"]], "compiler-v1");
    const second = await computeParaglideInputHash([["messages/en.json", "hello"]], "compiler-v2");

    expect(second).not.toBe(first);
  });

  test("build key tracks locale, project, lockfile, and installed compiler inputs", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "paraglide-key-"));
    const clientRoot = join(temporaryRoot, "client");
    try {
      await mkdir(join(clientRoot, "messages"), { recursive: true });
      await mkdir(join(clientRoot, "project.inlang"), { recursive: true });
      await mkdir(join(clientRoot, "node_modules/@inlang/paraglide-js"), { recursive: true });
      await writeFile(join(clientRoot, "messages/en.json"), "{\"hello\":\"Hello\"}");
      await writeFile(join(clientRoot, "project.inlang/settings.json"), "{\"modules\":[\"module-v1\"]}");
      await writeFile(join(clientRoot, "package.json"), "{\"dependencies\":{\"@inlang/paraglide-js\":\"2.25.4\"}}");
      await writeFile(join(temporaryRoot, "bun.lock"), "lock-v1");
      await writeFile(join(clientRoot, "node_modules/@inlang/paraglide-js/package.json"), "{\"version\":\"2.25.4\"}");

      const initial = await getParaglideBuildKey(clientRoot);
      await writeFile(join(clientRoot, "messages/en.json"), "{\"hello\":\"Hi\"}");
      const localeChanged = await getParaglideBuildKey(clientRoot);
      expect(localeChanged).not.toBe(initial);

      await writeFile(join(clientRoot, "messages/en.json"), "{\"hello\":\"Hello\"}");
      await writeFile(join(clientRoot, "project.inlang/settings.json"), "{\"modules\":[\"module-v2\"]}");
      const settingsChanged = await getParaglideBuildKey(clientRoot);
      expect(settingsChanged).not.toBe(initial);

      await writeFile(join(clientRoot, "project.inlang/settings.json"), "{\"modules\":[\"module-v1\"]}");
      await writeFile(join(temporaryRoot, "bun.lock"), "lock-v2");
      const lockChanged = await getParaglideBuildKey(clientRoot);
      expect(lockChanged).not.toBe(initial);

      await writeFile(join(temporaryRoot, "bun.lock"), "lock-v1");
      await writeFile(join(clientRoot, "node_modules/@inlang/paraglide-js/package.json"), "{\"version\":\"2.25.5\"}");
      expect(await getParaglideBuildKey(clientRoot)).not.toBe(initial);
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });
});

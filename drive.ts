import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
const c = spawn("bun", ["--watch", "run", "echo.ts"], { stdio: ["pipe", "pipe", "inherit"] });
c.stdout.on("data", (d) => process.stdout.write("[child] " + d));
const w = (s: string) => c.stdin.write(s + "\n");
setTimeout(() => w("before"), 1500);
setTimeout(() => appendFileSync("echo.ts", "\n// touch\n"), 2500);
setTimeout(() => w("after"), 5000);
setTimeout(() => { c.kill(); process.exit(0); }, 7000);

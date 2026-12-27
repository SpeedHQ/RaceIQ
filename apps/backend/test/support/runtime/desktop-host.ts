export {};

const child = Bun.spawn([process.execPath, "apps/backend/src/bootstrap.ts"], {
  env: { ...process.env, RACEIQ_DESKTOP: "1", RACEIQ_DESKTOP_HOST_PID: String(process.pid) },
  stdin: "pipe", stdout: "pipe", stderr: "pipe",
  // Bun kills attached children with their parent on Windows; the desktop host does not.
  detached: true,
});
let output = "";
for await (const chunk of child.stdout) {
  output += Buffer.from(chunk).toString();
  if (output.includes('{"type":"raceiq-ready"')) {
    console.log(`BACKEND ${child.pid}`);
    break;
  }
}
if (!output.includes('{"type":"raceiq-ready"')) throw new Error(output);
setInterval(() => {}, 1000);

import { acquireDataDirLockOrExit, setDataDirShutdownHandler } from "../../../src/runtime/data-dir-lock";

const orphanTimeoutMs = process.argv[4];
await acquireDataDirLockOrExit(process.argv[2]!, orphanTimeoutMs ? Number(orphanTimeoutMs) : undefined);
if (process.argv[3] === "handler") setDataDirShutdownHandler(() => { console.log("SHUTDOWN"); });
console.log("LOCKED");
setInterval(() => {}, 1000);

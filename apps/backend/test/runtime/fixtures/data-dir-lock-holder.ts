import { acquireDataDirLockOrExit, setDataDirShutdownHandler } from "../../../src/runtime/data-dir-lock";

await acquireDataDirLockOrExit(process.argv[2]!);
if (process.argv[3] === "handler") setDataDirShutdownHandler(() => { console.log("SHUTDOWN"); });
console.log("LOCKED");
setInterval(() => {}, 1000);

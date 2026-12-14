import { USER_DATA_DIR } from "@raceiq/runtime-config/paths";
import { acquireDataDirLockOrExit } from "./data-dir-lock";

// Imported first by the executable entry so the lock is taken during module
// evaluation, before any later import can open or migrate the database or bind UDP.
// The auth CLI only edits the database and must keep working beside a running server.
if (process.argv[2] !== "auth") await acquireDataDirLockOrExit(USER_DATA_DIR);

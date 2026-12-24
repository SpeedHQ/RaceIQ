process.title = "RaceIQ";
import "./runtime/acquire-data-dir-lock";

import { captureConsole } from "@raceiq/backend-core/runtime/logger";
import { closeDb } from "@raceiq/db";
import { disableDashboardProtection, resetDashboardPassword } from "./runtime/auth-cli";
import { systemSummary } from "./runtime/system-summary";

captureConsole();
console.log(`[System] ${systemSummary()}`);
if (process.argv.slice(2)[0] === "auth") {
  try {
    const args = process.argv.slice(2);
    if (args[1] === "disable") await disableDashboardProtection(args);
    else if (args[1] === "reset") await resetDashboardPassword(args);
    else throw new Error("Usage: raceiq auth reset | raceiq auth disable --confirm-exposure");
  } finally {
    closeDb();
  }
  process.exit(0);
} else {
  const { bootServer } = await import("./runtime/boot");
  await bootServer();
}

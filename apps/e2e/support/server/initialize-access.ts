import { DB_PATH, client } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { DashboardAuth } from "@raceiq/backend-core/runtime/dashboard-auth";

// Explicit fixture choices, rather than a production authentication bypass.
if (!process.env.DATA_DIR?.split(/[\\/]+/).some((part) => part.includes("test-data"))) throw new Error("Access fixtures require an isolated test-data directory");
await initDb();
try {
  const auth = await DashboardAuth.create(client, DB_PATH);
  await auth.initialize(false);
  if (process.env.PW_ACCESS_MODE === "disabled" && await auth.isPending()) {
    await auth.setup(null, true);
  }
} finally {
  client.close();
}

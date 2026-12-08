import { resolve } from "node:path";
import { resetTestDatabase } from "./reset-test-database";

// Must be the first import of prepare-seeded-database.ts: later imports open app.db at load, and Windows cannot delete an open file.
if (!process.env.DATA_DIR) throw new Error("DATA_DIR is required for seed artifact preparation");
resetTestDatabase(resolve(process.env.DATA_DIR));

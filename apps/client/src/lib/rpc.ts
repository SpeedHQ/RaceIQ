import type { AppType } from "@raceiq/backend/routes/index";
import { createRpcClient } from "@raceiq/client-platform/rpc/client";

export const client = createRpcClient<AppType>();

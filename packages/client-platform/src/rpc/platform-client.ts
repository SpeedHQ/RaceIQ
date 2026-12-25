import { createRpcClient } from "./client";
import type { PlatformRoutes } from "./platform-routes";

export const client = createRpcClient<PlatformRoutes>();

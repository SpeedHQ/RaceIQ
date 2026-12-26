import type { Hono } from "hono";
import type { BlankEnv, ExtractSchema } from "hono/types";
import type { overlaysHostRoutes } from "./host-routes";
import type { overlaysLayoutRoutes } from "./layout-routes";
import type { overlaysPresetsRoutes } from "./presets-routes";

export type OverlaysRoutes = Hono<BlankEnv, ExtractSchema<typeof overlaysHostRoutes | typeof overlaysLayoutRoutes | typeof overlaysPresetsRoutes>, "/">;

export { overlaysHostRoutes } from "./host-routes";
export { overlaysLayoutRoutes } from "./layout-routes";
export { overlaysPresetsRoutes } from "./presets-routes";
export { handleOverlayHostClosed, handleOverlayHostMessage, overlayHostChannel, setTalkKeyWanted, startOverlayHostChannel, subscribeTalkKey } from "./host-channel";

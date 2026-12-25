import type { acEvoCarRoutes } from "./ac-evo-routes";
import type { accCarRoutes } from "./acc-routes";
import type { createCarRoutes } from "./car-routes";

export { createCarRoutes, CarModelConfigUpdateSchema } from "./car-routes";
export { accCarRoutes } from "./acc-routes";
export { acEvoCarRoutes } from "./ac-evo-routes";
export type CarRoutes = ReturnType<typeof createCarRoutes>;
export type AccCarRoutes = typeof accCarRoutes;
export type AcEvoCarRoutes = typeof acEvoCarRoutes;

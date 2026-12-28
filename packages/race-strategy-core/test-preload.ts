import { registerRaceStrategyFeature } from "./server/runtime";

// Suites that replay through the live pipeline compose the same strategy ports as application startup.
registerRaceStrategyFeature();

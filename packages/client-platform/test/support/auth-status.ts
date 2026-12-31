import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import type { AuthStatus } from "../../src/rpc/platform-routes";

export function authStatus(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return {
    pending: false, protected: false, authenticated: true, csrf: null, upgrade: false, overrides: [], language: "en", onboardingComplete: true, setupDue: false,
    features: featureFlags(), network: null, interfaces: [], activeHosts: ["127.0.0.1"], port: 3117, allowedOriginsOverride: null, ...overrides,
  };
}

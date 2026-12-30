import { useRouterState } from "@tanstack/react-router";

// Async root beforeLoad keeps the previous page mounted while `location` already
// points at the next URL; game context must follow the page actually rendered.
export function useRenderedPathname(): string {
  return useRouterState({ select: (state) => (state.resolvedLocation ?? state.location).pathname });
}

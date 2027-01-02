import { useRouterState } from "@tanstack/react-router";

// `location` changes before the next page is ready and `resolvedLocation` only after it
// has rendered; the matches change together with the page, so game context follows them.
export function useRenderedPathname(): string {
  return useRouterState({
    select: (state) => {
      const pathname = state.matches.at(-1)?.pathname ?? state.location.pathname;
      // Index routes match with a trailing slash that the address does not have.
      return pathname.replace(/\/+$/, "") || "/";
    },
  });
}

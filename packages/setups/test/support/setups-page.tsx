import { controlLabels, renderWithQueries, screen, testQueryClient, type UserEvent } from "@raceiq/test-dom";
import { createMemoryHistory, createRootRoute, createRouter, type RouterHistory, RouterProvider } from "@tanstack/react-router";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { ComponentType } from "react";

export const failure = (status: number, error: string, code?: string) => Response.json({ error, code }, { status });

/** Renders a page at an address. The page stays mounted when it navigates, so a test reads the new address from `at()`. */
export async function openPage(Page: ComponentType, address = "/", history: RouterHistory = createMemoryHistory({ initialEntries: [address] })) {
  const router = createRouter({ routeTree: createRootRoute({ component: Page }), history });
  await router.load();
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  const page = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RouterProvider router={router as never} /></ControlLabelsProvider>, queryClient);
  return { ...page, queryClient, router, at: () => router.state.location.href };
}

export async function choose(user: UserEvent, field: HTMLElement, option: string | RegExp) {
  await user.click(field);
  await user.click(await screen.findByRole("option", { name: option }));
}

export function pickFile(input: HTMLInputElement, user: UserEvent, name: string, content: BlobPart) {
  return user.upload(input, new File([content], name));
}

import "./register";
import { afterEach } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UserEvent } from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";

// Bun evaluates imported CommonJS packages before any module here runs. React DOM decides at that moment whether change
// events work, so it may only load once the document exists.
const { act, cleanup, fireEvent, render, renderHook, waitFor, within } = require("@testing-library/react") as typeof import("@testing-library/react");
const { default: userEvent } = require("@testing-library/user-event") as typeof import("@testing-library/user-event");

afterEach(cleanup);

const screen = within(document.body);

export { act, fireEvent, render, renderHook, screen, userEvent, waitFor, within };

export { controlLabels } from "./control-labels";
export { answerRequests } from "./requests";
export type { UserEvent };

interface RenderedWithQueries {
  container: HTMLElement;
  rerender: (ui: ReactNode) => void;
  unmount: () => void;
  queryClient: QueryClient;
  user: UserEvent;
}

/** Renders a component that reads server state. Seed `queryClient` first; a query without data tries the network, which the unit guard forbids. */
export function renderWithQueries(ui: ReactElement, queryClient = testQueryClient()): RenderedWithQueries {
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const { container, rerender, unmount } = render(ui, { wrapper });
  return { container, rerender, unmount, queryClient, user: userEvent.setup() };
}

export function testQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
}

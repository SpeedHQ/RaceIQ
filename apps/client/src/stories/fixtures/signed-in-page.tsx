import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { authStatus } from "@raceiq/client-platform/test-support/auth-status";
import type { AuthStatus } from "@raceiq/client-platform/rpc/platform-routes";
import { useStoryApi } from "../story-api";

/** Answers by "METHOD /path"; a function runs for every request. */
export type StoryAnswers = Record<string, unknown>;

async function answerRequest(answers: StoryAnswers, request: Request): Promise<Response> {
  const answer = answers[`${request.method} ${new URL(request.url).pathname}`];
  const reply: unknown = await (typeof answer === "function" ? answer() : answer);
  if (reply instanceof Response) return reply;
  return reply === undefined ? Response.json({ error: "Not part of this story" }, { status: 503 }) : Response.json(reply);
}

/** A page of a signed-in user. `createAnswers` runs once per mount, so its state starts over with the story. */
export function SignedInPage({ createAnswers, auth, children }: { createAnswers: () => StoryAnswers; auth?: Partial<AuthStatus>; children: ReactNode }) {
  useStoryApi(() => {
    const answers = createAnswers();
    return { fetch: (request) => answerRequest(answers, request) };
  });
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }));
  const [router] = useState(() => createRouter({
    routeTree: createRootRoute({ beforeLoad: () => ({ auth: authStatus(auth) }), component: () => children }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  }));
  return <QueryClientProvider client={queryClient}><RouterProvider router={router as never} /></QueryClientProvider>;
}

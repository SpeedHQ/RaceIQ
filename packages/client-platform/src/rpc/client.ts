import { hc } from "hono/client";
import type { Hono } from "hono";

let csrfToken: string | null = null;
let sessionMutationGeneration = 0;
export function setCsrfToken(value: string | null) { csrfToken = value; }
export function getSessionMutationGeneration() { return sessionMutationGeneration; }

export function applyFetchAuthEffects(csrf: string | null | undefined, unauthorized: boolean): void {
  if (csrf !== undefined) setCsrfToken(csrf || null);
  if (unauthorized) window.dispatchEvent(new Event("raceiq-auth-required"));
}

function requestPath(input: RequestInfo | URL): string {
  const value = input instanceof Request ? input.url : String(input);
  return new URL(value, typeof window === "undefined" ? "http://localhost" : window.location.origin).pathname;
}

export async function authenticatedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : null;
  const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
  const headers = new Headers(request?.headers);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  if (csrfToken && !["GET", "HEAD", "OPTIONS"].includes(method)) headers.set("X-RaceIQ-CSRF", csrfToken);
  const response = await fetch(input, { ...init, headers, credentials: "same-origin" });
  if (response.ok && requestPath(input).startsWith("/api/auth/") && method !== "GET") sessionMutationGeneration++;
  const csrf = response.ok ? response.headers.get("x-raceiq-csrf") : null;
  applyFetchAuthEffects(csrf ?? undefined, response.status === 401 && !requestPath(input).startsWith("/api/auth/"));
  return response;
}

export function createRpcClient<Routes extends Hono<any, any, any>>(): ReturnType<typeof hc<Routes>> {
  return hc<Routes>("/", { fetch: authenticatedFetch });
}

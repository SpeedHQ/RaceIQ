import { useEffect, useState } from "react";

/** A Hono app, or anything else that answers requests the way one does. */
interface StoryApi { fetch(request: Request): Response | Promise<Response> }

const activeApis: StoryApi[] = [];
const networkFetch = window.fetch;

window.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const api = activeApis.at(-1);
  const request = new Request(input, init);
  if (!api || !new URL(request.url).pathname.startsWith("/api/")) return networkFetch(request);
  const response = await api.fetch(request.clone());
  return response.status === 404 ? networkFetch(request) : response;
}, networkFetch);

/** Answers `/api` requests from the story while it is mounted. Paths the story API does not define still go to the network. */
export function useStoryApi(createApi: () => StoryApi): void {
  // Queries of child components start before a parent effect runs, so the API is active from the first render.
  const [api] = useState(() => {
    const created = createApi();
    activeApis.push(created);
    return created;
  });
  useEffect(() => {
    if (!activeApis.includes(api)) activeApis.push(api);
    return () => { activeApis.splice(activeApis.indexOf(api), 1); };
  }, [api]);
}

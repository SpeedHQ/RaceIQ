const policyAcceptanceUrl = "https://raceiq.snazzie.space/flows/consent";

export function consentReturnUrl(location: Pick<Location, "origin" | "pathname" | "search" | "hash">): string {
  const origin = new URL(location.origin);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) || !["http:", "https:"].includes(origin.protocol)) throw new Error("Consent return URL requires a loopback origin");
  const route = new URL(`${location.pathname}${location.search}${location.hash}`, origin);
  const sensitiveNames = ["access_token", "refresh_token", "token", "code", "state"];
  for (const key of [...route.searchParams.keys()]) if (sensitiveNames.includes(key.toLowerCase())) route.searchParams.delete(key);
  const hashQuery = route.hash.indexOf("?");
  const hasQueryShape = hashQuery >= 0 || route.hash.includes("=");
  if (hasQueryShape) {
    const fragmentQuery = hashQuery >= 0 ? hashQuery + 1 : 1;
    const fragmentParams = new URLSearchParams(route.hash.slice(fragmentQuery));
    for (const param of [...fragmentParams.keys()]) if (sensitiveNames.includes(param.toLowerCase())) fragmentParams.delete(param);
    route.hash = `${hashQuery >= 0 ? route.hash.slice(0, hashQuery) : ""}${fragmentParams.size ? `${hashQuery >= 0 ? "?" : "#"}${fragmentParams}` : ""}`;
  }
  let returnTo = `${route.origin}${route.pathname}${route.search}${route.hash}`;
  let hasControl = false;
  for (let index = 0; index < returnTo.length; index += 1) {
    const code = returnTo.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) { hasControl = true; break; }
  }
  if (returnTo.length > 2048 || hasControl) returnTo = `${origin.origin}/`;
  const url = new URL(policyAcceptanceUrl);
  url.searchParams.set("browserReturnTo", returnTo);
  return url.href;
}

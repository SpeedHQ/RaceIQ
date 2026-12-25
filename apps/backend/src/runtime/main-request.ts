/** A worker socket's request as main would see it, so its Host, Origin and cross-site rules give the same answer. */
export function asMainRequest(request: Request, mainHttpPort: number, pathname?: string): Request {
  const url = new URL(request.url);
  url.port = String(mainHttpPort);
  if (pathname !== undefined) url.pathname = pathname;
  const headers = new Headers(request.headers);
  headers.set("host", url.host);
  return new Request(url, { headers });
}

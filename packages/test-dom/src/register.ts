import { GlobalRegistrator } from "@happy-dom/global-registrator";

// happy-dom brings its own network classes. The originals stay, so the unit guard still catches a request and Bun accepts its own signals.
const NATIVE = ["fetch", "Request", "Response", "Headers", "FormData", "Blob", "File", "AbortController", "AbortSignal", "WebSocket", "Worker", "URL", "URLSearchParams", "ReadableStream", "WritableStream", "TransformStream", "TextEncoder", "TextDecoder", "performance"] as const;

// UI libraries look for a document when they load, so test files import this package before the component under test.
if (typeof document === "undefined") {
  const native = Object.fromEntries(NATIVE.map((name) => [name, globalThis[name]]));
  GlobalRegistrator.register({ url: "http://localhost/" });
  Object.assign(globalThis, native);
  // React looks for this property to decide whether the page sends input events. happy-dom sends them but has no property.
  Object.assign(document, { oninput: null });
}

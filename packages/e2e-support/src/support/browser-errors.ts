import type { Page } from "@playwright/test";

interface BrowserErrorCollector {
  readonly errors: string[];
}

const DEFAULT_IGNORED_PATTERNS = [
  /THREE\.GLTFLoader: Couldn't load texture/,
  /\/api\/replay\/(?:f1|evo)-scene\/car\.glb/,
  /\/game-images\/[^/]+\/tracks\/index\.json/,
];

export function collectBrowserErrors(page: Page, ignoredPatterns: readonly RegExp[] = DEFAULT_IGNORED_PATTERNS): BrowserErrorCollector {
  const errors: string[] = [];
  const record = (message: string, source = "") => {
    if (!ignoredPatterns.some((pattern) => pattern.test(message) || pattern.test(source))) errors.push(message);
  };
  page.on("pageerror", (error) => record(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") record(`console.error: ${message.text()}`, message.location().url);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) record(`http ${response.status()}: ${response.url()}`);
  });
  return { errors };
}

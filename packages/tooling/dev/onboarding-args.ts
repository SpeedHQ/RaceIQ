/** Translate launcher-only shortcuts to the backend's existing UI override. */
export function normalizeDevOnboardingArgs(args: readonly string[]): string[] {
  const shortcuts = args.filter((arg) => arg === "--show-onboarding" || arg === "--skip-onboarding");
  if (shortcuts.length === 0) return [...args];
  if (shortcuts.length !== 1 || args.some((arg) => arg === "--onboarding" || arg.startsWith("--onboarding="))) {
    throw new Error("Choose a single development onboarding override");
  }
  return args.map((arg) => arg === shortcuts[0] ? `--onboarding=${arg === "--show-onboarding"}` : arg);
}

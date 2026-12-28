const FRAME_GAP_MS = 80;
const IDLE_GAP_MS = 5_000;
const REPORT_DELAY_MS = 2_000;

const events: string[] = [];
let lastFrameAt: number | undefined;
let reportTimer: number | undefined;

function note(event: string): void {
  events.push(`${new Date().toISOString().slice(11, 23)} ${event}`);
  reportTimer ??= window.setTimeout(() => {
    reportTimer = undefined;
    console.warn(`[StallProbe] ${window.location.pathname} ${document.visibilityState}: ${events.splice(0).join("; ")}`);
  }, REPORT_DELAY_MS);
}

export function probeMessage(type: unknown): void {
  if (!import.meta.env.DEV) return;
  if (type === "lap-saved" || type === "lap-capture-ready") note(String(type));
  if (type !== "telemetry-frame") return;
  const now = performance.now();
  const gap = lastFrameAt === undefined ? 0 : now - lastFrameAt;
  lastFrameAt = now;
  if (gap > FRAME_GAP_MS && gap < IDLE_GAP_MS) note(`frame gap ${Math.round(gap)}ms`);
}

if (import.meta.env.DEV && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
  new PerformanceObserver((list) => {
    for (const task of list.getEntries()) note(`window busy ${Math.round(task.duration)}ms, started ${Math.round(performance.now() - task.startTime)}ms ago`);
  }).observe({ type: "longtask" });
}

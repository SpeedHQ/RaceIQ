const SAMPLE_MS = 100;
const REPORT_BLOCKED_MS = 250;

export function startEventLoopMonitor(): () => void {
  let expected = performance.now() + SAMPLE_MS;
  const timer = setInterval(() => {
    const now = performance.now();
    const blockedMs = now - expected;
    if (blockedMs > REPORT_BLOCKED_MS) console.warn(`[EventLoop] Main thread blocked for ${Math.round(blockedMs)}ms`);
    expected = now + SAMPLE_MS;
  }, SAMPLE_MS);
  timer.unref();
  return () => clearInterval(timer);
}

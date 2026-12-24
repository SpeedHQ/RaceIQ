/** Minimal structured trace sink hosts may inject into capture components. */
export interface TraceLogger {
  trace(fields: Record<string, unknown>, message: string): void;
}

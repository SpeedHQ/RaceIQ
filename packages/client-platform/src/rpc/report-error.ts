import * as React from "react";
import { formatSourceFrames, parseSourceFrames, resolveSourceFrames, type SourceFrame } from "./error-source";
import { client } from "./platform-client";

type ReportLevel = "debug" | "info" | "warn" | "error";
interface PendingReport { level: ReportLevel; scope: string; message: string; source: SourceFrame[]; detailJson?: string; occurredAtMs: number; repeatCount: number; flushAt: number; }
const COALESCE_WINDOW_MS = 500;
const MAX_COALESCING_REPORTS = 32;
const MAX_REPORT_QUEUE = 32;
const MAX_IN_FLIGHT_REPORTS = 2;
const MAX_DETAIL_JSON_BYTES = 4 * 1024;
const DETAIL_PREVIEW_BYTES = 1024;
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
const coalescingReports = new Map<string, PendingReport>();
const reportQueue: PendingReport[] = [];
let flushScheduled = false;
let inFlightReports = 0;
let reportingEnabled = false;
let reportingInstalled = false;
const rawConsoleError = typeof console === "undefined" ? undefined : console.error.bind(console);
const rawConsoleWarn = typeof console === "undefined" ? undefined : console.warn.bind(console);

export function reportClientError(scope: string, message: string, detail?: unknown, level: ReportLevel = "error", stack = stackOf(detail)): void {
  try {
    const normalizedScope = scope.slice(0, 64);
    const normalizedMessage = message.slice(0, 4000);
    const source = parseSourceFrames(stack);
    const fingerprint = `${level}\u0000${normalizedScope}\u0000${normalizedMessage}\u0000${formatSourceFrames(source)}`;
    const existing = coalescingReports.get(fingerprint);
    if (existing) { existing.repeatCount++; return; }
    if (coalescingReports.size >= MAX_COALESCING_REPORTS) {
      const oldest = coalescingReports.entries().next().value as [string, PendingReport] | undefined;
      if (oldest) { coalescingReports.delete(oldest[0]); enqueueReport(oldest[1]); }
    }
    const occurredAtMs = Date.now();
    coalescingReports.set(fingerprint, { level, scope: normalizedScope, message: normalizedMessage, source, detailJson: serializeDetail(detail), occurredAtMs, repeatCount: 1, flushAt: occurredAtMs + COALESCE_WINDOW_MS });
    scheduleFlush();
  } catch (error) { reportReporterFailure(error); }
}
function scheduleFlush(): void {
  if (flushScheduled || coalescingReports.size === 0) return;
  const first = coalescingReports.values().next().value as PendingReport | undefined;
  if (!first) return;
  flushScheduled = true;
  globalThis.setTimeout(flushDueReports, Math.max(0, first.flushAt - Date.now()));
}
function flushDueReports(): void {
  flushScheduled = false;
  const now = Date.now();
  for (const [fingerprint, report] of coalescingReports) {
    if (report.flushAt > now) continue;
    coalescingReports.delete(fingerprint); enqueueReport(report);
  }
  pumpReportQueue(); scheduleFlush();
}
function enqueueReport(report: PendingReport): void {
  if (reportQueue.length >= MAX_REPORT_QUEUE) reportQueue.shift();
  reportQueue.push(report); pumpReportQueue();
}
function pumpReportQueue(): void {
  while (reportingEnabled && inFlightReports < MAX_IN_FLIGHT_REPORTS && reportQueue.length > 0) {
    const report = reportQueue.shift(); if (!report) return;
    inFlightReports++; sendReport(report).catch(reportReporterFailure).finally(() => { inFlightReports--; pumpReportQueue(); });
  }
}

/** Enable server delivery only after dashboard authorization is established. */
export function setClientErrorReportingEnabled(enabled: boolean): void {
  reportingEnabled = enabled;
  if (enabled) pumpReportQueue();
}
async function sendReport(report: PendingReport): Promise<void> {
  const repeatSuffix = report.repeatCount > 1 ? ` [repeated ${report.repeatCount} times]` : "";
  const detail = report.detailJson === undefined ? undefined : JSON.parse(report.detailJson);
  const frames = import.meta.env?.DEV && report.source.length > 0 ? await resolveSourceFrames(report.source) : report.source;
  await client.api["client-log"].$post({ json: { level: report.level, scope: report.scope, source: formatSourceFrames(frames) || undefined, message: `${report.message.slice(0, 4000 - repeatSuffix.length)}${repeatSuffix}`, occurredAtMs: report.occurredAtMs, detail: report.repeatCount > 1 ? { repeatCount: report.repeatCount, detail } : detail } });
}
function reportReporterFailure(error: unknown): void { try { rawConsoleError?.("[ClientErrorReporter] Failed to deliver client log", error); } catch {} }
export function installClientErrorReporting(): void {
  if (typeof window === "undefined" || reportingInstalled) return;
  reportingInstalled = true;
  const rawMethods: Record<ReportLevel, ((...args: unknown[]) => void) | undefined> = {
    debug: typeof console === "undefined" ? undefined : console.debug.bind(console),
    info: typeof console === "undefined" ? undefined : console.info.bind(console),
    warn: rawConsoleWarn,
    error: rawConsoleError,
  };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    const report = (...args: unknown[]) => {
      rawMethods[level]?.(...args);
      if (isViteRuntimeMessage(args)) return;
      const stack = level === "error" || level === "warn" ? consoleStack(args, report) : undefined;
      reportClientError("console", formatArgs(args), undefined, level, stack);
    };
    console[level] = report;
  }
}

function stackOf(value: unknown): string | undefined {
  return typeof value === "object" && value !== null && "stack" in value && typeof value.stack === "string" ? value.stack : undefined;
}

function consoleStack(args: unknown[], caller: (...args: unknown[]) => void): string | undefined {
  const thrown = args.map(stackOf).find((stack) => stack !== undefined);
  if (thrown) return thrown;
  // The default 10 frames can all be React or store internals.
  const previousLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50;
  const callSite = new Error();
  Error.captureStackTrace?.(callSite, caller);
  Error.stackTraceLimit = previousLimit;
  if (parseSourceFrames(callSite.stack).length > 0) return callSite.stack;
  // React render warnings have only library frames; the owner stack names the component.
  return React.captureOwnerStack?.() ?? undefined;
}

function isViteRuntimeMessage(args: unknown[]): boolean {
  return typeof args[0] === "string" && args[0].startsWith("[vite]");
}

function formatArgs(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === "string") return a;
      if (a instanceof Error) return a.stack ?? a.message;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(" ");
}

/** Store a detached, byte-bounded JSON snapshot rather than retaining app data. */
function serializeDetail(detail: unknown): string | undefined {
  if (detail === undefined) return undefined;
  const normalized = detail instanceof Error ? { name: detail.name, message: detail.message, stack: detail.stack } : detail;
  let json: string;
  try { json = JSON.stringify(normalized) ?? JSON.stringify(String(normalized)) ?? '"[unserializable]"'; } catch { json = JSON.stringify(String(normalized)) ?? '"[unserializable]"'; }
  const encoded = utf8Encoder.encode(json);
  if (encoded.byteLength <= MAX_DETAIL_JSON_BYTES) return json;
  const preview = utf8Decoder.decode(encoded.subarray(0, DETAIL_PREVIEW_BYTES));
  const summary = JSON.stringify({ truncated: true, originalBytes: encoded.byteLength, preview });
  return utf8Encoder.encode(summary).byteLength <= MAX_DETAIL_JSON_BYTES ? summary : JSON.stringify({ truncated: true, originalBytes: encoded.byteLength });
}

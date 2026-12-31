import { format } from "node:util";
import type { LogLevel } from "./protocol";

export function forwardConsole(send: (message: { type: "log"; level: LogLevel; text: string }) => void): void {
  for (const level of ["debug", "info", "warn", "error"] satisfies LogLevel[]) {
    console[level] = (...args: unknown[]) => send({ type: "log", level, text: format(...args) });
  }
  console.log = console.info;
}

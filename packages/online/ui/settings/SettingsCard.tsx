import type { ReactNode } from "react";

export const PILL = "h-9.5 !rounded-full px-4.5";

export function SettingsCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-app-card bg-app-card p-4.5 @min-[640px]/workspace:p-5.5 ${className}`}>{children}</div>;
}

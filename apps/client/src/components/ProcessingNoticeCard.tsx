import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@raceiq/client-ui/button";
import { cn } from "@raceiq/frontend-pure/class-names";
import { m } from "@raceiq/client-platform/messages";

interface ProcessingNoticeCardProps {
  title: string;
  icon: ReactNode;
  className?: string;
  /** Shows the close button when set. */
  onClose?: () => void;
  children?: ReactNode;
}

/** Bottom-right status card; only its close button takes clicks, so the page underneath stays usable. */
export function ProcessingNoticeCard({ title, icon, className, onClose, children }: ProcessingNoticeCardProps) {
  return (
    <div
      role="status"
      aria-label={title}
      style={{ bottom: "calc(1rem + var(--radio-dock-clearance, 0px) + var(--update-card-clearance, 0px))" }}
      className={cn("pointer-events-none fixed right-4 w-72 rounded-lg border border-status-info/30 bg-app-surface p-4 shadow-xl", className)}
    >
      <div className="flex items-center gap-2">
        {icon}
        <span className="flex-1 text-sm font-semibold text-app-text">{title}</span>
        {onClose && (
          <Button type="button" variant="ghost" size="icon-xs" className="pointer-events-auto" aria-label={m.common_close()} onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      {children}
    </div>
  );
}

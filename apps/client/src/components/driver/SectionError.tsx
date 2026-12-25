import * as m from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

export function SectionError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-status-danger/10 p-3 text-sm text-status-danger ring-1 ring-status-danger/20">
      <span>{message}</span>
      {onRetry && (
        <Button type="button" variant="app-outline" size="app-sm" onClick={onRetry}>
          {m.driver_retry()}
        </Button>
      )}
    </div>
  );
}

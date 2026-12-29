import { ChevronLeft } from "lucide-react";
import { Button } from "@raceiq/client-ui/button";
import { m } from "@raceiq/client-platform/messages";

export function BackButton({ onClick, className = "" }: { onClick: () => void; className?: string }) {
  return (
    <Button variant="app-ghost" size="app-sm" onClick={onClick} className={className}>
      <ChevronLeft className="size-3.5" />
      {m.experiment_list_title()}
    </Button>
  );
}

import { ChevronLeft } from "lucide-react";
import { useSetupsHost } from "../host";

/**
 * BackButton — one consistent back affordance for the tuning workspace (list ↔
 * session). Same styling everywhere; callers supply the click handler and label.
 * TODO(i18n): label is plain text for now — localise when the tuning UI strings
 * are moved to paraglide.
 */
export function BackButton({ onClick, label = "Experiments", className = "" }: { onClick: () => void; label?: string; className?: string }) {
  const { Button } = useSetupsHost();
  return (
    <Button variant="app-ghost" size="app-sm" onClick={onClick} className={className}>
      <ChevronLeft className="size-3.5" />
      {label}
    </Button>
  );
}

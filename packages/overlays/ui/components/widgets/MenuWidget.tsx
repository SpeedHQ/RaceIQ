import { Menu } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";

export function MenuButton({ onOpen }: { onOpen?: () => void }) {
  return (
    <button
      type="button"
      aria-label={m.overlays_menu_open()}
      disabled={!onOpen}
      onClick={onOpen}
      className="pointer-events-auto flex size-full cursor-pointer items-center justify-center rounded-full border border-app-border bg-app-surface text-app-text shadow-lg outline-none hover:bg-app-surface-hover focus-visible:ring-2 focus-visible:ring-app-accent disabled:cursor-default"
    >
      <Menu className="size-1/2" aria-hidden="true" />
    </button>
  );
}

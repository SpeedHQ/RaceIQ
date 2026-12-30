import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { useDemoMode } from "../../hooks/useDemoMode";

export function DemoToggle() {
  const demo = useDemoMode();
  return (
    <Button variant="app-ghost" onClick={demo.toggle} disabled={demo.loading} aria-pressed={demo.active} className="h-[38px] !rounded-full bg-app-card px-4 text-app-text hover:bg-app-card-raised aria-pressed:bg-app-selected">
      {demo.loading ? m.common_loading() : demo.active ? m.forzalivedashboard_stop_demo() : m.forzalivedashboard_demo()}
    </Button>
  );
}

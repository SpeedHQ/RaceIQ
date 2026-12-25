import { Badge } from "@raceiq/client-ui/badge";
import { m } from "@raceiq/client-platform/messages";

export function MotecBadge() {
  return (
    <Badge variant="info" size="compact" title={m.sessions_badge_motec()} aria-label={m.sessions_badge_motec()}>
      MoTeC
    </Badge>
  );
}

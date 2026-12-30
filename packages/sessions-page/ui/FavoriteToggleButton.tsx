import { useQueryClient } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { client as platformClient } from "@raceiq/client-platform/rpc/platform-client";
import { Button } from "@raceiq/client-ui/button";
import { client } from "./rpc";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";

type FavoriteTarget = "lap" | "session";

export function FavoriteToggleButton({ target, id, isFavorite }: { target: FavoriteTarget; id: number; isFavorite: boolean }) {
  const queryClient = useQueryClient();
  const addLabel = target === "lap" ? m.sessions_add_lap_favorite() : m.sessions_add_session_favorite();
  const removeLabel = target === "lap" ? m.sessions_remove_lap_favorite() : m.sessions_remove_session_favorite();

  const toggleFavorite = async () => {
    const response = target === "lap"
      ? await platformClient.api.laps[":id"].favorite.$patch({ param: { id: String(id) }, json: { favorite: !isFavorite } })
      : await client.api.sessions[":id"].favorite.$patch({ param: { id: String(id) }, json: { favorite: !isFavorite } });
    if (response.ok) await queryClient.invalidateQueries({ queryKey: target === "lap" ? queryKeys.laps : queryKeys.sessions });
  };

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="app-ghost"
              size="icon-xs"
              aria-label={isFavorite ? removeLabel : addLabel}
              onClick={(event) => {
                event.stopPropagation();
                void toggleFavorite();
              }}
            />
          }
        >
          <Star className={isFavorite ? "fill-current text-app-accent" : ""} aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent role="tooltip">{isFavorite ? removeLabel : addLabel}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

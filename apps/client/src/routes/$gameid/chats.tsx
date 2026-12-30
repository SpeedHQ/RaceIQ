import { createFileRoute } from "@tanstack/react-router";
import { ChatsPage } from "@/components/chats/ChatsPage";

export const Route = createFileRoute("/$gameid/chats")({
  validateSearch: (search: Record<string, unknown>): { chat?: string } => ({
    chat: typeof search.chat === "string" && search.chat !== "" ? search.chat : undefined,
  }),
  component: ChatsPage,
});

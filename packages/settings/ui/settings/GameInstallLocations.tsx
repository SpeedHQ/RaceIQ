import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { useSelectRecordingDirectory } from "../storage/recording-storage";
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";

type InstallStatus = { directory: string | null; source: "automatic" | "manual" | null; detected: boolean };

export function GameInstallLocation({ gameId, name, heading, toggle }: {
  gameId: GameId;
  name: string;
  heading: ReactNode;
  toggle: ReactNode;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["game-install", gameId] as const;
  const endpoint = `/api/replay/game-installs/${gameId}`;
  const [draft, setDraft] = useState<string | null>(null);
  const install = useQuery({
    queryKey,
    queryFn: async (): Promise<InstallStatus | null> => {
      const response = await authenticatedFetch(endpoint);
      if (response.status === 403) return null;
      if (!response.ok) throw new Error("game-install-status");
      return response.json();
    },
    retry: false,
  });
  const picker = useSelectRecordingDirectory();
  const save = useMutation({
    mutationFn: async (selected: string | null): Promise<InstallStatus> => {
      const response = await authenticatedFetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directory: selected }),
      });
      if (!response.ok) throw new Error(response.status === 400 ? "invalid-directory" : "game-install-save");
      return response.json();
    },
    onSuccess: async (status) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, status);
      setDraft(null);
    },
  });
  const status = install.data;
  const directory = draft ?? status?.directory ?? "";
  const selectedDirectory = directory.trim();
  const canSave = selectedDirectory !== "" && selectedDirectory !== status?.directory;
  const busy = picker.isPending || save.isPending;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {heading}
          <span role="status" className="text-sm text-app-text-muted">
            {install.isPending ? m.common_loading() : install.isError ? m.game_install_load_error() : !status ? m.game_install_unavailable() : (
              <Badge variant={status.detected ? "success" : "warning"}>
                {status.detected ? m.game_install_detected() : m.game_install_missing()}
              </Badge>
            )}
          </span>
        </div>
        {toggle}
      </div>
      {status && (
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (!busy && canSave) save.mutate(selectedDirectory); }}>
          <div className="flex flex-wrap items-baseline gap-x-2">
            <label htmlFor={`${gameId}-folder`} className="text-sm text-app-text">{m.game_install_folder({ game: name })}</label>
            {status.source && <span className="text-sm text-app-text-muted">{status.source === "manual" ? m.game_install_manual() : m.game_install_automatic()}</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Input id={`${gameId}-folder`} className="min-w-0 flex-1" value={directory} disabled={busy} spellCheck={false} autoComplete="off" onChange={(event) => {
              setDraft(event.target.value);
              save.reset();
              picker.reset();
            }} />
            <Button type="button" variant="app-outline" disabled={busy} onClick={() => {
              save.reset();
              picker.mutate(status.directory ?? undefined, { onSuccess: ({ directory: selected }) => { if (selected) setDraft(selected); } });
            }}>{m.storage_directory_browse()}</Button>
            <Button type="submit" disabled={busy || !canSave}>{m.common_save()}</Button>
            {status.source === "manual" && <Button type="button" variant="app-outline" disabled={busy} onClick={() => { picker.reset(); save.mutate(null); }}>{m.game_install_use_automatic()}</Button>}
          </div>
          {picker.isError && <p role="alert" className="text-sm text-destructive">{m.game_install_picker_error()}</p>}
          {save.isError && <p role="alert" className="text-sm text-destructive">{save.error.message === "invalid-directory" ? m.game_install_invalid() : m.game_install_save_error()}</p>}
        </form>
      )}
    </div>
  );
}

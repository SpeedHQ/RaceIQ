import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { useSelectRecordingDirectory } from "../storage/recording-storage";
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";

type InstallStatus = { directory: string | null; source: "automatic" | "manual" | null; detected: boolean };

function useGameInstall(gameId: GameId) {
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
  return { install, picker, save, draft, setDraft };
}

type GameInstall = ReturnType<typeof useGameInstall>;

function installStateText({ isPending, isError, data }: GameInstall["install"]): string {
  if (isPending) return m.common_loading();
  if (isError) return m.game_install_load_error();
  if (!data) return m.game_install_unavailable();
  return data.detected ? m.game_install_detected() : m.game_install_missing();
}

export function GameInstallLocation({ gameId, name, toggle }: {
  gameId: GameId;
  name: string;
  toggle: ReactNode;
}) {
  const gameInstall = useGameInstall(gameId);
  const [editing, setEditing] = useState(false);
  const status = gameInstall.install.data;
  const editLabel = editing ? m.common_close() : m.common_edit();

  return (
    <div className="space-y-3">
      <SettingRow id={`game-${gameId}`} label={name} help={<span role="status" className={status?.detected ? "text-status-success" : undefined}>{installStateText(gameInstall.install)}</span>}>
        {status && (
          <Button type="button" variant="app-ghost" aria-expanded={editing} aria-label={`${editLabel} ${m.game_install_folder({ game: name })}`} onClick={() => setEditing(!editing)}>
            {editLabel}
          </Button>
        )}
        {toggle}
      </SettingRow>
      {status && editing && <GameFolderForm gameId={gameId} name={name} status={status} gameInstall={gameInstall} />}
    </div>
  );
}

function GameFolderForm({ gameId, name, status, gameInstall: { picker, save, draft, setDraft } }: {
  gameId: GameId;
  name: string;
  status: InstallStatus;
  gameInstall: GameInstall;
}) {
  const directory = draft ?? status.directory ?? "";
  const selectedDirectory = directory.trim();
  const canSave = selectedDirectory !== "" && selectedDirectory !== status.directory;
  const busy = picker.isPending || save.isPending;
  const manual = status.source === "manual";
  return (
    <form className="space-y-3 rounded-lg bg-app-card-raised p-4" onSubmit={(event) => { event.preventDefault(); if (!busy && canSave) save.mutate(selectedDirectory); }}>
      <div className="flex flex-wrap items-baseline gap-x-2 text-app-detail">
        <label htmlFor={`${gameId}-folder`} className="text-app-text">{m.game_install_folder({ game: name })}</label>
        {status.source && <span className="text-app-text-secondary">{manual ? m.game_install_manual() : m.game_install_automatic()}</span>}
      </div>
      <Input id={`${gameId}-folder`} value={directory} disabled={busy} spellCheck={false} autoComplete="off" onChange={(event) => {
        setDraft(event.target.value);
        save.reset();
        picker.reset();
      }} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="!rounded-full" disabled={busy || !canSave}>{m.common_save()}</Button>
        <Button type="button" variant="outline" className="!rounded-full" disabled={busy} onClick={() => {
          save.reset();
          picker.mutate(status.directory ?? undefined, { onSuccess: ({ directory: selected }) => { if (selected) setDraft(selected); } });
        }}>{m.storage_directory_browse()}</Button>
        {manual && <Button type="button" variant="outline" className="!rounded-full" disabled={busy} onClick={() => { picker.reset(); save.mutate(null); }}>{m.game_install_use_automatic()}</Button>}
      </div>
      <FolderErrors picker={picker} save={save} />
    </form>
  );
}

function FolderErrors({ picker, save }: Pick<GameInstall, "picker" | "save">) {
  return (
    <>
      {picker.isError && <p role="alert" className="text-app-detail text-status-danger">{m.game_install_picker_error()}</p>}
      {save.isError && <p role="alert" className="text-app-detail text-status-danger">{save.error.message === "invalid-directory" ? m.game_install_invalid() : m.game_install_save_error()}</p>}
    </>
  );
}

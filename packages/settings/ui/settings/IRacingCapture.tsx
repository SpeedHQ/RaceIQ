import { Alert, AlertDescription, AlertTitle, Badge, Button } from "../bindings";
import type { SettingsMessages } from "../../contracts";
import { useSettingsHost } from "../host";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAllGames } from "@raceiq/shared/games/registry";
import type { IRacingCaptureStatus } from "@raceiq/shared/integrations/iracing-capture";


const queryKey = ["iracing-capture-status"];

function stateLabel(m: SettingsMessages, state: IRacingCaptureStatus["state"]): string {
  switch (state) {
    case "unavailable": return m.settings_iracing_state_unavailable();
    case "disconnected": return m.settings_iracing_state_disconnected();
    case "waiting-for-iracing": return m.settings_iracing_state_waiting_iracing();
    case "waiting-for-recording": return m.settings_iracing_state_waiting_recording();
    case "recording": return m.settings_iracing_state_recording();
    case "saving": return m.settings_iracing_state_saving();
    case "error": return m.settings_iracing_state_error();
  }
}

function reasonLabel(m: SettingsMessages, reason: NonNullable<IRacingCaptureStatus["reason"]>): string {
  switch (reason) {
    case "unsupported-platform": return m.settings_iracing_reason_unsupported();
    case "feature-disabled": return m.settings_iracing_reason_feature_disabled();
    case "documents-unavailable": return m.settings_iracing_reason_documents();
    case "sdk-command-failed": return m.settings_iracing_reason_sdk();
    case "archive-failed": return m.settings_iracing_reason_archive();
  }
}

export function IRacingCapture() {
  const { client, m } = useSettingsHost();
  const queryClient = useQueryClient();
  const enabled = getAllGames().some((game) => game.id === "iracing");
  const query = useQuery({
    queryKey,
    enabled,
    queryFn: async () => {
      const response = await client.api.iracing.capture.$get();
      if (!response.ok) throw new Error(String(response.status));
      return await response.json();
    },
    refetchInterval: 2000,
  });
  const mutation = useMutation({
    mutationFn: async (connected: boolean) => {
      const response = await client.api.iracing.capture.$put({ json: { connected } });
      if (!response.ok) throw new Error(String(response.status));
      return await response.json();
    },
    onSuccess: async (status) => {
      queryClient.setQueryData(queryKey, status);
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: async () => { await queryClient.invalidateQueries({ queryKey }); },
  });

  if (!enabled) return null;

  const status = query.data;
  return (
    <section aria-labelledby="iracing-capture-heading" className="mt-3 flex flex-col gap-4 border-t border-app-border pt-3">
      <div>
        <h4 id="iracing-capture-heading" className="text-sm font-semibold text-app-text">{m.settings_iracing_title()}</h4>
        <p className="text-sm text-app-text-muted">{m.settings_iracing_description()}</p>
      </div>
      <Alert>
        <AlertTitle>{m.settings_iracing_opt_in_title()}</AlertTitle>
        <AlertDescription>{m.settings_iracing_opt_in_description()}</AlertDescription>
      </Alert>
      <div className="flex flex-wrap items-center gap-3">
        {status && <StatusBadge m={m} state={status.state} />}
        {status?.connected && <span className="text-sm text-muted-foreground">{m.settings_iracing_armed()}</span>}
      </div>
      {query.isError && <Alert variant="destructive" role="alert"><AlertTitle>{m.settings_iracing_query_error_title()}</AlertTitle><AlertDescription>{m.settings_iracing_query_error()}</AlertDescription></Alert>}
      {mutation.isError && <Alert variant="destructive" role="alert"><AlertTitle>{m.settings_iracing_mutation_error_title()}</AlertTitle><AlertDescription>{m.settings_iracing_mutation_error()}</AlertDescription></Alert>}
      {status && <StatusAlerts m={m} status={status} />}
      {status && <StatusDetails m={m} status={status} />}
      <p className="text-xs text-muted-foreground">{m.settings_iracing_local_files_note()}</p>
      <div>
        <Button type="button" aria-busy={query.isLoading || mutation.isPending} disabled={query.isLoading || query.isError || mutation.isPending || !status?.supported} onClick={() => mutation.mutate(!status?.connected)}>
          {buttonLabel(m, query.isLoading || mutation.isPending, status?.connected)}
        </Button>
      </div>
    </section>
  );
}

type Props = { m: SettingsMessages; status: IRacingCaptureStatus };

function badgeVariant(state: IRacingCaptureStatus["state"]) {
  if (state === "recording") return "success";
  if (state === "error") return "danger";
  return "neutral";
}

function StatusBadge({ m, state }: { m: SettingsMessages; state: IRacingCaptureStatus["state"] }) {
  return <Badge variant={badgeVariant(state)} aria-live="polite">{stateLabel(m, state)}</Badge>;
}

function buttonLabel(m: SettingsMessages, pending: boolean, connected: boolean | undefined): string {
  if (pending) return m.settings_iracing_pending();
  return connected ? m.settings_iracing_disconnect() : m.settings_iracing_connect();
}

function StatusAlerts({ m, status }: Props) {
  return (
    <>
      {!status.supported && <Alert variant="destructive"><AlertTitle>{m.settings_iracing_unavailable_title()}</AlertTitle><AlertDescription>{status.reason ? reasonLabel(m, status.reason) : m.settings_iracing_reason_unsupported()}</AlertDescription></Alert>}
      {status.state === "error" && status.reason && <Alert variant="destructive" role="alert"><AlertTitle>{m.settings_iracing_state_error()}</AlertTitle><AlertDescription>{reasonLabel(m, status.reason)}</AlertDescription></Alert>}
    </>
  );
}

function StatusDetails({ m, status }: Props) {
  return (
    <dl className="grid gap-2 text-sm sm:grid-cols-2">
      <div><dt className="font-medium">{m.settings_iracing_source_directory()}</dt><dd className="break-all text-muted-foreground">{status.sourceDirectory ?? m.settings_iracing_not_available()}</dd></div>
      <div><dt className="font-medium">{m.settings_iracing_archive_directory()}</dt><dd className="break-all text-muted-foreground">{status.archiveDirectory}</dd></div>
      <div><dt className="font-medium">{m.settings_iracing_saved_count()}</dt><dd className="text-muted-foreground">{status.savedFiles}</dd></div>
      <div><dt className="font-medium">{m.settings_iracing_last_file()}</dt><dd className="break-all text-muted-foreground">{status.lastSavedFile ?? m.settings_iracing_none()}</dd></div>
    </dl>
  );
}

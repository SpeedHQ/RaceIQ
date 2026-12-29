import { client } from "@/lib/rpc";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";

export async function installUpdate(setError: (error: string | null) => void): Promise<void> {
  setError(null);
  telemetryStore.actions.setUpdateProgress({ stage: "downloading", percent: 0 });
  try {
    const res = await client.api.update.apply.$post();
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `${m.update_failed_status()} (${res.status})`);
    }
  } catch (e: unknown) {
    setError(e instanceof Error ? e.message : m.update_failed());
    telemetryStore.actions.setUpdateProgress(null);
  }
}

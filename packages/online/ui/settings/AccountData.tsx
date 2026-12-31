import { Download } from "lucide-react";
import { useState } from "react";
import { ConfirmAction } from "../components/ConfirmAction";
import { useOnlineHost } from "../hooks/raceiq-online";
import { onlineErrorMessage } from "../messages";
import { PILL } from "./SettingsCard";
import type { SharingChoices } from "./useSharingChoices";

function saveFile(data: string) {
  const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "raceiq-my-data.json";
  link.click();
  // Some browsers read the address only after the click has returned.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function AccountData({ choices, onDeleted }: { choices: SharingChoices; onDeleted: () => void }) {
  const { Button, m } = useOnlineHost();
  const { online, state, pending } = choices;
  const [download, setDownload] = useState<{ status: "idle" | "loading" | "done" } | { status: "failed"; message: string }>({ status: "idle" });

  async function downloadData() {
    setDownload({ status: "loading" });
    const result = await online.exportAccount();
    if (!result?.ok) {
      setDownload({ status: "failed", message: m.online_download_data_failed({ reason: result ? onlineErrorMessage(result.error.code, m) : m.online_transport_error() }) });
      return;
    }
    saveFile(result.data);
    setDownload({ status: "done" });
  }
  async function deleteAccount(): Promise<string | null> {
    const result = await online.deleteAccount();
    if (!result) return m.online_delete_account_unknown();
    if (!result.ok) return m.online_delete_account_failed({ reason: onlineErrorMessage(result.error.code, m) });
    onDeleted();
    return null;
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button variant="app-outline" className={PILL} disabled={!online.canAuthenticate || download.status === "loading"} onClick={() => void downloadData()}>
          <Download aria-hidden="true" />{m.online_download_data()}
        </Button>
        <ConfirmAction
          label={m.online_delete_account()}
          question={m.online_delete_account_question()}
          help={m.online_delete_account_help()}
          cancelLabel={m.online_keep_account()}
          disabled={pending || !online.canAuthenticate || state?.service !== "available"}
          onConfirm={deleteAccount}
        />
      </div>
      <div role="status" className="text-app-detail text-app-text-secondary">
        {download.status === "loading" && <p>{m.online_download_data_loading()}</p>}
        {download.status === "done" && <p>{m.online_download_data_done()}</p>}
      </div>
      {download.status === "failed" && <p role="alert" className="text-app-detail text-status-danger">{download.message}</p>}
    </div>
  );
}

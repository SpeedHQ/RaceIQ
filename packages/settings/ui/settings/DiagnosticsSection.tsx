import { client } from "@raceiq/client-platform/rpc/platform-client";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { ClassificationMigrationMaintenance } from "@raceiq/sessions-page/ui";
import { useState } from "react";
import { detectBrowser } from "./browser-detect";

export function DiagnosticsSection() {
  const [status, setStatus] = useState<"idle" | "downloading" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function handleDownload() {
    setStatus("downloading");
    setErrorMsg("");
    try {
      const browser = detectBrowser();
      const query: Record<string, string> = {
        browserName: browser.name,
        browserVersion: browser.version,
        browserEngine: browser.engine,
        browserUA: browser.userAgent,
      };

      // Get browser memory usage if available (Chrome/Edge)
      const perf = performance as unknown as {
        memory?: { usedJSHeapSize: number };
      };
      if (typeof perf.memory === "object" && perf.memory?.usedJSHeapSize) {
        const memMB = Math.round(perf.memory.usedJSHeapSize / 1024 / 1024);
        query.browserMemory = memMB.toString();
      }

      const res = await client.api.diagnostics.$get({ query });
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `raceiq-diagnostics-${new Date().toISOString().replace(/[:.]/g, "-")}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus("idle");
    } catch (err) {
      setStatus("error");
      setErrorMsg(err instanceof Error ? err.message : m.diag_download_failed());
    }
  }

  return (
    <div className="space-y-9">
      <div className="space-y-4">
        <SettingRow id="diagnostics-download" label={m.diag_download_button()} help={m.diag_desc()}>
          <Button onClick={handleDownload} disabled={status === "downloading"} className="!rounded-full">
            {status === "downloading" ? m.diag_collecting() : m.diag_download_button()}
          </Button>
        </SettingRow>
        {status === "error" && <p className="text-app-detail text-status-danger">{errorMsg}</p>}
        <div className="space-y-2 rounded-lg bg-app-card-raised p-4 text-app-detail text-app-text-secondary">
          <p>{m.diag_zip_contains()}</p>
          <ul className="list-inside list-disc space-y-1">
            <li><span className="text-app-text">diagnostics.json</span> {m.diag_json_desc()}</li>
            <li><span className="text-app-text">logs.txt</span> {m.diag_logs_desc()}</li>
          </ul>
        </div>
      </div>
      <SettingGroup id="lap-classification"><ClassificationMigrationMaintenance /></SettingGroup>
    </div>
  );
}

import { formatBytes } from "@raceiq/client-platform/format/format-bytes";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import { InstallProgress, type SpeechModel } from "@raceiq/voice-input";

const MODEL_STATES = {
  installed: "ai_voice_model_installed",
  unsupported: "ai_voice_model_unsupported",
  missing: "ai_voice_model_missing",
} as const satisfies Record<Exclude<VoiceChatModelStatus["state"], "installing">, keyof typeof m>;

const PILL = "h-9 !rounded-full px-4 pointer-coarse:h-11";
const CANCEL = `${PILL} bg-app-selected text-app-text hover:bg-app-border`;
const CONFIRM = `${PILL} bg-app-text text-app-card hover:bg-app-text-secondary hover:text-app-card`;

/** Installs the speech model, or starts voice chat once it is there. */
export function VoiceSetup({ model: { status, failed, installing, install }, onBegin, onCancel }: { model: SpeechModel; onBegin: () => void; onCancel: () => void }) {
  return (
    <div className="flex flex-col gap-3.5 rounded-[22px] bg-app-card-raised px-4 pt-4 pb-3.5 text-app-subtext text-app-text">
      <div aria-live="polite" className="flex min-w-0 flex-col gap-1">
        <p className="font-semibold">{m.ai_voice_title()}</p>
        {status?.state === "installing" && <InstallProgress status={status} />}
        {status && status.state !== "installing" && (
          <p className="flex flex-wrap justify-between gap-x-3">
            {status.downloadBytes > 0 && <span>{m.ai_voice_model_size({ size: formatBytes(status.downloadBytes) })}</span>}
            <span className="text-app-text-muted">{m[MODEL_STATES[status.state]]()}</span>
          </p>
        )}
        {status?.error && <p role="alert" className="text-status-danger wrap-anywhere">{m.ai_voice_install_failed({ reason: status.error })}</p>}
        {failed && <p role="alert" className="text-status-danger">{m.ai_voice_status_failed()}</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="app-ghost" className={CANCEL} onClick={onCancel}>{m.common_cancel()}</Button>
        {status?.state === "missing" && <Button type="button" variant="app-ghost" className={CONFIRM} disabled={installing} onClick={install}>{status.error ? m.ai_voice_install_retry() : m.ai_voice_install()}</Button>}
        {status?.state === "installed" && <Button type="button" variant="app-ghost" className={CONFIRM} onClick={onBegin}>{m.ai_voice_begin()}</Button>}
      </div>
    </div>
  );
}

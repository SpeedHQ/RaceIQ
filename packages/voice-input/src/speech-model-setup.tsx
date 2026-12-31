import { formatBytes } from "@raceiq/client-platform/format/format-bytes";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import { InstallProgress } from "./install-progress";
import type { SpeechModel } from "./speech-model";

const MODEL_STATES = {
  installed: "ai_voice_model_installed",
  unsupported: "ai_voice_model_unsupported",
  missing: "ai_voice_model_missing",
} as const satisfies Record<Exclude<VoiceChatModelStatus["state"], "installing">, keyof typeof m>;

interface SpeechModelSetupProps {
  model: SpeechModel;
  onBegin: () => void;
  onCancel: () => void;
}

export function SpeechModelSetup(props: SpeechModelSetupProps) {
  const { model: { status, failed } } = props;
  return (
    <div className="flex flex-wrap items-center justify-center gap-2" aria-live="polite">
      {status?.state === "installing" && <InstallProgress status={status} />}
      {status && status.state !== "installing" && (
        <p>
          {status.downloadBytes > 0 && `${m.ai_voice_model_size({ size: formatBytes(status.downloadBytes) })} · `}
          {m[MODEL_STATES[status.state]]()}
        </p>
      )}
      {status?.error && <p role="alert" className="text-status-danger">{m.ai_voice_install_failed({ reason: status.error })}</p>}
      {failed && <p role="alert" className="text-status-danger">{m.ai_voice_status_failed()}</p>}
      <SetupActions {...props} />
    </div>
  );
}

function SetupActions({ model: { status, installing, install }, onBegin, onCancel }: SpeechModelSetupProps) {
  return (
    <>
      {status?.state === "missing" && (
        <Button type="button" variant="app-primary" size="app-sm" disabled={installing} onClick={install}>
          {status.error ? m.ai_voice_install_retry() : m.ai_voice_install()}
        </Button>
      )}
      {status?.state === "installed" && <Button type="button" variant="app-primary" size="app-sm" onClick={onBegin}>{m.ai_voice_begin()}</Button>}
      <Button type="button" variant="app-outline" size="app-sm" onClick={onCancel}>{m.common_cancel()}</Button>
    </>
  );
}

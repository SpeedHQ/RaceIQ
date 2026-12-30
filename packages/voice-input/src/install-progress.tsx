import { formatBytes } from "@raceiq/client-platform/format/format-bytes";
import { m } from "@raceiq/client-platform/messages";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";

/** How far a speech model install is, across downloading and unpacking. */
export function InstallProgress({ status: { progress, downloadBytes } }: { status: VoiceChatModelStatus }) {
  if (!progress) return <p>{m.ai_voice_model_installing()}</p>;
  const stage = progress.stage === "downloading" ? m.ai_voice_model_downloading() : m.ai_voice_model_unpacking();
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <p className="flex justify-between gap-x-3 tabular-nums">
        <span>{stage}{progress.stage === "downloading" && downloadBytes > 0 && ` ${formatBytes(downloadBytes)}`}</span>
        <span className="text-app-text-muted">{progress.percent}%</span>
      </p>
      <div role="progressbar" aria-label={m.ai_voice_model_installing()} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent} className="h-1 overflow-hidden rounded-full bg-app-text/10">
        <div className="h-full rounded-full bg-app-accent transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${progress.percent}%` }} />
      </div>
    </div>
  );
}

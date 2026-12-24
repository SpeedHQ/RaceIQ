import { Gamepad2, HardDrive } from "lucide-react";
import { useSettingsHost } from "../../host";

const NODE_CLASS = "flex size-14 shrink-0 items-center justify-center rounded-xl border border-app-border bg-app-surface-alt text-app-text-secondary";

function RecordingGraphic() {
  return (
    <div aria-hidden="true" data-slot="recording-graphic" className="mb-6 flex w-full max-w-md items-center">
      <div className={NODE_CLASS}>
        <Gamepad2 className="size-7" strokeWidth={1.5} />
      </div>
      <div className="h-px min-w-3 flex-1 bg-app-border" />
      <div className="relative w-44 shrink rounded-xl border border-app-accent/40 bg-app-accent/5 px-3 py-4">
        <span className="absolute left-2.5 top-2.5 size-2 rounded-full bg-status-danger motion-safe:animate-pulse" />
        <svg viewBox="0 0 260 80" fill="none" className="h-auto w-full">
          <polyline
            points="0,65 20,63 35,25 50,20 70,23 90,60 110,65 125,30 145,15 165,18 180,55 200,63 220,25 240,12 260,15"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="500"
            className="stroke-app-accent motion-safe:animate-[drawLine_2s_ease-out_forwards] motion-safe:[stroke-dashoffset:500]"
          />
        </svg>
      </div>
      <div className="h-px min-w-3 flex-1 bg-app-border" />
      <div className={NODE_CLASS}>
        <HardDrive className="size-7" strokeWidth={1.5} />
      </div>
    </div>
  );
}

export function RecordingStep() {
  const { m } = useSettingsHost();
  return (
    <div className="flex flex-col items-center justify-center py-6 text-center">
      <RecordingGraphic />
      <h2 className="mb-2 text-2xl font-bold tracking-tight text-app-text">{m.ob_recording_title()}</h2>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-app-text-muted">{m.ob_community_recording()}</p>
      <p className="mt-3 max-w-md text-sm leading-relaxed text-app-text-muted">{m.ob_recording_motec()}</p>
    </div>
  );
}

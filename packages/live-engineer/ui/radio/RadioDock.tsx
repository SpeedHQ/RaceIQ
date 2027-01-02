import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import { useNavigate } from "@tanstack/react-router";
import { Headphones, Mic } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AskEngineerPanel } from "./AskEngineerPanel";
import { voiceStatusKey } from "./EngineerVoiceControls";
import { RadioAudioSettings, RadioGameSettings } from "./RadioSettings";
import { useSharedEngineerVoice } from "./useEngineerVoice";

/** `inline` puts a labelled button where the page renders it instead of the fixed corner dock. */
export function RadioDock({ children, inline = false }: { children?: ReactNode; inline?: boolean }) {
  const voice = useSharedEngineerVoice();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const voiceStatus = voiceStatusKey(voice.snapshot);
  const label = voiceStatus ? `${m.label_radio()}: ${m[voiceStatus]()}` : m.label_radio();
  const dockRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    // Global package notifications clear the complete Radio stack, including callouts.
    const update = () => document.documentElement.style.setProperty("--radio-dock-clearance", `${dock.getBoundingClientRect().height + 8}px`);
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    update();
    return () => { observer.disconnect(); document.documentElement.style.removeProperty("--radio-dock-clearance"); };
  }, []);
  return <>
    <div ref={inline ? undefined : dockRef} className={inline ? "relative" : "fixed right-4 bottom-4 z-50 flex flex-col items-end gap-2"}>
      {children}
      <Dialog open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-2">
          {voiceStatus && <span aria-hidden="true" className={`rounded border border-app-border bg-app-surface px-2 py-1 text-xs text-app-text ${inline ? "absolute top-full right-0 z-10 mt-1 whitespace-nowrap" : ""}`}>{m[voiceStatus]()}</span>}
          <DialogTrigger render={inline
            ? <Button type="button" variant="app-ghost" aria-label={label} title={label} className="h-[38px] !rounded-full bg-app-card px-4 text-app-text hover:bg-app-card-raised" />
            : <Button type="button" size="icon-lg" variant="app-outline" aria-label={label} title={label} />}>{voiceStatus ? <Mic aria-hidden="true" /> : <Headphones aria-hidden="true" />}{inline && <span className="@max-[1399px]/workspace:sr-only">{m.label_radio()}</span>}</DialogTrigger>
        </div>
        <DialogContent size="sm">
          <DialogHeader><DialogTitle>{m.label_radio()}</DialogTitle><DialogDescription>{m.settings_radio_desc()}</DialogDescription></DialogHeader>
          <AskEngineerPanel voice={voice} onOpenSettings={() => { setOpen(false); void navigate({ to: "/settings/$section", params: { section: "live-engineer" } }); }} />
          <RadioGameSettings />
          <RadioAudioSettings />
        </DialogContent>
      </Dialog>
    </div>
  </>;
}

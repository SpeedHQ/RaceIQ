import { FOCUS_MODES, type SpectateFocus, type SpectateFocusMode } from "./spectate-focus";
import { AudioWaveform, Battery, BatteryCharging, CircleGauge, Gauge, Scale, SlidersHorizontal, Zap } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";

const FOCUS_ICONS = { inputs: SlidersHorizontal, ers: Zap, battery: Battery, "state-of-charge": BatteryCharging, "virtual-energy": CircleGauge, balance: Scale, speed: Gauge };

export function SpectateFocusToolbar({ focus, onChange, availableModes, single = false, inputWall, onInputWallChange }: {
  focus: SpectateFocus; onChange: (mode: SpectateFocusMode) => void; availableModes: readonly SpectateFocusMode[]; single?: boolean;
  inputWall: boolean; onInputWallChange: (enabled: boolean) => void;
}) {
  const inputsActive = focus.mode === "inputs";
  return (
    <TooltipProvider delay={0}>
      <div role="toolbar" aria-label={m.spectate_view_focus_mode()} aria-orientation="vertical"
        className="group absolute right-3 top-3 z-40 flex flex-col rounded-sm border border-app-border bg-app-surface/90 p-0 sm:top-1/2 sm:-translate-y-1/2"
      data-focus-mode={focus.mode}>
      {inputsActive && (
        // Inputs-only options sit one layer out, level with the Inputs button.
        <div role="group" aria-label={m.spectate_inputs()} className="absolute right-full top-0 mr-1 flex flex-col rounded-sm border border-app-border bg-app-surface/90 p-0">
          <Tooltip>
            <TooltipTrigger render={<button type="button" role="switch" aria-checked={inputWall} data-active={inputWall || undefined} aria-label={m.spectate_input_wall()} onClick={() => onInputWallChange(!inputWall)}
              className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${inputWall ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`} />}>
              <AudioWaveform size={16} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent role="tooltip" side="left">{m.spectate_input_wall()}</TooltipContent>
          </Tooltip>
        </div>
      )}
      {FOCUS_MODES.map(({ mode, label }) => {
        if (!availableModes.includes(mode)) return null;
        const Icon = FOCUS_ICONS[mode];
        return (
          <Tooltip key={mode}>
            <TooltipTrigger render={<button type="button" aria-label={label} aria-pressed={focus.mode === mode} data-active={focus.mode === mode || undefined} onClick={() => onChange(mode)}
              className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${focus.mode === mode ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`} />}>
              <Icon size={16} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent role="tooltip" side="right">{label}</TooltipContent>
          </Tooltip>
        );
      })}
      <div role="group" aria-label={m.spectate_view_line_legend()}
        className={`pointer-events-none absolute right-full top-0 ${inputsActive ? "mr-14 sm:mr-10" : "mr-2"} flex w-max max-w-[calc(100vw-5rem)] flex-col gap-1 rounded-sm border border-app-border bg-app-surface/95 p-2 text-app-caption text-app-text-secondary opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none`}>
        <strong className="text-app-text">{m.spectate_view_focus_title({ mode: FOCUS_MODES.find(({ mode }) => mode === focus.mode)?.label ?? "" })}</strong>
        {focus.legend.map(({ label, token }) => (
          <span key={label} className="inline-flex items-center gap-1 whitespace-nowrap">
            <i aria-hidden="true" className="h-0.5 w-3" style={{ background: `var(${token})` }} />{label}
          </span>
        ))}
        {!single && <><span className="whitespace-nowrap">{m.spectate_view_track_sides()}</span>
        <span className="whitespace-nowrap">{m.spectate_view_overview_lines()}</span></>}
      </div>
    </div>
    </TooltipProvider>
    );
}

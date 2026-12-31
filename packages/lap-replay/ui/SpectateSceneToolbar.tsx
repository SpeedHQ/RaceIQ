import { useRef, useState, type ButtonHTMLAttributes, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Navigation, Footprints, CarFront, Route, Spline, Sparkles, Map, Info, Mountain, Grid3x3 } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import type { VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";
import type { CarModelMode, TireTrailMode } from "./SpectateSceneRuntime";
import type { RacingLineMode } from "./useSceneRacingLine";

/** In the order their buttons step through them. */
export const CAR_MODEL_MODES: readonly CarModelMode[] = ["solid", "hidden", "wire"];
export const TIRE_TRAIL_MODES: readonly TireTrailMode[] = ["off", "short", "full"];
type Setter<T> = Dispatch<SetStateAction<T>>;

function nextMode<T>(modes: readonly T[], mode: T): T {
  return modes[(modes.indexOf(mode) + 1) % modes.length]!;
}

type ToolbarTooltipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  tooltip: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
};
function ToolbarTooltip({ tooltip, side = "right", children, ...buttonProps }: ToolbarTooltipProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip
      open={open}
      onOpenChange={(next, details) => {
        // Toggling a scene mode moves focus away from the button; keep the label up while the pointer is still on it.
        if (!next && details.reason === "trigger-focus" && button.current?.matches(":hover")) return;
        setOpen(next);
      }}
    >
      <TooltipTrigger closeOnClick={false} render={<button ref={button} {...buttonProps} />}>{children}</TooltipTrigger>
      <TooltipContent role="tooltip" side={side}>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

type SceneButtonProps = Omit<ToolbarTooltipProps, "tooltip" | "type" | "aria-label" | "className"> & {
  label: string;
  /** Defaults to the label. */
  tooltip?: string;
  active: boolean;
};
function SceneButton({ label, tooltip = label, active, ...buttonProps }: SceneButtonProps) {
  const disabledStyle = buttonProps.disabled === undefined ? "" : " disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <ToolbarTooltip
      type="button"
      {...buttonProps}
      aria-label={label}
      data-active={active || undefined}
      tooltip={tooltip}
      className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent${disabledStyle} sm:size-7 ${active ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
    />
  );
}

function SceneSwitch({ checked, ...props }: Omit<SceneButtonProps, "active" | "role" | "aria-checked"> & { checked: boolean }) {
  return <SceneButton role="switch" aria-checked={checked} active={checked} {...props} />;
}

interface SceneryControl { game: string; enabled: boolean; style: VenueStyle; onToggle: () => void; onStyleToggle: () => void }

function SceneryButtons({ game, enabled, style, onToggle, onStyleToggle }: SceneryControl) {
  return (
    <>
      <SceneSwitch data-replay-scenery-toggle="" data-replay-native-space="" checked={enabled} label={m.spectate_track_scene({ game })} onClick={onToggle}>
        <Mountain size={16} aria-hidden="true" />
      </SceneSwitch>
      {enabled && <SceneSwitch data-replay-scenery-style={style} checked={style === "wireframe"} label={m.spectate_track_scene_wireframe({ game })} onClick={onStyleToggle}>
        <Grid3x3 size={16} aria-hidden="true" />
      </SceneSwitch>}
    </>
  );
}

const carModelLabels: Record<CarModelMode, () => string> = {
  solid: () => m.carwire_solid(),
  wire: () => m.carwire_wire(),
  hidden: () => m.carwire_hidden(),
};

function CarModelButton({ mode, onChange }: { mode: CarModelMode; onChange: Setter<CarModelMode> }) {
  const visible = mode !== "hidden";
  return (
    <SceneButton data-spectate-car-model-toggle="" data-car-model-mode={mode} aria-pressed={visible} active={visible} label={carModelLabels[mode]()} onClick={() => onChange((current) => nextMode(CAR_MODEL_MODES, current))}>
      <CarFront size={16} aria-hidden="true" />
    </SceneButton>
  );
}

const tireTrailLabels: Record<TireTrailMode, () => string> = {
  off: () => `${m.spectate_tire_trails()} · ${m.common_off()}`,
  short: () => m.spectate_tire_trails(),
  full: () => m.spectate_full_tire_trails(),
};

function TireTrailButton({ mode, onChange }: { mode: TireTrailMode; onChange: Setter<TireTrailMode> }) {
  return (
    <SceneButton data-tire-trail-mode={mode} active={mode !== "off"} label={tireTrailLabels[mode]()} onClick={() => onChange((current) => nextMode(TIRE_TRAIL_MODES, current))}>
      {mode === "full" ? (
        <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 1.5v2M12 20.5v2" />
          <path d="M10 13.5c0-1.5-1-2.6-1-4.3a3 3 0 0 1 6 0c0 1.7-.5 2.8-1 4.3zM10 16.5h4a2 2 0 0 1-4 0Z" />
        </svg>
      ) : <Footprints size={16} aria-hidden="true" />}
    </SceneButton>
  );
}

function RacingLineIcon({ mode, onTrack }: { mode: RacingLineMode; onTrack: boolean }) {
  if (mode === "generated") return <Sparkles size={16} aria-hidden="true" />;
  if (mode === "personal") return <Spline size={16} aria-hidden="true" />;
  return <Route size={16} className={mode === "track" && !onTrack ? "opacity-40" : undefined} aria-hidden="true" />;
}

interface RacingLineControl {
  mode: RacingLineMode;
  modes: readonly RacingLineMode[];
  label: string;
  /** Whether the scene found a line on this track to draw. */
  onTrack: boolean;
  onChange: (mode: RacingLineMode) => void;
}

function RacingLineButton({ mode, modes, label, onTrack, onChange }: RacingLineControl) {
  const shown = mode !== "off";
  return (
    <SceneButton data-racing-line-mode={mode} aria-pressed={shown} active={shown} label={label} onClick={() => onChange(nextMode(modes, mode))}>
      <RacingLineIcon mode={mode} onTrack={onTrack} />
    </SceneButton>
  );
}

interface PositionLockControl { locked: boolean; available: boolean; setPreferred: Setter<boolean> }

function PositionLockSwitch({ locked, available, setPreferred }: PositionLockControl) {
  return (
    <SceneSwitch checked={locked} disabled={!available} label={m.spectate_position_lock()} tooltip={available ? m.spectate_position_lock() : m.spectate_position_lock_unavailable()} onClick={() => setPreferred((preferred) => !preferred)}>
      <span className="flex items-center gap-0.5" aria-hidden="true">
        <CarFront size={10} />
        <CarFront size={10} />
      </span>
    </SceneSwitch>
  );
}

interface SpectateSceneToolbarProps {
  overviewVisible: boolean;
  setOverviewVisible: Setter<boolean>;
  /** Null for games without track scenery. */
  scenery: SceneryControl | null;
  carModelMode: CarModelMode;
  setCarModelMode: Setter<CarModelMode>;
  tireInfo: boolean;
  setTireInfo: Setter<boolean>;
  directionLock: boolean;
  setDirectionLock: Setter<boolean>;
  tireTrailMode: TireTrailMode;
  setTireTrailMode: Setter<TireTrailMode>;
  racingLine: RacingLineControl;
  /** Null for a single lap. */
  positionLock: PositionLockControl | null;
}

/** What the 3D scene shows and how its camera follows. */
export function SpectateSceneToolbar({ overviewVisible, setOverviewVisible, scenery, carModelMode, setCarModelMode, tireInfo, setTireInfo, directionLock, setDirectionLock, tireTrailMode, setTireTrailMode, racingLine, positionLock }: SpectateSceneToolbarProps) {
  const followLabel = positionLock ? m.spectate_direction_lock() : m.overlay_follow();
  return (
    <TooltipProvider delay={0}>
      <div role="toolbar" aria-label={followLabel} aria-orientation="vertical" className="absolute left-3 top-3 z-30 flex flex-col rounded-sm border border-app-border bg-app-surface/90 p-0 sm:top-1/2 sm:-translate-y-1/2">
        <SceneSwitch checked={overviewVisible} label={m.spectate_overview()} onClick={() => setOverviewVisible((shown) => !shown)}>
          <Map size={16} aria-hidden="true" />
        </SceneSwitch>
        {scenery && <SceneryButtons {...scenery} />}
        <CarModelButton mode={carModelMode} onChange={setCarModelMode} />
        <SceneSwitch data-tire-info-toggle="" checked={tireInfo} label={m.carwire_tire_info()} onClick={() => setTireInfo((shown) => !shown)}>
          <Info size={16} aria-hidden="true" />
        </SceneSwitch>
        <SceneSwitch checked={directionLock} label={followLabel} onClick={() => setDirectionLock((locked) => !locked)}>
          <Navigation size={16} className="-rotate-45" aria-hidden="true" />
        </SceneSwitch>
        <TireTrailButton mode={tireTrailMode} onChange={setTireTrailMode} />
        <RacingLineButton {...racingLine} />
        {positionLock && <PositionLockSwitch {...positionLock} />}
      </div>
    </TooltipProvider>
  );
}

import { useMemo, type CSSProperties } from "react";
import type { FlagId, FlagsProjection } from "../../lib/overlay-widgets/flags";
import { projectFlags } from "../../lib/overlay-widgets/flags";
import type { WidgetStatus } from "../../lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";
import { m } from "@raceiq/client-platform/messages";

const FLAG_LABEL: Record<FlagId, () => string> = {
  red: () => m.overlays_car_flag_red(),
  black: () => m.overlays_car_flag_black(),
  disqualify: () => m.overlays_car_flag_disqualify(),
  black_white: () => m.overlays_car_flag_black_white(),
  orange_circle: () => m.overlays_car_flag_orange_circle(),
  repair: () => m.overlays_car_flag_repair(),
  safety_car: () => m.overlays_car_flag_safety_car(),
  virtual_safety_car: () => m.overlays_car_flag_virtual_safety_car(),
  formation_lap: () => m.overlays_car_flag_formation_lap(),
  yellow: () => m.overlays_car_flag_yellow(),
  debris: () => m.overlays_car_flag_debris(),
  caution: () => m.overlays_car_flag_caution(),
  red_yellow_stripes: () => m.overlays_car_flag_red_yellow_stripes(),
  blue: () => m.overlays_car_flag_blue(),
  penalty: () => m.overlays_car_flag_penalty(),
  one_lap_to_green: () => m.overlays_car_flag_one_lap_to_green(),
  white: () => m.overlays_car_flag_white(),
  checkered: () => m.overlays_car_flag_checkered(),
  green: () => m.overlays_car_flag_green(),
};

const CHECKERED: CSSProperties = {
  backgroundImage: "repeating-conic-gradient(var(--flag-black) 0% 25%, var(--flag-white) 0% 50%)",
  backgroundSize: "16px 16px",
};
const STRIPES: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(45deg, var(--status-danger) 0 8px, var(--status-warning) 8px 16px)",
};
const FLAG_SWATCH: Record<FlagId, { className: string; style?: CSSProperties }> = {
  red: { className: "bg-status-danger" },
  black: { className: "bg-flag-black border border-flag-edge" },
  disqualify: { className: "bg-flag-black border border-flag-edge" },
  black_white: { className: "bg-flag-black border border-flag-edge" },
  orange_circle: { className: "bg-flag-orange" },
  repair: { className: "bg-flag-black border border-flag-edge" },
  safety_car: { className: "bg-status-warning" },
  virtual_safety_car: { className: "bg-status-warning" },
  formation_lap: { className: "bg-status-info" },
  yellow: { className: "bg-status-warning" },
  debris: { className: "bg-status-warning" },
  caution: { className: "bg-status-warning" },
  red_yellow_stripes: { className: "", style: STRIPES },
  blue: { className: "bg-status-info" },
  penalty: { className: "bg-status-danger" },
  one_lap_to_green: { className: "bg-status-success" },
  white: { className: "bg-flag-white" },
  checkered: { className: "", style: CHECKERED },
  green: { className: "bg-status-success" },
};

export function FlagsWidget({ unit }: { unit: "metric" | "imperial" }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<FlagsProjection | undefined>(
    () => feed.schema && feed.frame ? projectFlags(feed.schema, feed.frame) : undefined,
    [feed.schema, feed.frame],
  );
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection?.state ?? "waiting";
  const flags = projection?.state === "live" ? projection.flags : undefined;
  const [primary, ...others] = flags ?? [];
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} flex w-full items-center gap-4 px-3.5 py-3`} aria-label={m.overlays_car_flags_title()}>
          {flags === undefined
            ? <span className="text-2xl text-app-text-muted">—</span>
            : primary === undefined
              ? <span className="text-lg font-semibold text-app-text-muted">{m.overlays_car_flag_none()}</span>
              : (
                <>
                  <div className={`h-14 w-24 shrink-0 ${FLAG_SWATCH[primary].className}`} style={FLAG_SWATCH[primary].style} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-2xl font-semibold">{FLAG_LABEL[primary]()}</div>
                    {others.length > 0 && <div className="truncate text-app-label text-app-text-muted">{others.map((flag) => FLAG_LABEL[flag]()).join(" · ")}</div>}
                  </div>
                </>
              )}
        </section>
      )}
    </TimingWidgetFrame>
  );
}

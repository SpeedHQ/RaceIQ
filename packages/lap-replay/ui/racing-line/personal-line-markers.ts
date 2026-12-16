import type { CornerTarget, LapCornerComparison } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { ReplayUnits } from "../../contracts/host";
import type { ReplayMessages } from "@raceiq/lap-replay-contracts";
import type { PersonalLineMarker } from "../spectate-scene-worker-protocol";

type OffsetMessage = (input: { distance: string }) => string;

export function personalLineMarkers(
  corners: readonly CornerTarget[],
  laps: readonly LapCornerComparison[],
  m: ReplayMessages,
  units: ReplayUnits,
  locale: string,
): PersonalLineMarker[] {
  const yours = new Map(laps.map((corner) => [corner.index, corner]));
  const seconds = new Intl.NumberFormat(locale, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const distance = (metres: number) => String(Math.round(metres));
  const speed = (value: number) => String(Math.round(units.speed(value)));
  const apexOffset = (delta: number | null | undefined) => {
    if (delta == null) return null;
    const change = speed(Math.abs(delta));
    if (change === "0") return m.racing_line_banner_apex_on_target();
    const input = { speed: `${change} ${units.speedLabel}` };
    return delta > 0 ? m.racing_line_banner_apex_faster(input) : m.racing_line_banner_apex_slower(input);
  };
  const time = (delta: number | null | undefined) => {
    if (delta == null) return null;
    const formatted = seconds.format(Math.abs(delta));
    return delta > 0 ? m.racing_line_banner_loses({ seconds: formatted }) : m.racing_line_banner_gains({ seconds: formatted });
  };
  const offset = (delta: number | null | undefined, later: OffsetMessage, earlier: OffsetMessage, onTarget: () => string) => {
    if (delta == null) return null;
    const metres = distance(Math.abs(delta));
    if (metres === "0") return onTarget();
    return (delta > 0 ? later : earlier)({ distance: metres });
  };
  const detail = (...parts: (string | null)[]) => parts.filter((part) => part !== null).join(" · ") || null;

  return corners.flatMap((corner): PersonalLineMarker[] => {
    const lap = yours.get(corner.index);
    const lost = time(lap?.timeDelta);
    return [
      {
        at: corner.brakeAt,
        kind: "brake",
        banner: {
          heading: m.racing_line_banner_brake({ index: corner.index, distance: distance(corner.brakeAt) }).toLocaleUpperCase(locale),
          value: `${speed(corner.entrySpeed)} → ${speed(corner.apexSpeed)} ${units.speedLabel}`,
          detail: detail(offset(lap?.brakeDelta, m.racing_line_banner_brake_later, m.racing_line_banner_brake_earlier, m.racing_line_banner_brake_on_target), lost),
        },
      },
      {
        at: corner.apexAt,
        kind: "throttle-on",
        banner: {
          heading: m.racing_line_banner_throttle_on({ index: corner.index, distance: distance(corner.apexAt) }).toLocaleUpperCase(locale),
          value: m.racing_line_banner_apex({ speed: `${speed(corner.apexSpeed)} ${units.speedLabel}` }),
          detail: apexOffset(lap?.apexSpeedDelta),
        },
      },
      {
        at: corner.fullThrottleAt,
        kind: "throttle",
        banner: {
          heading: m.racing_line_banner_throttle({ index: corner.index, distance: distance(corner.fullThrottleAt) }).toLocaleUpperCase(locale),
          value: offset(lap?.fullThrottleDelta, m.racing_line_banner_throttle_later, m.racing_line_banner_throttle_earlier, m.racing_line_banner_throttle_on_target) ?? m.racing_line_banner_flat_out(),
          detail: lost,
        },
      },
    ];
  });
}

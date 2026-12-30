import { STEER_LOCK_KEY, WHEEL_STYLE_KEY, getSteeringLock, getWheelStyle } from "@raceiq/client-platform/settings/settings-storage";
import { m } from "@raceiq/client-platform/messages";
import { Input } from "@raceiq/client-ui/input";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { useState } from "react";
import { WheelPicker } from "../WheelPicker";

export function WheelSection() {
  const [steerLock, setSteerLock] = useState(() => String(getSteeringLock()));
  const [wheelStyle, setWheelStyle] = useState(() => getWheelStyle());
  return (
    <div className="space-y-6">
      <SettingRow
        id="wheel-style"
        label={m.settings_wheel_title()}
        help={<>{m.settings_wheel_desc()} <code className="break-all rounded bg-app-card-raised px-1 py-0.5">apps/client/public/wheels/</code></>}
        stacked
      >
        <WheelPicker
          variant="card"
          value={wheelStyle}
          onChange={(v) => {
            setWheelStyle(v);
            localStorage.setItem(WHEEL_STYLE_KEY, v);
          }}
        />
      </SettingRow>
      <SettingRow id="steer-lock" htmlFor="steer-lock" label={m.settings_steer_rotation_label()} help={m.settings_steer_rotation_desc()}>
        <Input
          id="steer-lock"
          type="number"
          min={180}
          max={1800}
          step={10}
          value={steerLock}
          onChange={(e) => {
            setSteerLock(e.target.value);
            const val = Number.parseInt(e.target.value, 10);
            if (!Number.isNaN(val) && val >= 180 && val <= 1800) localStorage.setItem(STEER_LOCK_KEY, String(val));
          }}
          className="w-24 tabular-nums"
        />
        <span className="text-app-detail text-app-text-secondary">°</span>
      </SettingRow>
    </div>
  );
}

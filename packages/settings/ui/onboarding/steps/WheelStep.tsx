import { WHEEL_STYLE_KEY, getWheelStyle } from "@raceiq/client-platform/settings/settings-storage";
import { m } from "@raceiq/client-platform/messages";
import { useState } from "react";
import { WheelPicker } from "../../settings/WheelPicker";
export function WheelStep() {
  const [wheelStyle, setWheelStyle] = useState(() => getWheelStyle());
  return (
    <div>
      <h2 className="text-sm font-semibold text-app-text mb-1">{m.ob_wheel_title()}</h2>
      <p className="text-xs text-app-text-muted mb-4">
        {m.ob_wheel_add_hint()} <code className="bg-app-surface-alt px-1 py-0.5 rounded">apps/client/public/wheels/</code>
      </p>
      <WheelPicker
        value={wheelStyle}
        onChange={(src) => {
          setWheelStyle(src);
          localStorage.setItem(WHEEL_STYLE_KEY, src);
        }}
      />
    </div>
  );
}

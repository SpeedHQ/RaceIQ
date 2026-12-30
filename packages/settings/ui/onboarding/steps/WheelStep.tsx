import { WHEEL_STYLE_KEY, getWheelStyle } from "@raceiq/client-platform/settings/settings-storage";
import { m } from "@raceiq/client-platform/messages";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useState } from "react";
import { WheelPicker } from "../../settings/WheelPicker";
import { ExampleDash } from "../DashPreview";
import { StepFrame } from "../StepFrame";

export function WheelStep() {
  const { displaySettings } = useSettings();
  const [wheelStyle, setWheelStyle] = useState(() => getWheelStyle());
  return (
    <StepFrame
      title={m.ob_wheel_question()}
      help={m.ob_wheel_help()}
      previewTitle={m.ob_welcome_feature_live()}
      example
      preview={<ExampleDash unit={displaySettings.unit} temperatureUnit={displaySettings.temperatureUnit} wheel={wheelStyle} />}
    >
      <WheelPicker
        variant="choices"
        value={wheelStyle}
        onChange={(src) => {
          setWheelStyle(src);
          localStorage.setItem(WHEEL_STYLE_KEY, src);
        }}
      />
      <p className="text-app-subtext text-app-text-secondary">
        {m.ob_wheel_add_hint()} <code className="font-sans text-app-text [overflow-wrap:anywhere]">apps/client/public/wheels/</code>
      </p>
    </StepFrame>
  );
}

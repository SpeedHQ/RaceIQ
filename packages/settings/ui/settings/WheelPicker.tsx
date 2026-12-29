import { fetchWheels } from "../rpc";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { WheelOption } from "../../contracts";
import { useEffect, useState } from "react";
import { ChoiceCards } from "../onboarding/ChoiceCards";

export function WheelPicker({ value, onChange, variant = "card" }: { value: string; onChange: (v: string) => void; variant?: "card" | "choices" }) {
  const [wheels, setWheels] = useState<WheelOption[]>([]);

  useEffect(() => {
    fetchWheels()
      .then(setWheels)
      .catch(() => {});
  }, []);

  if (wheels.length === 0) return <p className="text-sm text-app-text-muted">{m.wheel_no_images()}</p>;
  if (variant === "choices") {
    return <ChoiceCards ariaLabel={m.settings_wheel_title()} value={value} onValueChange={onChange} options={wheels.map(({ name, src }) => ({ value: src, label: name, image: src }))} />;
  }
  return (
    <div className="grid max-w-3xl grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
      {wheels.map((w) => (
        <Button
          type="button"
          key={w.id}
          aria-pressed={value === w.src}
          onClick={() => onChange(w.src)}
          className={`relative w-full min-w-0 !h-auto flex-col !items-stretch !justify-start !rounded-xl p-3 text-left transition-all ${value === w.src ? "bg-app-selected" : "bg-app-card-raised hover:bg-app-surface-hover"}`}
        >
          <div className="min-w-0 whitespace-normal break-words text-sm font-medium text-app-text">{w.name}</div>
          <div className="mt-2 flex h-24 items-center justify-center overflow-hidden">
            <img src={w.src} alt={w.name} className="h-full max-w-full object-contain" />
          </div>
        </Button>
      ))}
    </div>
  );
}

import { fetchWheels } from "../rpc";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { WheelOption } from "../../contracts";
import { useEffect, useState } from "react";

const LOOK = {
  box: {
    item: "rounded-lg border p-3",
    selected: "border-app-accent bg-app-accent/10 ring-1 ring-app-accent/30",
    idle: "border-app-border bg-app-surface-alt hover:border-app-border-hover",
    picture: "rounded-md border border-app-border bg-app-surface",
  },
  card: {
    item: "!rounded-xl p-3",
    selected: "bg-app-selected",
    idle: "bg-app-card-raised hover:bg-app-surface-hover",
    picture: "",
  },
} as const;

export function WheelPicker({ value, onChange, variant = "box" }: { value: string; onChange: (v: string) => void; variant?: keyof typeof LOOK }) {
  const look = LOOK[variant];
  const [wheels, setWheels] = useState<WheelOption[]>([]);

  useEffect(() => {
    fetchWheels()
      .then(setWheels)
      .catch(() => {});
  }, []);

  const currentSrc = value;

  return (
    <div className="grid max-w-3xl grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
      {wheels.map((w) => (
        <Button
          type="button"
          key={w.id}
          aria-pressed={currentSrc === w.src}
          onClick={() => onChange(w.src)}
          className={`relative w-full min-w-0 !h-auto flex-col !items-stretch !justify-start text-left transition-all ${look.item} ${currentSrc === w.src ? look.selected : look.idle}`}
        >
          <div className="min-w-0 whitespace-normal break-words text-sm font-medium text-app-text">{w.name}</div>
          <div className={`mt-2 h-24 flex items-center justify-center overflow-hidden ${look.picture}`}>
            <img src={w.src} alt={w.name} className="h-full max-w-full object-contain" />
          </div>
        </Button>
      ))}
      {wheels.length === 0 && <p className="text-sm text-app-text-muted">{m.wheel_no_images()}</p>}
    </div>
  );
}

import { ToggleGroup, ToggleGroupItem } from "@raceiq/client-ui/toggle-group";
import { Check } from "lucide-react";
import type { ReactNode } from "react";

function ChoiceMark({ selected }: { selected: boolean }) {
  return (
    <span aria-hidden="true" className={`grid size-5 shrink-0 place-items-center rounded-full ${selected ? "bg-app-text text-app-on-filled" : "border-2 border-app-text-dim"}`}>
      {selected && <Check className="size-3.5" strokeWidth={3} />}
    </span>
  );
}

export function ChoiceCards({ ariaLabel, options, value, onValueChange }: {
  ariaLabel: string;
  options: readonly { value: string; label: string; detail?: string; image?: string; icon?: ReactNode }[];
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <ToggleGroup
      aria-label={ariaLabel}
      value={[value]}
      onValueChange={([next]) => { if (next !== undefined) onValueChange(next); }}
      className="grid w-full gap-2"
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className="h-auto min-h-16 w-full min-w-0 shrink justify-start gap-3.5 rounded-2xl bg-app-card-raised px-4.5 py-3.5 text-left whitespace-normal hover:bg-app-surface-hover hover:text-app-text aria-pressed:bg-app-selected"
        >
          <ChoiceMark selected={option.value === value} />
          <span className="min-w-0 flex-1 text-app-body font-semibold text-app-text">
            {option.label}
            {option.detail && <small className="block text-app-subtext font-normal text-app-text-secondary">{option.detail}</small>}
          </span>
          {option.image && <img src={option.image} alt="" className="!pointer-events-none h-13 w-20 shrink-0 object-contain" />}
          {option.icon}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

import type { ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group";

type ToggleGroup03Option = {
  value: string;
  label: ReactNode;
};

type ToggleGroup03Props = {
  ariaLabel: string;
  options: readonly ToggleGroup03Option[];
  value: string;
  onValueChange: (value: string) => void;
  /** "pills" matches the rounded cards of the converted pages. */
  variant?: "box" | "pills";
};

const LOOK = {
  box: {
    group: "rounded border border-app-border bg-app-bg",
    item: "!rounded-none h-[30px] border border-transparent bg-app-bg px-3 py-1 text-app-text/90 hover:bg-muted aria-pressed:border-app-accent aria-pressed:bg-app-bg aria-pressed:text-app-accent",
  },
  pills: {
    group: "rounded-full bg-app-card-raised p-[3px]",
    item: "!rounded-full h-[30px] bg-transparent px-3 py-1 text-app-text-secondary hover:bg-app-surface-hover aria-pressed:bg-app-surface-hover aria-pressed:text-app-text",
  },
} as const;

export function ToggleGroup03({
  ariaLabel,
  options,
  value,
  onValueChange,
  variant = "box",
}: ToggleGroup03Props) {
  return (
    <ToggleGroup
      aria-label={ariaLabel}
      value={[value]}
      onValueChange={(nextValues) => {
        const nextValue = nextValues[0];
        if (nextValue !== undefined) onValueChange(nextValue);
      }}
      size="default"
      spacing={0}
      className={`shrink-0 gap-0 overflow-hidden ${LOOK[variant].group}`}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className={`text-app-label font-medium transition-colors hover:text-app-text ${LOOK[variant].item}`}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

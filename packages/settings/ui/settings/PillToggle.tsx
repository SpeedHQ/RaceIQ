import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import type { ComponentProps } from "react";

/** A choice between a few values. It scrolls by itself where a phone is too narrow for long labels. */
export function PillToggle(props: Omit<ComponentProps<typeof ToggleGroup03>, "variant">) {
  return <div className="max-w-full overflow-x-auto rounded-full"><ToggleGroup03 {...props} variant="pills" /></div>;
}

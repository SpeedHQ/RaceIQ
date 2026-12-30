import { Button } from "@raceiq/client-ui/button";
import { cn } from "@raceiq/frontend-pure/class-names";
import type { ComponentProps } from "react";

const LOOK = {
  primary: "min-w-36 bg-app-text font-semibold text-app-on-filled hover:bg-app-text/85 hover:text-app-on-filled",
  secondary: "bg-app-selected text-app-text hover:bg-app-surface-hover",
} as const;

export function WizardButton({ look = "secondary", className, ...props }: Omit<ComponentProps<typeof Button>, "variant" | "size" | "className"> & { look?: keyof typeof LOOK; className?: string }) {
  return <Button className={cn("h-11 !rounded-full border-transparent px-6 text-app-body", LOOK[look], className)} {...props} />;
}

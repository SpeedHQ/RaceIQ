import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { cn } from "@raceiq/frontend-pure/class-names";
import { Info } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useControlLabels } from "./control-labels";
import { usePopupPlacement } from "./popup-bounds";

interface TooltipProps {
  children: ReactNode;
  content: ReactNode;
  position?: "top" | "bottom";
  /** Accessible name of the trigger when its content does not say enough. */
  label?: string;
  className?: string;
  contentClassName?: string;
}

/** Shows `content` on hover, focus or tap, above every panel so that no scroll edge cuts it off. */
export function Tooltip({ children, content, position = "top", label, className, contentClassName }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const { container, collisionBoundary } = usePopupPlacement();
  return (
    <TooltipPrimitive.Root open={open && content != null} onOpenChange={setOpen}>
      <TooltipPrimitive.Trigger
        type="button"
        delay={0}
        closeOnClick={false}
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
        className={cn("inline-flex cursor-help items-center gap-1 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-app-accent", className)}
      >
        {children}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal container={container}>
        <TooltipPrimitive.Positioner collisionBoundary={collisionBoundary} side={position} align="start" sideOffset={8} collisionPadding={8} className="isolate z-50">
          <TooltipPrimitive.Popup
            role="tooltip"
            className={cn("w-max max-w-[280px] rounded border border-app-border-input bg-app-surface-alt px-2 py-1.5 text-app-caption leading-relaxed text-app-text-secondary", contentClassName)}
          >
            {content}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

const WIDTHS = { max: "max-w-[240px]", xs: "w-[180px]", sm: "w-[220px]", md: "w-[280px]" } as const;

/** A small info icon with a tooltip. Put it in a flex container beside its label. */
export function InfoTooltip({ children, position, width = "max" }: { children: ReactNode; position?: "top" | "bottom"; width?: keyof typeof WIDTHS }) {
  const labels = useControlLabels();
  return (
    <Tooltip content={children} position={position} label={labels.moreInfo()} className="shrink-0" contentClassName={WIDTHS[width]}>
      <Info aria-hidden="true" className="size-3 text-app-text-dim" />
    </Tooltip>
  );
}

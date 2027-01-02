"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import type * as React from "react";
import { Button } from "./button";
import { cn } from "@raceiq/frontend-pure/class-names";
import { useControlLabels } from "./control-labels";
import { NestedPopupBounds, usePopupPlacement } from "./popup-bounds";

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ children, ...props }: DialogPrimitive.Portal.Props) {
  const { container } = usePopupPlacement();
  return (
    <DialogPrimitive.Portal data-slot="dialog-portal" container={container} {...props}>
      <NestedPopupBounds>{children}</NestedPopupBounds>
    </DialogPrimitive.Portal>
  );
}

function DialogOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-app-bg/70 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0",
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  size = "default",
  layout = "default",
  overlayClassName,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  size?: "default" | "sm" | "md" | "lg" | "wide";
  layout?: "default" | "scrollable" | "fullscreen";
  overlayClassName?: string;
}) {
  const labels = useControlLabels();
  const { bounded } = usePopupPlacement();
  const fitsBounds = bounded && layout !== "fullscreen";
  const sizeClasses = {
    default: "max-w-sm",
    sm: "max-w-md max-h-[90vh] overflow-y-auto",
    md: "max-w-lg max-h-[90vh] overflow-y-auto",
    lg: "max-w-2xl max-h-[90vh] overflow-y-auto",
    wide: "max-w-4xl max-h-[90vh] overflow-y-auto",
  } as const;

  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          "@container/dialog fixed z-50 rounded-app-card bg-app-card text-app-subtext text-app-text duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          layout === "fullscreen" ? "inset-2 flex min-h-0 flex-col overflow-hidden p-0 sm:inset-4" : "top-1/2 left-1/2 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 p-5",
          layout === "scrollable" ? "max-h-[90vh] overflow-y-auto" : "",
          layout === "fullscreen" ? "" : sizeClasses[size],
          fitsBounds && "overflow-y-auto",
          className,
          fitsBounds && "max-h-[90%]",
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" render={<Button variant="close-action" className="absolute top-4 right-4" size="icon-sm" />}>
            <XIcon />
            <span className="sr-only">{labels.close()}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-2", className)} {...props} />;
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  const labels = useControlLabels();
  return (
    <div data-slot="dialog-footer" className={cn("flex flex-col-reverse gap-2 pt-1 @sm/dialog:flex-row @sm/dialog:justify-end [&_button]:h-9 [&_button]:rounded-full [&_button]:px-4 [&_button]:text-app-detail", className)} {...props}>
      {children}
      {showCloseButton && <DialogPrimitive.Close render={<Button variant="outline" />}>{labels.close()}</DialogPrimitive.Close>}
    </div>
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn("text-app-heading leading-tight font-semibold", className)} {...props} />;
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-app-subtext text-app-text-secondary *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground", className)}
      {...props}
    />
  );
}

export { PopupBounds } from "./popup-bounds";
export { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger };

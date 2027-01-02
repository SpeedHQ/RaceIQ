import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { Menu } from "@base-ui/react/menu";
import { CheckIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { usePopupPlacement } from "./popup-bounds";

interface DropdownMenuItemBase {
  key: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
  hint?: string;
  className?: string;
}

interface DropdownMenuActionItem extends DropdownMenuItemBase {
  type?: "action";
  onClick: () => void;
}

interface DropdownMenuCheckboxItem extends DropdownMenuItemBase {
  type: "checkbox";
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/** A rule between groups of items. */
interface DropdownMenuSeparator {
  key: string;
  type: "separator";
}

type DropdownMenuItem = DropdownMenuActionItem | DropdownMenuCheckboxItem | DropdownMenuSeparator;

interface DropdownMenuProps {
  trigger: ReactNode;
  items: DropdownMenuItem[];
  align?: "left" | "right";
}

const OVERLAY_SURFACE_CLASS = "min-w-[180px] rounded-lg border border-app-border-input bg-app-surface-alt py-1 text-app-text shadow-lg";
const OVERLAY_ITEM_CLASS =
  "flex w-full cursor-default items-center gap-2 px-3 py-1.5 text-left text-sm outline-none transition-colors data-highlighted:bg-app-accent/10 data-disabled:cursor-not-allowed data-disabled:opacity-50";

export function DropdownMenu({ trigger, items, align = "right" }: DropdownMenuProps) {
  const { container, collisionBoundary } = usePopupPlacement();
  return (
    <Menu.Root modal={false}>
      {ReactElementGuard(trigger) ? <Menu.Trigger render={trigger as ReactElement} /> : <Menu.Trigger>{trigger}</Menu.Trigger>}
      <Menu.Portal container={container}>
        <Menu.Positioner collisionBoundary={collisionBoundary} align={align === "right" ? "end" : "start"} sideOffset={4} collisionPadding={8} className="z-[60] outline-none">
          <Menu.Popup className={OVERLAY_SURFACE_CLASS}>
            <Menu.Group>
              {items.map((item) =>
                item.type === "separator" ? (
                  <Menu.Separator key={item.key} className="my-1 h-px bg-app-border" />
                ) : item.type === "checkbox" ? (
                  <Menu.CheckboxItem
                    key={item.key}
                    checked={item.checked}
                    disabled={item.disabled}
                    onCheckedChange={item.onCheckedChange}
                    className={`${OVERLAY_ITEM_CLASS} grid grid-cols-[0.875rem_1fr]`}
                  >
                    <Menu.CheckboxItemIndicator className="flex items-center justify-center [&>svg]:size-3">
                      <CheckIcon />
                    </Menu.CheckboxItemIndicator>
                    <span className="col-start-2">{item.label}</span>
                  </Menu.CheckboxItem>
                ) : (
                  <Menu.Item
                    key={item.key}
                    disabled={item.disabled}
                    onClick={item.onClick}
                    title={item.title}
                    className={`${OVERLAY_ITEM_CLASS} ${item.className ?? ""}`}
                  >
                    {item.icon}
                    <span className="min-w-0">
                      {item.label}
                      {item.hint && <span className="block max-w-64 whitespace-normal text-app-detail text-app-text-muted">{item.hint}</span>}
                    </span>
                  </Menu.Item>
                ),
              )}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

interface ContextMenuProps {
  trigger: ReactElement;
  items: DropdownMenuActionItem[];
  footer?: ReactNode;
}

/** Right-click menu opened on `trigger`, styled like `DropdownMenu`. */
export function ContextMenu({ trigger, items, footer }: ContextMenuProps) {
  const { container, collisionBoundary } = usePopupPlacement();
  return (
    <ContextMenuPrimitive.Root>
      <ContextMenuPrimitive.Trigger render={trigger} />
      <ContextMenuPrimitive.Portal container={container}>
        <ContextMenuPrimitive.Positioner collisionBoundary={collisionBoundary} collisionPadding={8} className="z-[60] outline-none">
          <ContextMenuPrimitive.Popup className={OVERLAY_SURFACE_CLASS}>
            {items.map((item) => (
              <ContextMenuPrimitive.Item
                key={item.key}
                disabled={item.disabled}
                onClick={item.onClick}
                title={item.title}
                className={`${OVERLAY_ITEM_CLASS} ${item.className ?? ""}`}
              >
                {item.icon}
                <span>{item.label}</span>
              </ContextMenuPrimitive.Item>
            ))}
            {footer ? <div className="mt-1 border-t border-app-border-input px-3 py-2">{footer}</div> : null}
          </ContextMenuPrimitive.Popup>
        </ContextMenuPrimitive.Positioner>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
}

function ReactElementGuard(value: ReactNode): value is ReactElement {
  return typeof value === "object" && value !== null && "type" in value;
}

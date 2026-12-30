import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";

import { cn } from "@raceiq/frontend-pure/class-names";

type TabsValueProps = {
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string, eventDetails: TabsPrimitive.Root.ChangeEventDetails) => void;
};

type TabsProps = Omit<TabsPrimitive.Root.Props, keyof TabsValueProps> & TabsValueProps;
type TabsVariant = "default" | "pills" | "round" | "underline";
type TabsListProps = TabsPrimitive.List.Props & { variant?: TabsVariant };

type TabsTriggerProps = Omit<TabsPrimitive.Tab.Props, "value"> & {
  value: string;
  variant?: TabsVariant;
};

type TabsContentProps = Omit<TabsPrimitive.Panel.Props, "value"> & {
  value: string;
};

function Tabs({ className, ...props }: TabsProps) {
  return <TabsPrimitive.Root data-slot="tabs" className={cn(className)} {...props} />;
}
function TabsList({ className, variant = "default", ...props }: TabsListProps) {
  const variants = {
    default: "flex w-fit flex-wrap gap-0 overflow-hidden border border-app-border bg-app-bg",
    pills: "flex flex-wrap gap-1 bg-app-surface-alt p-1",
    round: "flex w-fit max-w-full flex-wrap bg-app-bg p-[3px]",
    underline: "flex flex-wrap border-b border-app-border",
  } as const;
  return <TabsPrimitive.List data-slot="tabs-list" data-variant={variant} className={cn(variants[variant], className, variant === "round" ? "rounded-[18px]" : "rounded")} {...props} />;
}

function TabsTrigger({ className, variant = "default", ...props }: TabsTriggerProps) {
  const variants = {
    default:
      "h-[30px] border border-transparent bg-app-bg px-3 py-1 text-app-label font-medium text-app-text/90 transition-colors outline-none hover:bg-muted hover:text-app-text data-[active]:border-app-accent data-[active]:bg-app-bg data-[active]:text-app-accent",
    pills: "px-3 py-1.5 text-app-label font-semibold text-app-text-muted transition-colors outline-none hover:text-app-text data-[active]:bg-app-surface data-[active]:text-app-text",
    round: "h-[30px] px-3 text-app-label font-medium text-app-text-secondary transition-colors outline-none hover:text-app-text data-[active]:bg-app-selected data-[active]:text-app-text",
    underline:
      "relative px-3 py-1.5 text-app-label font-semibold text-app-text-muted transition-colors outline-none hover:text-app-text data-[active]:text-app-accent data-[active]:after:absolute data-[active]:after:inset-x-0 data-[active]:after:-bottom-px data-[active]:after:h-0.5 data-[active]:after:bg-app-accent",
  } as const;
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      data-variant={variant}
      className={cn(
        variants[variant],
        "focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
        variant === "default" ? "rounded-none" : variant === "round" ? "rounded-full" : "rounded",
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: TabsContentProps) {
  return <TabsPrimitive.Panel data-slot="tabs-content" className={cn("outline-none", className)} {...props} />;
}

export { Tabs, TabsContent, TabsList, TabsTrigger };

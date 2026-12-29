import { CompareViewTabs, type CompareViewTabsProps } from "./CompareViewTabs";

/** The tabs of the comparison views, with room for the controls of the replay. */
export function CompareViewHeader({ spectateControlsRef, ...tabs }: CompareViewTabsProps & {
  spectateControlsRef: (element: HTMLDivElement | null) => void;
}) {
  return (
    <div className="-mt-2 -mb-4 flex shrink-0 flex-wrap items-end justify-between gap-x-2 gap-y-2 border-b border-app-border text-app-label">
      <CompareViewTabs {...tabs} look="underline" />
      <div className="relative ml-auto flex max-w-full min-w-0 flex-wrap items-end justify-end gap-2">
        {tabs.bodyView === "spectate" && <div ref={spectateControlsRef} className="flex min-w-0 max-w-full flex-wrap items-end justify-end" />}
      </div>
    </div>
  );
}

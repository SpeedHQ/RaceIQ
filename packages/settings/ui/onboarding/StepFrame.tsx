import { m } from "@raceiq/client-platform/messages";
import { type ReactNode, useId } from "react";
import { useStepFrame } from "./step-frame-context";

const CARD = "min-w-0 rounded-app-card bg-app-card px-4.5 @min-[640px]/onboarding:px-6.5 @min-[1000px]/onboarding:px-10 @min-[1000px]/onboarding:pt-9.5 @min-[1000px]/onboarding:[@media(max-height:860px)]:pt-7.5";
const ENTER = "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200";

interface StepFrameProps {
  title: string;
  help?: ReactNode;
  previewTitle: string;
  /** Marks a preview that shows sample values, so it is not taken for live data. */
  example?: boolean;
  preview: ReactNode;
  children: ReactNode;
}

/** One question on the left, what it changes on the right. Below 1000px the preview goes under the question. */
export function StepFrame({ title, help, previewTitle, example = false, preview, children }: StepFrameProps) {
  const { step, total, titleRef, navigation, notice } = useStepFrame();
  const countId = useId();
  return (
    <div className="h-full overflow-y-auto px-3.5 pt-5 pb-20 [scrollbar-width:none] @min-[640px]/onboarding:px-5 @min-[1000px]/onboarding:flex @min-[1000px]/onboarding:items-center @min-[1000px]/onboarding:justify-center @min-[1000px]/onboarding:overflow-hidden @min-[1000px]/onboarding:p-7">
      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-3.5 @min-[1000px]/onboarding:grid @min-[1000px]/onboarding:h-full @min-[1000px]/onboarding:max-h-[690px] @min-[1000px]/onboarding:max-w-[1260px] @min-[1000px]/onboarding:grid-cols-[minmax(0,11fr)_minmax(0,12fr)] @min-[1000px]/onboarding:grid-rows-[minmax(0,1fr)] [@media(min-width:1600px)_and_(min-height:1100px)]:[zoom:1.15]">
        <section className={`${CARD} py-6.5 @min-[1000px]/onboarding:flex @min-[1000px]/onboarding:min-h-0 @min-[1000px]/onboarding:flex-col @min-[1000px]/onboarding:gap-4.5 @min-[1000px]/onboarding:pb-7.5 @min-[1000px]/onboarding:[@media(max-height:860px)]:pb-6`}>
          <p id={countId} className="shrink-0 text-app-subtext tabular-nums text-app-text-secondary">{m.home_dash_count_of({ count: step, total })}</p>
          <div className={`mt-3.5 @min-[1000px]/onboarding:-mx-2 @min-[1000px]/onboarding:mt-0 @min-[1000px]/onboarding:min-h-0 @min-[1000px]/onboarding:flex-1 @min-[1000px]/onboarding:overflow-x-hidden @min-[1000px]/onboarding:overflow-y-auto @min-[1000px]/onboarding:p-2 ${ENTER}`}>
            <h1 ref={titleRef} tabIndex={-1} aria-describedby={countId} className="text-3xl leading-[1.15] font-semibold tracking-tight text-balance text-app-text outline-none @min-[640px]/onboarding:text-4xl">{title}</h1>
            {help && <p className="mt-2.5 max-w-[58ch] text-base leading-[1.45] text-pretty text-app-text-secondary @min-[640px]/onboarding:text-lg">{help}</p>}
            <div className="mt-7 space-y-4.5">
              {children}
              {notice}
            </div>
          </div>
          {navigation}
        </section>
        <div role="group" aria-label={m.label_preview()} className={`${CARD} flex min-h-80 flex-col gap-4.5 py-6.5 @min-[1000px]/onboarding:min-h-0 @min-[1000px]/onboarding:pb-9.5 @min-[1000px]/onboarding:[@media(max-height:860px)]:pb-6`}>
          <p className="flex shrink-0 justify-between gap-4 text-app-subtext text-app-text-secondary">
            <span>{previewTitle}</span>
            {example && <span>{m.ob_preview_example()}</span>}
          </p>
          <div className={`flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto ${ENTER}`}><div className="my-auto w-full">{preview}</div></div>
        </div>
      </div>
    </div>
  );
}

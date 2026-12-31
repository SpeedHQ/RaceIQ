import { PRESSABLE } from "@/components/logbook/styles";

const PILL_SHAPE = `inline-flex min-h-10 items-center justify-center gap-2 rounded-full px-[18px] text-app-subtext ${PRESSABLE}`;

export const PILL = `${PILL_SHAPE} bg-app-selected font-medium text-app-text hover:bg-app-surface-hover`;
export const MAIN_PILL = `${PILL_SHAPE} bg-app-text font-semibold text-app-card hover:bg-app-text-secondary disabled:cursor-default disabled:bg-app-card-raised disabled:text-app-text-muted`;
/** The outline sits inside, because the scrolling list would cut it off. */
export const LIST_BUTTON = "block w-full cursor-pointer rounded-[14px] px-3 py-[9px] text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent";
export const ROUND_ICON = `grid size-9 shrink-0 place-items-center rounded-full text-app-text-muted hover:bg-app-selected hover:text-app-text pointer-coarse:size-11 ${PRESSABLE}`;

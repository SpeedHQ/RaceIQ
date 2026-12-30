const MOTION = "motion-safe:transition-[background-color,border-color,color] motion-safe:duration-[120ms]";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-app-accent";

export const PRESSABLE = `cursor-pointer ${MOTION} ${FOCUS}`;
export const CARD = "min-w-0 rounded-app-card bg-app-card";
/** Text of the second and third line of a list row. */
export const QUIET = "text-app-detail text-app-text-muted";
export const LIST_ROW = `rounded-2xl text-left ${PRESSABLE}`;

const PILL = `inline-flex h-[38px] max-w-full shrink-0 items-center justify-center gap-1.5 rounded-full px-[18px] text-app-subtext font-medium whitespace-nowrap no-underline disabled:cursor-not-allowed disabled:opacity-50 ${PRESSABLE}`;
/** A button on the page itself, above the cards. */
export const PAGE_PILL = `${PILL} bg-app-card text-app-text hover:bg-app-card-raised`;
/** A button inside a card. */
export const CARD_PILL = `${PILL} bg-app-card-raised text-app-text hover:bg-app-selected aria-pressed:bg-app-text aria-pressed:text-app-bg`;
export const PRIMARY_PILL = `${PILL} bg-app-accent text-app-on-filled hover:bg-app-accent-hover`;
export const DANGER_PILL = `${PILL} bg-app-card-raised text-status-danger hover:bg-app-selected`;
export const FILTER_PILL = "h-[38px] w-[168px] rounded-full border-transparent bg-app-card px-1.5 dark:bg-app-card @max-[585px]/workspace:w-full";

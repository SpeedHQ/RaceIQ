const MOTION = "motion-safe:transition-[background-color,border-color,color] motion-safe:duration-[120ms] motion-safe:ease-[ease]";

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent";
export const PRESSABLE = `cursor-pointer text-left ${MOTION} ${FOCUS}`;
export const SMALL_DIM = "text-app-label text-app-text-muted";
export const SECTION_HEADING = "text-app-body font-semibold";
/** The page switches to one column where the approved design's 1050 px window does: that window less its 176 px navigation. */
export const TWO_COLUMNS = "grid grid-cols-[minmax(0,1.25fr)_minmax(280px,1fr)] gap-[34px] @max-[875px]/workspace:grid-cols-[minmax(0,1fr)]";

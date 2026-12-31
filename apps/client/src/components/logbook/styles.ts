const MOTION = "motion-safe:transition-[background-color,border-color,color] motion-safe:duration-[120ms] motion-safe:ease-[ease]";

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent";
export const PRESSABLE = `cursor-pointer text-left ${MOTION} ${FOCUS}`;
export const SMALL_DIM = "text-app-label text-app-text-muted";
export const SECTION_HEADING = "text-app-body font-semibold";
export const CARD = "min-w-0 rounded-app-card bg-app-card px-[22px] pt-5 pb-6";

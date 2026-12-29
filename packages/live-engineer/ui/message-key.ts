import type { m } from "@raceiq/client-platform/messages";

/** Messages that need no input, so a component can hold one as state and show it later. */
export type ZeroArgMessageKey = { [Key in keyof typeof m]: (typeof m)[Key] extends () => string ? Key : never }[keyof typeof m];

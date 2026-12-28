import { type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { de } from "./de";
import { en } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { it } from "./it";
import { nl } from "./nl";
import { pt } from "./pt";
import type { CalloutLocale } from "./types";

export const CALLOUT_LOCALES: Readonly<Record<LiveEngineerCalloutLanguage, CalloutLocale>> = { en, de, fr, it, es, pt, nl };
export type { CalloutLocale, PreviewLineId } from "./types";

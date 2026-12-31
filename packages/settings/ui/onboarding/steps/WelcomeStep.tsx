import { getLocale } from "@raceiq/client-platform/runtime";
import { applyLocale } from "@raceiq/client-platform/format/locale";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { type ComponentType, type ReactNode, type RefObject, useRef, useState } from "react";
import { LOCALES } from "@raceiq/shared/platform/i18n/locales";

export type WelcomeSceneComponent = ComponentType<{ area: RefObject<HTMLElement | null> }>;

/** Keeps text readable where the car passes behind it. */
const OUTLINE = "[-webkit-text-stroke:12px_var(--app-bg)] [paint-order:stroke_fill]";

function Logo({ titleRef }: { titleRef: RefObject<HTMLHeadingElement | null> }) {
  return (
    <h1 ref={titleRef} tabIndex={-1} aria-label="RaceIQ" className="outline-none">
      <span className="pointer-events-none relative block aspect-[583/225] w-[min(400px,100cqw-72px)] @min-[1100px]/onboarding:w-[clamp(420px,38cqw,640px)]">
        <img src="/raceiq-glow.png" alt="" className="absolute top-[-18.67%] left-[-19.73%] w-[154.37%] max-w-none mix-blend-screen" />
        <img src="/raceiq-mark.svg" alt="" className="absolute top-[-14.22%] left-[-4.29%] w-[109.78%] max-w-none" />
      </span>
    </h1>
  );
}

export function WelcomeStep({ setup, returning, titleRef, action, notice, scene: Scene }: { setup: boolean; /** Setup was finished in an older version, so this says why it is shown again. */ returning: boolean; titleRef: RefObject<HTMLHeadingElement | null>; action: ReactNode; notice: ReactNode; scene?: WelcomeSceneComponent }) {
  const area = useRef<HTMLDivElement>(null);
  const liveEngineerEnabled = useFeatureFlag("liveSpotterEngineer");
  const [setupLanguage, setSetupLanguage] = useState<string>(getLocale);
  const versionInfo = useTelemetryStore((s) => s.versionInfo);
  const { displaySettings } = useSettings({ enabled: !setup });
  const saveSettings = useSaveSettings();
  const currentLang = setup ? setupLanguage : displaySettings.language ?? "en";
  const langOptions = LOCALES.map((loc) => ({ value: loc.code, label: `${loc.label} (${loc.code})` }));
  const features = [m.ob_welcome_feature_live(), m.ob_welcome_feature_analysis(), ...(liveEngineerEnabled ? [m.label_live_engineer()] : []), m.nav_overlays()];
  async function selectLanguage(code: string) {
    if (code === currentLang) return;
    if (setup) {
      setSetupLanguage(code);
    } else {
      try {
        await saveSettings.mutateAsync({ language: code });
      } catch {
        /* best-effort persist; still switch UI locale below */
      }
    }
    applyLocale(code);
  }
  return (
    <div className="relative h-full overflow-hidden">
      {Scene && <Scene area={area} />}
      <div className="relative grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[minmax(7.5rem,1fr)_auto_auto_auto] gap-5.5 overflow-x-hidden overflow-y-auto px-5 pt-7 pb-5 [scrollbar-width:none] @min-[640px]/onboarding:px-8 @min-[1100px]/onboarding:grid-cols-[minmax(0,1fr)_minmax(0,500px)] @min-[1100px]/onboarding:grid-rows-[minmax(0,1fr)_auto_auto] @min-[1100px]/onboarding:gap-x-12 @min-[1100px]/onboarding:px-[clamp(40px,6cqw,110px)] @min-[1100px]/onboarding:pb-9">
        <div ref={area} aria-hidden="true" className="pointer-events-none @min-[1100px]/onboarding:col-span-2" />
        <div className="@min-[1100px]/onboarding:row-span-2 @min-[1100px]/onboarding:self-end">
          <Logo titleRef={titleRef} />
          {versionInfo?.current && <p className={`mt-4.5 text-app-body tabular-nums text-app-text-secondary ${OUTLINE}`}>{`v${versionInfo.current}`}</p>}
        </div>
        <div className={OUTLINE}>
          {returning ? (
            <>
              <h2 className="text-xl leading-[1.3] text-balance text-app-text @min-[640px]/onboarding:text-2xl">{m.ob_returning_title()}</h2>
              <p className="mt-3.5 text-lg text-pretty text-app-text-secondary">{m.ob_returning_why()}</p>
              <p className="mt-2 text-lg text-pretty text-app-text">{m.ob_returning_kept()}</p>
            </>
          ) : (
            <>
              <p className="text-xl leading-[1.3] text-balance text-app-text @min-[640px]/onboarding:text-2xl">{m.ob_welcome_tagline()}</p>
              <ul className="mt-3.5 flex flex-wrap gap-x-5 gap-y-1 text-lg text-app-text-secondary @min-[640px]/onboarding:gap-x-7">
                {features.map((feature) => <li key={feature}>{feature}</li>)}
              </ul>
            </>
          )}
        </div>
        <div className="space-y-4">
          {notice}
          <div className="flex flex-wrap items-end gap-3.5">
            <div className="grid min-w-0 flex-[1_1_150px] gap-1.5 @min-[640px]/onboarding:max-w-67.5">
              <label htmlFor="setup-language" className={`text-app-subtext font-medium text-app-text ${OUTLINE}`}>{m.label_language()}</label>
              <SearchSelect
                id="setup-language"
                ariaLabel={m.label_language()}
                value={currentLang}
                onChange={(code) => void selectLanguage(code)}
                options={langOptions}
                placeholder={m.settings_language_search_placeholder()}
                className="h-12.5 w-full rounded-full border-transparent bg-app-card-raised px-3 dark:bg-app-card-raised"
              />
            </div>
            {action}
          </div>
        </div>
      </div>
    </div>
  );
}

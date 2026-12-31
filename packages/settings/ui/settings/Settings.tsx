import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { m } from "@raceiq/client-platform/messages";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { Button } from "@raceiq/client-ui/button";
import { LiveEngineerSection } from "@raceiq/live-engineer/ui";
import { OnlineSection } from "@raceiq/online/ui";
import { Link, Navigate, useRouterState } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { type ComponentType, useEffect, useRef } from "react";
import { AccessSection } from "../security/AccessSection";
import { AboutSection } from "./AboutSection";
import { AiSection } from "./AiSection";
import { ConnectionSection } from "./connection/ConnectionSection";
import { DiagnosticsSection } from "./DiagnosticsSection";
import { EngineerModelSetting } from "./EngineerModelSetting";
import { GamesSection } from "./GamesSection";
import { GeneralSection } from "./general/GeneralSection";
import { navLabels, type SectionId } from "./navigation";
import { RelatedSettings } from "./RelatedSettings";
import { focusSetting, settingRowId } from "./setting-focus";
import { SETTING_INDEX } from "./setting-index";
import { SettingsList } from "./SettingsList";
import { SoundSection } from "./sound/SoundSection";
import { SpeedSection } from "./speed/SpeedSection";
import { StorageSection } from "./StorageSection";
import { UpdatesSection } from "./UpdatesSection";
import { WheelSection } from "./wheel/WheelSection";

function RaceEngineerSection() {
  return <LiveEngineerSection modelSetting={<EngineerModelSetting title={m.race_engineer_settings_model_title()} />} />;
}

const SECTIONS: Record<SectionId, ComponentType> = {
  general: GeneralSection,
  speed: SpeedSection,
  sound: SoundSection,
  wheel: WheelSection,
  games: GamesSection,
  connection: ConnectionSection,
  storage: StorageSection,
  online: OnlineSection,
  "live-engineer": RaceEngineerSection,
  ai: AiSection,
  access: AccessSection,
  diagnostics: DiagnosticsSection,
  updates: UpdatesSection,
  about: AboutSection,
};

const isSectionId = (value: string): value is SectionId => Object.hasOwn(SECTIONS, value);

function SectionCard({ section, className }: { section: SectionId; className: string }) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const hash = useRouterState({ select: (state) => (state.resolvedLocation ?? state.location).hash });
  const target = SETTING_INDEX.find((setting) => setting.section === section && settingRowId(setting.id) === hash);

  useEffect(() => {
    const title = titleRef.current;
    const card = cardRef.current;
    if (!target || !title || !card || focusSetting(target)) return;
    title.focus();
    // Some rows appear only after their data loads. Stop waiting once the user moves on.
    const observer = new MutationObserver(() => {
      if (document.activeElement !== title || focusSetting(target)) observer.disconnect();
    });
    observer.observe(card, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [target]);

  const Content = SECTIONS[section];
  const hasOwnCards = section === "online";
  return (
    <section ref={cardRef} aria-labelledby="settings-section" className={`max-h-full min-w-0 flex-col overflow-hidden rounded-app-card ${hasOwnCards ? "" : "bg-app-card"} ${className}`}>
      <header className="flex min-h-9.5 shrink-0 items-center gap-1 px-4.5 pt-4.5 pb-2.5 @min-[640px]/workspace:px-5.5">
        <Link
          to="/settings"
          aria-label={m.common_back()}
          className="-ml-2.5 flex size-10 items-center justify-center rounded-full text-app-text-secondary outline-none hover:text-app-text focus-visible:ring-2 focus-visible:ring-app-accent @min-[640px]/workspace:hidden"
        >
          <ChevronLeft aria-hidden="true" className="size-5" />
        </Link>
        <h2 ref={titleRef} id="settings-section" tabIndex={-1} className="text-xl font-semibold outline-none">{navLabels()[section]()}</h2>
      </header>
      <div className={`@container/settings min-h-0 overflow-y-auto overscroll-contain pt-1 pb-6 ${hasOwnCards ? "" : "px-4.5 @min-[640px]/workspace:px-5.5"}`}>
        <Content />
      </div>
    </section>
  );
}

/** Without a section this shows General beside the list; a phone shows only the list. */
export function Settings({ section }: { section?: string }) {
  const liveEngineerEnabled = useFeatureFlag("liveSpotterEngineer");
  const onlineEnabled = useFeatureFlag("leaderboard");
  const isVisible = (id: SectionId) => (id !== "live-engineer" || liveEngineerEnabled) && (id !== "online" || onlineEnabled);
  const current = section ?? "general";
  if (!isSectionId(current) || !isVisible(current)) return <Navigate to="/settings/$section" params={{ section: "general" }} replace />;

  const listOnly = section === undefined;
  return (
    <div className="flex min-h-full flex-col bg-app-bg px-4 py-4.5 text-app-text @min-[640px]/workspace:p-7 @min-[1000px]/workspace:h-full">
      <header className="mb-4.5 flex shrink-0 flex-wrap items-center justify-between gap-3">
        <h1 className="text-app-visualization-emphasis leading-tight font-semibold tracking-tight">{m.nav_settings()}</h1>
        <Button variant="app-ghost" onClick={uiStore.actions.openOnboarding} className="h-9.5 !rounded-full bg-app-card px-4.5 text-app-text hover:bg-app-selected">
          {m.settings_setup_wizard()}
        </Button>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start items-start gap-3.5 @min-[1000px]/workspace:grid-cols-[236px_minmax(0,720px)_clamp(280px,24cqw,420px)] @min-[1000px]/workspace:grid-rows-[minmax(0,1fr)]">
        <SettingsList current={current} isVisible={isVisible} className={listOnly ? "flex" : "hidden @min-[640px]/workspace:flex"} />
        <SectionCard key={current} section={current} className={listOnly ? "hidden @min-[640px]/workspace:flex" : "flex"} />
        <RelatedSettings section={current} isVisible={isVisible} />
      </div>
    </div>
  );
}

import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, useRef, useState } from "react";
import { NAV_GROUPS, navLabels, type SectionId } from "./navigation";
import { focusSetting, settingRowId } from "./setting-focus";
import { SETTING_INDEX } from "./setting-index";

const ROW =
  "flex min-h-9 items-center gap-3 rounded-xl px-3 text-app-subtext font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent";

function useSettingSearch(query: string, isVisible: (section: SectionId) => boolean) {
  const { displaySettings } = useSettings();
  const gt7 = useFeatureFlag("gt7");
  const raceRoom = useFeatureFlag("raceRoom");
  const racePlanner = useFeatureFlag("racePlanner");
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const available = {
    desktop: displaySettings.launchOnLoginOwner === "desktop",
    windows: displaySettings.launchOnLoginSupported ?? !!displaySettings.isCompiled,
    liveEngineer: isVisible("live-engineer"),
    gt7,
    raceRoom,
    racePlanner,
  };
  const labels = navLabels();
  return SETTING_INDEX.filter((setting) => {
    if (!isVisible(setting.section) || (setting.available && !available[setting.available])) return false;
    const text = `${setting.label()} ${setting.help?.() ?? ""} ${labels[setting.section]()}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function SettingsList({ current, isVisible, className }: { current: SectionId; isVisible: (section: SectionId) => boolean; className: string }) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const results = useSettingSearch(query, isVisible);
  const labels = navLabels();

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !query) return;
    event.preventDefault();
    setQuery("");
    searchRef.current?.focus();
  };

  return (
    <nav aria-label={m.nav_settings()} onKeyDown={onKeyDown} className={`max-h-full min-w-0 flex-col gap-2 overflow-hidden rounded-app-card bg-app-card p-3 ${className}`}>
      <AppInput
        ref={searchRef}
        type="search"
        aria-label={m.settings_search()}
        placeholder={m.settings_search()}
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") resultsRef.current?.querySelector("a")?.focus();
        }}
        className="h-9.5 w-full shrink-0 rounded-full border-0 bg-app-bg px-4 placeholder:text-app-text-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent"
      />
      <div className="min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:none]">
        {results ? (
          <div ref={resultsRef}>
            {results.map((setting) => (
              <Link
                key={setting.id}
                to="/settings/$section"
                params={{ section: setting.section }}
                hash={settingRowId(setting.id)}
                activeOptions={{ includeHash: true }}
                onClick={() => {
                  setQuery("");
                  focusSetting(setting);
                }}
                className={`${ROW} justify-between py-1.5 text-app-text hover:bg-app-card-raised`}
              >
                <span className="min-w-0 break-words">{setting.label()}</span>
                <span className="shrink-0 text-app-detail font-normal text-app-text-secondary">{labels[setting.section]()}</span>
              </Link>
            ))}
            <p role="status" className="px-3 text-app-detail text-app-text-secondary">{results.length === 0 && m.common_no_results()}</p>
          </div>
        ) : (
          <div className="grid gap-3.5 @min-[640px]/workspace:grid-cols-3 @min-[1000px]/workspace:grid-cols-1">
            {NAV_GROUPS.map((group) => (
              <div key={group.id} role="group" aria-labelledby={`settings-group-${group.id}`} className="min-w-0">
                <p id={`settings-group-${group.id}`} className="px-3 pb-1 text-app-detail text-app-text-secondary">{group.label()}</p>
                <div className="grid gap-0.5">
                  {group.sections.filter(({ id }) => isVisible(id)).map(({ id, icon: Icon }) => (
                    <Link
                      key={id}
                      to="/settings/$section"
                      params={{ section: id }}
                      aria-current={id === current ? "page" : undefined}
                      className={`group/row ${ROW} text-app-text ${id === current ? "bg-app-selected" : "hover:bg-app-card-raised"}`}
                    >
                      <Icon aria-hidden="true" className="size-4.5 shrink-0 text-app-text-secondary group-aria-[current=page]/row:text-app-text" />
                      <span className="min-w-0">{labels[id]()}</span>
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </nav>
  );
}

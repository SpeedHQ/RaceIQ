import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { getSoundEnabled, getSoundVolume, getSteeringLock } from "@raceiq/client-platform/settings/settings-storage";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { getAllGames } from "@raceiq/shared/games/registry";
import { AI_PROVIDERS } from "@raceiq/shared/integrations/ai/providers";
import { LOCALES } from "@raceiq/shared/platform/i18n/locales";
import type { VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { Link } from "@tanstack/react-router";
import { navLabels, type SectionId } from "./navigation";

const NEARBY: Record<SectionId, readonly SectionId[]> = {
  general: ["speed", "sound", "updates"],
  speed: ["wheel", "general"],
  sound: ["live-engineer"],
  wheel: ["speed", "games"],
  games: ["connection", "live-engineer"],
  connection: ["games", "access"],
  storage: ["games", "diagnostics"],
  online: ["access", "storage"],
  "live-engineer": ["sound", "ai"],
  ai: ["live-engineer"],
  access: ["connection"],
  diagnostics: ["updates", "about"],
  updates: ["about", "diagnostics"],
  about: ["updates", "diagnostics"],
};

function updateValue(version: VersionInfo | null): string | null {
  if (version?.updatesDisabled) return null;
  if (version?.updateAvailable && version.latest) return m.settings_value_update({ version: version.latest });
  return version?.checked ? m.live_engineer_package_status_ready() : m.live_engineer_package_never_checked();
}

function useSectionValues(): Partial<Record<SectionId, () => string | null>> {
  const { displaySettings } = useSettings();
  const { status } = useDashboardAuth();
  const version = useTelemetryStore((state) => state.versionInfo);
  return {
    general: () => LOCALES.find(({ code }) => code === (displaySettings.language ?? "en"))?.label ?? null,
    speed: () => `${displaySettings.unit === "metric" ? m.ob_units_metric() : m.ob_units_imperial()}, °${displaySettings.temperatureUnit}`,
    sound: () => (getSoundEnabled() ? m.settings_value_sound_on({ volume: Math.round(getSoundVolume() * 100) }) : m.settings_value_sound_off()),
    wheel: () => `${getSteeringLock()}°`,
    games: () => {
      const games = getAllGames();
      return m.settings_value_games({ shown: games.filter(({ id }) => !displaySettings.hiddenGames?.includes(id)).length, total: games.length });
    },
    connection: () => (displaySettings.udpPort === undefined ? null : m.settings_value_connection({ port: String(displaySettings.udpPort), rate: displaySettings.wsRefreshRate })),
    "live-engineer": () => {
      if (displaySettings.aiChatVoiceMode === "push-to-talk") return m.ai_voice_mode_ptt();
      return displaySettings.raceEngineerWakeWord ? m.race_engineer_voice_mode_wake() : m.ai_voice_mode_auto();
    },
    ai: () => (displaySettings.aiProvider ? AI_PROVIDERS[displaySettings.aiProvider].label : m.settings_value_ai_none()),
    access: () => (status.protected ? m.settings_value_password_on() : m.settings_value_password_off()),
    updates: () => updateValue(version),
    about: () => (version ? `v${version.current}` : null),
  };
}

export function RelatedSettings({ section, isVisible }: { section: SectionId; isVisible: (section: SectionId) => boolean }) {
  const values = useSectionValues();
  const labels = navLabels();
  const nearby = NEARBY[section].filter(isVisible);
  if (nearby.length === 0) return null;
  return (
    <section aria-labelledby="settings-related" className="hidden max-h-full min-w-0 overflow-y-auto rounded-app-card bg-app-card px-5.5 pt-4.5 pb-4 @min-[1000px]/workspace:block">
      <h2 id="settings-related" className="mb-2 text-app-heading font-semibold">{m.settings_related()}</h2>
      <div className="-mx-3 grid gap-0.5">
        {nearby.map((id) => (
          <Link
            key={id}
            to="/settings/$section"
            params={{ section: id }}
            className="flex min-h-9.5 items-center justify-between gap-4 rounded-xl px-3 py-1.5 text-app-subtext font-medium outline-none hover:bg-app-card-raised focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent"
          >
            <span>{labels[id]()}</span>{" "}
            <span className="min-w-0 text-right text-app-detail font-normal break-words text-app-text-secondary">{values[id]?.()}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

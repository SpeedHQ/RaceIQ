import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { SETUP_GROUPS } from "@raceiq/tracks-catalogue/ui";
import { SetupBrowser, type SetupSettingGroup, type TuneRow, withRows } from "@raceiq/setups/ui";
import { client } from "@/lib/rpc";
import { carFilterOptions, catalogueSources, f1TeamId, parseSetupLap, trackFilterOptions } from "@/lib/setup-catalogue";
import { useUiStore } from "@raceiq/client-platform/stores/ui";

interface F125Setup {
  team: string;
  author: string;
  lapTime: string;
  sessionType: string;
  inputDevice: string;
  weather: string;
  provider: string;
  setup: Record<string, number | null>;
}

interface F125TrackSetups {
  trackSlug: string;
  trackName: string;
  trackId: string;
  setups: F125Setup[];
}

function f1SettingGroups({ settings }: TuneRow): SetupSettingGroup[] {
  const values = settings as Record<string, number | null>;
  return withRows(SETUP_GROUPS.map(({ title, fields }) => ({
    title,
    rows: fields.flatMap(([key, label, unit = ""]) => {
      const value = values[key];
      if (value == null) return [];
      return [unit.startsWith(" ") ? { label, value: String(value), unit: unit.trim() } : { label, value: `${value}${unit}` }];
    }),
  })));
}

export function F125SetupBrowser() {
  const uiLocale = useUiStore((s) => s.uiLocale);
  const { data: tracks = [] } = useQuery<F125TrackSetups[]>({
    queryKey: ["f125-setups", "all"],
    queryFn: () => client.api["f1-25"].setups.$get({ query: {} }).then((r) => r.json() as unknown as F125TrackSetups[]),
  });

  const { rows, carNames, trackNames } = useMemo(() => {
    const carNames: Record<string, string> = {};
    const trackNames: Record<string, string> = {};
    const rows: TuneRow[] = [];
    for (const t of tracks) {
      trackNames[t.trackId] = t.trackName;
      t.setups?.forEach((s, i) => {
        const team = s.team || "Unknown";
        carNames[team] = team;
        rows.push({
          key: `${t.trackSlug}-${i}`,
          id: `${t.trackSlug}-${i}`,
          dbId: null,
          name: s.author || team,
          author: s.author || s.provider || "—",
          source: "community",
          category: (s.weather || "").toLowerCase() === "wet" ? "wet" : "dry",
          carId: team,
          carImageId: f1TeamId(team),
          trackId: t.trackId,
          lapTimeSec: parseSetupLap(s.lapTime),
          lapTimeRaw: s.lapTime || null,
          lapTimeTrack: t.trackName,
          lapStats: null,
          description: "",
          facts: [s.sessionType, s.inputDevice, s.provider],
          settings: s.setup,
        });
      });
    }
    return { rows, carNames, trackNames };
  }, [tracks]);

  const trackOptions = useMemo(() => trackFilterOptions(rows, trackNames), [rows, trackNames, uiLocale]);

  const carOptions = useMemo(() => carFilterOptions(rows, carNames), [rows, carNames, uiLocale]);

  const sources = useMemo(() => catalogueSources(), [uiLocale]);

  return (
    <SetupBrowser
      gameId="f1-2025"
      rows={rows}
      carNames={carNames}
      trackNames={trackNames}
      trackOptions={trackOptions}
      carOptions={carOptions}
      sources={sources}
      settings={f1SettingGroups}
    />
  );
}

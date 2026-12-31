import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { buildRows, type RawUserTune, rowTrackIds } from "../browser/buildRows";
import { SetupBrowser } from "../browser/SetupBrowser";
import type { SourceTab, TuneRow } from "../browser/types";
import { normalizeImportedSettings } from "../form/imported-settings";
import { withDefaults } from "../form/TuneForm";
import { GearRatioChart } from "../GearRatioChart";
import { forzaSettingGroups } from "./forza-setting-groups";
import type { CatalogTune } from "../../../contracts";
import type { TuneSettings } from "@raceiq/shared/racing/tuning/types";
import { useResolveNames } from "@raceiq/client-platform/hooks/catalog-queries";
import { useCatalogTunes, useCloneCatalogTune, useCreateTune, useDeleteTune, useDuplicateTune, useRefreshCommunityTunes, useUserTunes } from "@raceiq/client-platform/hooks/tunes";
import { m } from "@raceiq/client-platform/messages";

const forzaSettings = (row: TuneRow) => forzaSettingGroups(row.settings as Partial<TuneSettings>);

function renderGearChart(row: TuneRow) {
  const { gearing } = row.settings as Partial<TuneSettings>;
  if (!gearing?.ratios?.length || gearing.finalDrive == null) return null;
  return <GearRatioChart ratios={gearing.ratios} finalDrive={gearing.finalDrive} topSpeedKph={gearing.topSpeedKph} />;
}

export function Fm23TuneBrowser() {
  const navigate = useNavigate();
  const { data: userTunes = [] } = useUserTunes();
  const { data: apiCatalog = [] } = useCatalogTunes();
  const clone = useCloneCatalogTune();
  const del = useDeleteTune();
  const duplicate = useDuplicateTune();
  const refresh = useRefreshCommunityTunes();
  const createTune = useCreateTune();

  const SOURCES: SourceTab[] = [
    { key: "all", label: m.browser_all() },
    { key: "community", label: m.browser_community() },
    { key: "user", label: m.tune_source_yours() },
  ];

  // Import a tune from a JSON file (same shape the tune editor exports).
  const handleImportFile = async (file: File) => {
    try {
      const parsed: any = JSON.parse(await file.text());
      const normalizedSettings = normalizeImportedSettings(parsed.settings ?? parsed, parsed.unitSystem);
      await createTune.mutateAsync({
        gameId: "fm-2023",
        name: parsed.name || file.name.replace(/\.json$/i, "") || m.tune_source_imported_tune(),
        author: parsed.author || m.tune_source_imported(),
        carId: String(parsed.carId ?? "2860"),
        category: parsed.category || "circuit",
        description: parsed.description || m.tune_source_imported_from_json(),
        settings: withDefaults(normalizedSettings),
        unitSystem: parsed.unitSystem === "imperial" ? "imperial" : "metric",
      } as any);
    } catch (err) {
      console.error("[TuneImport] failed:", err);
    }
  };

  const catalog: CatalogTune[] = apiCatalog;
  const rows = useMemo(() => buildRows(catalog, userTunes as RawUserTune[]), [catalog, userTunes]);

  const trackIds = useMemo(() => rowTrackIds(rows), [rows]);
  const carIds = useMemo(() => [...new Set(rows.map((r) => r.carId))], [rows]);
  const { data: names } = useResolveNames(trackIds, carIds);

  const carNames: Record<string, string> = useMemo(() => {
    const map: Record<string, string> = {};
    for (const id of carIds) map[id] = names?.carNames[id] ?? `Car #${id}`;
    return map;
  }, [carIds, names]);

  const trackNames: Record<string, string> = useMemo(() => {
    const map: Record<string, string> = {};
    for (const id of trackIds) map[id] = names?.trackNames[id] ?? `Track #${id}`;
    return map;
  }, [trackIds, names]);

  const carOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.carId, (counts.get(r.carId) ?? 0) + 1);
    const opts = [...counts.entries()].map(([id, count]) => ({ value: id, label: carNames[id] ?? `Car #${id}`, count })).sort((a, b) => b.count - a.count);
    return [{ value: "any", label: m.tune_filter_any_car(), count: rows.length }, ...opts];
  }, [rows, carNames]);

  const trackOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) if (r.trackId != null) counts.set(r.trackId, (counts.get(r.trackId) ?? 0) + 1);
    const opts = [...counts.entries()].map(([id, count]) => ({ value: id, label: names?.trackNames[id] ?? `Track ${id}`, count })).sort((a, b) => b.count - a.count);
    return [{ value: "any", label: m.tune_filter_any_track(), count: rows.length }, ...opts];
  }, [rows, names]);

  return (
    <SetupBrowser
      gameId="fm-2023"
      rows={rows}
      carNames={carNames}
      trackNames={trackNames}
      trackOptions={trackOptions}
      carOptions={carOptions}
      sources={SOURCES}
      settings={forzaSettings}
      renderChart={renderGearChart}
      onClone={(row: TuneRow) => clone.mutate(row.id)}
      onEdit={(row: TuneRow) => {
        if (row.dbId != null) navigate({ to: `/fm23/setups/edit/${row.dbId}` });
      }}
      onDelete={async (row: TuneRow) => {
        if (row.dbId != null) await del.mutateAsync({ id: row.dbId, confirmInUse: true });
      }}
      onDuplicate={(row: TuneRow) => {
        if (row.dbId != null) duplicate.mutate(row.dbId);
      }}
      isDuplicating={duplicate.isPending}
      onNewTune={() => navigate({ to: "/fm23/setups/new" })}
      onImportFile={handleImportFile}
      importing={createTune.isPending}
      onRefresh={() => refresh.mutate()}
      refreshing={refresh.isPending}
    />
  );
}

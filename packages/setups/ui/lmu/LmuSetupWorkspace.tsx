import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { m } from "@raceiq/client-platform/messages";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import { useUiStore } from "@raceiq/client-platform/stores/ui";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { type LmuSetupContent, type LmuSetupFile, type LmuSetupListing, useLmuSetupFiles } from "../queries/lmu-setups";
import { displayedSetting } from "../tune/browser/setting-groups";
import { SetupBrowser } from "../tune/browser/SetupBrowser";
import { FILTER_PILL, PAGE_PILL } from "../tune/browser/styles";
import type { SettingsRequest, SetupSettingGroup, TuneRow } from "../tune/browser/types";
import { LmuSetupImportDialog } from "./LmuSetupImportDialog";
import { lmuSetupSections } from "./lmu-setup-editor-adapter";
import { parseLmuSetupContent } from "./lmu-setup-file";
import { ROOT_FOLDER } from "./lmu-setup-folders";
import { lmuSettingName } from "./lmu-setup-labels";

/** The settings the guide explains, by the guide entry that does. */
const GUIDE_ENTRIES: Record<string, readonly string[]> = {
  pressure: ["FRONTLEFT.PressureSetting", "FRONTRIGHT.PressureSetting", "REARLEFT.PressureSetting", "REARRIGHT.PressureSetting"],
  camber: ["FRONTLEFT.CamberSetting", "FRONTRIGHT.CamberSetting", "REARLEFT.CamberSetting", "REARRIGHT.CamberSetting"],
  toe: ["SUSPENSION.FrontToeInSetting", "SUSPENSION.RearToeInSetting"],
  arbF: ["SUSPENSION.FrontAntiSwaySetting"],
  arbR: ["SUSPENSION.RearAntiSwaySetting"],
  springF: ["FRONTLEFT.SpringSetting", "FRONTRIGHT.SpringSetting"],
  springR: ["REARLEFT.SpringSetting", "REARRIGHT.SpringSetting"],
  rideHeightF: ["FRONTLEFT.RideHeightSetting", "FRONTRIGHT.RideHeightSetting"],
  rideHeightR: ["REARLEFT.RideHeightSetting", "REARRIGHT.RideHeightSetting"],
  fuelRatio: ["GENERAL.FuelSetting"],
  virtualEnergy: ["GENERAL.VirtualEnergySetting"],
  brakeBias: ["CONTROLS.RearBrakeSetting"],
  brakePressure: ["CONTROLS.BrakePressureSetting"],
  regen: ["ENGINE.RegenerationMapSetting"],
  motorMap: ["ENGINE.ElectricMotorMapSetting"],
  diffPower: ["DRIVELINE.DiffPowerSetting"],
  diffCoast: ["DRIVELINE.DiffCoastSetting"],
  diffPreload: ["DRIVELINE.DiffPreloadSetting"],
};

function lmuSettingGroups(content: LmuSetupContent): SetupSettingGroup[] {
  const { document, error } = parseLmuSetupContent(content);
  if (!document) throw new Error(error);
  const guideEntries = new Map(Object.entries(GUIDE_ENTRIES).flatMap(([helpId, settings]) => settings.map((id) => [lmuSettingName(id), helpId] as const)));
  return lmuSetupSections(document).map(({ title, rows }) => ({
    title,
    rows: rows.map(({ label, value }) => {
      const helpId = guideEntries.get(label);
      return { ...displayedSetting(label, value), ...(helpId ? { helpId } : {}) };
    }),
  }));
}

function lmuSettings({ id: path }: TuneRow): SettingsRequest {
  return {
    queryKey: ["lmu-setup-content", path],
    queryFn: async () => {
      const response = await client.api.lmu["setup-content"].$get({ query: { path } });
      if (!response.ok) throw await errorFromResponse(response);
      return response.json() as Promise<LmuSetupContent>;
    },
    toGroups: (content) => lmuSettingGroups(content as LmuSetupContent),
  };
}

function setupRow(file: LmuSetupFile): TuneRow {
  return {
    key: file.path,
    id: file.path,
    dbId: null,
    name: file.fileName,
    author: "",
    source: "user",
    category: file.className ?? "",
    carId: file.carName ?? "",
    carImageId: file.carId,
    trackId: file.trackFolder || ROOT_FOLDER,
    outlineTrackId: file.trackId,
    lapTimeSec: null,
    lapTimeRaw: null,
    lapTimeTrack: null,
    lapStats: null,
    description: "",
    error: file.error,
    settings: null,
  };
}

function options(values: readonly string[], label: (value: string) => string) {
  return [{ value: "any", label: m.lmu_setup_ws_all() }, ...[...new Set(values)].map((value) => ({ value, label: label(value) }))];
}

function EmptyListingHint({ baseDir, files }: LmuSetupListing) {
  if (baseDir && files.length > 0) return null;
  return (
    <p role="status">
      {baseDir ? m.lmu_setup_ws_empty_root() : m.lmu_setup_ws_missing_root()} {m.lmu_setup_ws_upload_hint()}
    </p>
  );
}

function ListingStatus({ listing: { data, isLoading, isError, error } }: { listing: ReturnType<typeof useLmuSetupFiles> }) {
  return (
    <>
      {isLoading && <p role="status">{m.common_loading()}</p>}
      {data && <EmptyListingHint {...data} />}
      {isError && <p role="alert">{error.message}</p>}
      {data?.error && data.baseDir && <p role="alert">{data.error}</p>}
    </>
  );
}

const NO_FILES: LmuSetupFile[] = [];

function useSetupRows(allFiles: readonly LmuSetupFile[], className: string) {
  const uiLocale = useUiStore((state) => state.uiLocale);
  return useMemo(() => {
    const all = allFiles.map(setupRow);
    const trackNames = Object.fromEntries(allFiles.map((file) => [file.trackFolder || ROOT_FOLDER, file.trackName || m.lmu_setup_ws_root_folder()]));
    const carNames = Object.fromEntries(all.map(({ carId }) => [carId, carId || m.accsetup_unknown()]));
    return {
      rows: className ? all.filter(({ category }) => category === className) : all,
      trackNames,
      carNames,
      trackOptions: options(all.map(({ trackId }) => trackId!), (folder) => folder === ROOT_FOLDER ? m.lmu_setup_ws_root_folder() : folder),
      carOptions: options(all.flatMap(({ carId }) => carId || []), (name) => name),
      classOptions: options(all.flatMap(({ category }) => category || []), (name) => name),
    };
  }, [allFiles, className, uiLocale]);
}

export function LmuSetupWorkspace() {
  const navigate = useNavigate();
  const listing = useLmuSetupFiles();
  const [importOpen, setImportOpen] = useState(false);
  const [trackFolder, setTrackFolder] = useState("");
  const [className, setClassName] = useState("");
  const { rows, trackNames, carNames, trackOptions, carOptions, classOptions } = useSetupRows(listing.data?.files ?? NO_FILES, className);
  const openSetup = (path: string) => void navigate({ to: "/lmu/setups/edit", search: { path } });

  return (
    <>
      <SetupBrowser
        gameId="lmu"
        rows={rows}
        carNames={carNames}
        trackNames={trackNames}
        trackOptions={trackOptions}
        carOptions={carOptions}
        sources={[]}
        settings={lmuSettings}
        onExplain={(parameter) => void navigate({ to: "/lmu/setups/guides", search: { parameter } })}
        onEdit={({ id }) => openSetup(id)}
        onRefresh={() => void listing.refetch()}
        refreshing={listing.isFetching}
        onTrackChange={setTrackFolder}
        filterExtra={
          <SearchSelect
            className={FILTER_PILL}
            value={className}
            onChange={(value) => setClassName(value === "any" ? "" : value)}
            options={classOptions}
            ariaLabel={m.lmu_setup_ws_filter_class()}
            placeholder={m.lmu_setup_ws_filter_class()}
          />
        }
        headerExtra={
          <>
            <Link to={"/lmu/setups/guides" as string} className={PAGE_PILL}>{m.lmu_guide_title()}</Link>
            <button type="button" className={PAGE_PILL} onClick={() => setImportOpen(true)}>{m.setup_import_button()}</button>
          </>
        }
        notice={<ListingStatus listing={listing} />}
      />
      {importOpen && (
        <LmuSetupImportDialog
          tracks={listing.data?.tracks ?? []}
          folderExists={Boolean(listing.data?.baseDir)}
          initialFolder={trackFolder}
          onClose={() => setImportOpen(false)}
          onImported={openSetup}
        />
      )}
    </>
  );
}

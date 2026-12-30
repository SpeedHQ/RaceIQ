import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { detectPlatform, PLATFORM_LABEL, PlatformIcon } from "@raceiq/tracks-catalogue/ui";
import { accSettingGroups, CARD_PILL, PRIMARY_PILL, SetupBrowser, type SettingsRequest, type SetupSettingGroup, type TuneRow } from "@raceiq/setups/ui";
import { client } from "@/lib/rpc";
import { accCarId, accTrackId, carFilterOptions, catalogueSources, parseSetupLap, trackFilterOptions } from "@/lib/setup-catalogue";
import { m } from "@raceiq/client-platform/messages";
import { useUiStore } from "@raceiq/client-platform/stores/ui";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";

interface AccSetup {
  name: string;
  carModel: string;
  carClass?: string;
  trackName: string;
  downloadUrl?: string;
  driveUrl?: string;
  pageUrl?: string;
  videoUrl?: string;
  notes?: string;
  author?: string;
  lapTime?: string;
  hasWet?: boolean;
  setupFile?: string;
}

interface AccCar {
  id: number;
  model: string;
  name: string;
}

/** "maserati-mc20-gt2" reads as "Maserati MC20 GT2". */
function providerCarName(slug: string): string {
  return slug.split("-").map((word) => (word.length <= 3 || /\d/.test(word) ? word.toUpperCase() : word[0]!.toUpperCase() + word.slice(1))).join(" ");
}

function accFileSettings({ settings }: TuneRow): SetupSettingGroup[] | SettingsRequest {
  const { setupFile } = settings as AccSetup;
  if (!setupFile) return [];
  return {
    queryKey: ["acc-setup-file", setupFile],
    queryFn: async () => {
      const response = await client.api.acc["setup-file"].$get({ query: { file: setupFile } });
      if (!response.ok) throw await errorFromResponse(response);
      return response.json() as Promise<unknown>;
    },
    toGroups: accSettingGroups,
  };
}

const isVideo = (url: string | undefined) => !!url && /youtube\.com|youtu\.be|vimeo\.com/.test(url);

function useAccSetupLinks(setup: AccSetup): { videoUrl?: string; fileUrl?: string; findingFile: boolean } {
  // Many ACC setups are YouTube guides whose real file link (Google Drive, etc.)
  // lives in the video description — resolve it via yt-meta, same as track detail.
  const ytVideoId = useMemo(() => {
    const url = setup.downloadUrl || setup.videoUrl || "";
    return url.match(/(?:v=|youtu\.be\/|embed\/)([\w-]{11})/)?.[1] ?? null;
  }, [setup.downloadUrl, setup.videoUrl]);
  const { data: ytMeta, isLoading: ytLoading } = useQuery<{ uploadDate?: string; downloadUrl?: string } | null>({
    queryKey: ["acc-yt-meta", ytVideoId],
    enabled: !!ytVideoId,
    staleTime: Infinity,
    queryFn: async () => {
      const res = await client.api.acc["yt-meta"].$get({ query: { videoId: ytVideoId! } });
      if (!res.ok) return null;
      return (await res.json()) as { uploadDate?: string; downloadUrl?: string };
    },
  });
  // downloadUrl often duplicates the video link for guide-only setups — only
  // treat a non-video URL, a Drive link, or the yt-meta-resolved link as a file.
  const videoUrl = setup.videoUrl || (isVideo(setup.downloadUrl) ? setup.downloadUrl : undefined);
  const fileUrl = setup.driveUrl || ytMeta?.downloadUrl || (isVideo(setup.downloadUrl) ? undefined : setup.downloadUrl);
  return { videoUrl, fileUrl, findingFile: !!ytVideoId && ytLoading };
}

function installLabel({ isSuccess, isPending }: { isSuccess: boolean; isPending: boolean }): string {
  if (isSuccess) return m.accsetup_installed();
  return isPending ? m.accsetup_installing() : m.accsetup_install_to_acc();
}

function FileLink({ url, finding }: { url: string | undefined; finding: boolean }) {
  if (url) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={CARD_PILL}
      >
        <PlatformIcon platform={detectPlatform(url)} />
        {PLATFORM_LABEL[detectPlatform(url)]}
      </a>
    );
  }
  if (!finding) return null;
  return (
    <span className={`${CARD_PILL} cursor-wait`} aria-busy="true">
      <span className="w-3 h-3 rounded-full border-2 border-app-border border-t-app-accent animate-spin" />
      {m.label_download()}
    </span>
  );
}

/** Installing a setup file, and the links of setups that are only a video or a download. */
function AccSetupActions({ setup }: { setup: AccSetup }) {
  const install = useMutation({
    mutationFn: () => client.api.acc.setups.install.$post({ json: { carModel: setup.carModel, trackName: setup.trackName, setupFile: setup.setupFile! } }).then((r) => r.json() as Promise<unknown>),
  });
  const { videoUrl, fileUrl, findingFile } = useAccSetupLinks(setup);

  return (
    <>
      {setup.setupFile && (
        <button
          type="button"
          className={PRIMARY_PILL}
          onClick={() => install.mutate()}
          disabled={install.isPending || install.isSuccess}
        >
          {installLabel(install)}
        </button>
      )}
      <FileLink url={fileUrl} finding={findingFile} />
      {videoUrl && (
        <a
          href={videoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={CARD_PILL}
        >
          ▶ {m.browser_video()}
        </a>
      )}
      {setup.pageUrl && (
        <a
          href={setup.pageUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={CARD_PILL}
        >
          {m.browser_source()}
        </a>
      )}
    </>
  );
}

export function AccSetupBrowser() {
  const uiLocale = useUiStore((s) => s.uiLocale);
  const { data: setups = [] } = useQuery<AccSetup[]>({
    queryKey: ["acc-setups", "all"],
    queryFn: () => client.api.acc.setups.$get({ query: {} }).then((r) => r.json() as unknown as AccSetup[]),
  });
  const { data: cars = [] } = useQuery<AccCar[]>({
    queryKey: ["acc-cars"],
    queryFn: () => client.api.acc.cars.$get().then((r) => r.json() as unknown as AccCar[]),
  });

  const { rows, carNames, trackNames } = useMemo(() => {
    const carNameById = new Map(cars.map((c) => [String(c.id), c.name] as const));
    const carNames: Record<string, string> = {};
    const trackNames: Record<string, string> = {};
    const rows: TuneRow[] = [];

    setups.forEach((s, i) => {
      const carId = s.carModel || "Unknown";
      const carImageId = accCarId(carId);
      carNames[carId] = (carImageId && carNameById.get(carImageId)) ?? providerCarName(carId);
      const trackId = s.trackName || "Unknown";
      trackNames[trackId] = trackId;
      rows.push({
        key: `${s.carModel}-${s.trackName}-${i}`,
        id: `${s.carModel}-${s.trackName}-${i}`,
        dbId: null,
        name: s.name || s.author || "Setup",
        author: s.author || "Unknown",
        source: "community",
        category: s.hasWet ? "wet" : "dry",
        carId,
        carImageId,
        trackId,
        outlineTrackId: accTrackId(trackId),
        lapTimeSec: parseSetupLap(s.lapTime),
        lapTimeRaw: s.lapTime || null,
        lapTimeTrack: trackId,
        lapStats: null,
        description: s.notes ?? "",
        facts: s.carClass ? [s.carClass] : [],
        settings: s,
      });
    });
    return { rows, carNames, trackNames };
  }, [setups, cars]);

  const carOptions = useMemo(() => carFilterOptions(rows, carNames), [rows, carNames, uiLocale]);

  const trackOptions = useMemo(() => trackFilterOptions(rows, trackNames), [rows, trackNames, uiLocale]);

  const sources = useMemo(() => catalogueSources(), [uiLocale]);

  return (
    <SetupBrowser
      gameId="acc"
      rows={rows}
      carNames={carNames}
      trackNames={trackNames}
      trackOptions={trackOptions}
      carOptions={carOptions}
      sources={sources}
      settings={accFileSettings}
      renderAction={(row) => <AccSetupActions setup={row.settings as AccSetup} />}
    />
  );
}

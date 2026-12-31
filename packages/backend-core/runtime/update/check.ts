import { writeFileSync } from "node:fs";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";
import type { ReleaseInfo, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { writeStdout } from "../stdout";
import { wsManager } from "../websocket-manager";
import { isNewer } from "./version";
import { createDesktopUpdateChannel, type DesktopUpdateStatus } from "./desktop-channel";
export { isNewer };

const VERSION = APP_VERSION;
const GITHUB_REPO = "SpeedHQ/RaceIQ";
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const IN_APP_UPDATE_DISABLED = process.env.RACEIQ_DISABLE_IN_APP_UPDATE === "1";
// The native desktop host installs updates itself; the backend asks it over stdout.
const DESKTOP_HOST = process.env.RACEIQ_DESKTOP === "1";
const desktopChannel = DESKTOP_HOST ? createDesktopUpdateChannel({ write: writeStdout }, (progress) => wsManager.broadcastNotification(progress)) : null;
// Dev/test override: pretend an update is available (version 99.0.0).
const DEV_FORCE_UPDATE = process.env.DEV_FORCE_UPDATE === "1";

/** Everything `/api/version` answers except the asset packs, which have their own service. */
type UpdateState = Omit<VersionInfo, "packs">;

const EXTERNAL_UPDATE_URL = "https://github.com/SpeedHQ/RaceIQ/releases/latest";
const UPDATES_DISABLED = !DESKTOP_HOST;
const externalUpdateUrl = DESKTOP_HOST || IN_APP_UPDATE_DISABLED ? null : EXTERNAL_UPDATE_URL;

let state: UpdateState = {
  current: VERSION,
  latest: null,
  updateAvailable: false,
  updatesDisabled: UPDATES_DISABLED,
  externalUpdateUrl,
  newReleases: [],
  fullReleaseNotes: null,
  currentReleaseNotes: null,
  currentReleaseDate: null,
  lastChecked: null,
  checked: false,
  desktop: DESKTOP_HOST,
  desktopRelease: null,
};

// Tag associated with the release-note data held in `state`.
let releaseArtifactsTag: string | null = null;

// Release metadata and bodies are fetched only when latest tag changes.
export function shouldFetchReleaseArtifacts(cachedTag: string | null, latestTag: string): boolean {
  return cachedTag !== latestTag;
}

// Path to the tray command file (server writes, tray polls)
let trayCommandFile: string | null = null;


export function setTrayCommandFile(path: string): void {
  trayCommandFile = path;
}

export function getUpdateState(): UpdateState {
  return state;
}

const GH_HEADERS = { "User-Agent": `raceiq/${VERSION}` };

function notifyUpdateAvailable(version: string): void {
  wsManager.broadcastNotification({ type: "update-available", version });
  if (trayCommandFile) {
    try {
      writeFileSync(trayCommandFile, `update-available:${version}`);
    } catch {}
  }
}

interface GitHubRelease {
  tag_name: string;
  body?: string | null;
  published_at?: string;
  assets: { name: string; browser_download_url: string }[];
}

export function getReleaseNotes(release: GitHubRelease): string | null {
  const body = release.body?.trim();
  return body || null;
}

export function collectReleaseNotes(releases: GitHubRelease[], currentVersion: string): {
  newReleases: ReleaseInfo[];
  currentReleaseNotes: string | null;
  currentReleaseDate: string | null;
} {
  const newReleases: ReleaseInfo[] = [];
  let currentReleaseNotes: string | null = null;
  let currentReleaseDate: string | null = null;

  for (const release of releases) {
    const version = release.tag_name.replace(/^v/, "");
    if (version !== currentVersion && !isNewer(version, currentVersion)) continue;
    const notes = getReleaseNotes(release);
    if (version === currentVersion) {
      currentReleaseNotes = notes;
      currentReleaseDate = release.published_at ?? null;
    } else if (notes) {
      newReleases.push({ version, notes, date: release.published_at ?? "" });
    }
  }

  return { newReleases, currentReleaseNotes, currentReleaseDate };
}

/** Fetch all releases from GitHub and split into new/current. */
export function mergeLatestRelease(releases: GitHubRelease[], latest?: GitHubRelease): GitHubRelease[] {
  if (!latest || releases.some((release) => release.tag_name === latest.tag_name)) return releases;
  return [latest, ...releases];
}

async function fetchReleaseList(): Promise<GitHubRelease[]> {
  const releases: GitHubRelease[] = [];
  for (let page = 1; ; page += 1) {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=50&page=${page}`, { headers: GH_HEADERS });
    if (!res.ok) throw new Error(`Release list fetch failed: ${res.status}`);
    const pageReleases = await res.json() as GitHubRelease[];
    releases.push(...pageReleases);
    if (pageReleases.length < 50) return releases;
  }
}

export async function fetchReleases(currentVersion: string, latest?: GitHubRelease): Promise<{
  newReleases: ReleaseInfo[];
  fullReleaseNotes: string | null;
  currentReleaseNotes: string | null;
  currentReleaseDate: string | null;
}> {
  const mergedReleases = mergeLatestRelease(await fetchReleaseList(), latest);
  return { ...collectReleaseNotes(mergedReleases, currentVersion), fullReleaseNotes: null };
}

/** Notes of `version` and of every release after `previous`, newest first. Without `previous`, only those of `version`. */
export async function fetchReleaseNotesSince(previous: string | null, version: string): Promise<ReleaseInfo[]> {
  const { newReleases, currentReleaseNotes, currentReleaseDate } = collectReleaseNotes(await fetchReleaseList(), previous ?? version);
  if (previous !== null) return newReleases.filter((release) => !isNewer(release.version, version));
  return currentReleaseNotes ? [{ version, notes: currentReleaseNotes, date: currentReleaseDate ?? "" }] : [];
}

export async function checkForUpdate(): Promise<UpdateState> {

  // Dev mode: fake an available update but fetch real release notes
  if (DEV_FORCE_UPDATE) {
    const fakeVersion = "99.0.0";
    const { newReleases, fullReleaseNotes, currentReleaseNotes, currentReleaseDate } = await fetchReleases(VERSION).catch(() => ({ newReleases: [] as ReleaseInfo[], fullReleaseNotes: null, currentReleaseNotes: null, currentReleaseDate: null }));
    const lastChecked = new Date().toISOString();
    state = { ...state, current: VERSION, latest: fakeVersion, updateAvailable: true, newReleases, fullReleaseNotes, currentReleaseNotes, currentReleaseDate, lastChecked, checked: true };
    notifyUpdateAvailable(fakeVersion);
    console.log(`[Update] DEV_FORCE_UPDATE: faking update to v${fakeVersion}`);
    return state;
  }

  if (desktopChannel) {
    await desktopChannel.requestCheck();
    return state;
  }

  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`,
      { headers: GH_HEADERS },
    );
    if (!res.ok) return { ...state, checked: true };

    const data = await res.json() as GitHubRelease;
    const latest = data.tag_name.replace(/^v/, "");
    const updateAvailable = isNewer(latest, VERSION);

    let releaseData = {
      newReleases: state.newReleases,
      fullReleaseNotes: state.fullReleaseNotes,
      currentReleaseNotes: state.currentReleaseNotes,
      currentReleaseDate: state.currentReleaseDate,
    };
    if (shouldFetchReleaseArtifacts(releaseArtifactsTag, latest)) {
      releaseData = await fetchReleases(VERSION, data);
      releaseArtifactsTag = latest;
    }

    const { newReleases, fullReleaseNotes, currentReleaseNotes, currentReleaseDate } = releaseData;

    const lastChecked = new Date().toISOString();
    state = { ...state, current: VERSION, latest, updateAvailable, newReleases, fullReleaseNotes, currentReleaseNotes, currentReleaseDate, lastChecked, checked: true };

    if (updateAvailable) {
      notifyUpdateAvailable(latest);
    }
  } catch {
    state = { ...state, checked: true };
  }
  return state;
}

/** Applies a desktop host updater check. The badge only offers what the host's `latest.json` can install. */
function applyDesktopStatus(status: DesktopUpdateStatus): void {
  if (DEV_FORCE_UPDATE) return;
  if ("error" in status) {
    state = { ...state, checked: true };
    return;
  }
  const { version, notes = null, date = null } = status;
  state = {
    ...state,
    latest: version ?? VERSION,
    updateAvailable: version !== null,
    desktopRelease: version === null ? null : { notes, date },
    lastChecked: new Date().toISOString(),
    checked: true,
  };
  if (version !== null) notifyUpdateAvailable(version);
}

export function startUpdateCheckSchedule(): void {
  if (DEV_FORCE_UPDATE) {
    // Dev mode: check immediately so release notes are available on first load
    checkForUpdate();
  } else if (desktopChannel) {
    // The desktop host checks on its own schedule and reports each result.
    return;
  } else {
    // Delay startup check by 10s to not compete with server init. `.unref()`
    // so `bun test` can exit — misc-routes.ts calls this at module load, and
    // without unref every test that transitively imports routes hangs for 10s
    // plus the GitHub fetch round-trip.
    const t = setTimeout(() => checkForUpdate(), 10_000);
    t.unref?.();
  }
  const i = setInterval(() => checkForUpdate(), FOUR_HOURS_MS);
  i.unref?.();
}

/** Listens for update messages from the native desktop host on stdin; `onHostClosed` fires when the host closes stdin. */
export function startDesktopUpdateChannel(onHostClosed: () => void, onHostMessage?: (message: unknown) => void): void {
  desktopChannel?.listen(process.stdin, applyDesktopStatus, onHostClosed, onHostMessage);
}

/** Asks the desktop host to install the pending update. Servers without a host never install anything. */
export async function applyUpdate(): Promise<void> {
  if (IN_APP_UPDATE_DISABLED) {
    throw new Error("Updates are managed by Docker. Pull the latest image and recreate the container.");
  }
  if (!desktopChannel) {
    throw new Error(`Install RaceIQ Desktop from ${EXTERNAL_UPDATE_URL} to update`);
  }
  if (!state.updateAvailable || !state.latest) {
    throw new Error("No update available");
  }
  await desktopChannel.requestInstall(state.latest);
}

export interface ReleaseInfo {
  version: string;
  notes: string;
  date: string;
}

export interface VersionInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  updatesDisabled: boolean;
  externalUpdateUrl: string | null;
  /** All releases newer than current version */
  newReleases: ReleaseInfo[];
  /** Deprecated compatibility field; release history now comes from API bodies. */
  fullReleaseNotes: string | null;
  currentReleaseNotes: string | null;
  currentReleaseDate: string | null;
  lastChecked: string | null;
  checked: boolean;
  /** The native desktop app installs updates; show the desktop update dialog. */
  desktop: boolean;
  /** `latest.json` notes for the version the desktop app can install. */
  desktopRelease: { notes: string | null; date: string | null } | null;
}

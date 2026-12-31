interface F125Setup {
  team: string;
  author: string;
  lapTime: string;
  sessionType: string;
  inputDevice: string;
  weather: string;
  source: string;
  provider: string;
  videoUrl?: string;
  setup: Record<string, number | null>;
}

export interface F125TrackData {
  trackSlug: string;
  trackName: string;
  trackId: string;
  setups: F125Setup[];
}

export interface F125TrackSummary {
  trackSlug: string;
  trackName: string;
  trackId: string;
  setupCount: number;
}

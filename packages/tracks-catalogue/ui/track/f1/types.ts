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

interface F125GuideSection {
  heading: string;
  body: string;
}

interface F125GuideEntry {
  source: string;
  videoUrl: string;
  sections: F125GuideSection[];
  setupTips: string;
  drivingTips: string;
}

interface F125LeaderboardEntry {
  rank: number;
  date: string;
  lapTime: string;
  player: string;
  team: string;
  sessionType: string;
}

export interface F125TrackData {
  trackSlug: string;
  trackName: string;
  trackId: string;
  trackGuide?: F125GuideEntry[];
  leaderboard?: F125LeaderboardEntry[];
  setups: F125Setup[];
}

export interface F125TrackSummary {
  trackSlug: string;
  trackName: string;
  trackId: string;
  setupCount: number;
}

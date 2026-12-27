export interface TrackOverlays {
  inputs: boolean;
  segments: boolean;
  sectors: boolean;
  racingLine: boolean;
}

export type TrackOverlayKey = keyof TrackOverlays;

export const DEFAULT_TRACK_OVERLAYS: TrackOverlays = {
  inputs: false,
  segments: false,
  sectors: false,
  racingLine: false,
};

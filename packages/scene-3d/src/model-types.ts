export interface CarModelEnrichment {
  modelPath: string;
  halfWheelbase: number;
  halfFrontTrack: number;
  halfRearTrack: number;
  bodyLength: number;
  tireRadius: number;
  frontTireWidth?: number;
  rearTireWidth?: number;
  frontTireRadius?: number;
  rearTireRadius?: number;
  /** Chassis-local wheel centers in FL, FR, RL, RR order. */
  wheelCenters?: readonly [number, number, number][];
  /** Full suspension travel range in metres (total stroke, compressed→extended). Optional — falls back to 0.08 default. */
  suspStroke?: number;
  glbWheelbase?: number;
  glbOffsetX?: number;
  glbOffsetY?: number;
  glbOffsetZ?: number;
  solidHiddenMeshes?: number[];
}

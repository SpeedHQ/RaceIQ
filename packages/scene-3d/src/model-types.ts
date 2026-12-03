export interface CarModelEnrichment {
  importedBody?: boolean;
  useModelUnits?: boolean;
  bodyFit?: { roll: number; yaw: number; pitch: number; scale: number; x: number; y: number; z: number };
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
  bodyWheelbase?: number;
  glbOffsetX?: number;
  glbOffsetY?: number;
  glbOffsetZ?: number;
  solidHiddenMeshes?: number[];
}

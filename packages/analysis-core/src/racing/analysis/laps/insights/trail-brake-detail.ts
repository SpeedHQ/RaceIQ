export interface TrailBrakeRatio {
  trailZones: number;
  brakeZones: number;
}

export function formatTrailBrakeDetail({ trailZones, brakeZones }: TrailBrakeRatio): string {
  return `${trailZones}/${brakeZones} brake zones (${((trailZones / brakeZones) * 100).toFixed(0)}%)`;
}

export function parseTrailBrakeDetail(detail: string): TrailBrakeRatio | null {
  const match = /^(\d+)\/(\d+) brake zones \(\d+%\)$/.exec(detail);
  if (!match) return null;
  const trailZones = Number(match[1]);
  const brakeZones = Number(match[2]);
  return brakeZones > 0 && trailZones <= brakeZones ? { trailZones, brakeZones } : null;
}

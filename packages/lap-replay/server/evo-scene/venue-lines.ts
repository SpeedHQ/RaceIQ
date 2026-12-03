import { forEachDrivingPoint } from "./driving";
import { compose, identity, transform, type Matrix } from "./scene-transform";
import { block, fields } from "./scene-wire";

interface Point3 {
  x: number;
  y: number;
  z: number;
}

interface BoundarySection {
  leftEdge: Point3[];
  rightEdge: Point3[];
}

export interface EvoVenueLines {
  leftEdge?: Point3[];
  rightEdge?: Point3[];
  centerLine?: Point3[];
  raceLine?: Point3[];
  additionalSections?: BoundarySection[];
}

type LineKey = "leftEdge" | "rightEdge" | "centerLine" | "raceLine";

function lineKey(name: string, layout: string): LineKey | undefined {
  if (/(?:^|_)track_limits_left$/.test(name)) return "leftEdge";
  if (/(?:^|_)track_limits_right$/.test(name)) return "rightEdge";
  if (/(?:^|_)center_spline$/.test(name)) return "centerLine";
  if (/(?:^|_)ideal_line$/.test(name) || name === `ideal_line_${layout}`) return "raceLine";
}

function finishLine(points: Point3[], spline: Buffer, closedField: number): Point3[] | undefined {
  const first = points[0];
  if (!first || !points.some(p => p.x !== first.x || p.y !== first.y || p.z !== first.z)) return;
  const last = points[points.length - 1]!;
  if (last.x !== first.x || last.y !== first.y || last.z !== first.z) {
    for (const [, value] of fields(spline, 0, closedField)) {
      if (value.length === 1 && value[0] === 1) points.push(first);
      break;
    }
  }
  return points;
}

function authoredLine(object: Buffer, component: Buffer, parent: Matrix): Point3[] | undefined {
  try {
    const spline = block(component, 1);
    if (!spline) return;
    const matrix = compose(parent, transform(block(object, 4)));
    // Scene Spline component 108 stores repeated node transforms in field 1.3.
    const points: Point3[] = [];
    for (const [, sample] of fields(spline, 2, 3)) {
      const node = block(sample, 1);
      const position = node && block(node, 1);
      if (!position) return;
      let x = 0, y = 0, z = 0;
      for (const [axis, value] of fields(position, 5, 1, 2, 3)) {
        if (axis === 1) x = value.readFloatLE();
        else if (axis === 2) y = value.readFloatLE();
        else z = value.readFloatLE();
      }
      if (matrix !== identity) {
        const worldX = matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!;
        const worldY = matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!;
        z = matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!;
        x = worldX;
        y = worldY;
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
      points.push({ x, y, z });
    }
    return finishLine(points, spline, 10);
  } catch {
    // Malformed optional spline data must not disable the scene.
    return;
  }
}

export function authoredVenueLines(scene: Buffer, parent: Matrix, layout: string): EvoVenueLines {
  const lines: EvoVenueLines = {};
  const seen = new Set<LineKey>();
  for (const [, object] of fields(scene, 2, 2)) {
    const components = block(object, 50);
    const spline = components && block(components, 108);
    if (!spline) continue;
    const name = block(object, 1)?.toString().toLowerCase();
    const key = name && lineKey(name, layout);
    if (!key) continue;
    if (seen.has(key)) {
      delete lines[key];
      continue;
    }
    seen.add(key);
    const line = authoredLine(object, spline, parent);
    if (line) lines[key] = line;
  }
  return lines;
}

export function generatedIdealLine(read: (path: string) => Buffer, path: string): Point3[] | undefined {
  try {
    const spline = block(read(path), 1);
    if (!spline) return;
    const points: Point3[] = [];
    forEachDrivingPoint(spline, path, (x, y, z) => points.push({ x, y, z }));
    return finishLine(points, spline, 3);
  } catch {
    return;
  }
}

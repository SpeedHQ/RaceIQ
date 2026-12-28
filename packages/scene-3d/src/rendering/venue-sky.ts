import { color, max, mix, mx_fractal_noise_float, normalWorldGeometry, pow, smoothstep, uniform, vec3 } from "three/tsl";
import * as THREE from "three/webgpu";

const ZENITH = 0x2f6fb5;
const HORIZON = 0xc3d9e8;
const CLOUD = 0xf7f9fb;

export type VenueSky = THREE.Node<"vec3">;

/**
 * Daylight sky for a textured venue, as a scene background node. Steep downward views fade to
 * `backdrop` (live), so overviews of the whole track keep the app background behind their lines.
 */
export function venueSky(backdrop: THREE.Color): VenueSky {
  const direction = normalWorldGeometry.normalize();
  const up = direction.y;
  const sky = mix(color(HORIZON), color(ZENITH), pow(max(up, 0), 0.55));
  // Flat cloud layer seen in perspective; the offset stops it compressing into noise at the horizon.
  const layer = direction.xz.div(max(up, 0).add(0.12));
  const density = smoothstep(0, 0.55, mx_fractal_noise_float(vec3(layer.x, layer.y, 0.5), 4));
  const clouds = density.mul(smoothstep(0.02, 0.16, up)).mul(0.85);
  return mix(mix(sky, color(CLOUD), clouds), uniform(backdrop), smoothstep(0.1, 0.6, up.negate()));
}

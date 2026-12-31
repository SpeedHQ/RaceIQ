/** World rectangle in metres; `x` and `z` are its centre. */
export interface WorldRect {
  x: number;
  z: number;
  width: number;
  height: number;
}

/** CSS transform that lays a picture as wide as the map over the world `view` shows. */
export function photoTransform(photo: WorldRect, view: WorldRect): string {
  const left = (photo.x - photo.width / 2 - (view.x - view.width / 2)) / view.width;
  const top = (photo.z - photo.height / 2 - (view.z - view.height / 2)) * photo.width / (view.width * photo.height);
  return `translate(${left * 100}%, ${top * 100}%) scale(${photo.width / view.width})`;
}

const NARROW_VIEWPORT_MAX_WIDTH = 768;

export function isNarrowViewport(width: number): boolean {
  return width <= NARROW_VIEWPORT_MAX_WIDTH;
}


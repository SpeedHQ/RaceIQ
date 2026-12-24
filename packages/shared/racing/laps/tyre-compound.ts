/** Presentation only: the compound stays the game's own name. */
export function formatTyreCompound(compound: string): string {
  const spaced = compound.replaceAll("_", " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

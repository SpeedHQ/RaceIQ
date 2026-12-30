export function composeRaceRoomTrackName(circuit: string, layout: string): string {
  const name = circuit.trim();
  const variant = layout.trim();
  if (!name) return variant;
  if (!variant || name.toLowerCase() === variant.toLowerCase() ||
    name.toLowerCase().endsWith(` - ${variant.toLowerCase()}`)) return name;
  return `${name} - ${variant}`;
}

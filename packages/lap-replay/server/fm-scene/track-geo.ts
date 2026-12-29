export function readTrackGeoFields(data: Uint8Array): Record<string, { count: number; offset: number }> | undefined {
  const head = new TextDecoder().decode(data.subarray(0, Math.min(4096, data.byteLength)));
  const start = head.indexOf("MLPDataStart:");
  const end = head.indexOf("MLPDataEnd:");
  if (start < 0) return undefined;
  const fields: Record<string, { count: number; offset: number }> = {};
  for (const line of head.substring(start, end > 0 ? end : 4096).split("\n")) {
    const match = line.trim().match(/^(\w+):(\w+):(\d+):(\d+):\s+(\d+)$/);
    if (match) fields[match[1]!] = { count: Number(match[3]), offset: Number(match[5]) };
  }
  return fields;
}

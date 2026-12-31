const PACKETS_PER_CHUNK = 64;

/** A lap with full opponent fields is too large for one JSON string, so telemetry is written a few packets at a time. */
export function streamLapJson<T>(details: object, telemetry: readonly T[], encode: (packet: T) => unknown): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let next = 0;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"telemetry":['));
    },
    pull(controller) {
      if (next < telemetry.length) {
        const packets = telemetry.slice(next, next + PACKETS_PER_CHUNK).map((packet) => JSON.stringify(encode(packet))).join(",");
        controller.enqueue(encoder.encode(next === 0 ? packets : `,${packets}`));
        next += PACKETS_PER_CHUNK;
        return;
      }
      const rest = JSON.stringify(details).slice(1);
      controller.enqueue(encoder.encode(rest === "}" ? "]}" : `],${rest}`));
      controller.close();
    },
  });
}

/**
 * RaceIQ's checksum for finding damaged or changed bytes: XXH3 with 64 bits.
 * It does not protect against forgery; use SHA-256 for that. See docs/adr/0035-xxh3-for-checksums.md.
 */
export function checksum(bytes: Uint8Array | string): bigint {
  return Bun.hash.xxHash3(bytes);
}

const CHECKSUM_BYTES = 8;

/** One checksum over a list of items. Their order and boundaries count, so `ab` + `c` differs from `a` + `bc`. */
export class RunningChecksum {
  /** Bun uses only 32 bits of a seed, so the previous checksum goes in as data instead. */
  private readonly state = Buffer.alloc(CHECKSUM_BYTES * 2);

  update(item: Uint8Array | string): this {
    this.state.writeBigUInt64LE(checksum(item), CHECKSUM_BYTES);
    this.state.writeBigUInt64LE(checksum(this.state), 0);
    return this;
  }

  digest(): bigint {
    return this.state.readBigUInt64LE(0);
  }
}

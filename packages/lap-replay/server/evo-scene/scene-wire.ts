// Scene wire fields: https://github.com/Wackyhcky/EVO2UE/blob/main/FORMAT_NOTES.md#scene--root-trackscene-and-containersscene
export function* fields(data: Buffer, wireType: number, ...wanted: number[]): Generator<[number, Buffer]> {
  let offset = 0;
  const advance = (length: number) => {
    offset += length;
    if (offset > data.length) throw new Error("Truncated EVO scene field");
  };
  const uint32 = () => {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = data[offset]!;
      advance(1);
      if (shift === 28 && byte > 15) break;
      value |= (byte & 127) << shift;
      if (byte < 128) return value >>> 0;
    }
    throw new Error("Invalid EVO scene uint32");
  };
  while (offset < data.length) {
    const tag = uint32();
    if (tag < 8) throw new Error("Invalid EVO scene tag");
    let start = offset;
    switch (tag & 7) {
      case 0: {
        let byte: number;
        do {
          byte = data[offset]!;
          advance(1);
          if (offset - start === 10 && byte > 1) throw new Error("Invalid EVO scene varint");
        } while (byte >= 128);
        break;
      }
      case 1: advance(8); break;
      case 2: {
        const length = uint32();
        start = offset;
        advance(length);
        break;
      }
      case 5: advance(4); break;
      default: throw new Error(`Unsupported EVO scene wire type ${tag & 7}`);
    }
    const field = tag >>> 3;
    if ((tag & 7) === wireType && wanted.includes(field)) yield [field, data.subarray(start, offset)];
  }
}

export function block(data: Buffer, field: number): Buffer | undefined {
  for (const [, value] of fields(data, 2, field)) return value;
}

export function archiveScenePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\/+/, "").toLowerCase();
}

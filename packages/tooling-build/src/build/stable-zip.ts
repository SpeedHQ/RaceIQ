import { createZip } from "@raceiq/backend-core/archive/bounded-unzip";

const CENTRAL_HEADER = 0x02014b50;
const END_RECORD = 0x06054b50;
const UNIX_TIME_FIELD = 0x5455;
/** 1 January 2020 in the date format of ZIP. */
const DOS_DATE = (2020 - 1980) << 9 | 1 << 5 | 1;
const UNIX_TIME = Date.UTC(2020, 0, 1) / 1000;

function setTime(view: DataView, timeOffset: number, extraOffset: number, extraLength: number): void {
  view.setUint16(timeOffset, 0, true);
  view.setUint16(timeOffset + 2, DOS_DATE, true);
  for (let offset = extraOffset; offset + 4 <= extraOffset + extraLength; offset += 4 + view.getUint16(offset + 2, true)) {
    if (view.getUint16(offset, true) === UNIX_TIME_FIELD) view.setUint32(offset + 5, UNIX_TIME, true);
  }
}

/** A ZIP that depends only on the names and content of its entries; `Bun.Archive` stores the current time. */
export async function createStableZip(entries: Record<string, Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const zip = await createZip(entries);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.byteLength - 22;
  if (view.getUint32(end, true) !== END_RECORD) throw new Error("The new ZIP has no end record");
  let central = view.getUint32(end + 16, true);
  for (let entry = 0; entry < view.getUint16(end + 10, true); entry++) {
    if (view.getUint32(central, true) !== CENTRAL_HEADER) throw new Error("The new ZIP has a broken file list");
    const nameLength = view.getUint16(central + 28, true);
    const extraLength = view.getUint16(central + 30, true);
    const local = view.getUint32(central + 42, true);
    setTime(view, central + 12, central + 46 + nameLength, extraLength);
    setTime(view, local + 10, local + 30 + view.getUint16(local + 26, true), view.getUint16(local + 28, true));
    central += 46 + nameLength + extraLength + view.getUint16(central + 32, true);
  }
  return zip;
}

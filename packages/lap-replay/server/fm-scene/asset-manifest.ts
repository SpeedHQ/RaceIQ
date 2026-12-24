export interface AssetManifestRibbon {
  models: Map<number, string>;
  guids: Map<number, string>;
  lods: Map<number, number | null>;
  /** `.materialbin` archive member by lowercase `tracks\...\name` source path, without extension. */
  materials: Map<string, string>;
}

interface AssetManifestScanner {
  push(chunk: Uint8Array): void;
  finish(): AssetManifestRibbon;
}

const NEEDLE_NAME = Buffer.from('Name="', "ascii");
const NEEDLE_ID = Buffer.from('Id="', "ascii");
const NEEDLE_INDEX = Buffer.from('Index="', "ascii");
const NEEDLE_SOURCE = Buffer.from('Source="', "ascii");

function isSpace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function readAttrString(buf: Buffer, tagStart: number, tagEnd: number, needle: Buffer): string | undefined {
  let search = tagStart;
  while (true) {
    const idx = buf.indexOf(needle, search);
    if (idx < 0 || idx + needle.length > tagEnd) return undefined;
    const prev = idx > tagStart ? buf[idx - 1] : 0;
    if (isSpace(prev) || prev === 0x3c) {
      const valueStart = idx + needle.length;
      const quote = buf.indexOf(0x22, valueStart);
      if (quote < 0 || quote > tagEnd) return undefined;
      return buf.toString("utf8", valueStart, quote);
    }
    search = idx + 1;
  }
}

function parseQuotedUint(buf: Buffer, start: number, tagEnd: number): number | undefined {
  let p = start;
  let value = 0;
  let digits = 0;
  while (p <= tagEnd && buf[p] !== 0x22) {
    const d = buf[p] - 48;
    if (d < 0 || d > 9) return undefined;
    value = value * 10 + d;
    digits++;
    p++;
  }
  return digits > 0 && p <= tagEnd ? value : undefined;
}

function readAttrUint(buf: Buffer, tagStart: number, tagEnd: number, needle: Buffer): number | undefined {
  let search = tagStart;
  while (true) {
    const idx = buf.indexOf(needle, search);
    if (idx < 0 || idx + needle.length > tagEnd) return undefined;
    const prev = idx > tagStart ? buf[idx - 1] : 0;
    if (isSpace(prev) || prev === 0x3c) return parseQuotedUint(buf, idx + needle.length, tagEnd);
    search = idx + 1;
  }
}

function parseLod(meshName: string): number | null {
  let from = 0;
  while (true) {
    const idx = meshName.indexOf("_LOD", from);
    if (idx < 0) return null;
    let p = idx + 4;
    let value = 0;
    let digits = 0;
    while (p < meshName.length) {
      const d = meshName.charCodeAt(p) - 48;
      if (d < 0 || d > 9) break;
      value = value * 10 + d;
      digits++;
      p++;
    }
    if (digits > 0) return value;
    from = idx + 4;
  }
}

function matchesTag(buf: Buffer, start: number, literal: string): boolean {
  if (start + literal.length > buf.length) return false;
  for (let i = 0; i < literal.length; i++) {
    if (buf[start + i] !== literal.charCodeAt(i)) return false;
  }
  return true;
}

function tagKind(buf: Buffer, start: number): number {
  if (matchesTag(buf, start, "Model")) return 1;
  if (matchesTag(buf, start, "Mesh")) return 2;
  if (matchesTag(buf, start, "Instance")) return 3;
  if (matchesTag(buf, start, "Ribbon")) return 4;
  if (matchesTag(buf, start, "Material ")) return 5;
  return 0;
}

interface ManifestState {
  ribbonId: number;
  models: Map<number, string>;
  guids: Map<number, string>;
  lods: Map<number, number | null>;
  materials: Map<string, string>;
  currentModel: string | undefined;
  currentGuid: string | undefined;
  currentLod: number | null;
}

function applyTag(buf: Buffer, lt: number, gt: number, kind: number, state: ManifestState): void {
  if (kind === 5) {
    const name = readAttrString(buf, lt, gt, NEEDLE_NAME);
    const source = readAttrString(buf, lt, gt, NEEDLE_SOURCE);
    if (name !== undefined && source !== undefined) {
      state.materials.set(source.toLowerCase().replace(/\.material$/, ""), name.slice(name.lastIndexOf("\\") + 1));
    }
  } else if (kind === 1) {
    state.currentModel = readAttrString(buf, lt, gt, NEEDLE_NAME);
    state.currentLod = null;
  } else if (kind === 2) {
    const meshName = readAttrString(buf, lt, gt, NEEDLE_NAME);
    if (meshName !== undefined) state.currentLod = parseLod(meshName);
  } else if (kind === 3) {
    const id = readAttrString(buf, lt, gt, NEEDLE_ID);
    if (id !== undefined) state.currentGuid = id.toLowerCase();
  } else if (kind === 4) {
    const id = readAttrUint(buf, lt, gt, NEEDLE_ID);
    const index = readAttrUint(buf, lt, gt, NEEDLE_INDEX);
    if (id === state.ribbonId && index !== undefined && state.currentModel !== undefined && state.currentGuid !== undefined) {
      state.models.set(index, state.currentModel);
      state.guids.set(index, state.currentGuid);
      state.lods.set(index, state.currentLod);
    }
  }
}

function newState(ribbonId: number): ManifestState {
  return {
    ribbonId,
    models: new Map<number, string>(),
    guids: new Map<number, string>(),
    lods: new Map<number, number | null>(),
    materials: new Map<string, string>(),
    currentModel: undefined,
    currentGuid: undefined,
    currentLod: null,
  };
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function scanAssetManifest(bytes: Uint8Array, ribbonId = 0): AssetManifestRibbon {
  const buf = asBuffer(bytes);
  const state = newState(ribbonId);
  let pos = 0;
  while (pos < buf.length) {
    const lt = buf.indexOf(0x3c, pos);
    if (lt < 0 || lt + 2 >= buf.length) break;
    const kind = tagKind(buf, lt + 1);
    if (kind === 0) {
      pos = lt + 1;
      continue;
    }
    const gt = buf.indexOf(0x3e, lt + 1);
    if (gt < 0) break;
    applyTag(buf, lt, gt, kind, state);
    pos = gt + 1;
  }
  return { models: state.models, guids: state.guids, lods: state.lods, materials: state.materials };
}

function applyJoinedTag(joined: Buffer, state: ManifestState): void {
  const kind = tagKind(joined, 1);
  if (kind !== 0) applyTag(joined, 0, joined.length - 1, kind, state);
}

function scanCompleteTags(buf: Buffer, from: number, state: ManifestState): Buffer | undefined {
  let pos = from;
  while (pos < buf.length) {
    const lt = buf.indexOf(0x3c, pos);
    if (lt < 0) return undefined;
    const gt = buf.indexOf(0x3e, lt + 1);
    if (gt < 0) return buf.length - lt < 9 || tagKind(buf, lt + 1) !== 0 ? Buffer.from(buf.subarray(lt)) : undefined;
    const kind = tagKind(buf, lt + 1);
    if (kind !== 0) applyTag(buf, lt, gt, kind, state);
    pos = gt + 1;
  }
  return undefined;
}

export function createAssetManifestScanner(ribbonId = 0): AssetManifestScanner {
  const state = newState(ribbonId);
  let carry: Buffer | undefined;
  function push(chunk: Uint8Array): void {
    const buf = asBuffer(chunk);
    let pos = 0;
    if (carry) {
      const gt = buf.indexOf(0x3e);
      if (gt < 0) {
        carry = Buffer.concat([carry, buf]);
        return;
      }
      applyJoinedTag(Buffer.concat([carry, buf.subarray(0, gt + 1)]), state);
      carry = undefined;
      pos = gt + 1;
    }
    carry = scanCompleteTags(buf, pos, state);
  }
  function finish(): AssetManifestRibbon {
    carry = undefined;
    return { models: state.models, guids: state.guids, lods: state.lods, materials: state.materials };
  }
  return { push, finish };
}

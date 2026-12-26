import { parseSVM, type SvmDocument } from "@raceiq/game-lmu-metadata/setups/svm";
import { m } from "@raceiq/client-platform/messages";
import type { LmuSetupContent } from "../queries/lmu-setups";

const MAX_SETUP_BYTES = 1024 * 1024;
const MAX_FILENAME_LENGTH = 160;
const FORBIDDEN_CHARACTERS = /[<>:"/\\|?*]/;
const WINDOWS_DEVICE_NAME = /^(CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i;

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

export function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < value.length; offset += 0x8000) binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

function parseLmuSetup(bytes: Uint8Array): SvmDocument {
  const parsed = parseSVM(bytes);
  if (!parsed.ok) throw new Error(m.lmu_setup_ws_invalid_svm({ message: parsed.error, line: parsed.line === null ? "\u2014" : String(parsed.line) }));
  return parsed.document;
}

export type LmuSetupParse = { document: SvmDocument; error: null } | { document: null; error: string };

export function parseLmuSetupContent(content: LmuSetupContent): LmuSetupParse {
  try {
    return { document: parseLmuSetup(decodeBase64(content.contentBase64)), error: null };
  } catch (reason) {
    return { document: null, error: reason instanceof Error ? reason.message : m.lmu_setup_ws_upload_invalid() };
  }
}

export async function readLmuSetupUpload(file: File): Promise<{ bytes: Uint8Array; document: SvmDocument }> {
  if (!/\.svm$/i.test(file.name) || file.size > MAX_SETUP_BYTES) throw new Error(m.lmu_setup_ws_upload_invalid());
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { bytes, document: parseLmuSetup(bytes) };
}

function hasControlCharacter(name: string): boolean {
  return [...name].some((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127);
}

export function withSvmExtension(name: string): string {
  return /\.[^.]+$/.test(name) ? name : `${name}.svm`;
}

export function isValidLmuFilename(name: string): boolean {
  if (!name || name !== name.trim() || FORBIDDEN_CHARACTERS.test(name) || hasControlCharacter(name) || /[. ]$/.test(name)) return false;
  const fileName = withSvmExtension(name);
  return fileName.length <= MAX_FILENAME_LENGTH && /\.svm$/i.test(fileName) && !WINDOWS_DEVICE_NAME.test(fileName);
}

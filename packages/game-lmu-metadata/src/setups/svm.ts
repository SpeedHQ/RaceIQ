/*
 * Adapted from Setup Ripple LMU by JojoJing, commit
 * 6239277da04a1f09027591aaa00fd047780b6efa. Copyright (c) 2026 JojoJing.
 * Licensed under the MIT License.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { resolveLMUCar } from "../catalog";
import { getSvmFieldDescriptor } from "./fields";
import { ARB_KEYS, getSvmFieldAccess } from "./capabilities";

export interface SvmLine { start: number; contentEnd: number; end: number; terminator: Uint8Array }
export interface SvmSetting {
  id: string; section: string; key: string; index: number; display: string; line: number;
  indexStart: number; indexEnd: number; displayStart: number | null; displayEnd: number | null;
  markerStart: number | null; markerEnd: number | null; markerDelta: number;
}
export interface SvmDocument {
  originalBytes: Uint8Array; lines: readonly SvmLine[]; vehicleClass: string;
  className: "Hypercar" | "LMP2" | "LMP3" | "GT3" | "GTE" | null;
  carName: string; carId: string | null; identityWarning: string | null; symmetric: number | null;
  settings: ReadonlyMap<string, SvmSetting>;
}
export type SvmParseResult = { ok: true; document: SvmDocument } | { ok: false; error: string; line: number | null };
export interface SvmEdit { id: string; delta: number }
export interface SvmDiff { id: string; kind: "changed" | "added" | "removed"; before: { index: number; display: string } | null; after: { index: number; display: string } | null }
const utf8 = new TextDecoder("utf-8", { fatal: true });
const cp1252 = new TextDecoder("windows-1252");
const encoder = new TextEncoder();
const HEADER = /^\s*VehicleClassSetting\s*=\s*"([^"\r\n]+)"\s*(?:\/\/.*)?$/i;
const HEADER_KEY = /^[ \t]*VehicleClassSetting\b/i;
const PREAMBLE_SYMMETRIC = /^\s*Symmetric\s*=\s*([+-]?\d+)\s*(?:\/\/.*)?$/i;
const GENERAL_SYMMETRIC = /^[ \t]*Symmetric[ \t]*=[ \t]*([+-]?\d+)[ \t]*(?:\/\/.*)?$/i;
const SECTION = /^\s*\[([^\]]+)\]\s*$/;
const ASSIGNMENT = /^\s*([A-Za-z0-9_]+Setting)\s*=/;
const SETTING_KEY = /^[ \t]*[A-Za-z0-9_]+Setting\b/;
const MARKER = / \(edited, ([1-9]\d*) clicks? (up|down)\)$/;
const CLASS_BY_TOKEN: Record<string, SvmDocument["className"]> = { hypercar: "Hypercar", lmdh: "Hypercar", lmh: "Hypercar", lmp2: "LMP2", lmp3: "LMP3", gt3: "GT3", gte: "GTE" };
function fail(error: string, line: number | null): SvmParseResult { return { ok: false, error, line }; }
function charOffset(text: string, index: number, utf8Encoded: boolean): number { return utf8Encoded ? encoder.encode(text.slice(0, index)).length : index; }
function lineMap(bytes: Uint8Array): SvmLine[] {
  const lines: SvmLine[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) {
    const contentEnd = i > start && bytes[i - 1] === 13 ? i - 1 : i;
    lines.push({ start, contentEnd, end: i + 1, terminator: bytes.slice(contentEnd, i + 1) }); start = i + 1;
  }
  if (start < bytes.length || bytes.length === 0) lines.push({ start, contentEnd: bytes.length, end: bytes.length, terminator: new Uint8Array() });
  return lines;
}
function removeIdentityTokens(value: string): { vehicleClass: string; className: SvmDocument["className"] } {
  const tokens = value.trim().split(/[ \t]+/);
  let className: SvmDocument["className"] = null;
  const kept = tokens.filter((token) => {
    const cls = /^(Hypercar|LMDh|LMH|LMP2|LMP3|LMGT3|GT3|GTE)(?:_.*)?$/i.exec(token);
    if (cls) { className = CLASS_BY_TOKEN[cls[1]!.toLowerCase().replace("lmgt3", "gt3")] ?? null; return false; }
    return !/^(?:(?:WEC|ELMS|IMSA|WEG|LMDh)\d{2,4}|\d{4})$/i.test(token);
  });
  const vehicleClass = kept.join(" ").replace(/_LMGT3$/i, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return { vehicleClass, className };
}
function vehicleAliases(vehicleComment: string): string[] {
  const aliases: string[] = [];
  const segments = vehicleComment.split(/[\\/\s]+/);
  for (const [at, segment] of segments.entries()) {
    const vehicleFile = segment.toLowerCase().lastIndexOf(".veh");
    if (segments[at - 1]?.toLowerCase().endsWith("vehicles")) aliases.push(segment);
    else if (vehicleFile > 0) aliases.push(segment.slice(0, vehicleFile));
  }
  return aliases;
}
function identifyCar(vehicleComment: string, vehicleClass: string): ReturnType<typeof resolveLMUCar> {
  for (const alias of vehicleAliases(vehicleComment)) {
    const car = resolveLMUCar(alias);
    if (car) return car;
  }
  return vehicleClass ? resolveLMUCar(vehicleClass.replace(/\s+\d{4}$/, "").trim()) : undefined;
}
function resolveIdentity(header: string, vehicleComment: string): Pick<SvmDocument, "className" | "carName" | "carId" | "identityWarning"> {
  const { vehicleClass, className: classToken } = removeIdentityTokens(header);
  const carName = vehicleClass || header.trim();
  const car = identifyCar(vehicleComment, vehicleClass);
  if (!car) return { className: classToken, carName, carId: null, identityWarning: null };
  const canonicalClass = CLASS_BY_TOKEN[car.class.toLowerCase()] ?? null;
  if (classToken && canonicalClass !== classToken) {
    return { className: null, carName, carId: null, identityWarning: `Header class conflicts with catalog class ${car.class}` };
  }
  return { className: classToken ?? canonicalClass, carName, carId: car.id ?? null, identityWarning: null };
}

interface DecodedLine { number: number; text: string; utf8Encoded: boolean; base: number; contentEnd: number }
interface ParseState {
  section: string; header: string | null; symmetric: number | null; vehicleComment: string;
  recognized: number; settings: Map<string, SvmSetting>;
}
type SettingLabel = Pick<SvmSetting, "display" | "displayStart" | "displayEnd" | "markerStart" | "markerEnd" | "markerDelta">;
const NO_LABEL: SettingLabel = { display: "", displayStart: null, displayEnd: null, markerStart: null, markerEnd: null, markerDelta: 0 };

function decodeText(raw: Uint8Array): { text: string; utf8Encoded: boolean } {
  try { return { text: utf8.decode(raw), utf8Encoded: true }; } catch { return { text: cp1252.decode(raw), utf8Encoded: false }; }
}
function decodeLine(bytes: Uint8Array, line: SvmLine, number: number, prefix: number): DecodedLine {
  const base = line.start + prefix;
  return { number, base, contentEnd: line.contentEnd, ...decodeText(bytes.subarray(base, line.contentEnd)) };
}
function byteOffset(line: DecodedLine, index: number): number { return line.base + charOffset(line.text, index, line.utf8Encoded); }

// Line readers update the state and return an error message, or null when the line is accepted.
function readSymmetric(state: ParseState, digits: string): string | null {
  const symmetric = Number(digits);
  if (!Number.isSafeInteger(symmetric)) return "Unsafe Symmetric integer";
  state.symmetric = symmetric;
  return null;
}
function readPreamble(state: ParseState, text: string): string | null {
  const header = HEADER.exec(text);
  if (header) {
    if (state.header !== null) return "Duplicate VehicleClassSetting header";
    state.header = header[1]!.trim();
    return null;
  }
  if (HEADER_KEY.test(text)) return "Malformed quoted VehicleClassSetting header";
  const symmetric = PREAMBLE_SYMMETRIC.exec(text);
  return symmetric ? readSymmetric(state, symmetric[1]!) : null;
}
/** Null when the edited marker holds an unsafe click count. */
function readLabel(line: DecodedLine, labelAt: number): SettingLabel | null {
  const suffix = line.text.slice(labelAt);
  const marker = MARKER.exec(suffix);
  const labelEnd = marker ? labelAt + marker.index : line.text.length;
  const label = {
    ...NO_LABEL,
    display: line.text.slice(labelAt, labelEnd).trim(),
    displayStart: byteOffset(line, labelAt),
    displayEnd: byteOffset(line, labelEnd),
  };
  if (!marker) return label;
  const magnitude = Number(marker[1]);
  if (!Number.isSafeInteger(magnitude)) return null;
  return { ...label, markerStart: label.displayEnd, markerEnd: line.contentEnd, markerDelta: marker[2] === "up" ? magnitude : -magnitude };
}
function describeIntegerProblem(digits: string): "Malformed" | "Unsafe" | null {
  if (!/^[+-]?\d+$/.test(digits)) return "Malformed";
  return Number.isSafeInteger(Number(digits)) ? null : "Unsafe";
}
/** Null when the value holds a line break. Positions are character offsets in the line. */
function splitValue(text: string, valueAt: number): { number: string; numberAt: number; labelAt: number | null } | null {
  const afterEquals = text.slice(valueAt);
  const valueText = afterEquals.trim();
  if (/[\r\n\u2028\u2029]/.test(valueText)) return null;
  const valueStart = text.length - afterEquals.trimStart().length;
  const commentAt = valueText.indexOf("//");
  const number = (commentAt < 0 ? valueText : valueText.slice(0, commentAt)).trim();
  return { number, numberAt: valueStart + valueText.indexOf(number), labelAt: commentAt < 0 ? null : valueStart + commentAt + 2 };
}
function readSetting(state: ParseState, line: DecodedLine): string | null {
  const { text } = line;
  const { section, settings } = state;
  const assignment = ASSIGNMENT.exec(text);
  if (!assignment) return SETTING_KEY.test(text) ? "Malformed setting line" : null;
  const key = assignment[1]!;
  const id = `${section}.${key}`;
  const value = splitValue(text, assignment[0].length);
  if (!value) return "Malformed setting line";
  const { number, numberAt, labelAt } = value;
  const integerProblem = describeIntegerProblem(number);
  if (integerProblem) return `${integerProblem} integer for ${id}`;
  if (settings.has(id)) return `Duplicate setting ${id}`;
  const indexStart = byteOffset(line, numberAt);
  const label = labelAt === null ? NO_LABEL : readLabel(line, labelAt);
  if (!label) return "Unsafe edited marker";
  settings.set(id, { id, section, key, index: Number(number), line: line.number, indexStart, indexEnd: indexStart + number.length, ...label });
  if (getSvmFieldDescriptor(id)) state.recognized++;
  return null;
}
function readLine(state: ParseState, line: DecodedLine): string | null {
  const { text } = line;
  const trimmed = text.trim();
  if (!trimmed || /^[;#]/.test(trimmed)) return null;
  if (trimmed.startsWith("//")) {
    if (/^\/\/VEH=/i.test(trimmed)) state.vehicleComment += `${trimmed}\n`;
    return null;
  }
  const section = SECTION.exec(text);
  if (section) {
    state.section = section[1]!.trim().toUpperCase();
    return null;
  }
  if (!state.section) return readPreamble(state, text);
  const symmetric = state.section === "GENERAL" ? GENERAL_SYMMETRIC.exec(text) : null;
  return symmetric ? readSymmetric(state, symmetric[1]!) : readSetting(state, line);
}
function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean { return prefix.every((byte, at) => bytes[at] === byte); }
export function parseSVM(input: Uint8Array): SvmParseResult {
  const bytes = input.slice();
  if (bytes.some((byte) => byte === 0)) return fail("NUL-containing or UTF-16 input is not supported", null);
  if (startsWithBytes(bytes, [0xff, 0xfe]) || startsWithBytes(bytes, [0xfe, 0xff])) return fail("UTF-16 input is not supported", null);
  const bomLength = startsWithBytes(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  const lines = lineMap(bytes);
  const state: ParseState = { section: "", header: null, symmetric: null, vehicleComment: "", recognized: 0, settings: new Map() };
  for (const [at, line] of lines.entries()) {
    const error = readLine(state, decodeLine(bytes, line, at + 1, at === 0 ? bomLength : 0));
    if (error !== null) return fail(error, at + 1);
  }
  const { header, symmetric, settings } = state;
  if (!header) return fail("Missing nonempty quoted VehicleClassSetting header", null);
  if (state.recognized === 0) return fail("No recognized six-page numeric setting found", null);
  const document: SvmDocument = { originalBytes: bytes, lines, vehicleClass: header, ...resolveIdentity(header, state.vehicleComment), symmetric, settings };
  return { ok: true, document };
}
export function svmField(document: SvmDocument, section: string, key: string): SvmSetting | null { return document.settings.get(`${section.toUpperCase()}.${key}`) ?? null; }
function markerText(delta: number): string { const magnitude = Math.abs(delta); return ` (edited, ${magnitude} click${magnitude === 1 ? "" : "s"} ${delta > 0 ? "up" : "down"})`; }
interface ByteReplacement { start: number; end: number; bytes: Uint8Array }

function isValidEdit(edit: SvmEdit): boolean {
  return Boolean(edit) && typeof edit.id === "string" && Number.isSafeInteger(edit.delta) && edit.delta !== 0;
}
function editableSetting(document: SvmDocument, id: string): SvmSetting {
  const setting = document.settings.get(id);
  if (!setting || !getSvmFieldDescriptor(id)) throw new Error(`Unknown or unmapped SVM field ${id}`);
  const access = getSvmFieldAccess(document, id);
  if (!access.editable) throw new Error(access.reason ?? `SVM field ${id} is locked`);
  return setting;
}
function editedLabel(setting: SvmSetting, current: Uint8Array, result: number, net: number): Uint8Array {
  const isArb = ARB_KEYS.has(setting.id);
  if (isArb && result === 0) return encoder.encode("Detached");
  const reconnected = isArb && setting.display.trim().toLowerCase() === "detached";
  const label = reconnected ? encoder.encode("Connected") : current;
  if (net === 0) return label;
  const marker = encoder.encode(markerText(net));
  const output = new Uint8Array(label.length + marker.length);
  output.set(label);
  output.set(marker, label.length);
  return output;
}
function editReplacements(original: Uint8Array, setting: SvmSetting, delta: number): ByteReplacement[] {
  const { id, displayStart, displayEnd } = setting;
  const result = setting.index + delta;
  const net = setting.markerDelta + delta;
  if (!Number.isSafeInteger(result) || result < 0 || !Number.isSafeInteger(net)) throw new Error(`Invalid result for ${id}`);
  if (displayStart === null || displayEnd === null) throw new Error(`SVM field ${id} has no display label`);
  return [
    { start: setting.indexStart, end: setting.indexEnd, bytes: encoder.encode(String(result)) },
    { start: displayStart, end: setting.markerEnd ?? displayEnd, bytes: editedLabel(setting, original.subarray(displayStart, displayEnd), result, net) },
  ];
}
function spliceBytes(original: Uint8Array, replacements: ByteReplacement[]): Uint8Array {
  replacements.sort((a, b) => a.start - b.start);
  for (let i = 1; i < replacements.length; i++) if (replacements[i]!.start < replacements[i - 1]!.end) throw new Error("Overlapping SVM edit spans");
  const output = new Uint8Array(original.length + replacements.reduce((sum, span) => sum + span.bytes.length - (span.end - span.start), 0));
  let source = 0; let target = 0;
  for (const span of replacements) { output.set(original.subarray(source, span.start), target); target += span.start - source; output.set(span.bytes, target); target += span.bytes.length; source = span.end; }
  output.set(original.subarray(source), target);
  return output;
}
export function writeSVM(document: SvmDocument, edits: readonly SvmEdit[]): Uint8Array {
  const seen = new Set<string>(); const replacements: ByteReplacement[] = [];
  for (const edit of edits) {
    if (!isValidEdit(edit)) throw new Error("Invalid SVM edit");
    if (seen.has(edit.id)) throw new Error(`Duplicate edit ${edit.id}`);
    seen.add(edit.id);
    replacements.push(...editReplacements(document.originalBytes, editableSetting(document, edit.id), edit.delta));
  }
  return spliceBytes(document.originalBytes, replacements);
}
export function diffSVM(a: SvmDocument, b: SvmDocument): SvmDiff[] {
  const ids = [...a.settings.keys(), ...[...b.settings.keys()].filter((id) => !a.settings.has(id))]; const result: SvmDiff[] = [];
  for (const id of ids) {
    const before = a.settings.get(id); const after = b.settings.get(id);
    if (before && after && before.index === after.index) continue;
    result.push({ id, kind: before ? after ? "changed" : "removed" : "added", before: before ? { index: before.index, display: before.display } : null, after: after ? { index: after.index, display: after.display } : null });
  }
  return result;
}

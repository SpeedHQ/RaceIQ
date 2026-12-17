/** Wraps a glTF JSON chunk and a binary chunk of `binLength` bytes into a binary glTF container; `writeBin` fills the binary chunk. */
export function packGlbContainer(
  json: Buffer,
  binLength: number,
  writeBin: (glb: Buffer<ArrayBuffer>, binOffset: number) => void,
): Buffer<ArrayBuffer> {
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const bin = 20 + jsonLength;
  const glb = Buffer.allocUnsafe(bin + 8 + binLength);
  glb.write("glTF", 0, "ascii");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jsonLength, 12);
  glb.write("JSON", 16, "ascii");
  json.copy(glb, 20);
  glb.fill(0x20, 20 + json.length, bin);
  glb.writeUInt32LE(binLength, bin);
  glb.write("BIN\0", bin + 4, "ascii");
  writeBin(glb, bin + 8);
  return glb;
}

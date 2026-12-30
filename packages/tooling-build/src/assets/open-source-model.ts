import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type Document, NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, KHRONOS_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";

export async function openSourceModel(inputPath: string, outputPath: string, sha256: string, modelName: string): Promise<{ io: NodeIO; document: Document; output: string; sourceBytes: number }> {
  const input = resolve(inputPath);
  const output = resolve(outputPath);
  if (input === output) throw new Error("Input and output paths must differ");

  const bytes = await readFile(input);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`Unexpected ${modelName} source SHA-256 for ${input}`);
  }

  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
  const io = new NodeIO()
    .registerExtensions([...KHRONOS_EXTENSIONS, EXTMeshoptCompression])
    .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });
  return { io, document: await io.readBinary(bytes), output, sourceBytes: bytes.byteLength };
}

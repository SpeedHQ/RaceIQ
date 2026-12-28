import { ROOT_DIR as REPO_ROOT } from "../root";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, KHRONOS_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { writeGeometryModel } from "./write-geometry-model";
import { pullRemoteFixtures } from "@raceiq/test-support/data/remote-fixtures";

export const PEUGEOT_SOURCE_SHA256 = "5d3bfc73e3b071f3ba0cb5ce8ca52cfc38fa52d6320859ee6940f9bad6467e10";

const REMOVED_NODE_PREFIXES = [
  "COCKPIT",
  "STEER",
  "STEEER",
  "INT_",
  "__INT_",
  "DISPLAY2",
  "WIPER",
  "MIRROR_C",
  "RIM_BLUR_",
  "GEO_RIM_SBLUR_",
  "GEO_RIM_BLUR_",
] as const;

interface PeugeotOptimizationReport {
  sourceBytes: number;
  outputBytes: number;
  sourceNodeCount: number;
  outputNodeCount: number;
  removedNodeNames: string[];
  materialCount: number;
  textureCount: number;
  imageCount: number;
}

function createIO(): NodeIO {
  return new NodeIO()
    .registerExtensions([...KHRONOS_EXTENSIONS, EXTMeshoptCompression])
    .registerDependencies({
      "meshopt.decoder": MeshoptDecoder,
      "meshopt.encoder": MeshoptEncoder,
    });
}

export async function optimizePeugeotModel(inputPath: string, outputPath: string): Promise<PeugeotOptimizationReport> {
  const input = resolve(inputPath);
  const output = resolve(outputPath);
  if (input === output) throw new Error("Input and output paths must differ");

  const sourceBytes = await readFile(input);
  if (createHash("sha256").update(sourceBytes).digest("hex") !== PEUGEOT_SOURCE_SHA256) {
    throw new Error(`Unexpected Peugeot source SHA-256 for ${input}`);
  }

  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
  const io = createIO();
  const document = await io.readBinary(sourceBytes);
  const root = document.getRoot();
  const sourceNodeCount = root.listNodes().length;
  const removedNodeNames: string[] = [];

  for (const node of root.listNodes()) {
    const name = node.getName();
    if (REMOVED_NODE_PREFIXES.some((prefix) => name.startsWith(prefix))) {
      removedNodeNames.push(name);
      node.dispose();
    }
  }

  const geometry = await writeGeometryModel(io, document, output);

  return {
    sourceBytes: sourceBytes.byteLength,
    ...geometry,
    sourceNodeCount,
    outputNodeCount: root.listNodes().length,
    removedNodeNames,
  };
}

if (import.meta.main) {
  const inputPath = process.argv[2] ?? resolve(REPO_ROOT, "assets/models/source/peugeot_9x8_evo_2024.glb");
  const outputPath = process.argv[3] ?? resolve(REPO_ROOT, "apps/client/public/models/peugeot_9x8_evo_2024_optimised.glb");
  const pulled = process.argv[2] ? Promise.resolve() : pullRemoteFixtures(["assets/models/source/peugeot_9x8_evo_2024.glb"]);
  pulled
    .then(() => optimizePeugeotModel(inputPath, outputPath))
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      console.log(`Reduced ${(100 * (1 - report.outputBytes / report.sourceBytes)).toFixed(2)}% (${report.sourceBytes} -> ${report.outputBytes} bytes)`);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}

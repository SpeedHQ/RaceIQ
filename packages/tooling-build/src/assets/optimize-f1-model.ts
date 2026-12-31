import { ROOT_DIR as REPO_ROOT } from "../root";
import { resolve } from "node:path";
import { openSourceModel } from "./open-source-model";
import { writeGeometryModel } from "./write-geometry-model";
import { pullRemoteFixtures } from "@raceiq/test-support/data/remote-fixtures";

export const F1_SOURCE_SHA256 = "51485dc78941018ff6ee9211aed3e609a70513615c12762835d43271e81abf19";

interface F1OptimizationReport {
  sourceBytes: number;
  outputBytes: number;
  vertexCount: number;
  materialCount: number;
  textureCount: number;
  imageCount: number;
}

export async function optimizeF1Model(inputPath: string, outputPath: string): Promise<F1OptimizationReport> {
  const { io, document, output, sourceBytes } = await openSourceModel(inputPath, outputPath, F1_SOURCE_SHA256, "F1");
  const root = document.getRoot();
  const geometry = await writeGeometryModel(io, document, output);
  const vertexCount = root.listMeshes().flatMap((mesh) => mesh.listPrimitives()).reduce((total, primitive) => total + (primitive.getAttribute("POSITION")?.getCount() ?? 0), 0);
  return {
    sourceBytes,
    ...geometry,
    vertexCount,
  };
}

if (import.meta.main) {
  const inputPath = process.argv[2] ?? resolve(REPO_ROOT, "assets/models/source/f1_2025_mclaren_mcl39.glb");
  const outputPath = process.argv[3] ?? resolve(REPO_ROOT, "apps/client/public/models/f1_2025_mclaren_mcl39_optimised.glb");
  try {
    if (!process.argv[2]) await pullRemoteFixtures(["assets/models/source/f1_2025_mclaren_mcl39.glb"]);
    const report = await optimizeF1Model(inputPath, outputPath);
    console.log(JSON.stringify(report, null, 2));
    console.log(`Reduced ${(100 * (1 - report.outputBytes / report.sourceBytes)).toFixed(2)}% (${report.sourceBytes} -> ${report.outputBytes} bytes)`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

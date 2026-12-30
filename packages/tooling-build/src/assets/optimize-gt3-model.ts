import { ROOT_DIR as REPO_ROOT } from "../root";
import { resolve } from "node:path";
import { openSourceModel } from "./open-source-model";
import { writeGeometryModel } from "./write-geometry-model";
import { pullRemoteFixtures } from "@raceiq/test-support/data/remote-fixtures";

export const GT3_SOURCE_SHA256 = "35c3a9752262a5c912e85f1e990bb6a7ac16dfd2923b19191aafc907e3a99e3d";

export const REMOVED_GT3_NODE_NAMES = [
  "SM_Aston_Martin_Vantage_GT3_Cockpit_Console_59",
  "SM_Aston_Martin_Vantage_GT3_Engine_Components_62",
  "SM_Aston_Martin_Vantage_GT3_Interior_71",
  "SM_Aston_Martin_Vantage_GT3_Net_73",
  "SM_Aston_Martin_Vantage_GT3_Pedals_Accelerate_74",
  "SM_Aston_Martin_Vantage_GT3_Pedals_Brake_75",
  "SM_Aston_Martin_Vantage_GT3_Pedals_Clutch_76",
  "SM_Aston_Martin_Vantage_GT3_Seat_85",
  "SM_Aston_Martin_Vantage_GT3_Seatbelt_86",
  "SM_Aston_Martin_Vantage_GT3_Steering_Wheel_87",
  "Object_80",
  "Object_81",
  "Object_82",
  "Object_88",
  "Object_89",
  "Object_90",
  "Object_137",
] as const;

interface OptimizationReport {
  sourceBytes: number;
  outputBytes: number;
  sourceNodeCount: number;
  outputNodeCount: number;
  removedNodeNames: string[];
  materialCount: number;
  textureCount: number;
  imageCount: number;
}

export async function optimizeGt3Model(inputPath: string, outputPath: string): Promise<OptimizationReport> {
  const { io, document, output, sourceBytes } = await openSourceModel(inputPath, outputPath, GT3_SOURCE_SHA256, "GT3");
  const root = document.getRoot();
  const sourceNodeCount = root.listNodes().length;
  const nodesByName = new Map<string, ReturnType<typeof root.listNodes>[number]>();
  for (const node of root.listNodes()) {
    const name = node.getName();
    if (name) nodesByName.set(name, node);
  }

  for (const name of REMOVED_GT3_NODE_NAMES) {
    const node = nodesByName.get(name);
    if (!node) throw new Error(`Required GT3 node missing: ${name}`);
    node.dispose();
  }

  const geometry = await writeGeometryModel(io, document, output);

  return {
    sourceBytes,
    ...geometry,
    sourceNodeCount,
    outputNodeCount: root.listNodes().length,
    removedNodeNames: [...REMOVED_GT3_NODE_NAMES],
  };
}

if (import.meta.main) {
  const inputPath = process.argv[2] ?? resolve(REPO_ROOT, "assets/models/source/aston_martin_vantage_gt3.glb");
  const outputPath = process.argv[3] ?? resolve(REPO_ROOT, "apps/client/public/models/aston_martin_vantage_gt3_optimised.glb");
  try {
    if (!process.argv[2]) await pullRemoteFixtures(["assets/models/source/aston_martin_vantage_gt3.glb"]);
    const report = await optimizeGt3Model(inputPath, outputPath);
    const reduction = 1 - report.outputBytes / report.sourceBytes;
    console.log(JSON.stringify(report, null, 2));
    console.log(`Reduced ${(reduction * 100).toFixed(2)}% (${report.sourceBytes} -> ${report.outputBytes} bytes)`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

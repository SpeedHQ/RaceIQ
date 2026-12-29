import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Document, NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression } from "@gltf-transform/extensions";
import { dedup, meshopt, prune } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";

interface GeometryModelReport {
  outputBytes: number;
  materialCount: number;
  textureCount: number;
  imageCount: number;
}

/** Drops materials and unused vertex attributes, compresses the geometry, and writes the GLB. */
export async function writeGeometryModel(io: NodeIO, document: Document, output: string): Promise<GeometryModelReport> {
  const root = document.getRoot();
  for (const primitive of root.listMeshes().flatMap((mesh) => mesh.listPrimitives())) {
    primitive.setMaterial(null);
    for (const semantic of primitive.listSemantics()) {
      if (semantic === "POSITION" || semantic === "NORMAL" || semantic === "JOINTS_0" || semantic === "WEIGHTS_0") continue;
      primitive.setAttribute(semantic, null);
    }
  }
  await document.transform(dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: "medium", quantizePosition: 16 }));
  document.createExtension(EXTMeshoptCompression).setRequired(true);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, await io.writeBinary(document));
  return {
    outputBytes: (await stat(output)).size,
    materialCount: root.listMaterials().length,
    textureCount: root.listTextures().length,
    imageCount: root.listTextures().filter((texture) => texture.getImage() !== null).length,
  };
}

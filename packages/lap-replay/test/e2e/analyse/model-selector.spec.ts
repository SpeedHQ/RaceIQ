import { expect, test } from "@playwright/test";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { Document, NodeIO } from "@gltf-transform/core";
import { getSeededLapMeta } from "../../../../../playwright/tests/support/seeded/laps";

test("preview, import, fit and reset a persistent replay model", async ({ page, request }) => {
  const lap = await getSeededLapMeta(request, "fm-2023");
  await page.goto(`/fm23/sessions/${lap.sessionId}/replay/${lap.id}?forceWebGL=true`);
  const open = () => page.getByRole("button", { name: "Car model", exact: true }).click();
  const scene = page.locator("[data-replay-scene] canvas[data-a-model-path]");
  await expect(scene).toHaveAttribute("data-a-model-path", /models\//, { timeout: 60_000 });
  const automatic = await scene.getAttribute("data-a-model-path");
  await open();
  const dialog = page.getByRole("region", { name: "Align model" });
  const picker = dialog.getByRole("combobox", { name: "Car model", exact: true });
  const select = async (name: string) => {
    await picker.click();
    await picker.fill(name);
    await page.getByRole("option", { name, exact: true }).click();
  };
  const apply = dialog.getByRole("button", { name: "Use for this car" });
  await expect(picker).toHaveValue("Automatic (RaceIQ default)");
  await select("McLaren MCL39");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(scene).toHaveAttribute("data-a-model-path", automatic!);
  await open();
  await expect(picker).toHaveValue("Automatic (RaceIQ default)");
  await dialog.locator("input[type=file]").setInputFiles({ name: "broken.glb", mimeType: "model/gltf-binary", buffer: Buffer.from("invalid") });
  const shrink = page.getByRole("dialog", { name: /Optimise model:/ });
  await expect(shrink.getByRole("alert")).toContainText("GLB");
  await shrink.getByRole("button", { name: "Cancel" }).click();
  const doc = new Document();
  doc.createBuffer();
  const asset = doc.createScene();
  const image = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 4096;
    c.height = 4;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, 2048, 4);
    ctx.fillStyle = "blue";
    ctx.fillRect(2048, 0, 2048, 4);
    return c.toDataURL().split(",")[1]!;
  });
  const material = doc.createMaterial("Paint").setBaseColorTexture(doc.createTexture().setImage(Buffer.from(image, "base64")).setMimeType("image/png"));
  for (const name of ["Body", "Wheel_FL"]) {
    const positions = doc
      .createAccessor()
      .setType("VEC3")
      .setArray(new Float32Array([0, 0, 0, 3, 0, 0, 0, 1, 0]));
    asset.addChild(
      doc.createNode(name).setMesh(
        doc.createMesh().addPrimitive(
          doc
            .createPrimitive()
            .setAttribute("POSITION", positions)
            .setAttribute(
              "TEXCOORD_0",
              doc
                .createAccessor()
                .setType("VEC2")
                .setArray(new Float32Array([0, 0, 1, 0, 0, 1])),
            )
            .setMaterial(material),
        ),
      ),
    );
  }
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  await dialog.locator("input[type=file]").setInputFiles({ name: "Custom coupe.glb", mimeType: "model/gltf-binary", buffer: Buffer.from(await io.writeBinary(doc)) });
  await shrink.getByLabel("Texture limit").selectOption("2048");
  await shrink.getByRole("button", { name: "Save copy" }).click();
  await expect(shrink).not.toBeVisible();
  const id = "Custom coupe";
  await expect(picker).toHaveValue(id);

  await dialog.getByLabel("Y (°)", { exact: true }).fill("90");
  await dialog.getByLabel("Scale (%)", { exact: true }).fill("125");
  await dialog.getByLabel("Wheelbase (m)").fill("3.1");
  await apply.click();
  await expect(scene).toHaveAttribute("data-a-model-path", /^blob:/);
  await page.reload();
  await expect(scene).toHaveAttribute("data-a-model-path", /^blob:/);
  await open();
  await expect(picker).toHaveValue(id);
  await expect(dialog.getByLabel("Scale (%)", { exact: true })).toHaveValue("125");
  await expect(dialog.getByLabel("Wheelbase (m)")).toHaveValue("3.1");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const optimized = await scene.evaluate(async (el) => Array.from(new Uint8Array(await (await fetch(el.getAttribute("data-a-model-path")!)).arrayBuffer())));
  const result = (await io.readBinary(Uint8Array.from(optimized))).getRoot();
  expect(result.listExtensionsRequired().map((e) => e.extensionName)).toContain("EXT_meshopt_compression");
  expect(result.listTextures()[0]!.getSize()).toEqual([2048, 2]);
  expect(result.listNodes().map((n) => n.getName())).toContain("Wheel_FL");
  expect(result.listMaterials()[0]!.getName()).toBe("Paint");
  const other = await getSeededLapMeta(request, "acc");
  const otherUrl = "/acc/sessions/" + other.sessionId + "/replay/" + other.id + "?forceWebGL=true";
  const firstUrl = page.url();
  await page.goto(otherUrl);
  await open();
  await expect(picker).toHaveValue("Automatic (RaceIQ default)");
  await select(id);
  await apply.click();
  await expect(scene).toHaveAttribute("data-a-model-path", /^blob:/);
  await page.goto("/fm23/cars/" + lap.carId);
  await expect(page.getByText(/Wheelbase: 3100mm/)).toBeVisible();
  await page.goto(firstUrl);
  await open();
  await expect(picker).toHaveValue(id);
  await select("Automatic (RaceIQ default)");
  await apply.click();
  await expect(scene).toHaveAttribute("data-a-model-path", automatic!);
  await page.goto(otherUrl);
  await open();
  await expect(picker).toHaveValue(id);
});

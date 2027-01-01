import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Locator } from "@playwright/test";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { writePaintedInstall } from "./painted-install";

const CAR = "Ferrari 296 GT3";
const STRIPE = {
  layer: {
    kind: "stripe", name: "Centre stripe", color: "#0000ff", finish: "matte",
    placement: { side: "left", x: 0.5, y: 0.5, width: 1, height: 0.5 },
  },
};
const ANSWER = "A blue stripe now runs along the car.";
const PAINT_TOOLS = ["add_layer", "get_design", "list_zones", "remove_layer", "reorder_layers", "set_base_paint", "undo", "update_layer"];

interface Completion { messages: { role: string }[]; tools?: { function: { name: string } }[] }

const chunk = (delta: object, finish: string | null) =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** An OpenAI-compatible model that paints one stripe, then answers. */
async function startFakeModel() {
  const tools = new Set<string>();
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (part: Buffer) => { raw += part.toString(); });
    request.on("end", () => {
      if (request.url?.endsWith("/models")) { response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "fake", object: "model" }] })); return; }
      const body = JSON.parse(raw) as Completion;
      body.tools?.forEach((tool) => tools.add(tool.function.name));
      const painted = body.messages.at(-1)?.role === "tool";
      const step = painted
        ? chunk({ role: "assistant", content: ANSWER }, null) + chunk({}, "stop")
        : chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call-stripe", type: "function", function: { name: "add_layer", arguments: JSON.stringify(STRIPE) } }] }, null) + chunk({}, "tool_calls");
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.end(`${step}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  return { server, tools, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}
const closeServer = (server: Server) => new Promise<void>((accept) => { server.close(() => accept()); server.closeAllConnections(); });

/** The pure colours around the middle of the car's side, where it has a texture seam. */
async function carColor(stage: Locator): Promise<string> {
  const shot = (await stage.screenshot()).toString("base64");
  const pixels = await stage.evaluate(async (_element, data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    context.drawImage(image, image.width / 2 - 8, image.height * 0.56 - 8, 16, 16, 0, 0, 16, 16);
    return [...context.getImageData(0, 0, 16, 16).data];
  }, shot);
  const seen = new Set<string>();
  for (let index = 0; index < pixels.length; index += 4) {
    const channels = pixels.slice(index, index + 3);
    const strongest = Math.max(...channels);
    // Base paint leaking in at the seam mixes with the stripe instead of replacing it.
    const pure = channels.filter((channel) => channel > strongest * 0.35).length === 1;
    seen.add(pure ? ["red", "green", "blue"][channels.indexOf(strongest)]! : `mixed ${channels}`);
  }
  return [...seen].sort().join("+");
}

test("a driver paints a car by hand, asks the AI for a stripe and finds both after a restart", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const model = await startFakeModel();
  const install = testInfo.outputPath("content.kspkg");
  writePaintedInstall(install, "ferrari_296_gt3", CAR);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-paint-shop"), { env: { AC_EVO_KSPKG: install } });
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  try {
    expect((await api.put("/api/settings", { data: { chatProvider: "openai-compatible", chatModel: "fake", localEndpoint: model.endpoint } })).ok()).toBe(true);
    await page.goto(`${runtime.baseURL}/ac-evo/paint-shop?car=${encodeURIComponent(CAR)}`);
    const stage = page.getByTestId("paint-stage");
    await expect(stage).toHaveAttribute("data-status", "ready");
    await page.getByRole("button", { name: "Create design", exact: true }).click();

    const color = page.getByRole("region", { name: "Base paint", exact: true }).getByLabel("Colour");
    await color.fill("#ff0000");
    await color.blur();
    await expect.poll(() => carColor(stage)).toBe("red");

    const message = page.getByRole("textbox", { name: "Message input", exact: true });
    await message.fill("Add a blue stripe along the side");
    await message.press("Enter");
    await expect(page.getByText(ANSWER)).toBeVisible();
    await expect.poll(() => carColor(stage)).toBe("blue");
    expect([...model.tools].sort()).toEqual(PAINT_TOOLS);

    await runtime.restart();
    await page.reload();
    await expect(stage).toHaveAttribute("data-status", "ready");
    await expect(page.getByText("Centre stripe").first()).toBeVisible();
    await expect.poll(() => carColor(stage)).toBe("blue");
    await expect(page.getByText(ANSWER)).toBeVisible();
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
    await closeServer(model.server);
  }
});

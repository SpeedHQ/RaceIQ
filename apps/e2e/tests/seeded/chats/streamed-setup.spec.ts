import { expect, test } from "@playwright/test";
import { z } from "zod";
import { startFakeModel } from "../../../support/fake-model";

const drill = {
  title: "Brake later into the first corner",
  instruction: "Hold the brake to the next board, then release it to the apex.",
  corners: ["T1"],
  reason: "The first corner loses the most time",
  driverConfirmed: true,
};

test("Coaching chat streams a reply with its drill card, and keeps both after a reload", async ({ page, request }) => {
  const [lap] = z.array(z.object({ carId: z.string(), trackId: z.string() })).parse(await (await request.get("/api/laps?gameId=f1-2025")).json());
  if (!lap) throw new Error("Missing seeded F1 lap for the coaching chat");
  const { chatProvider, chatModel, localEndpoint } = z.object({ chatProvider: z.string(), chatModel: z.string(), localEndpoint: z.string() }).parse(await (await request.get("/api/settings")).json());
  const created = await request.post("/api/experiments", { data: { gameId: "f1-2025", name: "E2E coaching chat", focus: "driver", carId: lap.carId, trackId: lap.trackId } });
  expect(created.status()).toBe(201);
  const { id } = z.object({ id: z.number() }).parse(await created.json());
  const model = await startFakeModel((turn) => turn === 0 ? { toolCalls: [{ name: "record_drill", args: drill }] } : { text: "The drill is ready. Drive five laps with it." });
  try {
    expect((await request.put("/api/settings", { data: { chatProvider: "openai-compatible", chatModel: "local-model", localEndpoint: model.url } })).ok()).toBe(true);
    await page.goto(`/f125/experiments/${id}`, { waitUntil: "domcontentloaded" });
    const messageInput = page.getByRole("textbox", { name: "Message input" });
    await expect(messageInput).toBeVisible({ timeout: 30_000 });
    await messageInput.fill("Record the drill we agreed");
    const migrationClose = page.getByRole("dialog", { name: "Historical lap classification" }).getByRole("button", { name: "Close" });
    if (await migrationClose.isVisible()) await migrationClose.click();
    await page.getByRole("button", { name: "Send message" }).click();

    const card = page.getByRole("region", { name: /^Drill recorded as / });
    const answer = page.getByText("The drill is ready. Drive five laps with it.", { exact: true });
    await expect(answer).toBeVisible();
    const [version] = z.array(z.object({ label: z.string() })).parse(await (await request.get(`/api/experiments/${id}/versions`)).json());
    const expectCard = async () => {
      await expect(card).toHaveAccessibleName(`Drill recorded as ${version!.label}`);
      await expect(card).toContainText(drill.title);
      await expect(card).toContainText("T1");
    };
    await expectCard();

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(answer).toBeVisible({ timeout: 30_000 });
    await expectCard();
  } finally {
    await request.put("/api/settings", { data: { chatProvider, chatModel, localEndpoint } });
    await request.patch(`/api/experiments/${id}`, { data: { status: "archived" } });
    await model.close();
  }
});

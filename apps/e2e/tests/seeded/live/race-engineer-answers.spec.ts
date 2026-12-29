import { expect, test } from "@playwright/test";
import { toolResults } from "../../../support/fake-model";
import { F1Recording } from "../../../support/race-engineer/f1-recording";
import { AskPanel, EngineerApp } from "../../../support/race-engineer/harness";
import { UdpFeed } from "../../../support/race-engineer/udp-feed";

test("Ask the Race Engineer and get an answer", async ({ page }, info) => {
  test.setTimeout(180_000);
  const race = new F1Recording("f1-2025-2026-04-22T11-42-43-029Z.bin.gz");
  const app = await EngineerApp.start("answers", info.outputPath("answers"));
  const feed = new UdpFeed(race, app.server.udpPort);
  try {
    const panel = new AskPanel(app, page);
    await feed.driveTo(race.range(race.find((data) => data.lap === 1 && data.currentLapS >= 40)), 10);
    await panel.open();
    // The dialog hides the page behind it, where the connection status says that telemetry arrives.
    await expect(page.getByRole("status", { name: /Hz$/, includeHidden: true }).first()).toBeAttached({ timeout: 30_000 });
    app.reply((call) => {
      const [status] = toolResults(call) as { data: { lap: number } }[];
      return status ? { text: `You are on lap ${status.data.lap}.` } : { toolCalls: [{ name: "get_race_status" }] };
    });
    await panel.type("What lap is this?");
    await expect(panel.answer).toHaveText("You are on lap 1.", { timeout: 15_000 });
    await expect(panel.status).toHaveText("Answered");
  } finally {
    feed.close();
    await app.stop();
  }
});

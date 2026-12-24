import { expect, type Page, test } from "@playwright/test";

import { startDriverProfileAiStub } from "../../../support/driver-profile-ai-stub";
import { finding, openDriverOverviewSeed } from "../../../support/driver-overview-seed";
import { card, settledOverview } from "./helpers";

test.describe.configure({ mode: "serial" });

const openDriver = (page: Page) => page.goto("/f125/driver", { waitUntil: "domcontentloaded" });
const summary = (headline: string) => ({ headline, summary: "Stubbed driver summary." });

test("E14 valid advice sits on its fault and invalid runs keep the good one", async ({ page, request }) => {
  const seed = openDriverOverviewSeed("f1-2025");
  let stub: Awaited<ReturnType<typeof startDriverProfileAiStub>> | undefined;
  try {
    seed.addSession({ daysAgo: 1, laps: Array.from({ length: 12 }, () => ({ findings: [finding("driving-coasting", "critical", { timeLossS: 5 })] })) });
    const fault = (await settledOverview(request, "f1-2025")).faults[0]!;
    expect(fault.id).toBe("driving-coasting");
    stub = await startDriverProfileAiStub(request);
    const good = { faultId: fault.id, action: "Keep a little throttle through the middle of the corner." };
    stub.respondWith({ ...summary("Good advice run"), advice: [good] });

    await openDriver(page);
    const refresh = page.getByRole("button", { name: "Refresh AI summary" });
    const run = async () => {
      await expect(refresh).toBeEnabled();
      const finished = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/api/drivers/profile/runs"), { timeout: 60_000 });
      await refresh.click();
      return (await (await finished).json()) as { state: string };
    };
    expect((await run()).state).toBe("succeeded");
    const item = card(page, "What to work on").getByRole("listitem").filter({ hasText: "Coasting" }).filter({ hasText: good.action });
    await expect(item).toContainText("AI suggestion");
    const aiCard = card(page, "AI summary");
    await expect(aiCard).toContainText("Good advice run");
    await expect(aiCard).toContainText("Last 90 days");

    for (const advice of [[{ faultId: "not-a-fault", action: "Unknown fault action." }], [good, { faultId: fault.id, action: "Repeated fault action." }]]) {
      stub.respondWith({ ...summary("Rejected run"), advice });
      expect((await run()).state).toBe("failed");
      await expect(aiCard.getByRole("alert")).toBeVisible();
      await expect(aiCard).toContainText("Good advice run");
      await expect(item).toBeVisible();
      await expect(page.getByText("Rejected run")).toHaveCount(0);
      await expect(page.getByText(advice.at(-1)!.action)).toHaveCount(0);
    }
  } finally {
    try {
      await stub?.close();
    } finally {
      seed.restore();
    }
  }
});

test("E15 old runs read as out of date and stale advice is hidden", async ({ page, request }) => {
  const seed = openDriverOverviewSeed("f1-2025");
  try {
    seed.addSession({ daysAgo: 1, laps: Array.from({ length: 12 }, () => ({ findings: [finding("driving-coasting", "critical", { timeLossS: 5 })] })) });
    const overview = await settledOverview(request, "f1-2025");
    expect(overview.faults.map((fault) => fault.id)).not.toContain("driving-kerb-riding");
    seed.addStoredRun(summary("Old format run"));

    await openDriver(page);
    const aiCard = card(page, "AI summary");
    await expect(aiCard).toContainText("Old format run");
    await expect(aiCard).toContainText("Latest 30 laps");
    await expect(aiCard).toContainText("This summary was written in an older format.");
    await expect(aiCard).toContainText("Run on");
    await expect(page.getByText("AI suggestion")).toHaveCount(0);

    seed.addStoredRun({ ...summary("Stale advice run"), advice: [{ faultId: "driving-kerb-riding", action: "Stale kerb action." }] });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(aiCard).toContainText("Stale advice run");
    await expect(aiCard).toContainText("Last 90 days");
    await expect(aiCard).not.toContainText("older format");
    await expect(page.getByText("Stale kerb action.")).toHaveCount(0);
  } finally {
    seed.restore();
  }
});

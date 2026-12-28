import { expect, test } from "@playwright/test";
import { lastUserText, startFakeModel } from "../support/fake-model";
import { openLapChat, openVoicePage } from "./support/page";
import { startVoiceServer } from "./support/server";
import { questionMicrophone } from "./support/speech";

test("Ask a spoken question and hear the answer", async () => {
  const server = await startVoiceServer("spoken-question");
  const model = await startFakeModel(() => ({ text: "Brake a little later into turn one. Carry more speed through the middle of it. Then get on the throttle early.", chunkMs: 180 }));
  const voice = await openVoicePage(server, questionMicrophone(6, 14));
  const { page } = voice;
  try {
    await openLapChat(page, server.url, model.url);
    await page.getByRole("button", { name: "Start voice chat" }).click();
    const status = page.getByRole("group", { name: "Voice chat" }).getByRole("status");
    await expect(status).toHaveText("Listening", { timeout: 60_000 });

    await expect.poll(voice.speechStartedAt, { timeout: 60_000 }).not.toBeNull();
    expect(model.calls).toHaveLength(1);
    expect(lastUserText(model.calls[0]!).toLowerCase()).toContain("losing time");
    await expect(page.getByText("Then get on the throttle early.").first()).toBeVisible();
    await expect(status).toHaveText("Listening", { timeout: 60_000 });
    expect(await voice.speechStartedAt(), "the answer is heard before it is complete").toBeLessThan(model.calls[0]!.finishedAt!);
    expect(voice.errors).toEqual([]);
  } finally {
    await voice.close();
    await model.close();
    await server.stop();
  }
});

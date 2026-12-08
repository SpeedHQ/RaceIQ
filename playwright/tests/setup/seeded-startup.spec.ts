import { expect, test } from "@playwright/test";

// A restored seed cannot reuse the producer's LMU opponent index: its state pins source paths and
// inodes, so each server rebuilds it after boot while holding the recording-storage reservation that
// blocks imports. Wait for that build here so seeded specs never race it.
test("finish startup LMU opponent indexing before seeded specs", async ({ request, baseURL }, testInfo) => {
  test.setTimeout(5 * 60_000);
  // Seeded runs start one server per worker; each rebuilds its own index.
  const servers = (testInfo.project.metadata.serverURLs as string[] | undefined) ?? [baseURL!];
  await Promise.all(servers.map((server) => expect.poll(async () => {
    const response = await request.get(`${server}/api/laps?gameId=lmu`);
    expect(response.ok(), `LMU laps response from ${server}`).toBe(true);
    const laps = await response.json() as { id: number; processing: { state: string; error: string | null } }[];
    const failed = laps.find((lap) => lap.processing.state === "failed");
    if (failed) throw new Error(`LMU opponent index failed for lap ${failed.id} on ${server}: ${failed.processing.error}`);
    return laps.filter((lap) => lap.processing.state !== "ready").map((lap) => lap.id);
  }, { timeout: 5 * 60_000, intervals: [500, 1_000, 2_500] }).toEqual([])));
});

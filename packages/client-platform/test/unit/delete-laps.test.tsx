import { answerRequests, renderWithQueries, screen, testQueryClient, userEvent } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { useBulkDeleteLaps, useDeleteLap } from "../../src/hooks/laps";

afterEach(() => { mock.restore(); });

function DeleteOne() {
  const { mutate, status, error } = useDeleteLap();
  return <button onClick={() => mutate(1)}>{error?.message ?? status}</button>;
}

function DeleteMany() {
  const { mutate, status, error } = useBulkDeleteLaps();
  return <button onClick={() => mutate([1, 2])}>{error?.message ?? status}</button>;
}

for (const [name, View, route] of [
  ["one lap", DeleteOne, "DELETE /api/laps/1"],
  ["several laps", DeleteMany, "POST /api/laps/bulk-delete"],
] as const) {
  test(`deleting ${name} fails with the server's reason and keeps the loaded laps, then succeeds`, async () => {
    let refuse = true;
    answerRequests({ [route]: () => refuse ? Response.json({ error: "Database is locked" }, { status: 500 }) : { success: true } });
    const client = testQueryClient();
    client.setQueryData(["laps", "acc"], []);
    const stale = () => client.getQueryState(["laps", "acc"])!.isInvalidated;
    const user = userEvent.setup();
    renderWithQueries(<View />, client);
    await user.click(screen.getByRole("button"));
    expect(await screen.findByText("Database is locked")).toBeDefined();
    expect(stale()).toBe(false);
    refuse = false;
    await user.click(screen.getByRole("button"));
    expect(await screen.findByText("success")).toBeDefined();
    expect(stale()).toBe(true);
  });
}

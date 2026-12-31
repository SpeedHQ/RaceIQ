import { expect, test } from "bun:test";
import { applyUpdate, getUpdateState } from "@raceiq/backend-core/runtime/update/check";

const RELEASES = "https://github.com/SpeedHQ/RaceIQ/releases/latest";

test("a server without the desktop host points to the desktop download instead of installing", async () => {
  const { updatesDisabled, externalUpdateUrl } = getUpdateState();
  expect({ updatesDisabled, externalUpdateUrl }).toEqual({ updatesDisabled: true, externalUpdateUrl: RELEASES });
  await expect(applyUpdate()).rejects.toThrow(RELEASES);
});

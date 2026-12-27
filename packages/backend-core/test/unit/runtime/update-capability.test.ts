import { expect, test } from "bun:test";
import { getUpdateState } from "@raceiq/backend-core/runtime/update/check";

test("only a Windows server installs updates itself; others name the release page", () => {
  const { updatesDisabled, externalUpdateUrl, downloadUrl } = getUpdateState();
  expect({ updatesDisabled, externalUpdateUrl, downloadUrl }).toEqual(process.platform === "win32"
    ? { updatesDisabled: false, externalUpdateUrl: null, downloadUrl: null }
    : { updatesDisabled: true, externalUpdateUrl: "https://github.com/SpeedHQ/RaceIQ/releases/latest", downloadUrl: null });
});

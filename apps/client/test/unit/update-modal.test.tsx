import { render, screen } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { UpdateModal } from "../../src/components/UpdateModal";

const RELEASES = "https://github.com/SpeedHQ/RaceIQ/releases/latest";
const release = { version: "99.0.0", currentVersion: "1.0.0", newReleases: [], fullReleaseNotes: null, currentReleaseNotes: null, currentReleaseDate: null, onClose: () => {} };
const label = () => "";
const labels: ControlLabels = { cancel: label, clear: label, close: label, moreInfo: label, noData: label, noResults: label, notePlaceholder: label, noteTitle: label, save: label, search: label };

test("the update dialog links to the release when the server cannot install it", () => {
  render(<ControlLabelsProvider labels={labels}><UpdateModal {...release} updatesDisabled externalUpdateUrl={RELEASES} /></ControlLabelsProvider>);
  expect(screen.getByRole("link", { name: m.updates_external_download() }).getAttribute("href")).toBe(RELEASES);
  expect(screen.queryByRole("button", { name: m.label_install_update() })).toBeNull();
});

test("the update dialog offers to install when the server can", () => {
  render(<ControlLabelsProvider labels={labels}><UpdateModal {...release} /></ControlLabelsProvider>);
  expect(screen.getByRole("button", { name: m.label_install_update() })).toBeDefined();
  expect(screen.queryByRole("link")).toBeNull();
});

import { render, screen } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { UpdateModal } from "../../src/components/UpdateModal";

const RELEASES = "https://github.com/SpeedHQ/RaceIQ/releases/latest";
const release = { version: "99.0.0", currentVersion: "1.0.0", newReleases: [], fullReleaseNotes: null, currentReleaseNotes: null, currentReleaseDate: null, onClose: () => {} };
const label = () => "";
const labels: ControlLabels = { cancel: label, clear: label, close: label, moreInfo: label, noData: label, noResults: label, notePlaceholder: label, noteTitle: label, save: label, search: label };

test("the update dialog links to the release for a server outside Docker", () => {
  render(<ControlLabelsProvider labels={labels}><UpdateModal {...release} externalUpdateUrl={RELEASES} /></ControlLabelsProvider>);
  expect(screen.getByRole("link", { name: m.updates_external_download() }).getAttribute("href")).toBe(RELEASES);
  expect(screen.queryByRole("button", { name: m.label_install_update() })).toBeNull();
});

test("the update dialog names Docker when there is nothing to download", () => {
  render(<ControlLabelsProvider labels={labels}><UpdateModal {...release} externalUpdateUrl={null} /></ControlLabelsProvider>);
  expect(screen.getByText(m.updates_docker_managed())).toBeDefined();
  expect(screen.queryByRole("link")).toBeNull();
});

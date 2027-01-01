import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ControlLabelsProvider, type ControlLabels } from "@raceiq/client-ui/control-labels";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { LaunchOnLoginControl } from "../../ui/settings/general/LaunchOnLoginControl";
import { GeneralSection } from "../../ui/settings/general/GeneralSection";
import { StartupStep } from "../../ui/onboarding/steps/StartupStep";
import { RaceIqOnlineProvider } from "@raceiq/online/ui";
import { onlineHost } from "../support/online-host";

const noText = () => "";
const controlLabels: ControlLabels = {
  cancel: noText, clear: noText, close: noText, moreInfo: noText, noData: noText,
  noResults: noText, notePlaceholder: noText, noteTitle: noText, save: noText, search: noText,
};

function render(supported: boolean, checked = false) {
  return renderToStaticMarkup(createElement(LaunchOnLoginControl, { supported, checked, onChange: () => {} }));
}

describe("launch on login control", () => {
  test("general settings and setup both switch start at login and keep running in the desktop app", () => {
    for (const Component of [GeneralSection, StartupStep]) {
      const queryClient = new QueryClient();
      queryClient.setQueryData(queryKeys.settings, {
        isCompiled: true, launchOnLoginOwner: "desktop", launchOnLoginSupported: true, launchOnLogin: true, keepRunningWhenClosed: false,
      });
      const html = renderToStaticMarkup(
        createElement(ControlLabelsProvider, { labels: controlLabels, children: createElement(RaceIqOnlineProvider, { host: onlineHost, children: createElement(QueryClientProvider, { client: queryClient, children: createElement(Component) }) }) }),
      );
      expect(html.match(/role="switch"[^>]*/g)?.map((tag) => tag.includes('aria-checked="true"'))).toEqual([true, false]);
      expect(html).toContain(m.settings_keep_running_when_closed());
    }
  });

  test("supported backend retains the switch and its checked state", () => {
    const html = render(true, true);
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).not.toContain('disabled=""');
  });

  test("unsupported backend shows a disabled switch", () => {
    const html = render(false);
    expect(html).toContain('role="switch"');
    expect(html).toContain('disabled=""');
    expect(html).toContain(m.settings_launch_installed_only());
  });
});

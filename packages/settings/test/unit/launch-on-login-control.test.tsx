import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsProvider } from "../../ui/host";
import { LaunchOnLoginControl } from "../../ui/settings/general/LaunchOnLoginControl";
import { GeneralSection } from "../../ui/settings/general/GeneralSection";
import { StartupStep } from "../../ui/onboarding/steps/StartupStep";
import { RaceIqOnlineProvider, type OnlineUiHost } from "@raceiq/online/ui";
import { host, m, queryKeys } from "../fixtures/host";

// Server rendering never contacts Online; the section only needs labels, query keys and element types.
const onlineHost = {
  port: {},
  queryKeys: { raceIqOnlineState: () => ["raceiq-online", "state"] },
  m: new Proxy({}, { get: (_, key) => () => String(key) }),
  Avatar: "span", AvatarFallback: "span", AvatarImage: "img", Button: "button", Input: "input", Switch: "input",
} as unknown as OnlineUiHost;

const desktopOwnedText = renderToStaticMarkup(
  createElement(Fragment, null, m.settings_launch_desktop_owned()),
);

function render(desktopOwned: boolean, supported: boolean, checked = false) {
  return renderToStaticMarkup(createElement(SettingsProvider, {
    host,
    children: createElement(LaunchOnLoginControl, { desktopOwned, supported, checked, onChange: () => {} }),
  }));
}

describe("launch on login control", () => {
  test("general settings and onboarding both defer desktop startup to the menu", () => {
    for (const Component of [GeneralSection, StartupStep]) {
      const queryClient = new QueryClient();
      queryClient.setQueryData(queryKeys.settings, {
        isCompiled: true, launchOnLoginOwner: "desktop", launchOnLoginSupported: false, launchOnLogin: true,
      });
      const html = renderToStaticMarkup(
        createElement(SettingsProvider, { host, children: createElement(QueryClientProvider, { client: queryClient,
          children: createElement(RaceIqOnlineProvider, { host: onlineHost, children: createElement(Component) }) }) }),
      );
      expect(html).toContain(desktopOwnedText);
      expect(html).not.toContain('role="switch"');
      expect(html).not.toContain(m.ob_startup_desc());
      expect(html).not.toContain(m.settings_launch_on_login_desc());
    }
  });

  test("desktop ownership shows menu guidance and no competing backend switch, even if supported or previously enabled", () => {
    for (const supported of [false, true]) {
      const html = render(true, supported, true);
      expect(html).toContain(desktopOwnedText);
      expect(html).not.toContain('role="switch"');
      expect(html).not.toContain(m.common_enabled());
    }
  });

  test("supported backend retains the switch and its checked state", () => {
    const html = render(false, true, true);
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).not.toContain('disabled=""');
    expect(html).toContain(m.common_enabled());
  });

  test("unsupported backend shows a disabled switch", () => {
    const html = render(false, false);
    expect(html).toContain('role="switch"');
    expect(html).toContain('disabled=""');
    expect(html).toContain(m.settings_launch_installed_only());
  });
});

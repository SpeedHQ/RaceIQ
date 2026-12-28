import { expect, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { GT7PortSettings } from "../../ui/settings/GT7PortSettings";

function render(settings: { gt7UdpPort?: number; gt7UdpPortOverride?: number } = {}) {
  const client = new QueryClient();
  client.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, ...settings });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}><GT7PortSettings /></QueryClientProvider>,
  );
}

test("GT7 port control shows the default, saved port and environment override", () => {
  expect(render()).toContain('value="33740"');
  expect(render({ gt7UdpPort: 33741 })).toContain('value="33741"');
  const overridden = render({ gt7UdpPort: 33741, gt7UdpPortOverride: 33800 });
  expect(overridden).toContain('value="33800"');
  expect(overridden).toMatch(/<input[^>]*disabled=""[^>]*>/);
  expect(overridden).toContain("GT7_UDP_PORT");
});

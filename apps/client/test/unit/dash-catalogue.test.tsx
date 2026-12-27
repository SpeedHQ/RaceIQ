import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { afterEach, expect, mock, test } from "bun:test";
import { ComboDash } from "../../src/components/dashes/ComboDash";
import { ComboDash2 } from "../../src/components/dashes/ComboDash2";
import { DashCatalogue } from "../../src/components/dashes/DashCatalogue";
import { renderPage } from "../support/app-page";

const LAN = { name: "Ethernet", address: "192.168.1.20", tailnet: false };
const WIFI = { name: "Wi-Fi", address: "192.168.1.21", tailnet: false };
const TAILNET = { name: "Tailscale", address: "100.64.0.1", tailnet: true };
const openCatalogue = (auth: NonNullable<Parameters<typeof renderPage>[1]["auth"]>) => renderPage(DashCatalogue, { path: "/overlays/dashboards", auth });
const networkState = () => screen.getAllByRole("status").find((status) => status.dataset.networkState)!;

afterEach(() => { mock.restore(); });

test("both dashes are offered, with a code for the address that is served on the network", async () => {
  const { container } = await openCatalogue({ interfaces: [LAN, TAILNET], activeHosts: ["127.0.0.1", LAN.address], port: 3117 });
  expect([...container.querySelectorAll("li a")].map((link) => link.getAttribute("href"))).toEqual(["/overlays/combo-1", "/overlays/combo-1", "/overlays/combo-2", "/overlays/combo-2"]);
  expect(networkState().dataset.networkState).toBe("ready");
  expect(screen.getAllByRole("img", { name: /192\.168\.1\.20/ })).toHaveLength(2);
  expect(screen.getByText("http://192.168.1.20:3117/overlays/combo-1")).toBeDefined();
});

test("an address that is not served gets no code but a way to the access settings", async () => {
  const { user } = await openCatalogue({ interfaces: [LAN, WIFI, TAILNET], activeHosts: ["127.0.0.1"] });
  expect(networkState().dataset.networkState).toBe("no-data");
  expect(networkState().textContent).toContain("LAN IP unavailable");
  expect(screen.queryAllByRole("img", { name: /192\.168/ })).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Open access settings" })).toBeDefined();
  await user.click(screen.getByRole("combobox"));
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(["Ethernet — 192.168.1.20", "Wi-Fi — 192.168.1.21"]);
});

test("without a network interface there is no address to choose", async () => {
  await openCatalogue({ interfaces: [TAILNET], activeHosts: ["127.0.0.1"] });
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(networkState().dataset.networkState).toBe("no-data");
});

test("a saved host name replaces the network address, with the origin it needs", async () => {
  const settings: Record<string, unknown> = { ...DEFAULT_DISPLAY_SETTINGS };
  const calls = answerRequests({
    "GET /api/settings": () => ({ ...settings }),
    "PUT /api/settings": ({ body }) => { Object.assign(settings, body); return { ok: true }; },
  });
  const { user } = await openCatalogue({ interfaces: [], port: 3117, network: { hosts: [], origins: [], originsEnabled: true } });
  await user.type(screen.getByLabelText(/^Hostname override/), " Race-PC.example.ts.net ");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(networkState().dataset.networkState).toBe("ready"));
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ hudHostname: "race-pc.example.ts.net" });
  expect(networkState().textContent).toContain("http://race-pc.example.ts.net:3117");
  expect(screen.getAllByRole("img", { name: /race-pc\.example\.ts\.net/ })).toHaveLength(2);
  expect(screen.getByText(/browser domains: http:\/\/race-pc\.example\.ts\.net:3117\./)).toBeDefined();
});

test("a dash without live data says what it waits for", async () => {
  const race = await renderPage(() => <ComboDash view={null} sectors={null} pit={null} unitSystem="metric" />, { path: "/overlays/combo-1" });
  for (const text of ["Waiting for lap data…", "Waiting for tire data…"]) expect(screen.getByText(text)).toBeDefined();
  race.unmount();
  await renderPage(() => <ComboDash2 view={null} sessionLaps={[]} />, { path: "/overlays/combo-2" });
  for (const text of ["Waiting for track…", "Complete a lap to see lap times"]) expect(screen.getByText(text)).toBeDefined();
});

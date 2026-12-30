import { screen, within } from "@raceiq/test-dom";
import type { AuthStatus } from "@raceiq/client-platform/rpc/platform-routes";
import { expect, test } from "bun:test";
import { AccessSection } from "../../ui/security/AccessSection";
import { renderAccessPage, replaceClipboard } from "../support/access-page";

const INTERFACES: AuthStatus["interfaces"] = [
  { name: "Active LAN", address: "192.0.2.15", tailnet: false },
  { name: "Inactive LAN", address: "192.0.2.16", tailnet: false },
  { name: "Tailscale", address: "100.64.0.2", tailnet: true },
];
const HOSTS = ["127.0.0.1", "192.0.2.15", "100.64.0.2"];
const URL_15 = "http://192.0.2.15:3117/";
const openAccess = (auth: Partial<AuthStatus> = {}) => renderAccessPage(AccessSection, () => ({
  interfaces: INTERFACES, activeHosts: HOSTS, network: { hosts: HOSTS, origins: [], originsEnabled: false }, ...auth,
}));
const codes = () => screen.queryAllByRole("img", { name: /^QR code for/ }).map((code) => code.getAttribute("aria-label"));

test("only an active address on the local network is shared", async () => {
  const { user } = await openAccess();
  expect(codes()).toEqual([`QR code for ${URL_15}`]);
  expect(screen.getByText("Connect to the same network, then scan the QR code or open the link.")).toBeDefined();
  const urls = within(screen.getByRole("region", { name: "Dashboard URLs" }));
  for (const host of HOSTS) expect(urls.getByRole("link", { name: `http://${host}:3117` })).toBeDefined();
  await user.click(screen.getByRole("switch", { name: /Inactive LAN/ }));
  expect(urls.getByRole("link", { name: "http://192.0.2.16:3117" })).toBeDefined();
  expect(codes()).toHaveLength(1);
});

test("a server that listens everywhere shares every local network address and mentions the password", async () => {
  await openAccess({ protected: true, activeHosts: ["0.0.0.0"] });
  expect(codes()).toEqual([`QR code for ${URL_15}`, "QR code for http://192.0.2.16:3117/"]);
  expect(screen.getByText(/sign in with your dashboard password/)).toBeDefined();
});

test("nothing is shared while only this computer is served", async () => {
  await openAccess({ activeHosts: ["127.0.0.1", "100.64.0.2"] });
  expect(codes()).toEqual([]);
  expect(screen.queryByText("Open on another device")).toBeNull();
});

test("a link is copied with or without clipboard access, and a failure is reported", async () => {
  const { user } = await openAccess();
  const copy = screen.getByRole("button", { name: `Copy link for ${URL_15}` });
  const denied = () => Promise.reject(new Error("denied"));
  for (const browser of [{ writeText: async () => {} }, { copyCommand: true }, { writeText: denied, copyCommand: true }]) {
    const copied = replaceClipboard(browser);
    await user.click(copy);
    expect((await screen.findByRole("status")).textContent).toBe("Link copied.");
    expect(copied).toEqual([URL_15]);
  }
  replaceClipboard({});
  await user.click(copy);
  expect(await screen.findByText(/^Could not copy the link\./)).toBeDefined();
  expect(screen.queryByRole("status")).toBeNull();
});

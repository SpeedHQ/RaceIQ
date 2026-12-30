import { controlLabels, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { ConnectInput, OnlineState, UploadItem } from "@raceiq/online/contracts";
import { OnlineSection, RaceIqOnlineProvider } from "@raceiq/online/ui";
import { expect, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import { onlineHost } from "../support/online-host";

const versions = { termsVersion: "2", privacyVersion: "3" };
const signedOut: OnlineState = {
  contractVersion: 1, revision: 4, accountEpoch: "account-1", service: "available",
  connection: { status: "signed_out" },
  policy: { status: "available", versions, termsUrl: "https://online.example/tos", privacyUrl: "https://online.example/privacy" },
  consent: { status: "not_accepted" },
  preferences: null, persistedPreferences: null, preferencePersistence: "unconfirmed", uploadAllowed: false,
  sync: { status: "blocked", blockedBy: "signed_out", queued: 0, inFlight: 0, rejected: 0, lastSyncedAt: null, lastError: null },
  publicationWithdrawal: { status: "none", error: null },
};
const connected: OnlineState = {
  ...signedOut,
  connection: { status: "connected", account: { userId: "driver", displayName: "Test Driver", avatarUrl: null } },
  preferences: { visibility: "private", setupUploads: false },
  preferencePersistence: "confirmed",
};

const lap: UploadItem = {
  id: "lap:1", kind: "lap", gameId: "ac-evo", lapId: 1, lapGuid: "guid", trackId: "spa", carId: "gt3",
  delivery: "awaiting", admittedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", settledAt: null, attemptCount: null,
  nextAttemptAt: null, acceptedAt: null, remoteJobId: null, validation: "not_requested", publication: "not_requested", error: null,
};

function renderOnline(ui: ReactElement, state: OnlineState, laps: { queue?: UploadItem[]; history?: UploadItem[] } = {}) {
  const connects: ConnectInput[] = [];
  const host = {
    ...onlineHost,
    port: {
      ...onlineHost.port,
      getState: async () => state,
      connect: async (input: ConnectInput) => {
        connects.push(input);
        return { ok: false as const, state, error: { code: "service_unavailable" as const, retryable: true, retryAfter: null } };
      },
    },
    getUploads: async (view: "queue" | "history") => ({ schemaVersion: 2, accountEpoch: state.accountEpoch, items: laps[view] ?? [], nextCursor: null, observedAt: "2026-01-01T00:00:00Z", stale: false }),
  } as unknown as typeof onlineHost;
  const view = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RaceIqOnlineProvider host={host}>{ui}</RaceIqOnlineProvider></ControlLabelsProvider>);
  return { ...view, connects };
}

test("a signed-out driver can start signing in with Discord", async () => {
  const { user, connects } = renderOnline(<OnlineSection />, signedOut);
  const open = spyOn(window, "open").mockReturnValue({ close() {} } as Window);
  try {
    await user.click(await screen.findByRole("button", { name: "Sign in with Discord" }));
    await waitFor(() => expect(connects).toHaveLength(1));
  } finally {
    open.mockRestore();
  }
  expect(connects[0]).toMatchObject({ accountEpoch: "account-1", expectedRevision: 4 });
});

test.each([
  ["never accepted", { status: "not_accepted" }],
  ["accepted an older version", { status: "accepted", versions: { ...versions, termsVersion: "1" }, acceptedAt: "2026-01-01T00:00:00Z" }],
] as const)("a driver who %s the terms must accept them before changing choices", async (_case, consent) => {
  renderOnline(<OnlineSection />, { ...connected, consent });
  expect(await screen.findByRole("button", { name: "Confirm choices and continue" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

test("the terms question is gone once the current versions are accepted", async () => {
  renderOnline(<OnlineSection />, { ...connected, consent: { status: "accepted", versions, acceptedAt: "2026-01-01T00:00:00Z" } });
  expect(await screen.findByRole("button", { name: "Save" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Confirm choices and continue" })).toBeNull();
});

test("sent laps stay readable after signing out", async () => {
  renderOnline(<OnlineSection />, signedOut, { history: [{ ...lap, delivery: "accepted" }] });
  expect(await screen.findByRole("list", { name: "Laps sent" })).toBeDefined();
  expect(screen.getByText("spa")).toBeDefined();
  expect(screen.getByRole("button", { name: "Sign in with Discord" })).toBeDefined();
});

test.each<[string, Partial<UploadItem>]>([
  ["Waiting to be sent", {}],
  ["Being sent", { delivery: "uploading" }],
  ["Waiting to try again", { delivery: "retry_wait" }],
  ["On hold: sharing is off", { delivery: "blocked" }],
  ["Sent", { delivery: "accepted", validation: "unavailable", publication: "unavailable" }],
  ["Waiting to be checked", { delivery: "accepted", validation: "pending" }],
  ["On the board", { delivery: "accepted", validation: "validated", publication: "public" }],
  ["Not accepted: Lap is not eligible for Online participation. Local review remains available.", { delivery: "rejected", error: { code: "ineligible_lap", retryable: false, retryAfter: null } }],
])("a shared lap says: %s", async (text, change) => {
  renderOnline(<OnlineSection />, { ...connected, sync: { ...connected.sync, blockedBy: "private" } }, { queue: [{ ...lap, ...change }] });
  const row = within(await screen.findByRole("list", { name: "Laps to send" })).getByRole("listitem");
  expect(within(row).getByText(text)).toBeDefined();
});

test("a signed-in driver can sign out or open the account page", async () => {
  renderOnline(<OnlineSection />, connected);
  expect(await screen.findByRole("button", { name: "Sign out" })).toBeDefined();
  expect(screen.getByRole("link", { name: /manage account/i }).getAttribute("href")).toBe("https://account.getraceiq.com/");
});

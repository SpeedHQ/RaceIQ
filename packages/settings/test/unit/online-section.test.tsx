import { controlLabels, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { ChannelInput, ConnectInput, DisplayNameInput, OnlineCommandResult, OnlineErrorCode, OnlineIdentity, OnlineState, PreferencesInput, UploadItem } from "@raceiq/online/contracts";
import { OnlineSection, RaceIqOnlineProvider } from "@raceiq/online/ui";
import { expect, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import { onlineHost } from "../support/online-host";

const versions = { termsVersion: "2", privacyVersion: "3" };
const signedOut: OnlineState = {
  contractVersion: 1, revision: 4, accountEpoch: "account-1", service: "available",
  connection: { status: "signed_out" },
  policy: { status: "available", versions, termsUrl: "https://online.example/tos", privacyUrl: "https://online.example/privacy" },
  invited: null,
  accountBlocked: false,
  identity: null,
  consent: { status: "not_accepted" },
  preferences: null, persistedPreferences: null, preferencePersistence: "unconfirmed", uploadAllowed: false,
  sync: { status: "blocked", blockedBy: "signed_out", queued: 0, inFlight: 0, rejected: 0, lastSyncedAt: null, lastError: null },
  publicationWithdrawal: { status: "none", error: null },
};
const identity: OnlineIdentity = {
  email: null, signedInWithDiscord: true, nameChosen: false, nextNameChangeAt: null, channels: { youtube: null, twitch: null, kick: null },
  connectable: ["twitch", "youtube"], channelConnection: { status: "idle" },
};
const connected: OnlineState = {
  ...signedOut,
  connection: { status: "connected", account: { userId: "driver", displayName: "Test Driver", avatarUrl: null } },
  invited: true,
  identity,
  preferences: { visibility: "private" },
  preferencePersistence: "confirmed",
};

const lap: UploadItem = {
  id: "lap:1", kind: "lap", gameId: "ac-evo", lapId: 1, lapGuid: "guid", trackId: "spa", carId: "gt3",
  delivery: "awaiting", admittedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", settledAt: null, attemptCount: null,
  nextAttemptAt: null, acceptedAt: null, remoteJobId: null, validation: "not_requested", publication: "not_requested", error: null, refusalReason: null, rank: null,
};
const accepted = { status: "accepted", versions, acceptedAt: "2026-01-01T00:00:00Z" } as const;
const sharing: OnlineState = { ...connected, consent: accepted, preferences: { visibility: "public" } };
const acceptedLap: UploadItem = { ...lap, delivery: "accepted", validation: "validated", remoteJobId: "upload-1" };

const refuse = (state: OnlineState, code: OnlineErrorCode): OnlineCommandResult => ({ ok: false, state, error: { code, retryable: true, retryAfter: null } });

type Answers = Partial<Record<"exportAccount" | "acceptConsent" | "setPreferences" | "setDisplayName" | "connectChannel" | "cancelChannel" | "disconnectChannel" | "deleteAccount" | "removeSharedLap", (state: OnlineState) => Promise<OnlineCommandResult>>>;

/** Each command answers with the next state, like the local server; `answers` replaces one of them. */
function renderOnline(ui: ReactElement, initial: OnlineState, laps: { queue?: UploadItem[]; history?: UploadItem[] } = {}, answers: Answers = {}) {
  const calls: [string, unknown][] = [];
  let state = initial;
  const command = (name: keyof Answers, change: (input: never) => Partial<OnlineState>) => async (input: never) => {
    calls.push([name, input]);
    const answer = answers[name];
    if (answer) return answer(state);
    state = { ...state, ...change(input), revision: state.revision + 1 };
    return { ok: true as const, state };
  };
  const host = {
    ...onlineHost,
    port: {
      ...onlineHost.port,
      getState: async () => state,
      connect: async (input: ConnectInput) => {
        calls.push(["connect", input]);
        return refuse(state, "service_unavailable");
      },
      acceptConsent: command("acceptConsent", () => ({ consent: accepted })),
      setPreferences: command("setPreferences", ({ preferences }: PreferencesInput) => ({ preferences, preferencePersistence: "confirmed" })),
      setDisplayName: command("setDisplayName", ({ displayName }: DisplayNameInput) => ({
        connection: { status: "connected", account: { userId: "driver", displayName: displayName ?? "Discord Driver", avatarUrl: null } },
        identity: { ...state.identity!, nameChosen: displayName !== null, nextNameChangeAt: "2099-03-05T12:00:00Z" },
      })),
      connectChannel: async (input: ChannelInput) => {
        const result = await command("connectChannel", ({ platform }: ChannelInput) => ({ identity: { ...state.identity!, channelConnection: { status: "waiting", platform } } }))(input as never);
        return result.ok ? { ...result, authorizationUrl: "https://id.twitch.tv/oauth2/authorize" } : result;
      },
      cancelChannel: command("cancelChannel", () => ({ identity: { ...state.identity!, channelConnection: { status: "idle" } } })),
      disconnectChannel: command("disconnectChannel", ({ platform }: ChannelInput) => ({ identity: { ...state.identity!, channels: { ...state.identity!.channels, [platform]: null } } })),
      exportAccount: async (input: unknown) => {
        calls.push(["exportAccount", input]);
        return answers.exportAccount ? answers.exportAccount(state) : { ok: true, data: "{}" };
      },
      deleteAccount: command("deleteAccount", () => ({ ...signedOut, accountEpoch: "account-2" })),
    },
    removeSharedLap: command("removeSharedLap", () => ({})),
    getUploads: async (view: "queue" | "history") => ({ schemaVersion: 2, accountEpoch: state.accountEpoch, items: laps[view] ?? [], nextCursor: null, observedAt: "2026-01-01T00:00:00Z", stale: false }),
  } as unknown as typeof onlineHost;
  const view = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RaceIqOnlineProvider host={host}>{ui}</RaceIqOnlineProvider></ControlLabelsProvider>);
  return { ...view, calls };
}
const shareSwitch = () => screen.findByRole("switch", { name: "Share my best AC EVO laps" });

test("a signed-out driver can start signing in", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, signedOut);
  const open = spyOn(window, "open").mockReturnValue({ close() {} } as Window);
  try {
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(calls).toHaveLength(1));
  } finally {
    open.mockRestore();
  }
  expect(calls[0]?.[1]).toMatchObject({ accountEpoch: "account-1", expectedRevision: 4 });
});

test("a driver who just signed in reads what becomes public and turns sharing on without a terms step", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, { ...connected, consent: accepted });
  const share = await shareSwitch();
  expect(share.getAttribute("aria-checked")).toBe("false");
  expect(calls).toEqual([]);
  expect(screen.queryByRole("button", { name: "Accept the new terms" })).toBeNull();
  expect(screen.getByText(/Everyone can see your display name and picture and your lap time/)).toBeDefined();
  expect(screen.getByRole("link", { name: /Terms of Service/ }).getAttribute("href")).toBe("https://online.example/tos");
  expect(screen.getByRole("link", { name: /Privacy Notice/ }).getAttribute("href")).toBe("https://online.example/privacy");
  await user.click(share);
  await waitFor(() => expect(share.getAttribute("aria-checked")).toBe("true"));
  expect(calls).toMatchObject([["setPreferences", { preferences: { visibility: "public" } }]]);
});

test("changed terms lock sharing until they are accepted, which does not turn sharing on", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, { ...connected, consent: { status: "required", previousVersions: { ...versions, termsVersion: "1" } } });
  const share = await shareSwitch();
  expect(share.getAttribute("aria-disabled") ?? String((share as HTMLButtonElement).disabled)).toBe("true");
  expect(screen.getByText("Our terms have changed")).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Accept the new terms" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Accept the new terms" })).toBeNull());
  expect(calls).toMatchObject([["acceptConsent", { acceptedPolicyVersions: versions }]]);
  expect(share.getAttribute("aria-checked")).toBe("false");
});

test("the sharing switch saves at once and keeps showing the saved choice when saving fails", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, sharing, {}, { setPreferences: async (state) => refuse(state, "preferences_failed") });
  await user.click(await shareSwitch());
  expect((await screen.findByRole("alert")).textContent).toContain("Your sharing choice was not saved. Try again.");
  expect(calls).toMatchObject([["setPreferences", { preferences: { visibility: "private" } }]]);
  expect((await shareSwitch()).getAttribute("aria-checked")).toBe("true");
});

test("a driver without an invitation can turn sharing on and reads that laps wait", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, { ...sharing, invited: false, preferences: { visibility: "private" } });
  expect(await screen.findByText(/You are not invited yet/)).toBeDefined();
  await user.click(await shareSwitch());
  await waitFor(() => expect(calls).toHaveLength(1));
});

test.each([
  ["sign_ups_closed", "New accounts are closed right now. Try again later."],
  ["auth_cancelled", "Sign-in was cancelled. You can keep using RaceIQ without it."],
  ["auth_failed", "Signing in did not work. Try again."],
] as const)("a sign-in that ends with %s says why and can be tried again", async (code, text) => {
  renderOnline(<OnlineSection />, { ...signedOut, connection: { status: "error", error: { code, retryable: true, retryAfter: null } } });
  expect((await screen.findByRole("alert")).textContent).toBe(text);
  expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
});

test("sent laps stay readable after signing out", async () => {
  renderOnline(<OnlineSection />, signedOut, { history: [{ ...lap, delivery: "accepted" }] });
  expect(await screen.findByRole("list", { name: "Laps sent" })).toBeDefined();
  expect(screen.getByText("spa")).toBeDefined();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
});

test.each<[string, Partial<UploadItem>]>([
  ["Waiting to be sent", {}],
  ["Being sent", { delivery: "uploading" }],
  ["Waiting to try again", { delivery: "retry_wait" }],
  ["On hold: sharing is off", { delivery: "blocked" }],
  ["Sent", { delivery: "accepted", validation: "unavailable", publication: "unavailable" }],
  ["Waiting to be checked", { delivery: "accepted", validation: "pending" }],
  ["On the board", { delivery: "accepted", validation: "validated", publication: "public" }],
  ["Accepted. On the board after the next update", { delivery: "accepted", validation: "validated" }],
  ["We are reviewing this lap", { delivery: "accepted", validation: "held" }],
  ["Not fast enough for the board", { delivery: "rejected", validation: "not_ranked", refusalReason: "not_ranked" }],
  ["Not accepted: the game marked the lap as invalid.", { delivery: "rejected", validation: "rejected", refusalReason: "invalid_lap" }],
  ["Not accepted: the lap did not pass our check.", { delivery: "rejected", validation: "rejected", refusalReason: "reason_from_a_newer_server" }],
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

test("removing an accepted lap asks first and can be cancelled with the keyboard", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, sharing, { history: [acceptedLap] });
  const remove = await screen.findByRole("button", { name: "Remove my lap", description: /spa/ });
  await user.click(remove);
  const question = screen.getByRole("group", { name: "Remove this lap from the leaderboard?", description: /The lap on this PC stays/ });
  expect(document.activeElement).toBe(question);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("group", { name: "Remove this lap from the leaderboard?" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove my lap" }));
  expect(calls).toEqual([]);

  await user.click(screen.getByRole("button", { name: "Remove my lap" }));
  await user.click(screen.getByRole("button", { name: "Remove my lap" }));
  await waitFor(() => expect(calls).toMatchObject([["removeSharedLap", { accountEpoch: "account-1", expectedRevision: 4, remoteJobId: "upload-1" }]]));
});

test("a lap that is not accepted has nothing to remove", async () => {
  renderOnline(<OnlineSection />, sharing, { history: [{ ...acceptedLap, delivery: "rejected", validation: "rejected", refusalReason: "invalid_lap" }] });
  expect(await screen.findByText("spa")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Remove my lap" })).toBeNull();
});

test("a lap that could not be removed keeps the question open with the reason", async () => {
  const { user } = renderOnline(<OnlineSection />, sharing, { history: [acceptedLap] }, { removeSharedLap: async (state) => refuse(state, "service_unavailable") });
  await user.click(await screen.findByRole("button", { name: "Remove my lap" }));
  await user.click(screen.getByRole("button", { name: "Remove my lap" }));
  const question = within(screen.getByRole("group", { name: "Remove this lap from the leaderboard?" }));
  expect((await question.findByRole("alert")).textContent).toBe("Your lap was not removed. RaceIQ Online can't be reached right now. Try again later.");
});

test("deleting the online account asks first and says so when it is done", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, sharing);
  await user.click(await screen.findByRole("button", { name: "Delete my online account" }));
  expect(screen.getByRole("group", { name: "Delete your online account?", description: /The laps on this PC stay/ })).toBeDefined();
  expect(calls).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Delete my online account" }));
  expect(await screen.findByText("Your online account is being deleted. The laps on this PC stay.")).toBeDefined();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
});

test.each<[string, NonNullable<Answers["deleteAccount"]>, RegExp]>([
  ["refused", async (state) => refuse(state, "service_unavailable"), /^Your account was not deleted\./],
  ["not answered", async () => { throw new Error("offline"); }, /^We could not confirm that your account was deleted\./],
])("a deletion that was %s does not look finished", async (_case, answer, text) => {
  const { user } = renderOnline(<OnlineSection />, sharing, {}, { deleteAccount: answer });
  await user.click(await screen.findByRole("button", { name: "Delete my online account" }));
  await user.click(screen.getByRole("button", { name: "Delete my online account" }));
  const question = within(screen.getByRole("group", { name: "Delete your online account?" }));
  expect((await question.findByRole("alert")).textContent).toMatch(text);
  expect(screen.queryByText(/is being deleted/)).toBeNull();
  expect(screen.getByRole("button", { name: "Sign out" })).toBeDefined();
});

test("a driver changes the display name and reads when it can change again", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, sharing);
  await user.click(await screen.findByRole("button", { name: "Edit name" }));
  const name = screen.getByRole("textbox", { name: "Display name", description: /once every 30 days/ });
  await user.clear(name);
  await user.type(name, "A");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByRole("alert").textContent).toBe("Use 2 to 32 characters.");
  expect(calls).toEqual([]);
  await user.type(name, "na");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Ana")).toBeDefined();
  expect(calls).toMatchObject([["setDisplayName", { displayName: "Ana", accountEpoch: "account-1" }]]);
  expect(screen.getByText("Name saved. Leaderboards show it after their next update.")).toBeDefined();
  expect(screen.getByText(/You can change your name again on March 5, 2099/)).toBeDefined();
  expect((screen.getByRole("button", { name: "Edit name" }) as HTMLButtonElement).disabled).toBe(true);
});

test.each([
  ["name_taken", "Another driver already uses this name."],
  ["name_not_allowed", "A name can't contain a link or offensive words."],
  ["name_changed_recently", "You already changed your name in the last 30 days."],
] as const)("a name refused with %s stays in the field", async (code, text) => {
  const { user } = renderOnline(<OnlineSection />, sharing, {}, { setDisplayName: async (state) => refuse(state, code) });
  await user.click(await screen.findByRole("button", { name: "Edit name" }));
  const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Display name" });
  await user.clear(name);
  await user.type(name, "Other");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toBe(text);
  expect(name.value).toBe("Other");
});

test("only a chosen name of a Discord account can go back to the Discord name", async () => {
  const { user, calls, unmount } = renderOnline(<OnlineSection />, { ...sharing, identity: { ...identity, nameChosen: true } });
  await user.click(await screen.findByRole("button", { name: "Edit name" }));
  await user.click(screen.getByRole("button", { name: "Use my Discord name" }));
  expect(await screen.findByText("Discord Driver")).toBeDefined();
  expect(calls).toMatchObject([["setDisplayName", { displayName: null }]]);
  unmount();
  const google = renderOnline(<OnlineSection />, { ...sharing, identity: { ...identity, nameChosen: true, signedInWithDiscord: false } });
  await google.user.click(await screen.findByRole("button", { name: "Edit name" }));
  expect(screen.queryByRole("button", { name: "Use my Discord name" })).toBeNull();
});

test("a driver without a name of their own is asked to pick one", async () => {
  renderOnline(<OnlineSection />, { ...sharing, identity: { ...identity, signedInWithDiscord: false } });
  expect(await screen.findByText("Pick a name so other drivers recognize you.")).toBeDefined();
});

test("connecting a channel opens the platform once and waits, and can be cancelled", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, sharing);
  const opened: string[] = [];
  const open = spyOn(window, "open").mockReturnValue({ closed: false, close() {}, location: { replace(url: string) { opened.push(url); } } } as unknown as Window);
  try {
    await user.click(await screen.findByRole("button", { name: "Connect Twitch" }));
    expect(await screen.findByText("Finish in your browser. RaceIQ then continues by itself.")).toBeDefined();
  } finally { open.mockRestore(); }
  expect(opened).toEqual(["https://id.twitch.tv/oauth2/authorize"]);
  await user.click(screen.getByRole("button", { name: "Cancel connecting Twitch" }));
  expect(await screen.findByRole("button", { name: "Connect Twitch" })).toBeDefined();
  expect(calls.map(([name]) => name)).toEqual(["connectChannel", "cancelChannel"]);
});

test("a blocked browser tab ends the attempt and says so", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, sharing);
  const open = spyOn(window, "open").mockReturnValue(null);
  try {
    await user.click(await screen.findByRole("button", { name: "Connect Twitch" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Your browser did not open. Try again.");
  } finally { open.mockRestore(); }
  expect(calls.map(([name]) => name)).toEqual(["connectChannel", "cancelChannel"]);
});

test.each([
  ["no_channel", "This Google account has no YouTube channel. Try again with the account that owns your channel."],
  ["channel_cancelled", "You cancelled. Nothing was connected."],
  ["channel_failed", "The channel could not be connected. Try again."],
  ["channel_expired", "This took too long. Try again."],
] as const)("a connection that ended with %s says why and can be tried again", async (code, text) => {
  renderOnline(<OnlineSection />, { ...sharing, identity: { ...identity, channelConnection: { status: "error", platform: "youtube", error: { code, retryable: true, retryAfter: null } } } });
  expect((await screen.findByRole("alert")).textContent).toBe(text);
  expect(screen.getByRole("button", { name: "Connect YouTube" })).toBeDefined();
});

test("shows a connected channel even when its platform is no longer offered, and disconnects it", async () => {
  const channels = { ...identity.channels, kick: { id: "1", name: "Ana on Kick", url: "https://kick.com/ana" } };
  const { user, calls } = renderOnline(<OnlineSection />, { ...sharing, identity: { ...identity, channels, connectable: [] } });
  expect((await screen.findByRole("link", { name: "Ana on Kick" })).getAttribute("href")).toBe("https://kick.com/ana");
  expect(screen.queryByRole("button", { name: "Connect Twitch" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Disconnect Kick" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Ana on Kick" })).toBeNull());
  expect(calls).toMatchObject([["disconnectChannel", { platform: "kick" }]]);
});

test("a driver downloads their data as a file", async () => {
  const { user, calls } = renderOnline(<OnlineSection />, sharing);
  const files: Blob[] = [];
  const names: string[] = [];
  const address = spyOn(URL, "createObjectURL").mockImplementation((file) => { files.push(file as Blob); return "blob:data"; });
  const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
  try {
    await user.click(await screen.findByRole("button", { name: "Download my data" }));
    expect(await screen.findByText("The download of raceiq-my-data.json has started.")).toBeDefined();
  } finally { address.mockRestore(); click.mockRestore(); }
  expect(names).toEqual(["raceiq-my-data.json"]);
  expect(await files[0]?.text()).toBe("{}");
  expect(calls).toMatchObject([["exportAccount", { accountEpoch: "account-1" }]]);
});

test("a download without a connection says so", async () => {
  const { user } = renderOnline(<OnlineSection />, sharing, {}, { exportAccount: async (state) => refuse(state, "offline") });
  await user.click(await screen.findByRole("button", { name: "Download my data" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/^Your data was not downloaded\./);
});

test("a blocked driver can still download the data and delete the account", async () => {
  const blocked: OnlineState = { ...signedOut, accountBlocked: true, connection: { status: "error", error: { code: "account_unavailable", retryable: false, retryAfter: null } } };
  const { user, calls } = renderOnline(<OnlineSection />, blocked);
  expect(await screen.findByRole("button", { name: "Download my data" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Delete my online account" }));
  expect(screen.getByRole("group", { name: "Delete your online account?", description: /spotlight submissions within about a week/ })).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Delete my online account" }));
  await waitFor(() => expect(calls.map(([name]) => name)).toEqual(["deleteAccount"]));
});

test("the driver sees their own email only when there is one", async () => {
  const first = renderOnline(<OnlineSection />, { ...sharing, identity: { ...identity, email: "driver@example.com" } });
  expect(await screen.findByText("Signed in as driver@example.com")).toBeDefined();
  first.unmount();
  renderOnline(<OnlineSection />, sharing);
  expect(await screen.findByText("Signed in with your RaceIQ account.")).toBeDefined();
  expect(screen.queryByText(/Signed in as/)).toBeNull();
});

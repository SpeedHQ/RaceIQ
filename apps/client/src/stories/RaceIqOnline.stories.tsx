import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider, useParams } from "@tanstack/react-router";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { authStatus } from "@raceiq/client-platform/test-support/auth-status";
import { ResponsiveWorkspace } from "../components/ResponsiveWorkspace";
import type { OnlineErrorCode, OnlineIdentity, OnlineState, UploadItem } from "@raceiq/online/contracts";
import { OnlineHostProvider as RaceIqOnlineProvider } from "../features/online-host"
import { OnlineSection, OnlineStep } from "@raceiq/online/ui"
import { Settings } from "@raceiq/settings/ui";
import { setLocale, locales, type Locale } from "@raceiq/client-platform/runtime";
import { m } from "@raceiq/client-platform/messages";
import { connectedConsentRequiredUnavailableFixture, connectedServiceUnavailableFixture, consentRequiredFixture, createOnlineFixtureHost, preferencesFailedFixture, privateFixture, publicFixture, sharedLapFixture, signedOutFixture, unavailableFixture } from "./raceiq-online-fixtures";

function SettingsRoute() {
  const { section } = useParams({ strict: false }) as { section?: string };
  return <ResponsiveWorkspace><Settings section={section} /></ResponsiveWorkspace>;
}
function SettingsShell() {
  const [router] = useState(() => {
    const root = createRootRoute({ beforeLoad: () => ({ auth: authStatus() }) });
    const section = createRoute({ getParentRoute: () => root, path: "/settings/$section", component: SettingsRoute });
    return createRouter({ routeTree: root.addChildren([section]), history: createMemoryHistory({ initialEntries: ["/settings/online"] }) });
  });
  return <RouterProvider router={router as never} />;
}

type PreviewProps = { state: OnlineState; onboarding?: boolean; settingsShell?: boolean; transportFailure?: boolean; pending?: boolean; stateDelayMs?: number; commandError?: OnlineErrorCode; laps?: UploadItem[]; locale?: Locale };
export function OnlinePreview({ state, onboarding = false, settingsShell = false, transportFailure = false, pending = false, stateDelayMs, commandError, laps, locale = "en" }: PreviewProps) {
  setLocale(locale, { reload: false });
  useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = locale;
    return () => { document.documentElement.lang = previous; };
  }, [locale]);
  const [queryClient] = useState(() => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
    return client;
  });
  const [calls, setCalls] = useState<{ method: string; input?: unknown }[]>([]);
  const [host] = useState(() => createOnlineFixtureHost(state, { laps, transportFailure, pending, stateDelayMs, commandFailure: commandError ? { code: commandError, retryable: true, retryAfter: null } : undefined, onCall: (method, input) => setCalls((previous) => [...previous, { method, input }]) }));
  const [skipped, setSkipped] = useState(false);
  return <QueryClientProvider client={queryClient}><RaceIqOnlineProvider host={host}>
    <main data-online-calls={JSON.stringify(calls)} className="min-h-screen bg-app-bg p-4 text-app-text sm:p-6">
      <h1 className="sr-only">{m.online_onboarding_title()}</h1>
      {skipped ? <p role="status">Offline onboarding continued. No Online command was sent.</p> : settingsShell ? <div className="h-[calc(100vh-3rem)]"><SettingsShell /></div> : onboarding ? <OnlineStep onSkip={() => setSkipped(true)} /> : <OnlineSection />}
    </main>
  </RaceIqOnlineProvider></QueryClientProvider>;
}
const meta = { title: "Settings/RaceIQ Online", component: OnlinePreview, parameters: { layout: "fullscreen" }, argTypes: { locale: { control: "select", options: locales } } } satisfies Meta<typeof OnlinePreview>;
export default meta;
type Story = StoryObj<typeof meta>;
const callsIn = (canvasElement: HTMLElement) => JSON.parse(canvasElement.querySelector("main")!.getAttribute("data-online-calls")!) as { method: string; input?: { preferences?: unknown } }[];
let fixtureFetchCalls = 0;
let restoreFixtureFetch: (() => void) | undefined;
export const IsolatedFixtureNoBackendRequests: Story = {
  args: { state: publicFixture, settingsShell: true },
  beforeEach: () => {
    const originalFetch = window.fetch;
    fixtureFetchCalls = 0;
    window.fetch = (...args) => { fixtureFetchCalls++; return originalFetch(...args); };
    restoreFixtureFetch = () => { window.fetch = originalFetch; };
    return () => restoreFixtureFetch?.();
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("heading", { name: m.online_settings_title() })).toBeVisible();
    await expect(await canvas.findByRole("heading", { name: m.online_laps_title() })).toBeVisible();
    await expect(await canvas.findByText(m.online_laps_empty())).toBeVisible();
    await waitFor(async () => { await expect(fixtureFetchCalls).toBe(0); });
    restoreFixtureFetch?.();
  },
};
export const AcceptedOnboardingPermissions: Story = {
  args: { state: publicFixture, onboarding: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("button", { name: m.common_next() })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: m.online_connect_accept() })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("switch", { name: m.online_share_title() }));
    await waitFor(async () => { await expect(callsIn(canvasElement).at(-1)).toMatchObject({ method: "setPreferences", input: { preferences: { visibility: "private" } } }); });
  },
};
export const ChangedTermsOnboarding: Story = {
  args: { state: consentRequiredFixture, onboarding: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("switch", { name: m.online_share_title() })).toBeDisabled();
    await expect(canvas.getByRole("link", { name: m.online_terms() })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: m.online_connect_accept() }));
    await expect(await canvas.findByRole("button", { name: m.common_next() })).toBeEnabled();
  },
};
export const NotInvitedOnboarding: Story = { args: { state: { ...publicFixture, invited: false }, onboarding: true } };
export const SignedOut: Story = { args: { state: signedOutFixture } };
export const Public: Story = { args: { state: publicFixture } };
export const Private: Story = { args: { state: privateFixture } };
export const PreferencesFailed: Story = { args: { state: preferencesFailedFixture } };
export const CloudUnavailableWithAccount: Story = {
  args: { state: connectedServiceUnavailableFixture, settingsShell: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Preview Driver")).toBeVisible();
    await expect(canvas.getByRole("switch", { name: m.online_share_title() })).toBeDisabled();
  },
};
export const ConsentRequiredDuringOutage: Story = {
  args: { state: connectedConsentRequiredUnavailableFixture, settingsShell: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Preview Driver")).toBeVisible();
    await expect(canvas.getByRole("switch", { name: m.online_share_title() })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: m.online_connect_accept() })).toBeDisabled();
  },
};
export const SignedOutDuringOutage: Story = {
  args: { state: unavailableFixture, settingsShell: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("button", { name: m.online_connect() })).toBeEnabled();
  },
};
export const JustSignedIn: Story = {
  args: { state: privateFixture },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const share = await canvas.findByRole("switch", { name: m.online_share_title() });
    await expect(share).not.toBeChecked();
    await expect(canvas.queryByRole("button", { name: m.online_connect_accept() })).not.toBeInTheDocument();
    await userEvent.click(share);
    await waitFor(async () => { await expect(share).toBeChecked(); });
  },
};
export const ConsentRequired: Story = {
  args: { state: consentRequiredFixture },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(m.online_reconsent_title())).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: m.online_connect_accept() }));
    await waitFor(async () => { await expect(canvas.queryByText(m.online_reconsent_title())).not.toBeInTheDocument(); });
    await expect(callsIn(canvasElement).some(({ method }) => method === "setPreferences")).toBe(false);
  },
};
export const ConsentWithoutPreferences: Story = {
  args: { state: { ...consentRequiredFixture, preferences: null, persistedPreferences: null, preferencePersistence: "unconfirmed", uploadAllowed: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("button", { name: m.online_connect_accept() })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: m.online_retry_preferences() })).not.toBeInTheDocument();
  },
};
export const AcceptedWithoutPreferences: Story = {
  args: { state: { ...publicFixture, preferences: null, persistedPreferences: null, preferencePersistence: "unconfirmed", uploadAllowed: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: m.online_retry_preferences() }));
    await waitFor(async () => {
      await expect(canvas.queryByText(m.online_preferences_unconfirmed())).not.toBeInTheDocument();
    });
    await expect(canvas.getByRole("switch", { name: m.online_share_title() })).not.toBeChecked();
  },
};
export const PolicyUnavailable: Story = { args: { state: unavailableFixture } };
export const BackendUnreachable: Story = { args: { state: publicFixture, transportFailure: true } };
export const UnknownBackendUnreachable: Story = {
  args: { state: signedOutFixture, transportFailure: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("button", { name: m.online_connect() })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: m.online_retry() })).toBeVisible();
  },
};
export const Loading: Story = { args: { state: signedOutFixture, pending: true } };
export const SigningIn: Story = { args: { state: { ...signedOutFixture, connection: { status: "signing_in", flowId: "preview-flow-id" } } } };
export const AuthFailed: Story = { args: { state: { ...signedOutFixture, connection: { status: "error", error: { code: "auth_failed", retryable: true, retryAfter: null } } } } };
export const SignInCancelled: Story = { args: { state: { ...signedOutFixture, connection: { status: "error", error: { code: "auth_cancelled", retryable: true, retryAfter: null } } } } };
export const SignUpsClosed: Story = {
  args: { state: { ...signedOutFixture, connection: { status: "error", error: { code: "sign_ups_closed", retryable: true, retryAfter: null } } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(m.online_error_sign_ups_closed());
    await expect(canvas.getByRole("button", { name: m.online_connect() })).toBeEnabled();
  },
};
export const NotInvited: Story = {
  args: { state: { ...publicFixture, invited: false, sync: { ...publicFixture.sync, lastError: { code: "not_invited", retryable: true, retryAfter: null } } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(m.online_not_invited())).toBeVisible();
    await expect(canvas.getByRole("switch", { name: m.online_share_title() })).toBeEnabled();
    await expect(canvas.queryByText(m.online_error_not_invited())).not.toBeInTheDocument();
  },
};
export const UploadsPaused: Story = {
  args: { state: { ...publicFixture, sync: { ...publicFixture.sync, lastError: { code: "uploads_paused", retryable: true, retryAfter: null } } } },
  play: async ({ canvasElement }) => { await expect(await within(canvasElement).findByText(m.online_error_uploads_paused())).toBeVisible(); },
};
export const SignOutFailed: Story = { args: { state: publicFixture, commandError: "service_unavailable" } };
export const ValidationRejected: Story = { args: { state: { ...publicFixture, sync: { ...publicFixture.sync, rejected: 1, lastError: { code: "validation_rejected", retryable: false, retryAfter: null } } } } };
export const WithdrawalPending: Story = { args: { state: { ...privateFixture, publicationWithdrawal: { status: "pending", error: null } } } };
export const WithdrawalFailed: Story = { args: { state: { ...privateFixture, publicationWithdrawal: { status: "failed", error: { code: "unpublish_failed", retryable: true, retryAfter: null } } } } };
export const Offline: Story = { args: { state: { ...privateFixture, service: "offline", sync: { ...privateFixture.sync, blockedBy: "offline" } } } };
export const PreferencesPending: Story = { args: { state: { ...preferencesFailedFixture, preferencePersistence: "pending" } } };
export const SettingsNavigation: Story = { args: { state: unavailableFixture, settingsShell: true } };
export const LateStateResponse: Story = { args: { state: publicFixture, stateDelayMs: 700 } };
export const ConnectionPersistenceFailed: Story = { args: { state: { ...publicFixture, connection: { status: "error", error: { code: "preferences_failed", retryable: true, retryAfter: null } }, preferences: null, persistedPreferences: null, preferencePersistence: "failed", uploadAllowed: false, sync: { ...publicFixture.sync, status: "blocked", blockedBy: "preferences_unconfirmed" } } } };
const refusedLaps = ["file_mismatch", "unreadable", "not_ac_evo", "not_one_lap", "incomplete_lap", "invalid_lap", "not_a_flying_lap", "unknown_car_or_track", "duplicate_lap", "fingerprint_mismatch", "not_known_yet"];
export const SharedLapStates: Story = {
  args: {
    state: publicFixture,
    laps: [
      { ...sharedLapFixture, id: "lap:1", validation: "pending" },
      { ...sharedLapFixture, id: "lap:2", validation: "held" },
      { ...sharedLapFixture, id: "lap:3" },
      { ...sharedLapFixture, id: "lap:4", publication: "public", rank: 1 },
      { ...sharedLapFixture, id: "lap:5", delivery: "rejected", validation: "not_ranked", refusalReason: "not_ranked" },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const text of [m.online_lap_waiting_check(), m.online_lap_reviewing(), m.online_lap_accepted(), m.online_lap_on_board(), m.online_lap_not_ranked()]) await expect(await canvas.findByText(text)).toBeVisible();
    await expect(canvas.getAllByRole("button", { name: m.online_remove_lap() })).toHaveLength(2);
  },
};
export const RefusedLaps: Story = {
  args: { state: publicFixture, laps: refusedLaps.map((refusalReason) => ({ ...sharedLapFixture, id: `lap:${refusalReason}`, delivery: "rejected", validation: "rejected", refusalReason })) },
};
async function clickAndConfirm(canvas: ReturnType<typeof within>, name: string) {
  await userEvent.click(await canvas.findByRole("button", { name }));
  await userEvent.click(canvas.getByRole("button", { name }));
}
export const RemoveLap: Story = {
  args: { state: publicFixture, laps: [sharedLapFixture] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: m.online_remove_lap() }));
    await expect(canvas.getByRole("group", { name: m.online_remove_lap_question() })).toHaveFocus();
    await expect(callsIn(canvasElement).some(({ method }) => method === "removeSharedLap")).toBe(false);
    await userEvent.click(canvas.getByRole("button", { name: m.online_remove_lap() }));
    await expect(await canvas.findByText(m.online_laps_empty())).toBeVisible();
  },
};
export const RemoveLapFailed: Story = {
  args: { state: publicFixture, laps: [sharedLapFixture], commandError: "service_unavailable" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await clickAndConfirm(canvas, m.online_remove_lap());
    await expect(await canvas.findByRole("alert")).toHaveTextContent(m.online_remove_lap_failed({ reason: m.online_error_service_unavailable() }));
  },
};
export const DeleteAccount: Story = {
  args: { state: publicFixture },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: m.online_delete_account() }));
    await expect(canvas.getByText(m.online_delete_account_help())).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: m.online_keep_account() }));
    await expect(canvas.getByRole("button", { name: m.online_delete_account() })).toHaveFocus();
    await userEvent.click(canvas.getByRole("button", { name: m.online_delete_account() }));
  },
};
export const AccountDeleted: Story = {
  args: { state: publicFixture },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await clickAndConfirm(canvas, m.online_delete_account());
    await expect(await canvas.findByText(m.online_delete_account_done())).toBeVisible();
    await expect(canvas.getByRole("button", { name: m.online_connect() })).toBeEnabled();
  },
};
export const DeleteAccountFailed: Story = {
  args: { state: publicFixture, commandError: "service_unavailable" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await clickAndConfirm(canvas, m.online_delete_account());
    await expect(await canvas.findByRole("alert")).toHaveTextContent(m.online_delete_account_failed({ reason: m.online_error_service_unavailable() }));
  },
};
const withIdentity = (change: Partial<OnlineIdentity>): OnlineState => ({ ...publicFixture, identity: { ...publicFixture.identity!, ...change } });
const twitchChannel = { id: "1", name: "Preview on Twitch", url: "https://www.twitch.tv/preview" };
const channelProblem = (code: OnlineErrorCode, platform: "youtube" | "twitch" = "twitch"): Story => ({
  args: { state: withIdentity({ channelConnection: { status: "error", platform, error: { code, retryable: true, retryAfter: null } } }) },
});
export const EditName: Story = {
  args: { state: withIdentity({ nameChosen: true }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: m.online_name_edit() }));
    await expect(canvas.getByRole("textbox", { name: m.online_name_title() })).toHaveFocus();
    await expect(canvas.getByRole("button", { name: m.online_name_use_discord() })).toBeVisible();
  },
};
export const NameTaken: Story = {
  args: { state: publicFixture, commandError: "name_taken" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: m.online_name_edit() }));
    const name = canvas.getByRole("textbox", { name: m.online_name_title() });
    await userEvent.clear(name);
    await userEvent.type(name, "Other Driver");
    await userEvent.click(canvas.getByRole("button", { name: m.common_save() }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(m.online_error_name_taken());
    await expect(name).toHaveValue("Other Driver");
  },
};
export const NameLocked: Story = { args: { state: withIdentity({ nameChosen: true, nextNameChangeAt: "2099-03-05T12:00:00Z" }) } };
export const PickAName: Story = { args: { state: withIdentity({ signedInWithDiscord: false }) } };
export const ChannelWaiting: Story = { args: { state: withIdentity({ channelConnection: { status: "waiting", platform: "twitch" } }) } };
export const ChannelConnected: Story = { args: { state: withIdentity({ channels: { youtube: null, twitch: twitchChannel, kick: null } }) } };
export const ChannelCancelled = channelProblem("channel_cancelled");
export const ChannelFailed = channelProblem("channel_failed");
export const ChannelExpired = channelProblem("channel_expired");
export const ChannelOffline = channelProblem("offline");
export const ChannelMissing = channelProblem("no_channel", "youtube");
export const NoChannelsOffered: Story = { args: { state: withIdentity({ connectable: [] }) } };
export const AccountBlocked: Story = {
  args: { state: { ...signedOutFixture, accountBlocked: true, connection: { status: "error", error: { code: "account_unavailable", retryable: false, retryAfter: null } } } },
};
export const DownloadFailed: Story = {
  args: { state: publicFixture, commandError: "offline" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: m.online_download_data() }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(m.online_download_data_failed({ reason: m.online_error_offline() }));
  },
};

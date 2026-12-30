import type { ReactNode } from "react";
import type { CancelSignInInput, ChannelInput, ConnectInput, ConsentInput, DisplayNameInput, OnlineMutationContext, PreferencesInput, RaceIqOnlinePort } from "@raceiq/online/contracts";
import type { OnlineUiHost } from "@raceiq/online/ui";
import { RaceIqOnlineProvider, OnlineTransportFailure, isConnect, isConnectChannel, isOnlineCommandResult, isOnlineState, receiveOnlineResponse } from "@raceiq/online/ui";
import { client } from "@/lib/rpc";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { dashboardQueryKeys } from "@raceiq/client-platform/hooks/dashboard";
import { Avatar, AvatarFallback, AvatarImage } from "@raceiq/client-ui/avatar";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { Switch } from "@raceiq/client-ui/switch";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { useTrackName } from "@raceiq/client-platform/hooks/track-queries";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { SessionTrackOutline } from "@raceiq/sessions-page/ui";
import { GameIdSchema } from "@raceiq/shared/games/ids";

function call<T>(request: Promise<Pick<Response, "status" | "json">>, validate: (value: unknown) => value is T, expected: readonly number[]): Promise<T> {
  return request.then((response) => receiveOnlineResponse(response, validate, expected), () => { throw new OnlineTransportFailure("backend_unreachable"); });
}
const commandStatuses = [200, 400, 401, 403, 404, 409, 429, 500, 503] as const;
const failureStatuses = [400, 401, 403, 404, 409, 429, 500, 503] as const;
export const raceIqOnlinePort: RaceIqOnlinePort = {
  getState: () => call(client.api.online.state.$get(), isOnlineState, [200]),
  connect: (input: ConnectInput) => call(client.api.online.connect.$post({ json: input }), isConnect, [202, ...failureStatuses]),
  cancelSignIn: (input: CancelSignInInput) => call(client.api.online.connect.cancel.$post({ json: input }), isOnlineCommandResult, commandStatuses),
  acceptConsent: (input: ConsentInput) => call(client.api.online.consent.$put({ json: input }), isOnlineCommandResult, commandStatuses),
  setPreferences: (input: PreferencesInput) => call(client.api.online.preferences.$put({ json: input }), isOnlineCommandResult, commandStatuses),
  setDisplayName: (input: DisplayNameInput) => call(client.api.online.name.$put({ json: input }), isOnlineCommandResult, commandStatuses),
  connectChannel: (input: ChannelInput) => call(client.api.online.channels.connect.$post({ json: input }), isConnectChannel, [202, ...failureStatuses]),
  cancelChannel: (input: OnlineMutationContext) => call(client.api.online.channels.cancel.$post({ json: input }), isOnlineCommandResult, commandStatuses),
  disconnectChannel: (input: ChannelInput) => call(client.api.online.channels.disconnect.$post({ json: input }), isOnlineCommandResult, commandStatuses),
  async exportAccount(input: OnlineMutationContext) {
    const response = await client.api.online.export.$post({ json: input });
    if (response.status === 200) return { ok: true, data: await response.text() };
    const result = await receiveOnlineResponse(response, isOnlineCommandResult, failureStatuses);
    if (result.ok) throw new OnlineTransportFailure("invalid_response");
    return result;
  },
  deleteAccount: (input: OnlineMutationContext) => call(client.api.online["delete-account"].$post({ json: input }), isOnlineCommandResult, commandStatuses),
  signOut: (input: OnlineMutationContext) => call(client.api.online["sign-out"].$post({ json: input }), isOnlineCommandResult, commandStatuses),
};

/** Settings has no game of its own, so each lap brings the game its track belongs to. */
function TrackGame({ gameId, children }: { gameId: string; children: ReactNode }) {
  return <GameRouteProvider value={GameIdSchema.safeParse(gameId).data ?? null}>{children}</GameRouteProvider>;
}
function LoadedTrackName({ trackId }: { trackId: string }) {
  const { data, isLoading } = useTrackName(trackId);
  return isLoading ? "…" : data || trackId;
}

export const onlineUiHost: OnlineUiHost = {
  port: raceIqOnlinePort, cacheOnlineState: true,
  authOrigin: import.meta.env.PROD ? "https://online.getraceiq.com" : null,
  m, getLocale,
  invalidateDashboard: (queryClient) => { void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.all }); },
  async getUploads(view, cursor, context, signal) {
    const response = await client.api.online.uploads.$get({ query: { view, ...(cursor ? { cursor } : {}), limit: "25", accountEpoch: context.accountEpoch, expectedRevision: String(context.expectedRevision) } }, { init: { signal } });
    if (response.status !== 200) throw new OnlineTransportFailure("backend_unreachable");
    return response.json();
  },
  async getDriverBindings(signal) {
    const response = await client.api["driver-bindings"].$get(undefined, { init: { signal } });
    if (response.status !== 200) throw new OnlineTransportFailure("backend_unreachable");
    return response.json();
  },
  async confirmDriverBinding(input) {
    const response = await client.api["driver-bindings"].$put({ json: input });
    return receiveOnlineResponse(response, isOnlineCommandResult, commandStatuses);
  },
  removeSharedLap: (input) => call(client.api.online.uploads.remove.$post({ json: input }), isOnlineCommandResult, commandStatuses),
  TrackName: ({ gameId, trackId }) => <TrackGame gameId={gameId}><LoadedTrackName trackId={trackId} /></TrackGame>,
  TrackOutline: ({ gameId, trackId, className }) => <TrackGame gameId={gameId}><SessionTrackOutline trackId={trackId} className={className} /></TrackGame>,
  Avatar, AvatarFallback, AvatarImage, Button, Input, SettingGroup, SettingRow, Switch,
};

export function OnlineHostProvider({ children, host = onlineUiHost }: { children: ReactNode; host?: OnlineUiHost }) {
  return <RaceIqOnlineProvider host={host}>{children}</RaceIqOnlineProvider>;
}

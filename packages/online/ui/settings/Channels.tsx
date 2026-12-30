import type { ChannelPlatform, OnlineCommandResult, OnlineErrorCode } from "@raceiq/online/contracts";
import { useState } from "react";
import type { IconType } from "react-icons";
import { SiKick, SiTwitch, SiYoutube } from "react-icons/si";
import { useOnlineHost, type useRaceIqOnline } from "../hooks/raceiq-online";
import { onlineErrorMessage } from "../messages";
import { PILL, SettingsCard } from "./SettingsCard";

const PLATFORMS: readonly { platform: ChannelPlatform; name: string; Icon: IconType }[] = [
  { platform: "youtube", name: "YouTube", Icon: SiYoutube },
  { platform: "twitch", name: "Twitch", Icon: SiTwitch },
  { platform: "kick", name: "Kick", Icon: SiKick },
];

export function Channels({ online, pending }: { online: ReturnType<typeof useRaceIqOnline>; pending: boolean }) {
  const { Button, SettingGroup, SettingRow, m } = useOnlineHost();
  const [failure, setFailure] = useState<{ platform: ChannelPlatform; message: string } | null>(null);
  const identity = online.state?.identity;
  if (!identity) return null;
  const { channels, connectable, channelConnection } = identity;
  const shown = PLATFORMS.filter(({ platform }) => channels[platform] || connectable.includes(platform));
  if (shown.length === 0) return null;
  const disabled = pending || !online.canMutate;

  const reasonOf = (code: OnlineErrorCode) => code === "external_open_failed" ? m.online_channel_open_failed() : onlineErrorMessage(code, m);
  async function run(platform: ChannelPlatform, command: Promise<OnlineCommandResult | undefined>) {
    setFailure(null);
    const result = await command;
    if (!result) setFailure({ platform, message: m.online_transport_error() });
    else if (!result.ok) setFailure({ platform, message: reasonOf(result.error.code) });
  }
  function failureOf(platform: ChannelPlatform): string | null {
    if (failure) return failure.platform === platform ? failure.message : null;
    return channelConnection.status === "error" && channelConnection.platform === platform ? reasonOf(channelConnection.error.code) : null;
  }

  return (
    <SettingsCard>
      <SettingGroup id="online-channels" title={m.online_channels_title()} description={m.online_channels_help()}>
        {shown.map(({ platform, name, Icon }) => {
          const channel = channels[platform];
          const waiting = channelConnection.status === "waiting" && channelConnection.platform === platform;
          const problem = failureOf(platform);
          const help = (
            <>
              <div role="status">
                {waiting ? <p>{m.online_channel_waiting()}</p> : channel
                  ? <a href={channel.url} target="_blank" rel="noopener noreferrer" className="break-words text-app-text underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-app-accent">{channel.name}</a>
                  : <p>{m.online_channel_not_connected()}</p>}
              </div>
              {problem && <p role="alert" className="text-status-danger">{problem}</p>}
            </>
          );
          return (
            <SettingRow key={platform} id={`online-channel-${platform}`} label={name} help={help}>
              {waiting && <Button variant="app-outline" className={PILL} disabled={pending} aria-label={m.online_channel_cancel_platform({ platform: name })} onClick={() => void run(platform, online.cancelChannel())}>{m.online_cancel()}</Button>}
              {!waiting && channel && <Button variant="app-outline" className={PILL} disabled={disabled} aria-label={m.online_channel_disconnect_platform({ platform: name })} onClick={() => void run(platform, online.disconnectChannel(platform))}>{m.online_channel_disconnect()}</Button>}
              {!waiting && !channel && <Button variant="app-outline" className={PILL} disabled={disabled} aria-label={m.online_channel_connect_platform({ platform: name })} onClick={() => void run(platform, online.connectChannel(platform))}><Icon aria-hidden="true" />{m.online_channel_connect()}</Button>}
            </SettingRow>
          );
        })}
      </SettingGroup>
    </SettingsCard>
  );
}

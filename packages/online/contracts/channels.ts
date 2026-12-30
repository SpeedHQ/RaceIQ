import type { ChannelPlatform } from "./index";

/** The page of each platform where a driver confirms that the channel is theirs. */
const SIGN_IN_HOSTS: Record<ChannelPlatform, string> = {
  youtube: "accounts.google.com",
  twitch: "id.twitch.tv",
  kick: "id.kick.com",
};
export const CHANNEL_PLATFORMS: readonly ChannelPlatform[] = ["youtube", "twitch", "kick"];

export function isChannelPlatform(value: unknown): value is ChannelPlatform {
  return CHANNEL_PLATFORMS.some((platform) => platform === value);
}
export function isChannelSignInUrl(url: URL, platform: ChannelPlatform): boolean {
  return url.protocol === "https:" && url.host === SIGN_IN_HOSTS[platform] && !url.username && !url.password;
}

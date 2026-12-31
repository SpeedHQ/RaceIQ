import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Avatar, AvatarFallback, AvatarImage } from "@raceiq/client-ui/avatar";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import type { OnlineUiHost } from "@raceiq/online/ui";

const waits = () => new Promise<never>(() => {});

/** RaceIQ Online that never answers, for pages that only contain it. */
export const onlineHost = {
  port: { getState: waits },
  cacheOnlineState: false,
  m, getLocale,
  getDriverBindings: waits, getUploads: waits,
  Avatar, AvatarFallback, AvatarImage, Button, Input, SettingGroup, SettingRow, Switch,
  TrackName: ({ trackId }: { trackId: string }) => trackId,
  TrackOutline: () => null,
} as unknown as OnlineUiHost;

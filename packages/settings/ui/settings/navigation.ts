import { Activity, CircleDot, Download, Gamepad2, Headphones, Info, LockKeyhole, type LucideIcon, Plug, Ruler, ShipWheel, SlidersHorizontal, Sparkles, Trophy, Volume2 } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";

export type SectionId = "general" | "online" | "speed" | "sound" | "wheel" | "games" | "connection" | "storage" | "live-engineer" | "ai" | "access" | "diagnostics" | "updates" | "about";

export const NAV_GROUPS: readonly { id: string; label: () => string; sections: readonly { id: SectionId; icon: LucideIcon }[] }[] = [
  {
    id: "app",
    label: m.settings_group_app,
    sections: [
      { id: "general", icon: SlidersHorizontal },
      { id: "speed", icon: Ruler },
      { id: "sound", icon: Volume2 },
      { id: "wheel", icon: ShipWheel },
    ],
  },
  {
    id: "racing",
    label: m.settings_group_racing,
    sections: [
      { id: "games", icon: Gamepad2 },
      { id: "connection", icon: Plug },
      { id: "storage", icon: CircleDot },
      { id: "online", icon: Trophy },
      { id: "live-engineer", icon: Headphones },
      { id: "ai", icon: Sparkles },
    ],
  },
  {
    id: "pc",
    label: m.settings_group_pc,
    sections: [
      { id: "access", icon: LockKeyhole },
      { id: "diagnostics", icon: Activity },
      { id: "updates", icon: Download },
      { id: "about", icon: Info },
    ],
  },
];

export function navLabels(): Record<SectionId, () => string> {
  return {
    general: m.label_general,
    online: m.online_settings_title,
    games: m.label_games,
    connection: m.label_connection,
    access: m.access_title,
    wheel: m.label_wheel,
    speed: m.label_units,
    sound: m.label_sound,
    "live-engineer": m.label_live_engineer,
    storage: m.settings_nav_storage,
    ai: m.label_ai_analysis,
    diagnostics: m.label_diagnostics,
    updates: m.label_updates,
    about: m.label_about,
  };
}

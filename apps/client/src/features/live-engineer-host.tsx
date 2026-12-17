import type { ReactNode } from "react";
import { LiveEngineerProvider, type LiveEngineerHost } from "@raceiq/live-engineer/ui";
import type { LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useSaveSettings, useSettings } from "@/hooks/settings";
import { client } from "@/lib/rpc";
import { m } from "@/paraglide/messages";

const voicePack: LiveEngineerHost["voicePack"] = {
  async status() {
    const response = await client.api["live-engineer"]["voice-pack"].$get();
    if (!response.ok) throw new Error(`Voice pack status failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackStatus;
  },
  async run(action) {
    const response = await client.api["live-engineer"]["voice-pack"][action].$post();
    if (!response.ok) throw new Error(`Voice pack ${action} failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackStatus;
  },
};

const tts: LiveEngineerHost["tts"] = {
  async status() {
    const response = await client.api["live-engineer"].tts.$get();
    if (!response.ok) throw new Error(`Pocket TTS status failed (${response.status})`);
    return await response.json() as Awaited<ReturnType<LiveEngineerHost["tts"]["status"]>>;
  },
  async synthesize(text, signal) {
    const response = await client.api["live-engineer"].tts.$post({ json: { text } }, { init: { signal } });
    if (!response.ok) throw new Error(`Pocket TTS synthesis failed (${response.status})`);
    return await response.arrayBuffer();
  },
};

const liveEngineerHost: LiveEngineerHost = {
  m,
  voicePack,
  tts,
  Button, Input, NativeSelect, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
  useSettings, useSaveSettings,
};

export function LiveEngineerHostProvider({ children }: { children: ReactNode }) {
  return <LiveEngineerProvider host={liveEngineerHost}>{children}</LiveEngineerProvider>;
}

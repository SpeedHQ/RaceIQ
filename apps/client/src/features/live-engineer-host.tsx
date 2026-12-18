import type { ReactNode } from "react";
import { LiveEngineerProvider, type LiveEngineerHost } from "@raceiq/live-engineer/ui";
import type { LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useSaveSettings, useSettings } from "@/hooks/settings";
import { client } from "@/lib/rpc";
import { m } from "@/paraglide/messages";
import { telemetryStore } from "@/stores/telemetry";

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

async function voiceError(response: { json(): Promise<unknown> }): Promise<Error> {
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  return new Error(typeof body?.error === "string" ? body.error : "failed");
}

const voices: LiveEngineerHost["voices"] = {
  async list() {
    const response = await client.api["live-engineer"].voices.$get();
    if (!response.ok) throw await voiceError(response);
    return await response.json() as Awaited<ReturnType<LiveEngineerHost["voices"]["list"]>>;
  },
  async upload(file, name) {
    const response = await client.api["live-engineer"].voices.$post({ form: { file, name } });
    if (!response.ok) throw await voiceError(response);
    return await response.json() as Awaited<ReturnType<LiveEngineerHost["voices"]["upload"]>>;
  },
  async select(voiceId) {
    const response = await client.api["live-engineer"].voices.selected.$put({ json: { voiceId } });
    if (!response.ok) throw await voiceError(response);
  },
  async remove(voiceId) {
    const response = await client.api["live-engineer"].voices[":voiceId"].$delete({ param: { voiceId } });
    if (!response.ok) throw await voiceError(response);
  },
};

async function testRadioVolume(volume: number) {
  const response = await client.api["live-engineer"]["radio-test"].$post({ json: { volume } });
  if (!response.ok) throw new Error(`Radio test failed (${response.status})`);
}

const subscribeRadar: LiveEngineerHost["subscribeRadar"] = (listener) => {
  let last = telemetryStore.get().telemetryFrame;
  const subscription = telemetryStore.subscribe((state) => {
    const next = state.telemetryFrame;
    if (next === last) return;
    const repeated = next && last && next.streamId === last.streamId && next.sequence === last.sequence;
    last = next;
    if (!repeated) listener(next?.context.radar ?? null);
  });
  return () => subscription.unsubscribe();
};

const liveEngineerHost: LiveEngineerHost = {
  m,
  voicePack,
  tts,
  voices,
  testRadioVolume,
  subscribeRadar,
  Button, Input, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
  useSettings, useSaveSettings,
};

export function LiveEngineerHostProvider({ children }: { children: ReactNode }) {
  return <LiveEngineerProvider host={liveEngineerHost}>{children}</LiveEngineerProvider>;
}

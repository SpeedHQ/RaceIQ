import type { ReactNode } from "react";
import { LiveEngineerProvider, type LiveEngineerHost } from "@raceiq/live-engineer/ui";
import type { LiveEngineerVoicePackCollection, LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import type { LiveEngineerEngineStatus } from "@raceiq/live-engineer-core/engine-package";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { RADIO_AUDIO_MAIN_PATH } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useOverlayHost } from "@raceiq/overlays/ui";
import { AiModelPicker, AiProviderPicker, defaultModelForProvider, modelsOrFallback, providerKeyStatus, useAiModelData } from "@raceiq/settings/ui";
import { buildWebSocketUrl, type DevWebSocketTarget } from "@/hooks/websocket-url";
import { formatBytes } from "@/lib/format-bytes";
import { client } from "@/lib/rpc";
import { m } from "@raceiq/client-platform/messages";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { voiceInputHost } from "./voice-input-host";

declare const __RACEIQ_DEV_WS_TARGET__: DevWebSocketTarget;

const voicePack: LiveEngineerHost["voicePack"] = {
  async status() {
    const response = await client.api["live-engineer"]["voice-pack"].$get();
    if (!response.ok) throw new Error(`Voice pack status failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackStatus;
  },
  async run(action, language) {
    const response = action === "install"
      ? await client.api["live-engineer"]["voice-pack"].install.$post({ json: { language } })
      : await client.api["live-engineer"]["voice-pack"].check.$post();
    if (!response.ok) throw new Error(`Voice pack ${action} failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackStatus;
  },
  async list() {
    const response = await client.api["live-engineer"]["voice-packs"].$get();
    if (!response.ok) throw new Error(`Voice pack list failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackCollection;
  },
  async checkAll() {
    const response = await client.api["live-engineer"]["voice-packs"].check.$post();
    if (!response.ok) throw new Error(`Voice pack check failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackCollection;
  },
  async updateAll() {
    const response = await client.api["live-engineer"]["voice-packs"].update.$post();
    if (!response.ok) throw new Error(`Voice pack update failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackCollection;
  },
  async remove(language) {
    const response = await client.api["live-engineer"]["voice-packs"][":language"].$delete({ param: { language } });
    if (!response.ok) throw new Error(`Voice pack remove failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackCollection;
  },
};

const engine: LiveEngineerHost["engine"] = {
  async status() {
    const response = await client.api["live-engineer"].engine.$get();
    if (!response.ok) throw new Error(`Pocket TTS engine status failed (${response.status})`);
    return await response.json() as LiveEngineerEngineStatus;
  },
  async install() {
    const response = await client.api["live-engineer"].engine.install.$post();
    if (!response.ok) throw new Error(`Pocket TTS engine install failed (${response.status})`);
    return await response.json() as LiveEngineerEngineStatus;
  },
};

const tts: LiveEngineerHost["tts"] = {
  async status() {
    const response = await client.api["live-engineer"].tts.$get();
    if (!response.ok) throw new Error(`Pocket TTS status failed (${response.status})`);
    return await response.json() as Awaited<ReturnType<LiveEngineerHost["tts"]["status"]>>;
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

const questions: LiveEngineerHost["questions"] = {
  async ask(text) {
    const { gameId } = gameStore.get();
    if (!gameId) return "no-live-session";
    const response = await client.api["race-engineer"].ask.$post({ json: { text } }, { headers: { "X-Game-Id": gameId } });
    if (!response.ok) throw new Error(`Race Engineer question failed (${response.status})`);
    return "accepted";
  },
  async cancel() {
    const response = await client.api["race-engineer"].ask.$delete();
    if (!response.ok) throw new Error(`Race Engineer cancel failed (${response.status})`);
  },
};

const aiSettings: LiveEngineerHost["aiSettings"] = {
  useKeyStatus: () => providerKeyStatus(useSettings().displaySettings),
  useAiModelData, modelsOrFallback, defaultModelForProvider, AiProviderPicker, AiModelPicker,
};

async function testRadioVolume(volume: number) {
  const response = await client.api["live-engineer"]["radio-test"].$post({ json: { volume } });
  if (!response.ok) throw new Error(`Radio test failed (${response.status})`);
}

function radioAudioUrl() {
  return buildWebSocketUrl(window.location, import.meta.env.DEV ? __RACEIQ_DEV_WS_TARGET__ : undefined).replace(/\/ws$/, RADIO_AUDIO_MAIN_PATH);
}

const liveEngineerHost: LiveEngineerHost = {
  m,
  voicePack,
  engine,
  tts,
  voices,
  testRadioVolume,
  questions,
  voiceInput: voiceInputHost,
  voiceInputUi: { m, Button, formatBytes },
  aiSettings,
  useOverlayHostStatus: () => useOverlayHost().status,
  openSettings: uiStore.actions.openSettings,
  radioAudioUrl,
  Button, Input, SearchSelect, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
  Tabs, TabsContent, TabsList, TabsTrigger,
  useSettings, useSaveSettings,
};

export function LiveEngineerHostProvider({ children }: { children: ReactNode }) {
  return <LiveEngineerProvider host={liveEngineerHost}>{children}</LiveEngineerProvider>;
}

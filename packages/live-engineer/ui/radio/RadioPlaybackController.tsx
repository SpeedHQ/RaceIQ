import { useEffect, useRef } from "react";
import { useSettings } from "../bindings";
import { useLiveEngineerVoicePackStatus } from "../voice-pack";
import { LiveEngineerAudioPlayer } from "../audio/live-engineer-audio";
import { LiveEngineerPlaybackSession } from "../audio/playback-session";
import { useLiveEngineerStore } from "../store";
import { isRadioFamilyEnabled, isVoicePackReady } from "./radio-playback-gate";

export function RadioPlaybackController() {
  const { displaySettings } = useSettings();
  const status = useLiveEngineerVoicePackStatus();
  const ready = isVoicePackReady(status);
  const sessionRef = useRef<LiveEngineerPlaybackSession | null>(null);
  const line = useLiveEngineerStore((state) => state.voiceCurrent);
  const enqueueControl = useLiveEngineerStore((state) => state.enqueueControl);
  const finishVoiceLine = useLiveEngineerStore((state) => state.finishVoiceLine);
  const setPlayback = useLiveEngineerStore((state) => state.setPlayback);
  const enabled = isRadioFamilyEnabled(line?.family, displaySettings);

  useEffect(() => {
    sessionRef.current?.invalidateAssets();
  }, [status.data?.installedVersion, status.data?.state]);

  useEffect(() => {
    sessionRef.current?.setVolume(displaySettings.radioVolume);
  }, [displaySettings.radioVolume]);

  useEffect(() => {
    if (!line) return;
    if (!enabled) {
      enqueueControl({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId: line.deliveryId, status: "muted", reason: "radio-disabled" });
      finishVoiceLine(line.deliveryId);
      return;
    }
    if (!ready) {
      enqueueControl({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId: line.deliveryId, status: "failed", reason: "asset-missing" });
      finishVoiceLine(line.deliveryId);
      setPlayback("failed");
      return;
    }
    const session = sessionRef.current ?? (sessionRef.current = new LiveEngineerPlaybackSession(new LiveEngineerAudioPlayer(), { enqueueControl, finishVoiceLine, setPlayback }));
    session.start(line, true, displaySettings.radioVolume);
    return () => session.cancel();
  }, [line, ready, enabled, status.data?.installedVersion, enqueueControl, finishVoiceLine, setPlayback]);

  useEffect(() => () => {
    sessionRef.current?.dispose();
    sessionRef.current = null;
  }, []);
  return null;
}

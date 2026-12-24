import { useEffect } from "react";
import { useLiveEngineerHost } from "../host";
import { createRadioAudioPlayer } from "./radio-audio-player";

/** Makes this page one of the clients the backend can play radio audio on. */
export function RadioAudio() {
  const { radioAudioUrl } = useLiveEngineerHost();
  useEffect(() => {
    const player = createRadioAudioPlayer({ url: radioAudioUrl(), pageProtocol: window.location.protocol });
    return () => player.dispose();
  }, [radioAudioUrl]);
  return null;
}

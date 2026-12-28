import { describe, expect, test } from "bun:test";
import { hasRaceEngineerProvider, isRadioAudioInUse } from "../../../racing/radio-callouts";

const settings = {
  radioSpotterEnabled: false,
  radioRaceEngineerEnabled: false,
  radioStationaryCalloutsEnabled: false,
  radioGameCallouts: {},
  radioQuestionAudioEnabled: true,
  radioVolume: 0.8,
  raceEngineerProvider: "",
  chatProvider: "",
};

describe("radio audio in use", () => {
  test("spoken answers alone require a configured dedicated or fallback provider", () => {
    expect(isRadioAudioInUse(settings)).toBe(false);
    expect(hasRaceEngineerProvider(settings)).toBe(false);
    expect(isRadioAudioInUse({ ...settings, raceEngineerProvider: "chatgpt-subscription" })).toBe(true);
    expect(isRadioAudioInUse({ ...settings, chatProvider: "chatgpt-subscription" })).toBe(true);
  });

  test("muted spoken answers alone do not use radio audio", () => {
    const configured = { ...settings, chatProvider: "gemini" };
    expect(isRadioAudioInUse({ ...configured, radioQuestionAudioEnabled: false })).toBe(false);
    expect(isRadioAudioInUse({ ...configured, radioVolume: 0 })).toBe(false);
  });

  test("automatic callouts use audio independently of spoken answers and provider", () => {
    expect(isRadioAudioInUse({ ...settings, radioQuestionAudioEnabled: false, radioRaceEngineerEnabled: true })).toBe(true);
    expect(isRadioAudioInUse({ ...settings, radioGameCallouts: { iracing: { spotter: true } } })).toBe(true);
  });
});

import { createElement, type Attributes, type ComponentType } from "react";
import type { OverlaysErrorResponse, OverlaysHost, OverlaysMessages, OverlaysResponseError, OverlaysRpcClient } from "../contracts";

let installedHost: OverlaysHost | null = null;

/** Binds the app services the overlay UI is composed with; call once before any overlay component renders. */
export function installOverlaysHost(host: OverlaysHost): void {
  installedHost = host;
}

export function overlaysHost(): OverlaysHost {
  if (!installedHost) throw new Error("installOverlaysHost() must run before the overlay UI is used");
  return installedHost;
}

const messageFunctions = new Map<string, (...args: unknown[]) => string>();

/** Translations resolve against the installed host on every call, so module-level references such as `m.some_key` stay valid before installation. */
export const m: OverlaysMessages = new Proxy({} as OverlaysMessages, {
  get(_target, key) {
    if (typeof key !== "string") return undefined;
    let message = messageFunctions.get(key);
    if (!message) {
      message = (...args) => (overlaysHost().m as unknown as Record<string, (...inputs: unknown[]) => string>)[key]!(...args);
      messageFunctions.set(key, message);
    }
    return message;
  },
});

export const client: OverlaysRpcClient = new Proxy({} as OverlaysRpcClient, {
  get: (_target, key) => Reflect.get(overlaysHost().client, key),
});

export function errorFromResponse(response: OverlaysErrorResponse): Promise<OverlaysResponseError> {
  return overlaysHost().errorFromResponse(response);
}

function hostComponent<P extends object>(select: (host: OverlaysHost) => ComponentType<P>): ComponentType<P> {
  return function HostComponent(props: P) {
    return createElement(select(overlaysHost()), props as P & Attributes);
  };
}

export const Button = hostComponent((host) => host.Button);
export const Input = hostComponent((host) => host.Input);
export const Switch = hostComponent((host) => host.Switch);
export const Tabs = hostComponent((host) => host.Tabs);
export const TabsList = hostComponent((host) => host.TabsList);
export const TabsTrigger = hostComponent((host) => host.TabsTrigger);
export const TabsContent = hostComponent((host) => host.TabsContent);
export const Dialog = hostComponent((host) => host.Dialog);
export const DialogContent = hostComponent((host) => host.DialogContent);
export const DialogDescription = hostComponent((host) => host.DialogDescription);
export const DialogFooter = hostComponent((host) => host.DialogFooter);
export const DialogHeader = hostComponent((host) => host.DialogHeader);
export const DialogTitle = hostComponent((host) => host.DialogTitle);
export const ContextMenu = hostComponent((host) => host.ContextMenu);
export const RaceInfo = hostComponent((host) => host.RaceInfo);
export const CarDamageDiagram = hostComponent((host) => host.CarDamageDiagram);
export const WheelCard = hostComponent((host) => host.WheelCard);
export const LiveTrackMap = hostComponent((host) => host.LiveTrackMap);
export const LapTimeChart = hostComponent((host) => host.LapTimeChart);
export const WeatherIcon = hostComponent((host) => host.WeatherIcon);

export const useTelemetryStore: OverlaysHost["useTelemetryStore"] = (selector) => overlaysHost().useTelemetryStore(selector);
export const useGameStore: OverlaysHost["useGameStore"] = (selector) => overlaysHost().useGameStore(selector);
export const useGameId: OverlaysHost["useGameId"] = () => overlaysHost().useGameId();
export const useExperimentRun: OverlaysHost["useExperimentRun"] = () => overlaysHost().useExperimentRun();
export const useConfirmExperimentRunSetup: OverlaysHost["useConfirmExperimentRunSetup"] = () => overlaysHost().useConfirmExperimentRunSetup();
export const useResumeExperimentRun: OverlaysHost["useResumeExperimentRun"] = () => overlaysHost().useResumeExperimentRun();
export const useEndExperimentRun: OverlaysHost["useEndExperimentRun"] = () => overlaysHost().useEndExperimentRun();
export const useSettings: OverlaysHost["useSettings"] = () => overlaysHost().useSettings();
export const useSaveSettings: OverlaysHost["useSaveSettings"] = () => overlaysHost().useSaveSettings();
export const useCarName: OverlaysHost["useCarName"] = (carId) => overlaysHost().useCarName(carId);
export const useTrackName: OverlaysHost["useTrackName"] = (trackId) => overlaysHost().useTrackName(trackId);
export const useTrackBoundaries: OverlaysHost["useTrackBoundaries"] = (trackId, gameId) => overlaysHost().useTrackBoundaries(trackId, gameId);
export const useTrackOutline: OverlaysHost["useTrackOutline"] = (trackId, gameId) => overlaysHost().useTrackOutline(trackId, gameId);
export const useSessions: OverlaysHost["useSessions"] = (options) => overlaysHost().useSessions(options);
export const useSessionRecap: OverlaysHost["useSessionRecap"] = (sessionId, gameId) => overlaysHost().useSessionRecap(sessionId, gameId);

export const fetchFuelBaseline: OverlaysHost["fetchFuelBaseline"] = (gameId) => overlaysHost().fetchFuelBaseline(gameId);
export const playTone: OverlaysHost["playTone"] = (frequencyHz, durationS) => overlaysHost().playTone(frequencyHz, durationS);
export const formatLapTime: OverlaysHost["formatLapTime"] = (seconds) => overlaysHost().formatLapTime(seconds);
export function overlaySampleData(): OverlaysHost["sampleData"] {
  return overlaysHost().sampleData;
}

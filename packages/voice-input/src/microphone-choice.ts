const STORAGE_KEY = "raceiq-microphone";

/** Empty for the system default. Device ids belong to one browser, so the choice stays on this computer. */
export const chosenMicrophone = (): string => localStorage.getItem(STORAGE_KEY) ?? "";

export function chooseMicrophone(deviceId: string): void {
  if (deviceId) localStorage.setItem(STORAGE_KEY, deviceId);
  else localStorage.removeItem(STORAGE_KEY);
}

export interface Microphone { id: string; label: string }

/** Windows also lists its default devices as entries of their own. Names stay empty until the driver has allowed the microphone once. */
export async function listMicrophones(): Promise<Microphone[]> {
  const devices = await navigator.mediaDevices?.enumerateDevices?.() ?? [];
  return devices
    .filter(({ kind, deviceId, label }) => kind === "audioinput" && label && deviceId !== "default" && deviceId !== "communications")
    .map(({ deviceId, label }) => ({ id: deviceId, label }));
}

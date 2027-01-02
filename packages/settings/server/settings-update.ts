import { isSameSelection, selectionApplies } from "@raceiq/shared/integrations/ai/local-reasoning";
import { ChatGptAccountError, CHATGPT_SUBSCRIPTION_ERROR_STATUS, CHATGPT_SUBSCRIPTION_PROVIDER, chatGptRecoveryMessage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { isRecordingRetentionPolicyValid } from "@raceiq/shared/platform/runtime/recording-frequency";
import { isRadioEnabledForAnyGame } from "@raceiq/shared/racing/radio-callouts";
import { setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import { loadSettings, saveSettings, PartialSettingsSchema, RUNNING_APP_VERSION, type AppSettings, type PartialScreenStandings } from "@raceiq/runtime-config/settings";
import { disableLaunchOnLogin, enableLaunchOnLogin, getLaunchOnLoginExeDir, isDesktopStartupOwned, isLaunchOnLoginSupported } from "@raceiq/runtime-config/platform/launch-on-login";
import { getStartAtLogin, setKeepRunningWhenClosed, setStartAtLogin } from "@raceiq/runtime-config/platform/desktop-window";
import { setCacheMaxBytes } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { AI_FEATURES, subscriptionCatalogFeature, type AiFeature } from "@raceiq/assistant/ai/ai-features";
import { selectedAiSettings } from "@raceiq/assistant/ai/ai-runtime";
import { getChatGptCatalog } from "@raceiq/assistant/ai/chatgpt-subscription-catalog";
import { isReasoningVerified } from "@raceiq/assistant/ai/lm-studio-reasoning";

type SettingsValues = Record<string, unknown>;

interface SettingsUpdate {
  /** The request body as sent, including keys the schema drops. */
  raw: SettingsValues;
  /** Validated values of the keys that were sent. */
  provided: SettingsValues;
}

interface Rejection {
  body: { error: string; code?: string };
  status: 400 | 403 | 409 | 503 | (typeof CHATGPT_SUBSCRIPTION_ERROR_STATUS)[keyof typeof CHATGPT_SUBSCRIPTION_ERROR_STATUS];
}

/** Values the desktop app keeps itself, apart from the settings file. */
interface DesktopPreferences {
  startAtLogin: unknown;
  keepRunningWhenClosed: unknown;
}

interface SettingsPlan {
  current: AppSettings;
  merged: AppSettings;
  provided: SettingsValues;
  desktop: DesktopPreferences;
}

interface SubscriptionAccess {
  chatGptAccounts: { bindActive(): Promise<Parameters<typeof getChatGptCatalog>[0]> } | null;
  hasDirectLocalAiAccess(): boolean;
}

interface UdpPortListener {
  readonly port: number;
  restart(port: number): Promise<void>;
}

interface SubscriptionSelection {
  feature: AiFeature;
  model: string;
}

const subscriptionFeatures = ["analysis", "chat", "autoTune", "driverProfile", "raceEngineer", "paintShop"] as const satisfies readonly AiFeature[];

const LOCAL_SESSION_REQUIRED: Rejection = { body: { code: "forbidden", error: "Use the local RaceIQ desktop session." }, status: 403 };

export function parseSettingsUpdate(body: unknown): SettingsUpdate | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const parsed = PartialSettingsSchema.safeParse(body);
  if (!parsed.success) return null;
  const raw = body as SettingsValues;
  const values: SettingsValues = parsed.data;
  // Only merge keys explicitly sent in the request body (Zod partial applies defaults for missing fields)
  const provided: SettingsValues = {};
  for (const key of Object.keys(raw)) {
    if (key in values) provided[key] = values[key];
  }
  return { raw, provided };
}

/** Checks the whole update and changes nothing; the first failed check is the answer. */
export async function planSettingsUpdate(
  { raw, provided: sent }: SettingsUpdate,
  { isTrustedRequest, ...access }: SubscriptionAccess & { isTrustedRequest(): boolean },
): Promise<SettingsPlan | { rejection: Rejection }> {
  const current = loadSettings();
  const { provided, desktop } = separateDesktopPreferences(sent);
  const ownershipRejection = protectedPathRejection(raw, current, isTrustedRequest) ?? desktopRejection(provided, desktop);
  if (ownershipRejection) return { rejection: ownershipRejection };
  const merged = mergeSettings(current, provided);
  const rejection = reasoningRejection(merged, current)
    ?? await subscriptionRejection(changedSubscriptions(merged, current), access)
    ?? retentionRejection(merged);
  return rejection ? { rejection } : { current, merged, provided, desktop };
}

/** Saves last, so a failed port change or start-at-login change leaves the settings file as it was. */
export async function applySettingsPlan(
  { current, merged, provided, desktop }: SettingsPlan,
  { udpListener, checkAutomaticLiveEngineerVoicePackUpdate }: { udpListener: UdpPortListener; checkAutomaticLiveEngineerVoicePackUpdate(): Promise<unknown> },
): Promise<void> {
  await applyServerSettings(merged, udpListener);
  applyDesktopPreferences(desktop);
  if ("launchOnLogin" in provided) applyLaunchOnLogin(merged.launchOnLogin);
  saveSettings(merged);
  setRecordingFrequencyHz(merged.recordingFrequencyHz);
  const audioJustEnabled = !isRadioEnabledForAnyGame(current) && isRadioEnabledForAnyGame(merged);
  if (audioJustEnabled) void checkAutomaticLiveEngineerVoicePackUpdate().catch(() => {});
  if (provided.onboardingComplete) {
    wsManager.broadcastNotification({ type: "onboarding_complete" });
  }
}

function separateDesktopPreferences(sent: SettingsValues): { provided: SettingsValues; desktop: DesktopPreferences } {
  const { keepRunningWhenClosed, ...provided } = sent;
  const startAtLogin = getStartAtLogin() === undefined ? undefined : provided.launchOnLogin;
  if (startAtLogin !== undefined) delete provided.launchOnLogin;
  return { provided, desktop: { startAtLogin, keepRunningWhenClosed } };
}

function protectedPathRejection(raw: SettingsValues, current: AppSettings, isTrustedRequest: () => boolean): Rejection | null {
  const changes = (key: "recordingDirectory" | "pocketTtsPath") => Object.hasOwn(raw, key) && raw[key] !== current[key];
  if (changes("recordingDirectory")) {
    return { body: { error: "Use recording folder relocation", code: "RELOCATION_REQUIRED" }, status: 409 };
  }
  return changes("pocketTtsPath") && !isTrustedRequest() ? LOCAL_SESSION_REQUIRED : null;
}

function desktopRejection(provided: SettingsValues, { keepRunningWhenClosed }: DesktopPreferences): Rejection | null {
  if (provided.launchOnLogin === true && isDesktopStartupOwned()) {
    return { body: { error: "Backend launch on login is not supported", code: "LAUNCH_ON_LOGIN_UNSUPPORTED" }, status: 409 };
  }
  if (keepRunningWhenClosed !== undefined && !isDesktopStartupOwned()) {
    return { body: { error: "Keep running when closed is only available in the desktop app", code: "KEEP_RUNNING_UNSUPPORTED" }, status: 409 };
  }
  return null;
}

function mergeScreenStandings(current: AppSettings["screenStandings"], update: PartialScreenStandings): AppSettings["screenStandings"] {
  return {
    "fm-2023": { ...current["fm-2023"], ...update["fm-2023"] },
    "ac-evo": { ...current["ac-evo"], ...update["ac-evo"] },
  };
}

function mergeSettings(current: AppSettings, { screenStandings, ...provided }: SettingsValues): AppSettings {
  const merged: AppSettings = { ...current, ...provided };
  if (screenStandings) merged.screenStandings = mergeScreenStandings(current.screenStandings, screenStandings as PartialScreenStandings);
  if (provided.onboardingComplete === true) merged.setupVersion = RUNNING_APP_VERSION;
  clearOutdatedReasoning(merged);
  return merged;
}

/** Drop thinking choices that belong to another provider, server or model, so no caller has to clear them. */
function clearOutdatedReasoning(settings: AppSettings): void {
  for (const feature of ["analysis", "chat"] as const) {
    const { localReasoningSetting } = AI_FEATURES[feature];
    if (!localReasoningSetting) continue;
    const { provider, model } = selectedAiSettings(settings, feature);
    if (provider !== "openai-compatible" || !selectionApplies(settings[localReasoningSetting], settings.localEndpoint, model.trim())) {
      settings[localReasoningSetting] = null;
    }
  }
}

function hasUnverifiedReasoning(next: AppSettings, current: AppSettings): boolean {
  return (["aiLocalReasoning", "chatLocalReasoning"] as const).some((setting) => {
    const selection = next[setting];
    return selection !== null && !isSameSelection(selection, current[setting]) && !isReasoningVerified(selection);
  });
}

function reasoningRejection(merged: AppSettings, current: AppSettings): Rejection | null {
  if (!hasUnverifiedReasoning(merged, current)) return null;
  return { body: { code: "reasoning_not_verified", error: "Choose the thinking option again so RaceIQ can check it." }, status: 409 };
}

function changedSubscriptions(merged: AppSettings, current: AppSettings): SubscriptionSelection[] {
  const enablesProfile = merged.driverProfileBackgroundEnabled && !current.driverProfileBackgroundEnabled;
  return subscriptionFeatures.flatMap((feature) => {
    const next = selectedAiSettings(merged, feature);
    if (next.provider !== CHATGPT_SUBSCRIPTION_PROVIDER) return [];
    const prev = selectedAiSettings(current, feature);
    const isChanged = next.provider !== prev.provider || next.model !== prev.model;
    return isChanged || (feature === "driverProfile" && enablesProfile) ? [{ feature, model: next.model }] : [];
  });
}

async function subscriptionRejection(selections: SubscriptionSelection[], { chatGptAccounts, hasDirectLocalAiAccess }: SubscriptionAccess): Promise<Rejection | null> {
  if (!selections.length) return null;
  if (!hasDirectLocalAiAccess()) return LOCAL_SESSION_REQUIRED;
  if (!chatGptAccounts) return { body: { code: "unavailable", error: "ChatGPT is not available on this installation." }, status: 503 };
  try {
    const catalog = await getChatGptCatalog(await chatGptAccounts.bindActive());
    const isAvailable = ({ feature, model }: SubscriptionSelection) =>
      catalog.some((entry) => entry.id === model && entry.features.includes(subscriptionCatalogFeature(feature)));
    if (selections.every(isAvailable)) return null;
    return { body: { code: "model_unavailable", error: "Choose an available ChatGPT model in Settings." }, status: 409 };
  } catch (error) {
    const code = error instanceof ChatGptAccountError ? error.code : "upstream_unavailable";
    return {
      body: { code, error: chatGptRecoveryMessage(error) ?? "ChatGPT did not complete the request. Try again." },
      status: CHATGPT_SUBSCRIPTION_ERROR_STATUS[code],
    };
  }
}

function retentionRejection(merged: AppSettings): Rejection | null {
  if (isRecordingRetentionPolicyValid(merged)) return null;
  return {
    body: { code: "INVALID_RETENTION_POLICY", error: "Automatic deletion must be scheduled after automatic downsampling." },
    status: 400,
  };
}

async function applyServerSettings(merged: AppSettings, udpListener: UdpPortListener): Promise<void> {
  if (merged.udpPort !== udpListener.port) {
    await udpListener.restart(merged.udpPort);
  }
  if (merged.wsRefreshRate) {
    wsManager.setRefreshRate(merged.wsRefreshRate);
  }
  if (typeof merged.cacheMaxMB === "number") {
    setCacheMaxBytes(merged.cacheMaxMB * 1024 * 1024);
  }
}

function applyDesktopPreferences({ keepRunningWhenClosed, startAtLogin }: DesktopPreferences): void {
  if (typeof keepRunningWhenClosed === "boolean") setKeepRunningWhenClosed(keepRunningWhenClosed);
  if (typeof startAtLogin === "boolean") setStartAtLogin(startAtLogin);
}

function applyLaunchOnLogin(isEnabled: boolean): void {
  if (!isLaunchOnLoginSupported()) return;
  if (isEnabled) enableLaunchOnLogin(getLaunchOnLoginExeDir());
  else disableLaunchOnLogin();
}

import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { OnlineChoiceStep, OnlineStep, useRaceIqOnline } from "@raceiq/online/ui";
import { useIsMutating } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SiDiscord } from "react-icons/si";
import type { ZeroArgMessageKey } from "../../contracts";
import { AccessSetupForm, Button, LiveEngineerPackageStep, RecordingLayoutMigration, useDashboardAuth, useLiveEngineerVoicePackOnboarding, useRecordingDirectoryStatus, useRecordingLayoutMigration, useSaveSettings, useTelemetryStore } from "../bindings";
import { useSettingsHost } from "../host";
import { CommunityStep } from "./steps/CommunityStep";
import { ProfileStep, type ProfileStepHandle } from "./steps/ProfileStep";
import { RecordingStep } from "./steps/RecordingStep";
import { SoundStep } from "./steps/SoundStep";
import { StartupStep } from "./steps/StartupStep";
import { StorageStep } from "./steps/StorageStep";
import { UnitsStep } from "./steps/UnitsStep";
import { WelcomeStep } from "./steps/WelcomeStep";
import { WheelStep } from "./steps/WheelStep";

const MODAL_STEPS = [
  { id: "welcome", label: "step_welcome" },
  { id: "account", label: "ob_online_choice_title" },
  { id: "online-permissions", label: "online_onboarding_title" },
  { id: "profile", label: "step_profile" },
  { id: "wheel", label: "label_wheel", Component: WheelStep },
  { id: "units", label: "label_units", Component: UnitsStep },
  { id: "sound", label: "label_sound", Component: SoundStep },
  { id: "live-engineer", label: "label_live_engineer", Component: LiveEngineerPackageStep },
  { id: "startup", label: "step_startup", Component: StartupStep },
  { id: "recording", label: "step_recording", Component: RecordingStep },
  { id: "storage", label: "label_storage", Component: StorageStep },
  { id: "community", label: "step_community", Component: CommunityStep },
] as const satisfies readonly { id: string; label: ZeroArgMessageKey; Component?: ComponentType }[];

export const ONBOARDING_STEP_IDS = MODAL_STEPS.map(({ id }) => id);

export function OnboardingModal({ onClose, onComplete, initialStep = 0, initialStepId }: { onClose?: () => void; onComplete?: () => Promise<void>; initialStep?: number; initialStepId?: string } = {}) {
  const { accessErrorMessage, client, getLocale, m, queryKeys } = useSettingsHost();
  const liveEngineerEnabled = useFeatureFlag("liveSpotterEngineer");
  const steps = MODAL_STEPS.filter(({ id }) => id !== "live-engineer" || liveEngineerEnabled);
  const { status, refresh } = useDashboardAuth();
  const [stepId, setActiveStepId] = useState(() => initialStepId && steps.some(({ id }) => id === initialStepId) ? initialStepId : initialStep === 1 ? "account" : "welcome");
  const [choice, setChoice] = useState<"welcome" | "discord" | "offline">(() => status.method === "discord" ? "discord" : "welcome");
  const setStepId = (id: string) => {
    setActiveStepId(id);
    const url = new URL(window.location.href);
    url.pathname = "/onboarding";
    url.searchParams.set("welcome", "true");
    url.searchParams.set("step", id);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const [accessFooter, setAccessFooter] = useState<HTMLSpanElement | null>(null);
  const [cancelError, setCancelError] = useState("");
  const profileHandle = useRef<ProfileStepHandle | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const onlineFlow = stepId === "online-permissions" || (stepId === "profile" && choice === "discord");
  const online = useRaceIqOnline({ enabled: onlineFlow });
  const stepStripRef = useRef<HTMLDivElement>(null);
  const activeStepRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const strip = stepStripRef.current;
    const activeStep = activeStepRef.current;
    if (!strip || !activeStep) return;

    const keepActiveStepVisible = () => {
      const stripBounds = strip.getBoundingClientRect();
      const stepBounds = activeStep.getBoundingClientRect();
      const offset = stepBounds.left < stripBounds.left
        ? stepBounds.left - stripBounds.left
        : Math.max(0, stepBounds.right - stripBounds.right);
      if (offset) strip.scrollBy({ left: offset, behavior: "instant" });
    };

    keepActiveStepVisible();
    const observer = new ResizeObserver(keepActiveStepVisible);
    observer.observe(strip);
    observer.observe(activeStep);
    return () => observer.disconnect();
  }, [stepId]);
  const saveSettings = useSaveSettings();
  const storageStatus = useRecordingDirectoryStatus();
  const isMovePending = useIsMutating({ mutationKey: queryKeys.recordingDirectoryMove }) > 0;
  const layoutMigration = useRecordingLayoutMigration();
  const isLayoutPending = useIsMutating({ mutationKey: queryKeys.recordingLayoutMigrationStart }) > 0;
  const isSelectPending = useIsMutating({ mutationKey: queryKeys.recordingDirectorySelect }) > 0;
  const layoutNeedsAttention = (layoutMigration.data?.fileCount ?? 0) > 0 || layoutMigration.data?.progress.status === "partial" || layoutMigration.data?.progress.status === "error";
  const layoutBusy = layoutNeedsAttention || layoutMigration.data?.progress.status === "running" || Boolean(layoutMigration.data?.destinationDirectory && layoutMigration.data.progress.status !== "success") || isLayoutPending;
  const storageBusy = isMovePending || isLayoutPending || isSelectPending || storageStatus.data?.state === "moving" || layoutBusy;
  const packageStep = stepId === "live-engineer";
  const packageStatus = useLiveEngineerVoicePackOnboarding(packageStep);
  const navigationBusy = storageBusy || packageStatus.busy || profileSaving;
  const packetsPerSec = useTelemetryStore((s) => s.packetsPerSec);
  const udpPps = useTelemetryStore((s) => s.udpPps);
  const lastUdpAt = useTelemetryStore((s) => s.lastUdpAt);
  const receiving = udpPps > 0 || packetsPerSec > 0 || lastUdpAt > 0;
  const step = steps.findIndex(({ id }) => id === stepId);
  const current = steps[step]!;
  const StepComponent = "Component" in current ? current.Component : undefined;
  const progressSteps = steps.filter(({ id }) => id !== "welcome" && id !== "account" && (choice === "discord" || id !== "online-permissions"));
  const activeProgressIndex = progressSteps.findIndex(({ id }) => id === stepId);
  async function navigateTo(id: string) {
    const targetIndex = progressSteps.findIndex((item) => item.id === id);
    if (stepId === "profile" && targetIndex > activeProgressIndex && !(await profileHandle.current?.save())) return;
    setStepId(id);
  }
  function setProfileHandle(handle: ProfileStepHandle | null) { profileHandle.current = handle; }
  useEffect(() => {
    if (status.pending && stepId !== "welcome" && stepId !== "account") setStepId("account");
  }, [status.pending, stepId]);
  useEffect(() => {
    if (stepId === "online-permissions" && online.state) setCancelError(online.state.connection.status !== "connected" ? m.online_transport_error() : "");
  }, [online.state?.connection.status, stepId]);
  const [discordStarting, setDiscordStarting] = useState(false);
  async function chooseDiscord() {
    setCancelError("");
    setDiscordStarting(true);
    try {
      const response = await client.api.auth.discord.start.$post({ json: { language: getLocale() } });
      const body = await response.json();
      if (!response.ok || !("authorizationUrl" in body)) {
        throw new Error("error" in body && typeof body.error === "string" ? body.error : "request_failed");
      }
      window.location.assign(body.authorizationUrl);
    } catch (failure) {
      setCancelError(accessErrorMessage(failure, m.access_unavailable));
    } finally {
      setDiscordStarting(false);
    }
  }
  function chooseOffline() {
    setCancelError("");
    setChoice("offline");
    setStepId("profile");
  }
  function finishPermissions() {
    setStepId("profile");
  }
  async function handleFinish() {
    if (onClose) onClose();
    else {
      await saveSettings.mutateAsync({ onboardingComplete: true });
      await onComplete?.();
    }
  }
  return (
    <div className="@container/onboarding fixed inset-0 z-50 flex items-center justify-center bg-app-bg p-4">
      <div className="flex h-auto max-h-[calc(100vh-2rem)] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-app-border bg-app-surface shadow-2xl">
        {stepId !== "welcome" && stepId !== "account" && <div className="shrink-0 px-4 pb-4 pt-4 @3xl/onboarding:px-6 @3xl/onboarding:pt-6">
          <h1 className="text-app-heading font-semibold text-app-text @3xl/onboarding:text-app-title">{m.ob_configure_title()}</h1>
          <div ref={stepStripRef} className="mt-4 flex items-center gap-2 overflow-x-auto pb-1">
            {progressSteps.map((item, index) => {
              const isCurrent = item.id === stepId;
              const isComplete = index < activeProgressIndex;
              return <div key={item.id} className="flex shrink-0 items-center gap-2">
                <div ref={isCurrent ? activeStepRef : undefined} aria-current={isCurrent ? "step" : undefined} className={`flex items-center gap-1.5 whitespace-nowrap text-xs font-medium ${isCurrent ? "text-app-accent" : isComplete ? "text-app-text-secondary" : "text-app-text-muted/50"}`}>
                  <span className={`flex h-6 w-6 items-center justify-center rounded-full border text-xs font-semibold ${isCurrent ? "border-app-accent bg-app-accent/15 text-app-accent" : isComplete ? "border-status-success bg-status-success/15 text-status-success" : "border-app-border bg-app-surface-alt text-app-text-muted/50"}`}>{isComplete ? <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg> : index + 1}</span>
                  {m[item.label]()}
                </div>
                {index < progressSteps.length - 1 && <div className={`h-px w-8 ${isComplete ? "bg-status-success/50" : "bg-app-border"}`} />}
              </div>;
            })}
          </div>
        </div>}
        <div className="min-h-[280px] flex-1 overflow-y-auto border-t border-app-border px-4 py-5 @3xl/onboarding:px-6">
          {stepId === "welcome" ? <WelcomeStep setup={status.pending} />
            : stepId === "account" ? <div className="flex flex-col gap-5">
              {status.method === "discord"
                ? <p className="text-sm text-app-text-secondary">{m.ob_online_choice_online_desc()}</p>
                : <OnlineChoiceStep selected={choice === "welcome" ? null : choice} onSelect={setChoice} />}
              {choice === "offline" && status.pending && status.method !== "discord" && <div className="flex flex-col gap-4">
                {status.pending && <p>{status.upgrade ? m.access_upgrade() : m.access_setup_description()}</p>}
                <AccessSetupForm setup protectedAccess={status.protected} overridden={status.overrides.includes("SERVER_PASSWORD")} language={getLocale()} submitContainer={accessFooter} onComplete={async () => {
                  await refresh();
                  setStepId("profile");
                }} />
              </div>}
              {cancelError && <p role="alert" className="text-sm text-status-danger">{cancelError}</p>}
            </div>
              : stepId === "online-permissions" ? online.state?.connection.status === "connected"
                ? <OnlineStep stage="permissions" onComplete={finishPermissions} onSkip={() => void chooseOffline()} />
                : <div className="flex flex-col gap-3" role="alert">
                  <p className="text-sm text-status-danger">{online.state ? m.online_transport_error() : m.online_loading()}</p>
                  {online.state && <Button variant="outline" onClick={() => void online.refresh()}>{m.online_retry()}</Button>}
                  <Button variant="outline" onClick={chooseOffline}>{m.ob_continue_offline()}</Button>
                </div>
                  : stepId === "profile" ? <ProfileStep onlineIntent={choice === "discord"} onlineState={online.state} canMutate={online.canMutate} setDisplayName={online.setDisplayName} handleRef={setProfileHandle} onSavingChange={setProfileSaving} />
                    : StepComponent ? <StepComponent /> : null}
          {layoutBusy && stepId !== "storage" && <div className="mt-4"><RecordingLayoutMigration compact /></div>}
        </div>
        {stepId === "welcome" && <footer className="flex shrink-0 justify-end border-t border-app-border bg-app-surface-alt/30 px-4 py-4 @3xl/onboarding:px-6">
          <Button className="min-h-11 w-full sm:w-auto" variant="app-primary" disabled={storageBusy} onClick={() => setStepId("account")}>{m.common_get_started()}</Button>
        </footer>}
        {stepId === "account" && <footer className="flex shrink-0 flex-col gap-3 border-t border-app-border bg-app-surface-alt/30 px-4 py-4 sm:flex-row sm:items-center sm:justify-between @3xl/onboarding:px-6">
          <Button className="min-h-11 self-start" variant="outline" onClick={() => setStepId("welcome")}>{m.common_back()}</Button>
          <div className="flex items-center gap-2">
            {choice === "offline" && status.pending && status.method !== "discord" && <span ref={setAccessFooter} />}
            {status.method === "discord" && <Button className="min-h-11" variant="app-primary" disabled={storageBusy} onClick={() => setStepId("profile")}>{m.common_next()}</Button>}
            {status.method !== "discord" && choice === "discord" && <Button className="min-h-11" variant="app-primary" disabled={discordStarting || storageBusy} onClick={() => void chooseDiscord()}><SiDiscord aria-hidden="true" />{discordStarting ? m.common_loading() : m.ob_continue_discord()}</Button>}
            {status.method !== "discord" && choice === "offline" && !status.pending && <Button className="min-h-11" variant="app-primary" disabled={storageBusy} onClick={() => setStepId("profile")}>{m.ob_continue_offline()}</Button>}
          </div>
        </footer>}
        {stepId !== "welcome" && stepId !== "account" && stepId !== "online-permissions" && <div data-slot="onboarding-footer" className="flex shrink-0 items-center justify-end border-t border-app-border bg-app-surface-alt/30 px-4 py-4 @3xl/onboarding:px-6">
          <div className="flex items-center gap-2">
            {step > 0 && <Button variant="outline" size="sm" disabled={navigationBusy} onClick={() => void navigateTo(progressSteps[activeProgressIndex - 1]?.id ?? "account")}>{m.common_back()}</Button>}
            {step < steps.length - 1
              ? <Button variant="app-primary" size="sm" disabled={navigationBusy || (stepId === "profile" && choice === "discord" && !online.canMutate)} onClick={() => void navigateTo(progressSteps[activeProgressIndex + 1]!.id)}>{profileSaving ? m.ob_profile_saving() : packageStep && !packageStatus.ready ? m.live_engineer_package_skip() : m.common_next()}</Button>
              : <Button size="sm" variant={receiving ? "default" : "outline"} onClick={handleFinish} disabled={saveSettings.isPending || storageBusy}>{receiving ? m.common_finish() : m.common_next()}</Button>}
          </div>
        </div>}
      </div>
    </div>
  );
}

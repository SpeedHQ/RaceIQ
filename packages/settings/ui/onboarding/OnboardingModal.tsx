import { LogIn } from "lucide-react";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { RecordingLayoutMigration } from "../storage/RecordingLayoutMigration";
import { useRecordingDirectoryStatus, useRecordingLayoutMigration } from "../storage/recording-storage";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useUiStore } from "@raceiq/client-platform/stores/ui";
import { useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { useLiveEngineerVoicePackOnboarding, useLiveEngineerVoicePackStatus } from "@raceiq/live-engineer/ui";
import { ExampleBoard, OnlineStep, isDesktopApp, onlineErrorMessage, useRaceIqOnline } from "@raceiq/online/ui";
import type { ComponentType } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { startDiscordSignIn } from "../rpc";
import { accessErrorMessage } from "../security/AccessSetupForm";
import { PackProgress } from "./PackProgress";
import { StepFrame } from "./StepFrame";
import { StepFrameContext } from "./step-frame-context";
import { AccessStep, type AccessChoice } from "./steps/AccessStep";
import { FinishStep } from "./steps/FinishStep";
import { GamesStep } from "./steps/GamesStep";
import { ProfileStep, type ProfileStepHandle } from "./steps/ProfileStep";
import { RaceEngineerStep } from "./steps/RaceEngineerStep";
import { RecordingStep } from "./steps/RecordingStep";
import { SoundStep } from "./steps/SoundStep";
import { StartupStep } from "./steps/StartupStep";
import { StorageStep } from "./steps/StorageStep";
import { UnitsStep } from "./steps/UnitsStep";
import { WelcomeStep, type WelcomeSceneComponent } from "./steps/WelcomeStep";
import { WheelStep } from "./steps/WheelStep";
import { useGameChoice } from "./useGameChoice";
import { WizardButton } from "./WizardButton";

/** The steps after the welcome screen, which is step 0. */
const QUESTIONS = [
  { id: "account", Component: null },
  { id: "online-permissions", Component: null },
  { id: "profile", Component: null },
  { id: "games", Component: null },
  { id: "wheel", Component: WheelStep },
  { id: "units", Component: UnitsStep },
  { id: "sound", Component: SoundStep },
  { id: "live-engineer", Component: RaceEngineerStep },
  { id: "startup", Component: StartupStep },
  { id: "recording", Component: RecordingStep },
  { id: "storage", Component: StorageStep },
  { id: "finish", Component: FinishStep },
] as const satisfies readonly { id: string; Component: ComponentType | null }[];

export const ONBOARDING_STEP_IDS: readonly string[] = ["welcome", ...QUESTIONS.map(({ id }) => id)];

/** Keeps the address on the shown step, so signing in and a reload come back to it. */
function showStepInAddress(id: string) {
  const url = new URL(window.location.href);
  url.pathname = "/onboarding";
  url.searchParams.set("welcome", "true");
  url.searchParams.set("step", id);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

function keepsLocked(migration: ReturnType<typeof useRecordingLayoutMigration>["data"]): boolean {
  if (!migration) return false;
  const { fileCount, destinationDirectory, progress: { status } } = migration;
  if (fileCount > 0 || status === "partial" || status === "error" || status === "running") return true;
  return Boolean(destinationDirectory) && status !== "success";
}

/**
 * Back and Next stay locked while files move, a folder is chosen, or old recordings must move first. A returning driver
 * already uses RaceIQ, so recordings that still must move only show the notice.
 */
function useStorageLock(returning: boolean) {
  const storageStatus = useRecordingDirectoryStatus();
  const isMovePending = useIsMutating({ mutationKey: queryKeys.recordingDirectoryMove }) > 0;
  const layoutMigration = useRecordingLayoutMigration();
  const isLayoutPending = useIsMutating({ mutationKey: queryKeys.recordingLayoutMigrationStart }) > 0;
  const isSelectPending = useIsMutating({ mutationKey: queryKeys.recordingDirectorySelect }) > 0;
  const needsLayout = isLayoutPending || keepsLocked(layoutMigration.data);
  const layoutBusy = returning ? isLayoutPending || layoutMigration.data?.progress.status === "running" : needsLayout;
  return { needsLayout, storageBusy: isMovePending || isSelectPending || storageStatus.data?.state === "moving" || layoutBusy };
}

/** On the voice pack step, Next is locked during a download, and skips the pack when nothing uses it. */
function useVoicePackStep(active: boolean) {
  const { displaySettings } = useSettings({ enabled: false });
  const { busy } = useLiveEngineerVoicePackOnboarding(active);
  const installedPack = useLiveEngineerVoicePackStatus(active).data?.installedVersion;
  return { packageBusy: busy, skipsPackage: active && !installedPack && !displaySettings.radioRaceEngineerEnabled && !displaySettings.radioSpotterEnabled };
}

function PermissionsStep({ online, onComplete, onContinueOffline }: { online: ReturnType<typeof useRaceIqOnline>; onComplete: () => void; onContinueOffline: () => void }) {
  const connection = online.state?.connection;
  const account = connection?.status === "connected" ? connection.account : null;
  return (
    <StepFrame
      title={account ? m.online_connected_as({ name: account.displayName }) : m.online_onboarding_title()}
      previewTitle={m.online_example_board_title()}
      example
      preview={<ExampleBoard />}
    >
      {account ? <OnlineStep onComplete={onComplete} onSkip={onContinueOffline} /> : (
        <div className="space-y-4.5">
          {online.state ? <p role="alert" className="text-app-subtext text-status-danger">{connection?.status === "error" ? onlineErrorMessage(connection.error.code, m) : m.online_transport_error()}</p> : <p role="status" className="text-app-subtext text-app-text-secondary">{m.online_loading()}</p>}
          <div className="flex flex-wrap gap-3.5">
            {online.state && <WizardButton onClick={() => void online.refresh()}>{m.online_retry()}</WizardButton>}
            <WizardButton onClick={onContinueOffline}>{m.ob_continue_offline()}</WizardButton>
          </div>
        </div>
      )}
    </StepFrame>
  );
}

export function OnboardingModal({ onComplete, initialStep = 0, initialStepId, welcomeScene }: { onComplete?: () => Promise<void>; initialStep?: number; /** Wins over `initialStep` when that step is shown. */ initialStepId?: string; /** Drawn behind the welcome text; `area` is where its subject must stay. */ welcomeScene?: WelcomeSceneComponent } = {}) {
  // The route keeps the wizard mounted when the language changes, so it renders its text again itself.
  useUiStore((state) => state.uiLocale);
  const liveEngineerEnabled = useFeatureFlag("liveSpotterEngineer");
  const offersOnline = useFeatureFlag("leaderboard");
  const router = useRouter();
  const { status } = useDashboardAuth();
  const returning = status.onboardingComplete && status.setupDue;
  const [choice, setChoice] = useState<AccessChoice | null>(() => {
    if (!offersOnline) return "offline";
    return status.method === "discord" ? "discord" : null;
  });
  // A signed-in driver already has a name: the display name of the account.
  const isSignedIn = offersOnline && (choice === "discord" || status.method === "discord");
  const questionsFor = (withPermissions: boolean) => QUESTIONS.filter(({ id }) =>
    (id !== "live-engineer" || liveEngineerEnabled) && (id !== "online-permissions" || (offersOnline && withPermissions)) && (id !== "profile" || !isSignedIn));
  const [stepId, setStepId] = useState<string>(() => {
    if (initialStepId === "welcome" || questionsFor(true).some(({ id }) => id === initialStepId)) return initialStepId!;
    return questionsFor(false)[initialStep - 1]?.id ?? "welcome";
  });
  const questions = questionsFor(choice === "discord" || stepId === "online-permissions");
  const step = questions.findIndex(({ id }) => id === stepId) + 1;
  const question = step > 0 ? questions[step - 1] : undefined;
  const questionId = question?.id;
  function goTo(id: string) {
    setStepId(id);
    showStepInAddress(id);
  }
  useEffect(() => {
    if (status.pending && stepId !== "welcome" && stepId !== "account") goTo("account");
  }, [status.pending, stepId]);
  const [submitContainer, setSubmitContainer] = useState<HTMLSpanElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(stepId);
  useEffect(() => {
    if (shownStep.current === stepId) return;
    shownStep.current = stepId;
    titleRef.current?.focus({ preventScroll: true });
  }, [stepId]);
  const isProfileStep = stepId === "profile";
  const profile = useRef<ProfileStepHandle | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const online = useRaceIqOnline({ enabled: stepId === "online-permissions" });
  const [signInError, setSignInError] = useState("");
  const [signInStarting, setSignInStarting] = useState(false);
  const saveSettings = useSaveSettings();
  const { needsLayout, storageBusy } = useStorageLock(returning);
  const { packageBusy, skipsPackage } = useVoicePackStep(questionId === "live-engineer");
  const isGamesStep = questionId === "games";
  const gameChoice = useGameChoice(isGamesStep);
  const navigationBusy = storageBusy || packageBusy || gameChoice.saving || profileSaving;
  const afterGames = step > questions.findIndex(({ id }) => id === "games") + 1;
  const nextBlocked = navigationBusy || (isGamesStep && gameChoice.detecting && !gameChoice.games.some(({ chosen }) => chosen));
  const next = () => goTo(questions[step]!.id);
  const back = () => goTo(questions[step - 2]?.id ?? "welcome");
  async function saveAndContinue() {
    if (isGamesStep && !(await gameChoice.save())) return;
    if (isProfileStep && !(await profile.current?.save())) return;
    next();
  }
  async function signInWithDiscord() {
    setSignInError("");
    setSignInStarting(true);
    try {
      const authorizationUrl = await startDiscordSignIn(getLocale());
      if (!isDesktopApp()) return window.location.assign(authorizationUrl);
      window.open(authorizationUrl, "_blank");
      await router.navigate({ href: "/login?discord=complete" });
    } catch (failure) {
      setSignInError(accessErrorMessage(failure, m.access_unavailable));
    } finally {
      setSignInStarting(false);
    }
  }
  function continueOffline() {
    setSignInError("");
    setChoice("offline");
    next();
  }
  function finish() {
    saveSettings.mutate({ onboardingComplete: true }, { onSuccess: () => { void onComplete?.(); } });
  }
  function accessButton() {
    if (status.method === "discord") return <WizardButton look="primary" disabled={navigationBusy} onClick={() => goTo(isSignedIn ? "games" : "profile")}>{m.common_next()}</WizardButton>;
    if (choice === "discord") {
      return (
        <WizardButton look="primary" disabled={signInStarting || navigationBusy} onClick={() => void signInWithDiscord()}>
          <LogIn aria-hidden="true" />{signInStarting ? m.common_loading() : m.online_connect()}
        </WizardButton>
      );
    }
    if (choice === null) return <WizardButton look="primary" disabled>{m.common_next()}</WizardButton>;
    if (status.pending) return <span ref={setSubmitContainer} />;
    return <WizardButton look="primary" disabled={navigationBusy} onClick={next}>{offersOnline ? m.ob_continue_offline() : m.common_next()}</WizardButton>;
  }
  function nextLabel() {
    if (profileSaving) return m.ob_profile_saving();
    return skipsPackage ? m.live_engineer_package_skip() : m.common_next();
  }
  function continueButton() {
    if (questionId === "account") return accessButton();
    if (questionId === "finish") return <WizardButton look="primary" onClick={finish} disabled={saveSettings.isPending || storageBusy}>{m.common_finish()}</WizardButton>;
    return <WizardButton look="primary" disabled={nextBlocked} onClick={() => void saveAndContinue()}>{nextLabel()}</WizardButton>;
  }
  const notice = needsLayout && questionId !== "storage" && <RecordingLayoutMigration compact />;
  // The permissions step has its own buttons: it saves the sharing choice.
  const navigation = stepId !== "online-permissions" && (
    <div data-slot="onboarding-footer" className="fixed inset-x-0 bottom-0 z-10 shrink-0 bg-app-bg px-[max(0.875rem,calc(50cqw-340px))] py-2.5 @min-[1000px]/onboarding:static @min-[1000px]/onboarding:bg-transparent @min-[1000px]/onboarding:p-0">
      {questionId === "finish" && saveSettings.isError && <p role="alert" className="mb-2 text-app-subtext text-status-danger">{m.label_failed_to_save()}</p>}
      <div className="flex items-center justify-between gap-3.5">
        <WizardButton disabled={navigationBusy} onClick={back}>{m.common_back()}</WizardButton>
        {continueButton()}
      </div>
    </div>
  );
  function questionContent() {
    if (question?.Component) return <question.Component key={question.id} />;
    if (stepId === "account") return <AccessStep offersOnline={offersOnline} choice={choice} onChoose={setChoice} error={signInError} />;
    if (stepId === "online-permissions") return <PermissionsStep online={online} onComplete={next} onContinueOffline={continueOffline} />;
    if (isProfileStep) return <ProfileStep handleRef={profile} onSavingChange={setProfileSaving} />;
    return <GamesStep choice={gameChoice} />;
  }
  return (
    <div className="@container/onboarding fixed inset-0 z-50 bg-app-bg text-app-body text-app-text">
      {question ? (
        <StepFrameContext value={{ step, total: questions.length, titleRef, navigation: <>{afterGames && <PackProgress />}{navigation}</>, notice, submitContainer, next }}>
          {questionContent()}
        </StepFrameContext>
      ) : (
        <WelcomeStep
          setup={status.pending}
          returning={returning}
          titleRef={titleRef}
          notice={notice}
          scene={welcomeScene}
          action={<WizardButton look="primary" className="h-12.5 px-7 text-base" disabled={navigationBusy} onClick={next}>{m.common_get_started()}</WizardButton>}
        />
      )}
    </div>
  );
}

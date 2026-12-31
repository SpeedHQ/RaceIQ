import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { RecordingLayoutMigration } from "../storage/RecordingLayoutMigration";
import { useRecordingDirectoryStatus, useRecordingLayoutMigration } from "../storage/recording-storage";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useUiStore } from "@raceiq/client-platform/stores/ui";
import { useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { useLiveEngineerVoicePackOnboarding, useLiveEngineerVoicePackStatus } from "@raceiq/live-engineer/ui";
import type { ComponentType } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { PackProgress } from "./PackProgress";
import { StepFrameContext } from "./step-frame-context";
import { AccessStep } from "./steps/AccessStep";
import { FinishStep } from "./steps/FinishStep";
import { GamesStep } from "./steps/GamesStep";
import { ProfileStep } from "./steps/ProfileStep";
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
  { id: "access", Component: AccessStep },
  { id: "profile", Component: ProfileStep },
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

export function OnboardingModal({ onClose, onComplete, initialStep = 0, welcomeScene }: { onClose?: () => void; onComplete?: () => Promise<void>; initialStep?: number; /** Drawn behind the welcome text; `area` is where its subject must stay. */ welcomeScene?: WelcomeSceneComponent } = {}) {
  // The route keeps the wizard mounted when the language changes, so it renders its text again itself.
  useUiStore((state) => state.uiLocale);
  const liveEngineerEnabled = useFeatureFlag("liveSpotterEngineer");
  const questions = QUESTIONS.filter((item) => item.id !== "live-engineer" || liveEngineerEnabled);
  const { status } = useDashboardAuth();
  const returning = status.onboardingComplete && status.setupDue;
  const [step, setStep] = useState(initialStep);
  const [submitContainer, setSubmitContainer] = useState<HTMLSpanElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    titleRef.current?.focus({ preventScroll: true });
  }, [step]);
  const saveSettings = useSaveSettings();
  const { needsLayout, storageBusy } = useStorageLock(returning);
  const question = step > 0 ? questions[step - 1] : undefined;
  const { packageBusy, skipsPackage } = useVoicePackStep(question?.id === "live-engineer");
  const isGamesStep = question?.id === "games";
  const gameChoice = useGameChoice(isGamesStep);
  const navigationBusy = storageBusy || packageBusy || gameChoice.saving;
  const afterGames = step > questions.findIndex(({ id }) => id === "games") + 1;
  const nextBlocked = navigationBusy || (isGamesStep && gameChoice.detecting && !gameChoice.games.some(({ chosen }) => chosen));
  const next = () => setStep((current) => current + 1);
  async function saveAndContinue() {
    if (isGamesStep && !(await gameChoice.save())) return;
    next();
  }
  function finish() {
    if (onClose) onClose();
    else saveSettings.mutate({ onboardingComplete: true }, { onSuccess: () => { void onComplete?.(); } });
  }
  function continueButton() {
    if (question?.id === "access" && status.pending) return <span ref={setSubmitContainer} />;
    if (question?.id === "finish") return <WizardButton look="primary" onClick={finish} disabled={saveSettings.isPending || storageBusy}>{m.common_finish()}</WizardButton>;
    return <WizardButton look="primary" disabled={nextBlocked} onClick={() => void saveAndContinue()}>{skipsPackage ? m.live_engineer_package_skip() : m.common_next()}</WizardButton>;
  }
  const notice = needsLayout && question?.id !== "storage" && <RecordingLayoutMigration compact />;
  const navigation = (
    <div data-slot="onboarding-footer" className="fixed inset-x-0 bottom-0 z-10 shrink-0 bg-app-bg px-[max(0.875rem,calc(50cqw-340px))] py-2.5 @min-[1000px]/onboarding:static @min-[1000px]/onboarding:bg-transparent @min-[1000px]/onboarding:p-0">
      {question?.id === "finish" && saveSettings.isError && <p role="alert" className="mb-2 text-app-subtext text-status-danger">{m.label_failed_to_save()}</p>}
      <div className="flex items-center justify-between gap-3.5">
        <WizardButton disabled={navigationBusy} onClick={() => setStep((current) => current - 1)}>{m.common_back()}</WizardButton>
        {continueButton()}
      </div>
    </div>
  );
  return (
    <div className="@container/onboarding fixed inset-0 z-50 bg-app-bg text-app-body text-app-text">
      {question ? (
        <StepFrameContext value={{ step, total: questions.length, titleRef, navigation: <>{afterGames && <PackProgress />}{navigation}</>, notice, submitContainer, next }}>
          {question.Component ? <question.Component key={question.id} /> : <GamesStep choice={gameChoice} />}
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

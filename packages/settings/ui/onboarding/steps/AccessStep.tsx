import { getLocale } from "@raceiq/client-platform/runtime";
import { m } from "@raceiq/client-platform/messages";
import { useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { ExampleBoard } from "@raceiq/online/ui";
import { LogIn, Monitor } from "lucide-react";
import { useState } from "react";
import { AccessSetupForm } from "../../security/AccessSetupForm";
import { ChoiceCards } from "../ChoiceCards";
import { PreviewText } from "../PreviewText";
import { StepFrame } from "../StepFrame";
import { useStepFrame } from "../step-frame-context";

const SHOWN_CHARACTERS = 24;

function SignInPreview({ passwordLength }: { passwordLength: number }) {
  return (
    <div className="mx-auto grid max-w-90 gap-2.5">
      <strong className="text-3xl leading-tight font-semibold tracking-tight text-app-text">{m.access_login_title()}</strong>
      <p className="text-app-text-secondary">{m.access_login_description()}</p>
      <span className="mt-3.5 text-app-subtext text-app-text-secondary">{m.access_password()}</span>
      <span aria-hidden="true" className="flex h-11.5 items-center overflow-hidden rounded-xl bg-app-surface px-4 text-app-text">{"•".repeat(Math.min(passwordLength, SHOWN_CHARACTERS))}</span>
      <span className="mt-1.5 flex h-11.5 items-center justify-center rounded-full bg-app-text font-semibold text-app-on-filled">{m.access_login()}</span>
    </div>
  );
}

export type AccessChoice = "discord" | "offline";

type AccessDraft = { protected: boolean; passwordLength: number };

/** Asks how this PC is protected, or shows what is already set. A `heading` separates it from the choice above. */
function OfflineAccess({ heading, onDraftChange }: { heading?: { title: string; help: string }; onDraftChange: (draft: AccessDraft) => void }) {
  const { status, refresh } = useDashboardAuth();
  const { submitContainer, next } = useStepFrame();
  if (!status.pending) return <p className="rounded-2xl bg-app-card-raised px-4.5 py-4 text-app-subtext text-app-text">{status.protected ? m.access_protected() : m.access_unprotected()} {m.access_configured()}</p>;
  return (
    <section className="space-y-4.5">
      {heading && (
        <div>
          <h2 className="text-xl font-semibold text-app-text">{heading.title}</h2>
          <p className="mt-1.5 text-app-text-secondary">{heading.help}</p>
        </div>
      )}
      <AccessSetupForm
        setup
        protectedAccess={status.protected}
        overridden={status.overrides.includes("SERVER_PASSWORD")}
        submitContainer={submitContainer}
        language={getLocale()}
        onDraftChange={onDraftChange}
        onComplete={async () => { await refresh(); next(); }}
      />
    </section>
  );
}

/** Without `offersOnline` the step only asks how this PC is protected. */
export function AccessStep({ offersOnline, choice, onChoose, error }: { offersOnline: boolean; choice: AccessChoice | null; onChoose: (choice: AccessChoice) => void; error: string }) {
  const { status } = useDashboardAuth();
  const [draft, setDraft] = useState<AccessDraft>({ protected: true, passwordLength: 0 });
  const signedInWithDiscord = status.method === "discord";
  const showsBoard = offersOnline && (signedInWithDiscord || choice !== "offline");
  const accessTitle = status.pending ? m.ob_access_title() : m.access_title();
  const accessHelp = status.upgrade ? m.access_upgrade() : m.access_setup_description();
  const isProtected = status.pending ? draft.protected : status.protected;
  function preview() {
    if (showsBoard) return <ExampleBoard />;
    if (isProtected) return <SignInPreview passwordLength={status.pending ? draft.passwordLength : 8} />;
    return <PreviewText title={m.ob_preview_open()} detail={m.ob_preview_open_desc()} />;
  }
  return (
    <StepFrame title={offersOnline ? m.ob_account_title() : accessTitle} help={offersOnline ? m.ob_account_help() : status.pending && accessHelp} previewTitle={showsBoard ? m.online_example_board_title() : m.ob_preview_access()} example={showsBoard} preview={preview()}>
      {signedInWithDiscord
        ? <p className="rounded-2xl bg-app-card-raised px-4.5 py-4 text-app-subtext text-app-text">{m.online_signed_in()}</p>
        : offersOnline && (
          <ChoiceCards
            ariaLabel={m.ob_account_title()}
            value={choice ?? ""}
            onValueChange={(value) => onChoose(value as AccessChoice)}
            options={[
              { value: "discord", label: m.online_connect(), detail: m.ob_account_online_help(), icon: <LogIn aria-hidden="true" className="size-6 shrink-0 text-app-text-secondary" /> },
              { value: "offline", label: m.ob_account_offline_title(), detail: m.ob_account_offline_help(), icon: <Monitor aria-hidden="true" className="size-6 shrink-0 text-app-text-secondary" strokeWidth={1.5} /> },
            ]}
          />
        )}
      {!signedInWithDiscord && choice === "offline" && <OfflineAccess heading={offersOnline ? { title: accessTitle, help: accessHelp } : undefined} onDraftChange={setDraft} />}
      {error && <p role="alert" className="text-app-subtext text-status-danger">{error}</p>}
    </StepFrame>
  );
}

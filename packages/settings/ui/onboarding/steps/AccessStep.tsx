import { getLocale } from "@raceiq/client-platform/runtime";
import { m } from "@raceiq/client-platform/messages";
import { useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { useState } from "react";
import { AccessSetupForm } from "../../security/AccessSetupForm";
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

export function AccessStep() {
  const { status, refresh } = useDashboardAuth();
  const { submitContainer, next } = useStepFrame();
  const [draft, setDraft] = useState({ protected: true, passwordLength: 0 });
  const isProtected = status.pending ? draft.protected : status.protected;
  const pendingHelp = status.upgrade ? m.access_upgrade() : m.access_setup_description();
  return (
    <StepFrame
      title={status.pending ? m.ob_access_title() : m.access_title()}
      help={status.pending ? pendingHelp : m.access_configured()}
      previewTitle={m.ob_preview_access()}
      preview={isProtected ? <SignInPreview passwordLength={status.pending ? draft.passwordLength : 8} /> : <PreviewText title={m.ob_preview_open()} detail={m.ob_preview_open_desc()} />}
    >
      {status.pending
        ? <AccessSetupForm setup submitContainer={submitContainer} language={getLocale()} onDraftChange={setDraft} onComplete={async () => { await refresh(); next(); }} />
        : <p className="rounded-2xl bg-app-card-raised px-4.5 py-4 text-app-subtext text-app-text">{status.protected ? m.access_protected() : m.access_unprotected()}</p>}
    </StepFrame>
  );
}

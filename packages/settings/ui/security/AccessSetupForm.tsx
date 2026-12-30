import { useId, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { Eye, EyeOff } from "lucide-react";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Field, FieldLabel, FieldGroup, FieldDescription } from "@raceiq/client-ui/field";
import { InputGroup, InputGroupInput, InputGroupAddon, InputGroupButton } from "@raceiq/client-ui/input-group";
import { Alert, AlertTitle, AlertDescription } from "@raceiq/client-ui/alert";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { ChoiceCards } from "../onboarding/ChoiceCards";
import { WizardButton } from "../onboarding/WizardButton";

export async function accessFailure(response: Pick<Response, "json">): Promise<Error> {
  const body: unknown = await response.json();
  return new Error(typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error : "request_failed");
}

export function accessErrorMessage(error: unknown, fallback: () => string = m.access_request_failed) {
  const code = error instanceof Error ? error.message : "request_failed";
  const messages: Record<string, () => string> = {
    password_length: m.access_password_length,
    incorrect_password: m.access_incorrect_password,
    try_later: m.access_try_later,
    already_configured: m.access_already_configured,
    environment_override: m.access_override,
    confirm_exposure: m.access_confirm_warning,
    invalid_network: m.access_invalid_network,
    discord_local_only: m.access_sign_in_local_only,
    sign_in_on_pc_first: m.access_sign_in_on_pc_first,
    provider_unavailable: m.access_unavailable,
    service_unavailable: m.access_unavailable,
    worker_unavailable: m.access_unavailable,
    development_online_unconfigured: m.access_development_unavailable,
  };
  return (messages[code] ?? fallback)();
}

export function PasswordField({
  id,
  label,
  hint,
  value,
  onChange,
  invalid = false,
  autoComplete = "new-password",
  row = false,
  inputClassName,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  autoComplete?: ComponentProps<"input">["autoComplete"];
  /** Laid out as a settings row instead of a form field. */
  row?: boolean;
  inputClassName?: string;
}) {
  const [shown, setShown] = useState(false);
  const input = (
    <InputGroup className={inputClassName}>
      <InputGroupInput
        id={id}
        type={shown ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        aria-invalid={invalid}
        aria-describedby={hint ? `${id}-hint` : undefined}
        maxLength={1024}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton type="button" size="icon-xs" aria-label={shown ? m.access_hide_password() : m.access_show_password()} onClick={() => setShown((current) => !current)}>
          {shown ? <EyeOff /> : <Eye />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
  if (row) {
    return (
      <SettingRow id={id} htmlFor={id} label={label} help={hint && <span id={`${id}-hint`}>{hint}</span>}>
        <div className="w-65 max-w-full">{input}</div>
      </SettingRow>
    );
  }
  return (
    <Field data-invalid={invalid}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {hint && <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>}
      </div>
      {input}
    </Field>
  );
}

export function AccessSetupForm({
  setup = false,
  protectedAccess = false,
  overridden = false,
  language,
  submitContainer,
  onDraftChange,
  onComplete,
}: {
  setup?: boolean;
  protectedAccess?: boolean;
  overridden?: boolean;
  language?: string;
  submitContainer?: HTMLElement | null;
  /** Follows the choice before it is saved; the password itself stays in the form. */
  onDraftChange?: (draft: { protected: boolean; passwordLength: number }) => void;
  onComplete: () => Promise<void>;
}) {
  const inputClassName = setup ? "h-11.5 !rounded-xl border-transparent bg-app-surface px-1.5 dark:bg-app-surface" : undefined;
  const formId = useId();
  const [mode, setMode] = useState("enabled");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [current, setCurrent] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const tooShort = mode === "enabled" && password.length > 0 && password.length < 8;
  const mismatch = mode === "enabled" && confirmation.length > 0 && password !== confirmation;
  const valid = mode === "disabled" || (password.length >= 8 && password === confirmation);
  const submitLabel = setup ? m.common_next() : mode === "disabled" ? m.access_confirm_settings() : !protectedAccess ? m.access_enable() : m.access_save();
  const blocked = pending || !valid || overridden;
  const submitButton = setup
    ? <WizardButton look="primary" form={formId} type="submit" disabled={blocked}>{submitLabel}</WizardButton>
    : <Button size="sm" className="self-start !rounded-full" form={formId} type="submit" disabled={blocked || (protectedAccess && !current)}>{submitLabel}</Button>;
  function changeMode(next: string) {
    setMode(next);
    onDraftChange?.({ protected: next === "enabled", passwordLength: password.length });
  }
  function changePassword(next: string) {
    setPassword(next);
    onDraftChange?.({ protected: mode === "enabled", passwordLength: next.length });
  }
  const protectionOptions = [
    { value: "enabled", label: protectedAccess ? m.access_change_password() : m.access_enable() },
    { value: "disabled", label: setup ? m.access_continue_unprotected() : m.access_disable() },
  ];
  const toggle = (
    <fieldset disabled={overridden || pending} className={setup ? "min-w-0" : "min-w-0 max-w-full overflow-x-auto rounded-full"}>
      {setup
        ? <ChoiceCards ariaLabel={m.access_protection()} value={mode} onValueChange={changeMode} options={protectionOptions} />
        : <ToggleGroup03 variant="pills" ariaLabel={m.access_protection()} value={mode} onValueChange={changeMode} options={protectionOptions} />}
    </fieldset>
  );
  return (
    <form
      id={formId}
      className="flex w-full flex-col gap-5"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!valid) return;
        setPending(true);
        setError("");
        try {
          const json = { password: mode === "enabled" ? password : null, exposureConfirmed: mode === "disabled", language };
          const response = setup ? await client.api.auth.setup.$post({ json }) : await client.api.auth.password.$put({ json: { ...json, currentPassword: current } });
          if (!response.ok) {
            throw await accessFailure(response);
          }
          setPassword("");
          setConfirmation("");
          setCurrent("");
          await onComplete();
          setMode("enabled");
        } catch (failure) {
          setError(accessErrorMessage(failure));
        } finally {
          setPending(false);
        }
      }}
    >
      {overridden && (
        <Alert>
          <AlertTitle>{m.access_override_title()}</AlertTitle>
          <AlertDescription>{m.access_override()}</AlertDescription>
        </Alert>
      )}
      {setup ? toggle : (
        <SettingRow id="password-protection" label={m.access_protection()} help={protectedAccess ? m.access_protected() : m.access_unprotected()} stacked>
          {toggle}
        </SettingRow>
      )}
          <FieldGroup>
            {!setup && protectedAccess && <PasswordField row id="access-current-password" label={m.access_current_password()} value={current} onChange={setCurrent} autoComplete="current-password" />}
            {mode === "enabled" ? (
              <>
                <PasswordField row={!setup} inputClassName={inputClassName} id="access-password" label={protectedAccess ? m.access_new_password() : m.access_password()} hint={m.access_password_length()} value={password} onChange={changePassword} invalid={tooShort} />
                <PasswordField
                  row={!setup}
                  inputClassName={inputClassName}
                  id="access-confirm-password"
                  label={protectedAccess ? m.access_confirm_new_password() : m.access_confirm_password()}
                  value={confirmation}
                  onChange={setConfirmation}
                  invalid={mismatch}
                />
                {mismatch && <p role="alert">{m.access_password_mismatch()}</p>}
              </>
            ) : (
              <Alert className={setup ? "rounded-2xl border-transparent bg-app-card-raised px-4.5 py-4" : undefined}>
                <AlertTitle>{m.access_warning_title()}</AlertTitle>
                <AlertDescription>{m.access_warning()}</AlertDescription>
              </Alert>
            )}
          </FieldGroup>
          {error && <p role="alert">{error}</p>}
          {setup ? submitContainer && createPortal(submitButton, submitContainer) : submitButton}
    </form>
  );
}

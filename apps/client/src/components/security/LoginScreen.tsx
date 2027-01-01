import { useEffect, useRef, useState } from "react";
import { LockKeyhole, LogIn } from "lucide-react";
import { client } from "@/lib/rpc";
import { useRouter } from "@tanstack/react-router";
import { loadDashboardAuth, useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@raceiq/client-ui/card";
import { isDesktopApp } from "@raceiq/online/ui";
import { PasswordField, accessErrorMessage, accessFailure } from "@raceiq/settings/ui";

/** How often the desktop app asks whether the browser has finished signing in. */
const BROWSER_POLL_MS = 1000;

async function waitForBrowserSignIn(isShown: () => boolean): Promise<boolean> {
  for (;;) {
    const response = await client.api.auth.discord.finish.$post({ json: {} });
    if (!isShown()) return false;
    if (!response.ok) throw await accessFailure(response);
    if ((await response.json()).status !== "pending") return true;
    if (!isDesktopApp()) throw new Error("request_failed");
    await new Promise((resolve) => setTimeout(resolve, BROWSER_POLL_MS));
    if (!isShown()) return false;
  }
}

function DiscordNotice({ complete, pending, error }: { complete: boolean; pending: boolean; error: string }) {
  if (!complete) return error ? <p role="alert" className="text-sm text-status-danger">{error}</p> : null;
  if (!pending && !error) return null;
  return <p role={error ? "alert" : "status"}>{pending ? isDesktopApp() ? m.online_sign_in_waiting() : m.common_loading() : error}</p>;
}

export function LoginScreen({ discordComplete = false, returnPath = "/" }: { discordComplete?: boolean; returnPath?: string }) {
  const { status, refresh } = useDashboardAuth();
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [discordPending, setDiscordPending] = useState(false);
  const [discordCancelPending, setDiscordCancelPending] = useState(false);
  const [discordError, setDiscordError] = useState("");
  const discordFinishStarted = useRef(false);
  const shown = useRef(true);
  async function finishDiscord() {
    if (discordFinishStarted.current) return;
    discordFinishStarted.current = true;
    setDiscordPending(true);
    setDiscordError("");
    try {
      if (!(await waitForBrowserSignIn(() => shown.current))) return;
      const updated = await loadDashboardAuth();
      if (updated.pending || !updated.onboardingComplete) await router.navigate({ to: "/onboarding", search: { welcome: true, step: "online-permissions", redirect: returnPath } });
      else await router.navigate({ href: returnPath });
    } catch (failure) {
      setDiscordError(accessErrorMessage(failure, m.access_unavailable));
    } finally {
      discordFinishStarted.current = false;
      setDiscordPending(false);
    }
  }
  useEffect(() => {
    shown.current = true;
    if (discordComplete) void finishDiscord();
    return () => { shown.current = false; };
  }, [discordComplete]);
  async function startDiscord() {
    setDiscordPending(true);
    setDiscordError("");
    try {
      const response = await client.api.auth.discord.start.$post({ json: { desktop: isDesktopApp() } });
      if (!response.ok) throw await accessFailure(response);
      const { authorizationUrl } = await response.json();
      if (!isDesktopApp()) return window.location.assign(authorizationUrl);
      window.open(authorizationUrl, "_blank");
      if (discordComplete) await finishDiscord();
      else await router.navigate({ to: "/login", search: { discord: "complete", redirect: returnPath } });
    } catch (failure) {
      setDiscordError(accessErrorMessage(failure, m.access_unavailable));
      setDiscordPending(false);
    }
  }
  return (
    <div className="flex min-h-screen items-center justify-center bg-app-bg p-4 text-app-text">
      <Card className="w-full max-w-md border border-app-border bg-app-surface shadow-lg">
        <CardHeader className="gap-2 border-b border-app-border pb-5">
          <div aria-hidden="true" className="mb-2 h-1 w-10 rounded-full bg-app-accent shadow-[var(--app-glow-accent)]" />
          <CardTitle>{m.access_login_title()}</CardTitle>
          <CardDescription className="text-app-text-muted">{m.access_login_description()}</CardDescription>
        </CardHeader>
        <CardContent className="pt-1">
          {status.method === "discord" || discordComplete ? <div className="flex flex-col gap-5">
            <DiscordNotice complete={discordComplete} pending={discordPending} error={discordError} />
            {discordComplete && discordError && <Button variant="app-primary" className="w-full" disabled={discordPending} onClick={() => void startDiscord()}>{m.online_connect()}</Button>}
            {discordComplete && <Button variant="outline" className="w-full" disabled={discordCancelPending} onClick={async () => {
              setDiscordCancelPending(true);
              try {
                const response = await client.api.auth.discord.cancel.$post({ json: {} });
                if (!response.ok) throw await accessFailure(response);
                if (status.pending) await router.navigate({ to: "/onboarding", search: { welcome: true, step: undefined, redirect: returnPath } });
                else await router.navigate({ href: returnPath });
              } catch (failure) {
                setDiscordError(accessErrorMessage(failure, m.access_unavailable));
              } finally {
                setDiscordCancelPending(false);
              }
            }}>{m.common_back()}</Button>}
            {!discordComplete && <Button variant="app-primary" size="app-lg" className="w-full" disabled={discordPending} onClick={() => void startDiscord()}><LogIn aria-hidden="true" />{discordPending ? m.common_loading() : m.online_connect()}</Button>}
          </div> : <form className="flex flex-col gap-5" onSubmit={async (event) => {
            event.preventDefault();
            setPending(true);
            setError("");
            try {
              const response = await client.api.auth.login.$post({ json: { password } });
              if (!response.ok) throw await accessFailure(response);
              setPassword("");
              await refresh();
            } catch (failure) {
              setError(accessErrorMessage(failure, m.access_unavailable));
            } finally {
              setPending(false);
            }
          }}>
            <PasswordField id="login-password" label={m.access_password()} value={password} onChange={setPassword} autoComplete="current-password" />
            {error && <p className="rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-sm text-status-danger" role="alert">{error}</p>}
            <Button type="submit" variant="app-primary" size="app-lg" className="w-full" disabled={pending || !password}>
              <LockKeyhole aria-hidden="true" />
              {m.access_login()}
            </Button>
          </form>}
        </CardContent>
      </Card>
    </div>
  );
}

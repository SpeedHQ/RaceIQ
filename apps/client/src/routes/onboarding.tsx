import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { ONBOARDING_STEP_IDS, OnboardingModal } from "@raceiq/settings/ui";
import { dashboardReturnPath } from "@raceiq/client-platform/rpc/dashboard-auth";
import { WelcomeScene } from "../components/onboarding/WelcomeScene";

export const Route = createFileRoute("/onboarding")({
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: dashboardReturnPath(search.redirect),
    welcome: search.welcome === true || search.welcome === "true" ? true : undefined,
    step: search.step === undefined ? undefined : search.step === "access" || search.step === "online-choice" ? "account" : typeof search.step === "string" && ONBOARDING_STEP_IDS.some((id) => id === search.step) ? search.step : "welcome",
  }),
  beforeLoad: ({ context, search }) => {
    if (!context.auth.pending && !context.auth.setupDue && !search.welcome) {
      throw redirect({ href: search.redirect });
    }
  },
  component: OnboardingPage,
});

function OnboardingPage() {
  const { auth } = Route.useRouteContext();
  const search = Route.useSearch();
  const router = useRouter();
  return <OnboardingModal welcomeScene={WelcomeScene} initialStep={auth.pending && auth.upgrade && !auth.setupDue ? 1 : 0} initialStepId={search.step} onComplete={async () => {
    await router.invalidate();
    const destination = new URL(search.redirect, window.location.origin);
    destination.searchParams.delete("welcome");
    await router.navigate({ href: `${destination.pathname}${destination.search}${destination.hash}` });
  }} />;
}

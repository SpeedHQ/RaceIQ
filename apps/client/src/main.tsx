import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { lazy, StrictMode, Suspense, useEffect, useRef, useState } from "react";
import { consentReturnUrl } from "@raceiq/online/ui";
import { createRoot, type Root } from "react-dom/client";
import { Button } from "@raceiq/client-ui/button";
import { m } from "@raceiq/client-platform/messages";
import { installCrashDiagnostics } from "./lib/crash-diagnostics";
import { syncDocumentLang } from "@raceiq/client-platform/format/locale";
import { installTranslationDomGuard } from "./lib/translation-dom-guard";
import { loadClientReleaseFeatures } from "./lib/release-features";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { routeTree } from "./routeTree.gen";
import "./index.css";

import { markClientLoadStage, startClientLoadTrace } from "./lib/load-tracing";

startClientLoadTrace();

// Surface any crash breadcrumbs from the previous session + monitor heap.
installCrashDiagnostics();
syncDocumentLang();
// Browser page translation rewrites React-owned DOM; keep it from crashing routes.
installTranslationDomGuard();

// index.html marks overlay pages transparent before CSS loads; bootstrap must not paint over that.
const overlayPage = document.documentElement.classList.contains("overlay-source");

function createAppRouter() {
  return createRouter({ routeTree, scrollRestoration: true });
}

function ClientBootstrap() {
  const [router, setRouter] = useState<ReturnType<typeof createAppRouter> | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const requestInFlight = useRef(false);

  const initialize = async () => {
    if (requestInFlight.current || router) return;
    requestInFlight.current = true;
    setLoading(true);
    setFailed(false);
    try {
      markClientLoadStage("loading runtime feature flags");
      const features = await loadClientReleaseFeatures();
      markClientLoadStage("initializing game adapters");
      initGameAdapters(features.gt7);
      markClientLoadStage("creating router");
      setRouter(createAppRouter());
    } catch {
      markClientLoadStage("bootstrap failed", true);
      setFailed(true);
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  };

  useEffect(() => {
    if (router) markClientLoadStage("router mounted", true);
  }, [router]);

  useEffect(() => {
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.get("onlineConsent") === "required") {
      currentUrl.searchParams.delete("onlineConsent");
      window.history.replaceState(window.history.state, "", `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
      window.location.assign(consentReturnUrl(window.location));
      return;
    }
    void initialize();
  }, []);

  if (!router) {
    if (overlayPage && !failed) return null;
    return (
      <main className={`flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-app-text${overlayPage ? "" : " bg-app-bg"}`}>
        <p role={failed ? "alert" : "status"} className={failed ? "text-status-danger" : undefined}>
          {failed ? m.access_unavailable() : m.common_loading()}
        </p>
        {failed && (
          <Button variant="app-outline" size="app-md" onClick={() => void initialize()} disabled={loading}>
            {m.access_retry()}
          </Button>
        )}
      </main>
    );
  }

  return (
    <>
      <RouterProvider router={router} />
      {RaceIqDevtools ? (
        <Suspense fallback={null}>
          <RaceIqDevtools router={router} queryClient={queryClient} />
        </Suspense>
      ) : null}
    </>
  );
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
const RaceIqDevtools = import.meta.env.PROD ? null : lazy(() => import("./devtools/RaceIqDevtools"));


const container = document.getElementById("root")! as HTMLElement & { raceIqRoot?: Root };
// Vite can evaluate this entry again without replacing the document.
const root = container.raceIqRoot ??= createRoot(container);
root.render(
  <StrictMode>
    <ClientBootstrap />
  </StrictMode>,
);

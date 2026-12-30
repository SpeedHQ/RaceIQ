import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogTitle } from "@raceiq/client-ui/dialog";
import { m } from "@raceiq/client-platform/messages";
import type { ReleaseInfo } from "@raceiq/shared/platform/runtime/version-info";
import { ReleaseEntries, QUIET_PILL } from "@raceiq/settings/ui";
import { client } from "@/lib/rpc";

export function WhatsNewDialog({ releases, onClose }: { releases: [ReleaseInfo, ...ReleaseInfo[]]; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="lg" initialFocus={closeButton} showCloseButton={false} className="flex max-h-[min(45rem,calc(100dvh-2rem))] w-[calc(100%-2rem)] flex-col gap-4 overflow-hidden">
        <DialogTitle>{m.whats_new_title({ version: releases[0].version })}</DialogTitle>
        <section tabIndex={0} aria-label={m.updates_release_notes()} className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent">
          <ReleaseEntries releases={releases} />
        </section>
        <Button ref={closeButton} type="button" className={`${QUIET_PILL} self-end`} onClick={onClose}>
          {m.common_close()}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

const QUERY_KEY = ["whats-new"];

/** Shows the release notes at the first start after an update. */
export function WhatsNew() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: QUERY_KEY,
    staleTime: Infinity,
    queryFn: async () => {
      const response = await client.api.update["whats-new"].$get();
      if (!response.ok) throw new Error(`release notes request failed: ${response.status}`);
      return (await response.json()).releases;
    },
  });
  const [latest, ...older] = data ?? [];
  if (!latest) return null;
  const close = () => {
    queryClient.setQueryData(QUERY_KEY, []);
    void client.api.update["whats-new"].dismiss.$post();
  };
  return <WhatsNewDialog releases={[latest, ...older]} onClose={close} />;
}

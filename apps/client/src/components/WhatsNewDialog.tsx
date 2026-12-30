import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { m } from "@raceiq/client-platform/messages";
import type { ReleaseInfo } from "@raceiq/shared/platform/runtime/version-info";
import { client } from "@/lib/rpc";
import { ReleaseList } from "./ReleaseList";

export function WhatsNewDialog({ releases, onClose }: { releases: [ReleaseInfo, ...ReleaseInfo[]]; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="md" initialFocus={closeButton} showCloseButton={false} overlayClassName="bg-app-bg/60" className="max-h-[90vh] overflow-y-auto gap-0 bg-app-bg p-0">
        <DialogHeader className="border-b border-app-border px-5 py-4">
          <DialogTitle className="text-sm font-semibold text-app-text">{m.whats_new_title({ version: releases[0].version })}</DialogTitle>
        </DialogHeader>
        <div className="px-5 py-5 space-y-5">
          <ReleaseList releases={releases} className="max-h-[60vh]" />
          <div className="flex justify-end">
            <Button ref={closeButton} variant="app-primary" size="app-md" onClick={onClose}>
              {m.common_close()}
            </Button>
          </div>
        </div>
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

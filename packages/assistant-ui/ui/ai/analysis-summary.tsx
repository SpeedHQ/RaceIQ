import { Sparkles, X } from "lucide-react";
import type { ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";

interface AnalysisModalTab {
  key: string;
  label: string;
  badge?: number;
  flag?: string;
}

export function AnalysisModalShell({
  subtitle,
  onClose,
  tabs,
  activeTab,
  onTabChange,
  children,
}: {
  subtitle?: string;
  onClose: () => void;
  tabs?: AnalysisModalTab[];
  activeTab?: string;
  onTabChange?: (key: string) => void;
  children: ReactNode;
}) {
  const modalTabs: AnalysisModalTab[] = tabs?.length ? tabs : [{ key: "__title", label: m.label_ai_analysis() }];
  const interactive = (tabs?.length ?? 0) > 1;
  const selectedTab = activeTab ?? modalTabs[0]?.key;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg" showCloseButton={false} overlayClassName="bg-app-bg/60" className="max-h-[85vh] flex flex-col overflow-hidden p-0">
        <DialogHeader className="flex shrink-0 flex-row items-center gap-2 border-b border-app-border px-4 py-2.5">
          <DialogTitle className="sr-only">{m.label_ai_analysis()}</DialogTitle>
          <Sparkles className="size-3.5 text-ai-accent shrink-0" />
          <Tabs value={selectedTab} onValueChange={interactive ? onTabChange : undefined} className="contents">
            <TabsList className="flex items-center gap-2">
              {modalTabs.map((tab) => {
                const active = tab.key === selectedTab;
                return (
                  <TabsTrigger
                    key={tab.key}
                    value={tab.key}
                    disabled={!interactive}
                    className={`flex items-center gap-1.5 px-2 py-1 text-app-compact font-semibold uppercase tracking-wider ${active ? "data-[active]:bg-app-border-input/30 data-[active]:text-app-text" : "data-[active]:bg-transparent data-[active]:text-app-text-muted"} ${interactive ? "hover:bg-app-surface-hover/20" : "px-0 disabled:opacity-100"}`}
                  >
                    {tab.label}
                    {tab.badge !== undefined && (
                      <Badge variant="neutral" size="compact">
                        {tab.badge}
                      </Badge>
                    )}
                    {tab.flag && (
                      <Badge variant="ai-status" size="compact">
                        {tab.flag}
                      </Badge>
                    )}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>
          {subtitle && <span className="text-app-compact text-app-text-secondary truncate ml-2">{subtitle}</span>}
          <Button variant="close-action" size="icon-sm" onClick={onClose} className="ml-auto shrink-0" aria-label={m.common_close()}>
            <X className="size-4" />
          </Button>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-4 py-3">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

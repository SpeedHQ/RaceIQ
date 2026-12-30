import type { ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";

export function SpectateLapTabs({ side, onSideChange, children }: {
  side: "a" | "b";
  onSideChange: (side: "a" | "b") => void;
  children: ReactNode;
}) { return <Tabs value={side} onValueChange={(value) => { if (value === "a" || value === "b") onSideChange(value); }}>
  <TabsList variant="round" className="mx-3 mb-2" aria-label={m.compare_lap_label()}>
    <TabsTrigger variant="round" value="a" style={{ color: "var(--comparison-lap-a)" }}>A</TabsTrigger>
    <TabsTrigger variant="round" value="b" style={{ color: "var(--comparison-lap-b)" }}>B</TabsTrigger>
  </TabsList>
  <TabsContent value={side}>{children}</TabsContent>
</Tabs>; }

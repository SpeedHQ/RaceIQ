import type { ComponentProps } from "react";
import type { LiveEngineerDevHost } from "../../contracts/dev-host";
import { useLiveEngineerDevHost } from "./host";

export type BadgeProps = ComponentProps<LiveEngineerDevHost["Badge"]>;

export function Button(props: ComponentProps<LiveEngineerDevHost["Button"]>) {
  const HostButton = useLiveEngineerDevHost().Button;
  return <HostButton {...props} />;
}

export function Badge(props: ComponentProps<LiveEngineerDevHost["Badge"]>) {
  const HostBadge = useLiveEngineerDevHost().Badge;
  return <HostBadge {...props} />;
}

export function Card(props: ComponentProps<LiveEngineerDevHost["Card"]>) {
  const HostCard = useLiveEngineerDevHost().Card;
  return <HostCard {...props} />;
}

export function CardAction(props: ComponentProps<LiveEngineerDevHost["CardAction"]>) {
  const HostCardAction = useLiveEngineerDevHost().CardAction;
  return <HostCardAction {...props} />;
}

export function CardContent(props: ComponentProps<LiveEngineerDevHost["CardContent"]>) {
  const HostCardContent = useLiveEngineerDevHost().CardContent;
  return <HostCardContent {...props} />;
}

export function CardDescription(props: ComponentProps<LiveEngineerDevHost["CardDescription"]>) {
  const HostCardDescription = useLiveEngineerDevHost().CardDescription;
  return <HostCardDescription {...props} />;
}

export function CardHeader(props: ComponentProps<LiveEngineerDevHost["CardHeader"]>) {
  const HostCardHeader = useLiveEngineerDevHost().CardHeader;
  return <HostCardHeader {...props} />;
}

export function CardTitle(props: ComponentProps<LiveEngineerDevHost["CardTitle"]>) {
  const HostCardTitle = useLiveEngineerDevHost().CardTitle;
  return <HostCardTitle {...props} />;
}

export function SearchSelect(props: ComponentProps<LiveEngineerDevHost["SearchSelect"]>) {
  const HostSearchSelect = useLiveEngineerDevHost().SearchSelect;
  return <HostSearchSelect {...props} />;
}

export function Tabs(props: ComponentProps<LiveEngineerDevHost["Tabs"]>) {
  const HostTabs = useLiveEngineerDevHost().Tabs;
  return <HostTabs {...props} />;
}

export function TabsList(props: ComponentProps<LiveEngineerDevHost["TabsList"]>) {
  const HostTabsList = useLiveEngineerDevHost().TabsList;
  return <HostTabsList {...props} />;
}

export function TabsTrigger(props: ComponentProps<LiveEngineerDevHost["TabsTrigger"]>) {
  const HostTabsTrigger = useLiveEngineerDevHost().TabsTrigger;
  return <HostTabsTrigger {...props} />;
}

export function TabsContent(props: ComponentProps<LiveEngineerDevHost["TabsContent"]>) {
  const HostTabsContent = useLiveEngineerDevHost().TabsContent;
  return <HostTabsContent {...props} />;
}

export function AnalyseTrackMap(props: ComponentProps<LiveEngineerDevHost["AnalyseTrackMap"]>) {
  const HostAnalyseTrackMap = useLiveEngineerDevHost().AnalyseTrackMap;
  return <HostAnalyseTrackMap {...props} />;
}

export function AnalyseDataContent(props: ComponentProps<LiveEngineerDevHost["AnalyseDataContent"]>) {
  const HostAnalyseDataContent = useLiveEngineerDevHost().AnalyseDataContent;
  return <HostAnalyseDataContent {...props} />;
}

export function F1CarDamageSection(props: ComponentProps<LiveEngineerDevHost["F1CarDamageSection"]>) {
  const HostF1CarDamageSection = useLiveEngineerDevHost().F1CarDamageSection;
  return <HostF1CarDamageSection {...props} />;
}

export function AccOpponentStandings(props: ComponentProps<LiveEngineerDevHost["AccOpponentStandings"]>) {
  const HostAccOpponentStandings = useLiveEngineerDevHost().AccOpponentStandings;
  return <HostAccOpponentStandings {...props} />;
}

export function useUnits() {
  return useLiveEngineerDevHost().useUnits();
}

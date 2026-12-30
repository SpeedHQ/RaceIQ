import { createFileRoute, useParams } from "@tanstack/react-router";
import { Settings } from "@raceiq/settings/ui";

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
});

function SettingsPage() {
  const { section } = useParams({ strict: false });
  return <Settings section={section} />;
}

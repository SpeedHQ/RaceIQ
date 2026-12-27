import { m } from "@raceiq/client-platform/messages";
import { LmuSetupGuide, type LmuSetupGuideProps } from "./LmuSetupGuide";

export function LmuSetupGuidePage(props: LmuSetupGuideProps) {
  return (
    <main className="min-w-0 p-4">
      <h1 className="mb-4 text-app-heading font-semibold">{m.lmu_guide_title()}</h1>
      <LmuSetupGuide {...props} />
    </main>
  );
}

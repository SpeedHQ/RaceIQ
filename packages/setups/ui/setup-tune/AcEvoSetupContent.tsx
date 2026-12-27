import { useQuery } from "@tanstack/react-query";
import { type ComponentType, useMemo } from "react";
import { summarizeAcEvoKnobs } from "@raceiq/shared/racing/setups/ac-evo-content";
import { SetupSections } from "../tunes/SetupSections";
import { SetupEditor, type SetupEditorFrame } from "./SetupEditor";
import type { SetupEditorAdapter } from "./setup-editor-adapter";
import type { SetupStageProps } from "./setup-parts";
import { m } from "@raceiq/client-platform/messages";
import { useInspectCarSetup } from "../queries/setup-files";

/** Same source sections as experiment View setup; old flat records show only retained values. */
export function AcEvoSetupContent({ settings, carId, editor, onChange }: {
  settings: Record<string, unknown>;
  carId?: string | null;
  /** Edit in the full-page editor around the app's 3D car instead of plain sections. */
  editor?: SetupEditorFrame & { adapter: SetupEditorAdapter; stage: ComponentType<SetupStageProps> };
  onChange?: (knob: string, value: number | undefined) => void;
}) {
  const { mutateAsync: inspect } = useInspectCarSetup();
  const source = typeof settings.carSetupBase64 === "string" ? settings.carSetupBase64 : null;
  const content = useQuery({
    queryKey: ["carsetup-content", source],
    queryFn: () => inspect(source!),
    enabled: source != null,
    staleTime: Infinity,
  });
  const sections = useMemo(() => {
    if (content.data) return content.data.sections;
    const rows = summarizeAcEvoKnobs(settings);
    return onChange ? rows : rows.map((section) => ({ ...section, rows: section.rows.filter((row) => row.num != null) })).filter((section) => section.rows.length > 0);
  }, [content.data, settings, onChange]);

  if (content.isFetching) return <p className="text-app-text-muted">{m.common_loading()}</p>;
  if (content.error) return <p role="alert" className="text-status-danger">{m.experiment_setup_read_error()}</p>;
  if (editor && onChange) return <SetupEditor {...editor} sections={sections} settings={settings} originalKnobs={content.data?.knobs} carId={carId ?? null} onChange={onChange} />;
  return <SetupSections sections={sections} settings={settings} originalKnobs={content.data?.knobs} onChange={onChange} />;
}

import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  LMU_PARAMETERS,
  LMU_SYMPTOMS,
  getParameterAdvice,
  getSymptomAdvice,
  type AdviceAvailability,
} from "@raceiq/game-lmu-metadata/setups/knowledge";
import { getOfficialLmuSetupKnowledge } from "@raceiq/game-lmu-metadata/setups/official-knowledge";
import type { SvmDocument } from "@raceiq/game-lmu-metadata/setups/svm";
import { lapScopeGameId } from "@raceiq/assistant/mastra/tools/lap-scope";
import { loadActiveExperimentContext } from "../../experiments/setup-lineage";

const InputSchema = z.object({
  topicId: z.string().trim().max(128).optional(),
});

const OutputSchema = z.object({
  available: z.boolean(),
  topicId: z.string().nullable(),
  knowledge: z.string(),
  applicability: z.enum(["available", "unavailable", "unknown"]),
});

function formatCatalog(): string {
  return [
    "Parameters:",
    ...LMU_PARAMETERS.map(({ id, name }) => `- ${id}: ${name}`),
    "Symptoms:",
    ...LMU_SYMPTOMS.map(({ id, name }) => `- ${id}: ${name}`),
  ].join("\n");
}

function formatOfficial(parameterId: string): string {
  return getOfficialLmuSetupKnowledge(parameterId)
    .map((topic) => [
      `Official: ${topic.title}`,
      topic.summary,
      ...topic.facts,
      ...topic.sources.map((source) => `Source: ${source.title} — ${source.url} (reviewed ${source.reviewedAt})`),
    ].join("\n"))
    .join("\n\n");
}

type KnowledgeOutput = z.infer<typeof OutputSchema>;
type LmuParameter = (typeof LMU_PARAMETERS)[number];
type LmuSymptom = (typeof LMU_SYMPTOMS)[number];

function getApplicability(availability: AdviceAvailability): KnowledgeOutput["applicability"] {
  return availability.unknown ? "unknown" : availability.available ? "available" : "unavailable";
}

function isSessionId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

async function loadBoundSetup(gameId: unknown, sessionId: unknown): Promise<{ document: SvmDocument | null; status: string }> {
  if (gameId !== "lmu") {
    return { document: null, status: "No LMU experiment setup is bound; car applicability unknown." };
  }
  if (!isSessionId(sessionId)) {
    return { document: null, status: "LMU request context has no valid numeric session ID; car applicability unknown." };
  }
  const context = await loadActiveExperimentContext(sessionId);
  if (context.ok && context.gameId === "lmu") {
    return { document: context.setup as SvmDocument, status: "Current guarded LMU experiment setup loaded." };
  }
  return {
    document: null,
    status: `LMU experiment setup unavailable (${context.ok ? "session is not LMU" : context.error}); car-specific applicability unknown.`,
  };
}

function formatParameterAdvice({ item, availability }: ReturnType<typeof getParameterAdvice>[number]): string {
  return JSON.stringify({
    item,
    availability: { applicability: getApplicability(availability), reason: availability.reason },
  }, null, 2);
}

function formatSymptomAdvice({ item }: ReturnType<typeof getSymptomAdvice>[number]): string {
  return [
    `${item.group} — ${item.name}`,
    item.description,
    `Initial check: ${item.quick}`,
    "Causes:",
    ...item.causes.map(({ label, fix, availability }) =>
      `- ${label}: ${fix} — ${getApplicability(availability)}${availability.reason ? ` (${availability.reason})` : ""}`),
  ].join("\n");
}

function describeTopic(
  document: SvmDocument | null,
  parameter: LmuParameter | undefined,
  symptom: LmuSymptom | undefined,
): { sections: string[]; applicability: KnowledgeOutput["applicability"] } {
  const parameterAdvice = getParameterAdvice(document);
  const symptomAdvice = symptom ? getSymptomAdvice(document).find((advice) => advice.item.id === symptom.id)! : null;
  const causeIds = symptom ? symptom.causes.map((cause) => cause.id) : [];
  const targetParameters = (parameter ? [parameter.id] : causeIds)
    .map((id) => parameterAdvice.find((advice) => advice.item.id === id))
    .filter((advice) => advice !== undefined);
  const officialIds = [...new Set([...(parameter ? [parameter.id] : []), ...causeIds])];
  const community = [
    "Community tuning advice (qualitative, unverified; not official game documentation):",
    symptomAdvice ? formatSymptomAdvice(symptomAdvice) : "",
    ...targetParameters.map(formatParameterAdvice),
    "Click scales and setting bounds are not established by this advice; verify actual in-game controls and setup.",
  ].filter(Boolean).join("\n\n");
  return {
    sections: [officialIds.map(formatOfficial).filter(Boolean).join("\n\n"), community],
    applicability: getApplicability((parameter ? targetParameters[0]! : symptomAdvice!).availability),
  };
}

export const getLmuSetupKnowledgeTool = createTool({
  id: "get-lmu-setup-knowledge",
  description:
    "Retrieve reviewed LMU setup reference by exact parameter or symptom ID. Without topicId, list the available topic catalog. " +
    "For symptom retrieval, include advice for its cause-related parameters. Uses current experiment setup only when request context is bound to LMU; read-only.",
  inputSchema: InputSchema,
  outputSchema: OutputSchema,
  execute: async (inputData, execCtx): Promise<KnowledgeOutput> => {
    const topicId = inputData.topicId ?? null;
    const requestContext = execCtx?.requestContext;
    const gameId = requestContext?.get("gameId") ?? lapScopeGameId(requestContext);
    if (gameId != null && gameId !== "lmu") {
      return {
        available: false,
        topicId,
        knowledge: "This reference is available only for LMU.",
        applicability: "unavailable",
      };
    }
    if (topicId === null) {
      return {
        available: true,
        topicId: null,
        knowledge: formatCatalog(),
        applicability: "unknown",
      };
    }

    const parameter = LMU_PARAMETERS.find((item) => item.id === topicId);
    const symptom = LMU_SYMPTOMS.find((item) => item.id === topicId);
    if (!parameter && !symptom) {
      return {
        available: false,
        topicId,
        knowledge: `Unknown topic ID. Available topics:\n${formatCatalog()}`,
        applicability: "unknown",
      };
    }

    const setup = await loadBoundSetup(gameId, requestContext?.get("sessionId"));
    const { sections, applicability } = describeTopic(setup.document, parameter, symptom);
    return {
      available: true,
      topicId,
      knowledge: [setup.status, ...sections].filter(Boolean).join("\n\n"),
      applicability,
    };
  },
});

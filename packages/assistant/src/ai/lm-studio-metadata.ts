import {
  LOCAL_REASONING_OPTIONS,
  normalizeLocalEndpoint,
  type LocalModelReasoning,
  type LocalReasoningOption,
} from "@raceiq/shared/integrations/ai/local-reasoning";
import { isAnthropicEndpoint } from "./openai-compatible-headers";

export type LmStudioReasoningWire = Readonly<Record<LocalReasoningOption, string | null>>;

/**
 * `reasoning_effort` value LM Studio applies for each option. Null keeps the option disabled.
 * Only a passed live check may fill in a value (docs/contributing/ai-provider-testing.md): LM Studio can
 * answer 200 and ignore a value, so its documentation or a scripted server proves nothing.
 */
export const LM_STUDIO_REASONING_WIRE: LmStudioReasoningWire = { on: null, off: null };

const METADATA_TTL_MS = 5 * 60 * 1000;
const METADATA_FAILURE_TTL_MS = 30 * 1000;
const METADATA_TIMEOUT_MS = 3000;

interface LmStudioMetadata {
  contextLengths: Map<string, number>;
  /** Null when the server is not LM Studio. */
  reasoning: Map<string, LocalModelReasoning | null> | null;
}

interface LmStudioMetadataResult extends LmStudioMetadata {
  /** Why no model list was read; null when the server answered, whether or not it is LM Studio. */
  failure: "server_unreachable" | "server_error" | null;
}

type NativeModel = {
  id?: unknown;
  key?: unknown;
  type?: unknown;
  state?: unknown;
  variants?: unknown;
  capabilities?: { reasoning?: unknown } | null;
  loaded_context_length?: unknown;
  loaded_instances?: Array<{ id?: unknown; config?: { context_length?: unknown } }>;
};

let cachedMetadata: { key: string; metadata: LmStudioMetadataResult; at: number } | null = null;

/** Read one model's `capabilities.reasoning`. Options RaceIQ does not know are dropped. */
export function parseLmStudioReasoning(raw: unknown, wire: LmStudioReasoningWire = LM_STUDIO_REASONING_WIRE): LocalModelReasoning | null {
  const { allowed_options: advertised, default: modelDefault } = (raw ?? {}) as { allowed_options?: unknown; default?: unknown };
  if (!Array.isArray(advertised)) return null;
  const allowedOptions = LOCAL_REASONING_OPTIONS.filter((option) => advertised.includes(option));
  if (allowedOptions.length === 0) return null;
  return {
    allowedOptions,
    default: allowedOptions.find((option) => option === modelDefault) ?? null,
    selectable: allowedOptions.filter((option) => wire[option] !== null),
  };
}

function nativeModels(data: unknown): NativeModel[] {
  const { models, data: legacy } = (data ?? {}) as { models?: unknown; data?: unknown };
  const listed = models ?? legacy;
  return Array.isArray(listed) ? listed.filter((model) => model !== null && typeof model === "object") : [];
}

function nativeModelId(model: NativeModel): string | null {
  if (typeof model.key === "string") return model.key;
  return typeof model.id === "string" ? model.id : null;
}

/** Other gateways can answer the legacy route with an OpenAI list, which has no `type` and `state`. */
function isLmStudioModelList(data: unknown): boolean {
  if (Array.isArray((data as { models?: unknown } | null)?.models)) return true;
  return nativeModels(data).some(({ type, state }) => typeof type === "string" && typeof state === "string");
}

type LoadedInstance = NonNullable<NativeModel["loaded_instances"]>[number];

/** Other names a chat can use for a model: its loaded instances and variants. An exact key always wins. */
function modelAliases(data: unknown): Map<string, { model: NativeModel; instance?: LoadedInstance }> {
  const models = nativeModels(data);
  const keys = new Set(models.map(nativeModelId));
  const aliases = new Map<string, { model: NativeModel; instance?: LoadedInstance }>();
  const add = (alias: unknown, model: NativeModel, instance?: LoadedInstance) => {
    if (typeof alias === "string" && !keys.has(alias) && !aliases.has(alias)) aliases.set(alias, { model, instance });
  };
  for (const model of models) {
    for (const instance of Array.isArray(model.loaded_instances) ? model.loaded_instances : []) add(instance?.id, model, instance);
    for (const variant of Array.isArray(model.variants) ? model.variants : []) add(variant, model);
  }
  return aliases;
}

/** Extract configured runtime context lengths from LM Studio model metadata. */
export function extractLmStudioContextLengths(data: unknown): Map<string, number> {
  const map = new Map<string, number>();
  for (const model of nativeModels(data)) {
    const id = nativeModelId(model);
    if (id === null) continue;
    const loaded = model.loaded_instances?.find((instance) => instance.id === id) ?? model.loaded_instances?.[0];
    const ctx = loaded?.config?.context_length ?? model.loaded_context_length;
    if (typeof ctx === "number" && ctx > 0) map.set(id, ctx);
  }
  for (const [alias, { model, instance }] of modelAliases(data)) {
    const id = nativeModelId(model);
    const ctx = instance?.config?.context_length ?? (id === null ? undefined : map.get(id));
    if (typeof ctx === "number" && ctx > 0) map.set(alias, ctx);
  }
  return map;
}

function reasoningByModel(data: unknown, wire: LmStudioReasoningWire): Map<string, LocalModelReasoning | null> {
  const reasoningOf = (model: NativeModel) => parseLmStudioReasoning(model.capabilities?.reasoning, wire);
  const map = new Map<string, LocalModelReasoning | null>();
  for (const model of nativeModels(data)) {
    const id = nativeModelId(model);
    if (id !== null) map.set(id, reasoningOf(model));
  }
  for (const [alias, { model }] of modelAliases(data)) map.set(alias, reasoningOf(model));
  return map;
}

/** A failed read is kept briefly, so a chat turn does not ask a refusing or silent server again for every model step. */
function freshMetadata(key: string): LmStudioMetadataResult | null {
  if (cachedMetadata?.key !== key) return null;
  const ttl = cachedMetadata.metadata.failure ? METADATA_FAILURE_TTL_MS : METADATA_TTL_MS;
  return Date.now() - cachedMetadata.at < ttl ? cachedMetadata.metadata : null;
}

function rememberMetadata(key: string, metadata: LmStudioMetadataResult): void {
  // Earlier details of the same server still say more than a failure.
  if (metadata.failure && freshMetadata(key)) return;
  cachedMetadata = { key, metadata, at: Date.now() };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isServerFailure(status: number): boolean {
  return status >= 500 || status === 401 || status === 403 || status === 429;
}

const metadataKey = (endpoint: string, apiKey: string | undefined) => JSON.stringify([normalizeLocalEndpoint(endpoint), apiKey ?? ""]);

/** Read context lengths and thinking options from LM Studio's native API, and remember them for requests. */
export async function fetchLmStudioMetadata(
  endpoint: string,
  apiKey?: string,
  wire: LmStudioReasoningWire = LM_STUDIO_REASONING_WIRE,
): Promise<LmStudioMetadataResult> {
  const base = normalizeLocalEndpoint(endpoint).replace(/\/v1$/, "");
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const signal = AbortSignal.timeout(METADATA_TIMEOUT_MS);
  const result: LmStudioMetadataResult = { contextLengths: new Map(), reasoning: null, failure: null };
  for (const path of ["/api/v1/models", "/api/v0/models"]) {
    try {
      const res = await fetch(`${base}${path}`, { headers, signal });
      if (!res.ok) {
        if (isServerFailure(res.status)) result.failure ??= "server_error";
        continue;
      }
      const text = await res.text();
      const data = parseJson(text);
      if (result.contextLengths.size === 0) result.contextLengths = extractLmStudioContextLengths(data);
      if (!isLmStudioModelList(data)) continue;
      result.reasoning = reasoningByModel(data, wire);
      result.failure = null;
      break;
    } catch {
      result.failure ??= "server_unreachable";
    }
  }
  rememberMetadata(metadataKey(endpoint, apiKey), result);
  return result;
}

/** Metadata for one model. `reasoning` is undefined when the server is not LM Studio or did not answer. */
export async function lookupLocalReasoning(endpoint: string, apiKey: string | undefined, model: string): Promise<{
  reasoning?: LocalModelReasoning | null;
  contextLength?: number;
}> {
  if (isAnthropicEndpoint(endpoint)) return {};
  const cached = freshMetadata(metadataKey(endpoint, apiKey));
  // A thinking model without a context length was not loaded yet; it can be by now.
  const isUnloaded = !!cached?.reasoning?.get(model) && !cached.contextLengths.has(model);
  const read = cached && !isUnloaded ? cached : await fetchLmStudioMetadata(endpoint, apiKey);
  const { contextLengths, reasoning } = read.failure && cached ? cached : read;
  return {
    reasoning: reasoning ? reasoning.get(model) ?? null : undefined,
    contextLength: contextLengths.get(model),
  };
}

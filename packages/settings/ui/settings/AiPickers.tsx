import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { RefreshCw } from "lucide-react";
import type { ComponentProps } from "react";
import { GEMINI_THINKING_BUDGET_OPTIONS, type ModelInfo } from "./ai-state";
import { isFastModel, isRecommendedModel, recommendedFirst } from "./recommended-model";

type Provider = { id: string; name: string };

function AiProviderPicker({
  id,
  value,
  onChange,
  providers,
  keyStatus,
  emptyLabel,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  providers?: Provider[];
  keyStatus: Record<string, boolean>;
  /** What an empty choice means, when it is not simply no provider. */
  emptyLabel?: string;
}) {
  return (
    <SearchSelect
      id={id}
      value={value}
      onChange={onChange}
      options={[
        { value: "", label: emptyLabel ?? m.ai_provider_none() },
        ...(providers ?? []).map((provider) => ({ value: provider.id, label: provider.name, disabled: provider.id !== "openai-compatible" && !keyStatus[provider.id] })),
        ...(value === "chatgpt-subscription" && !providers?.some((provider) => provider.id === value)
          ? [{ value, label: "ChatGPT subscription", disabled: true }] : []),
      ]}
      ariaLabel={m.ai_provider_label()}
    />
  );
}

export function AiModelPicker({ id, value, onChange, models, explicit = false, className, recommend = true, fast = false, emptyLabel }: {
  id: string; value: string; onChange: (value: string) => void; models: ModelInfo[]; explicit?: boolean; className?: string; recommend?: boolean; fast?: boolean;
  /** Offers an empty choice with this meaning. */
  emptyLabel?: string;
}) {
  const standard = !explicit && recommend ? isRecommendedModel : null;
  const recommends = fast ? isFastModel : standard;
  const ordered = recommends ? recommendedFirst(models, recommends) : models;
  return (
    <SearchSelect
      id={id}
      value={value}
      onChange={onChange}
      className={className}
      placeholder={explicit ? m.ai_model_label() : undefined}
      options={[
        ...(emptyLabel ? [{ value: "", label: emptyLabel }] : []),
        ...(explicit
          ? value && !models.some((model) => model.id === value) ? [{ value, label: value, disabled: true }] : []
          : [{ value: "", label: m.ai_model_default() }]),
        ...ordered.map((model) => ({
          value: model.id,
          label: model.name,
          ...(recommends?.(model.id) ? { badge: m.ai_model_recommended() } : {}),
        })),
      ]}
      ariaLabel={m.ai_model_label()}
    />
  );
}

type Refresh = { mutate: () => void };

/** The provider of one AI feature. Rows are named after the feature: `<feature>-provider`. */
export function AiProviderRow({ feature, help, ...picker }: { feature: string; help?: string } & Omit<ComponentProps<typeof AiProviderPicker>, "id">) {
  const id = `${feature}-provider`;
  return (
    <SettingRow id={id} htmlFor={id} label={m.ai_provider_label()} help={help}>
      <div className="w-65 max-w-full"><AiProviderPicker id={id} {...picker} /></div>
    </SettingRow>
  );
}

export function AiModelRow({ feature, loading, disabled, refreshModels, ...picker }: {
  feature: string; loading: boolean; disabled: boolean; refreshModels: Refresh;
} & Omit<ComponentProps<typeof AiModelPicker>, "id" | "className">) {
  const id = `${feature}-model`;
  return (
    <SettingRow id={id} htmlFor={id} label={m.ai_model_label()} help={loading && m.ai_loading_models()}>
      <Button variant="app-ghost" size="app-sm" onClick={() => refreshModels.mutate()} disabled={loading || disabled} title={m.ai_refresh_models_title()}>
        <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
        {m.ai_refresh()}
      </Button>
      <div className="w-65 max-w-full"><AiModelPicker id={id} {...picker} /></div>
    </SettingRow>
  );
}

export function AiThinkingRow({ feature, supported, value, onChange }: { feature: string; supported: boolean; value: number | null; onChange: (value: number | null) => void }) {
  const id = `${feature}-thinking-budget`;
  return (
    <SettingRow id={id} htmlFor={supported ? id : undefined} label={m.ai_thinking_label()} help={!supported && m.ai_thinking_unsupported()}>
      {supported && (
        <NativeSelect id={id} value={value == null ? "" : String(value)} onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)} className="w-40">
          <option value="">{m.label_none()}</option>
          {GEMINI_THINKING_BUDGET_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </NativeSelect>
      )}
    </SettingRow>
  );
}

/** What stands between a chosen provider and its models. */
export function AiProviderNotices({ provider, hasKey, loading, models, refreshModels, disabled, error, saveError }: {
  provider: string; hasKey: boolean; loading: boolean; models: ModelInfo[]; refreshModels: Refresh; disabled: boolean; error: string | null; saveError: string | null;
}) {
  const subscription = provider === "chatgpt-subscription";
  return (
    <>
      {subscription && <AiSubscriptionUsage ready={hasKey} />}
      {provider !== "" && !subscription && !hasKey && <p className="text-app-detail text-app-text-secondary">{m.ai_add_key_hint()}</p>}
      {provider !== "" && hasKey && !loading && models.length === 0 && <AiNoModelsNotice onRefresh={() => refreshModels.mutate()} disabled={disabled} />}
      {error && <p className="text-app-detail text-status-danger">{error}</p>}
      {saveError && <p className="text-app-detail text-status-danger">{saveError}</p>}
    </>
  );
}

function AiSubscriptionUsage({ ready }: { ready: boolean }) {
  return (
    <p className="text-app-detail text-app-text-secondary" role="status">
      {m.ai_chatgpt_limit()}{" "}
      {!ready && <>{m.ai_chatgpt_continue()} · </>}
      <a className="underline" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">{m.ai_chatgpt_usage()}</a>
    </p>
  );
}

function AiNoModelsNotice({ onRefresh, disabled }: { onRefresh: () => void; disabled: boolean }) {
  return (
    <div className="flex items-center gap-2 text-app-detail text-app-text-secondary">
      <span>{m.ai_no_models()}</span>
      <Button variant="app-ghost" size="app-sm" onClick={onRefresh} disabled={disabled}>
        <RefreshCw className="size-3" />
        {m.ai_refresh()}
      </Button>
    </div>
  );
}

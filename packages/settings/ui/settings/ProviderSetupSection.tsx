import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { endpointRequiresApiKey } from "@raceiq/shared/integrations/ai/providers";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { ProviderSetupState } from "./ai-state";
import { PROVIDER_KEY_LABELS, PROVIDER_KEY_MAP } from "./ai-state";
import { ChatGptAccountSetup } from "./ChatGptAccountSetup";

export function ProviderSetupSection({ state }: { state: ProviderSetupState }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState(state.localEndpoint);
  useEffect(() => setEndpoint(state.localEndpoint), [state.localEndpoint]);
  const [keyError, setKeyError] = useState<{ provider: string; message: string } | null>(null);
  const saveKey = async (provider: string, value: string) => {
    setKeyError(null);
    try {
      await state.saveKey(provider, value);
    } catch {
      setKeyError({ provider, message: value ? m.ai_save_key_failed() : m.ai_clear_key_failed() });
    }
  };
  return (
    <SettingGroup title={m.ai_settings_title()} description={m.ai_add_key_hint()}>
      {Object.entries(PROVIDER_KEY_LABELS).map(([provider, info]) => {
        const providerKey = PROVIDER_KEY_MAP[provider];
        const stored = state.keyStatus[provider] ?? false;
        const missingRequiredKey = provider === "openai-compatible" && !stored && endpointRequiresApiKey(state.localEndpoint);
        // The OpenAI-compatible key is optional for most servers; a saved endpoint is enough to use them.
        const configured = stored || (provider === "openai-compatible" && state.localEndpoint.trim() !== "" && !missingRequiredKey);
        const isExpanded = expanded === provider;
        return (
          <div key={provider} className="space-y-3">
            <SettingRow
              id={`ai-key-${provider}`}
              label={info.label.replace(" API Key", "")}
              help={configured && <span className="text-status-success">{m.ai_configured()}</span>}
            >
              <Button variant="app-ghost" aria-expanded={isExpanded} onClick={() => setExpanded(isExpanded ? null : provider)}>
                {isExpanded ? m.common_close() : m.common_edit()}
              </Button>
            </SettingRow>
            {isExpanded && (
              <div className="space-y-3 rounded-lg bg-app-card-raised p-4">
                {provider === "openai-compatible" && (
                  <div>
                    <Label htmlFor="ai-provider-endpoint" className="mb-1.5 text-app-detail text-app-text">
                      {m.ai_endpoint_label()}
                    </Label>
                    <Input
                      id="ai-provider-endpoint"
                      autoComplete="off"
                      value={endpoint}
                      onChange={(event) => setEndpoint(event.target.value)}
                      onBlur={() => { if (endpoint !== state.localEndpoint) void state.saveEndpoint(endpoint); }}
                      className="font-mono"
                    />
                  </div>
                )}
                <div>
                  <Label htmlFor={`ai-provider-key-${provider}`} className="mb-1.5 text-app-detail text-app-text">
                    {info.label}
                  </Label>
                  <div className="flex items-center gap-1.5">
                    <Input
                      id={`ai-provider-key-${provider}`}
                      type="password"
                      autoComplete="new-password"
                      value={state.keys[providerKey] ?? ""}
                      onChange={(event) => state.setKey(providerKey, event.target.value)}
                      onBlur={(event) => { const value = event.currentTarget.value.trim(); if (value) void saveKey(providerKey, value); }}
                      placeholder={stored ? m.ai_key_stored_placeholder() : info.placeholder}
                      className="font-mono"
                    />
                    {stored && (
                      <Button variant="destructive-outline" size="icon-sm" onClick={() => void saveKey(providerKey, "")} title={m.ai_clear_key_title()}>
                        <X className="size-3.5" />
                      </Button>
                    )}
                  </div>
                  {keyError?.provider === providerKey && <p role="alert" className="mt-1 text-app-detail text-status-danger">{keyError.message}</p>}
                  {missingRequiredKey && <p className="mt-1 text-app-detail text-status-warning">{m.ai_add_key_hint()}</p>}
                </div>
              </div>
            )}
          </div>
        );
      })}
      <ChatGptAccountSetup />
    </SettingGroup>
  );
}

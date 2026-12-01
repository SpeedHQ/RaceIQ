import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { m } from "@/paraglide/messages";
import type { ProviderSetupState } from "./ai-state";
import { PROVIDER_KEY_LABELS, PROVIDER_KEY_MAP } from "./ai-state";
import { ChatGptAccountSetup } from "./ChatGptAccountSetup";

const ENDPOINT_PRESETS = [
  { name: "LM Studio", port: "1234" },
  { name: "Unsloth Studio", port: "8888" },
] as const;

function parseEndpoint(endpoint: string): URL | null {
  try {
    return new URL(endpoint);
  } catch {
    return null;
  }
}

// Presets keep the configured host so a server on another machine stays reachable.
function endpointForPort(endpoint: string, port: string): string {
  const url = parseEndpoint(endpoint) ?? new URL("http://localhost/v1");
  return `${url.protocol}//${url.hostname}:${port}/v1`;
}

export function ProviderSetupSection({ state }: { state: ProviderSetupState }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState(state.localEndpoint);
  useEffect(() => setEndpoint(state.localEndpoint), [state.localEndpoint]);
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-app-text">{m.ai_settings_title()}</h2>
        <p className="mt-1 max-w-xl text-xs text-app-text-muted">{m.ai_analysis_provider_desc()}</p>
      </div>
      <div className="max-w-xl divide-y divide-app-border-input rounded border border-app-border-input bg-app-surface">
        {Object.entries(PROVIDER_KEY_LABELS).map(([provider, info]) => {
          const providerKey = PROVIDER_KEY_MAP[provider];
          const stored = state.keyStatus[provider] ?? false;
          // The OpenAI-compatible key is optional; a saved endpoint is enough to use it.
          const configured = stored || (provider === "openai-compatible" && state.localEndpoint.trim() !== "");
          const isExpanded = expanded === provider;
          return (
            <div key={provider} className="px-3 py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <span className="text-sm font-medium text-app-text">{info.label.replace(" API Key", "")}</span>
                  {configured && <span className="rounded border border-status-success/40 px-1.5 py-0.5 text-app-caption uppercase tracking-wider text-status-success">{m.ai_configured()}</span>}
                </span>
                <Button variant="app-ghost" size="app-sm" onClick={() => setExpanded(isExpanded ? null : provider)}>
                  {isExpanded ? m.common_close() : m.common_edit()}
                </Button>
              </div>
              {isExpanded && (
                <div className="mt-3 space-y-3">
                  {provider === "openai-compatible" && (
                    <div>
                      <Label htmlFor="ai-provider-endpoint" className="mb-1 block text-xs text-app-text-muted">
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
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-xs text-app-text-muted">{m.ai_endpoint_presets_label()}</span>
                        <ToggleGroup
                          value={ENDPOINT_PRESETS.filter((preset) => parseEndpoint(endpoint)?.port === preset.port).map((preset) => preset.port)}
                          variant="app-outline"
                          size="sm"
                          aria-label={m.ai_endpoint_presets_label()}
                          onValueChange={(values) => {
                            const port = values[0];
                            if (!port) return;
                            const next = endpointForPort(endpoint, port);
                            setEndpoint(next);
                            void state.saveEndpoint(next);
                          }}
                        >
                          {ENDPOINT_PRESETS.map((preset) => (
                            <ToggleGroupItem key={preset.port} value={preset.port} className="aria-pressed:bg-app-accent/10 aria-pressed:text-app-accent">
                              {preset.name}
                            </ToggleGroupItem>
                          ))}
                        </ToggleGroup>
                      </div>
                    </div>
                  )}
                  <div>
                    <Label htmlFor={`ai-provider-key-${provider}`} className="mb-1 block text-xs text-app-text-muted">
                      {info.label}
                    </Label>
                    <div className="flex items-center gap-1.5">
                      <Input
                        id={`ai-provider-key-${provider}`}
                        type="password"
                        autoComplete="new-password"
                        value={state.keys[providerKey] ?? ""}
                        onChange={(event) => state.setKey(providerKey, event.target.value)}
                        onBlur={(event) => { const value = event.currentTarget.value.trim(); if (value) void state.saveKey(providerKey, value); }}
                        placeholder={stored ? m.ai_key_stored_placeholder() : info.placeholder}
                        className="font-mono"
                      />
                      {stored && (
                        <Button variant="destructive-outline" size="icon-sm" onClick={() => void state.saveKey(providerKey, "")} title={m.ai_clear_key_title()}>
                          <X className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        <ChatGptAccountSetup />
      </div>
    </section>
  );
}

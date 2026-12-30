import { useState } from "react";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Label } from "@raceiq/client-ui/label";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { Textarea } from "@raceiq/client-ui/textarea";
import { Alert, AlertTitle, AlertDescription } from "@raceiq/client-ui/alert";
import { AccessSetupForm, accessErrorMessage, accessFailure } from "./AccessSetupForm";
import { useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { DashboardShareLinks } from "./DashboardShareLinks";
import { dashboardPort } from "@raceiq/client-platform/routes/dashboard-share";

export function AccessSection() {
  const { status, refresh } = useDashboardAuth();
  const [hosts, setHosts] = useState(status.network?.hosts ?? ["127.0.0.1"]);
  const [origins, setOrigins] = useState(status.network?.origins.join("\n") ?? "");
  const [originsEnabled, setOriginsEnabled] = useState(status.network?.originsEnabled ?? false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const addresses = [{ name: m.access_localhost(), address: "127.0.0.1", tailnet: false }, ...status.interfaces];
  const knownAddresses = new Set(addresses.map((value) => value.address));
  const selectedUnavailableHosts = hosts
    .filter((host) => host !== "127.0.0.1" && host !== "0.0.0.0" && host !== "::" && !knownAddresses.has(host))
    .map((address) => ({ name: address, address, tailnet: false, unavailable: true }));
  const selectableAddresses = [...addresses, ...selectedUnavailableHosts];
  const port = dashboardPort(status.port);
  const urls = [
    ...new Set([
      window.location.origin,
      ...hosts.filter((host) => host !== "0.0.0.0" && host !== "::").map((host) => `http://${host.includes(":") ? `[${host}]` : host}:${port}`),
      ...origins
        .split(/\r?\n/)
        .map((origin) => origin.trim())
        .filter(Boolean),
    ]),
  ];
  return (
    <div className="space-y-9">
      {status.overrides.length > 0 && (
        <Alert>
          <AlertTitle>{m.access_override_title()}</AlertTitle>
          <AlertDescription>
            {m.access_override()} <code>{status.overrides.join(", ")}</code>
            {status.allowedOriginsOverride && <p>{status.allowedOriginsOverride}</p>}
          </AlertDescription>
        </Alert>
      )}
      <div className="space-y-4">
        {status.method === "discord"
          ? <p className="text-app-subtext text-app-text">{m.ob_online_choice_online_desc()}</p>
          : <AccessSetupForm protectedAccess={status.protected} overridden={status.overrides.includes("SERVER_PASSWORD")} onComplete={refresh} />}
        {status.protected && (
          <Button
            variant="outline"
            className="!rounded-full"
            onClick={async () => {
              const response = await client.api.auth.logout.$post();
              if (response.ok) {
                queryClient.clear();
                await refresh();
              } else setError(m.access_request_failed());
            }}
          >
            {m.access_logout()}
          </Button>
        )}
      </div>
      <DashboardShareLinks status={status} />
      <form
        className="space-y-6"
        onSubmit={async (event) => {
          event.preventDefault();
          setSaving(true);
          setMessage("");
          setError("");
          try {
            const response = await client.api.auth.network.$put({
              json: {
                originsEnabled,
                hosts,
                origins: origins
                  .split(/\r?\n/)
                  .map((origin) => origin.trim())
                  .filter(Boolean),
              },
            });
            if (!response.ok) {
              throw await accessFailure(response);
            }
            await refresh();
            setMessage(m.access_restart());
          } catch (failure) {
            setError(accessErrorMessage(failure));
          } finally {
            setSaving(false);
          }
        }}
      >
        <SettingGroup id="network-interfaces" title={m.access_interfaces()} description={m.access_interfaces_help()}>
          {hosts.includes("0.0.0.0") && (
            <Alert>
              <AlertTitle>{m.access_legacy_title()}</AlertTitle>
              <AlertDescription>{m.access_legacy()}</AlertDescription>
            </Alert>
          )}
          {selectableAddresses.map((value) => (
            <div key={value.address} className="flex items-center justify-between gap-7">
              <Label htmlFor={`bind-${value.address}`} className="min-w-0 break-words text-app-subtext leading-snug text-app-text">
                {value.name} · {value.address}
                {value.address !== "127.0.0.1" && !("unavailable" in value) && (value.tailnet ? ` (${m.access_tailnet()})` : ` (${m.access_lan()})`)}
              </Label>
              <Switch
                id={`bind-${value.address}`}
                disabled={status.overrides.includes("SERVER_HOST")}
                checked={hosts.includes(value.address)}
                onCheckedChange={(checked) =>
                  setHosts((current) => (checked ? [...current.filter((host) => host !== "0.0.0.0" && host !== "::"), value.address] : current.filter((host) => host !== value.address)))
                }
              />
            </div>
          ))}
        </SettingGroup>
        <SettingRow
          id="access-origins-enabled"
          htmlFor="access-origins-enabled"
          label={m.access_origins_enabled()}
          help={status.allowedOriginsOverride ? m.access_origins_managed() : m.access_origins_enabled_help()}
        >
          <Switch
            id="access-origins-enabled"
            disabled={Boolean(status.allowedOriginsOverride)}
            checked={Boolean(status.allowedOriginsOverride) || originsEnabled}
            onCheckedChange={setOriginsEnabled}
          />
        </SettingRow>
        <SettingRow id="access-origins" htmlFor="access-origins" label={m.access_domains()} help={m.access_domains_help()} stacked>
          <Textarea
            id="access-origins"
            disabled={Boolean(status.allowedOriginsOverride) || !originsEnabled}
            value={origins}
            onChange={(event) => setOrigins(event.target.value)}
            placeholder="http://raceiq.example-tailnet.ts.net:3117"
          />
        </SettingRow>
        <p className="text-app-detail text-app-text-secondary">{m.access_origins_safety()}</p>
        {!status.protected && (
          <Alert>
            <AlertTitle>{m.access_warning_title()}</AlertTitle>
            <AlertDescription>{m.access_warning()}</AlertDescription>
          </Alert>
        )}
        <div className="space-y-1 text-app-detail text-app-text-secondary">
          <p>{m.access_tunnel_help()}</p>
          <a className="underline underline-offset-2" href="https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/" target="_blank" rel="noreferrer">
            {m.access_tunnel_instructions()}
          </a>
        </div>
        <Button type="submit" className="!rounded-full" disabled={saving || hosts.length === 0}>
          {m.access_save_network()}
        </Button>
        {message && <p role="status" className="text-app-detail text-app-text-secondary">{message}</p>}
        {error && <p role="alert" className="text-app-detail text-status-danger">{error}</p>}
      </form>
      <SettingGroup id="dashboard-urls" title={m.access_urls()} description={m.access_urls_help()}>
        <ul className="space-y-1.5 text-app-subtext">
          {urls.map((url) => (
            <li key={url}>
              <a className="break-all underline underline-offset-2" href={url} target="_blank" rel="noreferrer">
                {url}
              </a>
            </li>
          ))}
        </ul>
        <p className="text-app-detail text-app-text-secondary">
          {m.access_active_interfaces()} <code>{status.activeHosts.join(", ")}</code>
        </p>
      </SettingGroup>
    </div>
  );
}

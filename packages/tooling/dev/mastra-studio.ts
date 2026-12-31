import { dashboardName } from "./dashboard-name";

const isPort = (value: number) => Number.isInteger(value) && value >= 1 && value <= 65535;

async function fetchBackendPort(url: string): Promise<string> {
  const response = await fetch(new URL("/api/auth/status", url), { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { port } = await response.json();
  if (!isPort(port)) throw new Error("Invalid backend port");
  return String(port);
}

async function backendPort(): Promise<string> {
  if (process.env.SERVER_PORT) return process.env.SERVER_PORT;
  const url = (await Bun.$`portless get ${dashboardName()}`.text()).trim();
  try {
    return await fetchBackendPort(url);
  } catch (cause) {
    throw new Error(`Cannot discover the backend at ${url}. Start bun dev:web in this checkout, or set SERVER_PORT for a standalone server.`, { cause });
  }
}

const port = process.env.PORT ?? "4111";

const proc = Bun.spawn(
  [
    "bunx",
    "mastra@1.19.0",
    "studio",
    "--port",
    port,
    "--server-host",
    "localhost",
    "--server-port",
    await backendPort(),
    "--server-protocol",
    "http",
    "--server-api-prefix",
    "/studio-api",
  ],
  { stdio: ["inherit", "inherit", "inherit"] },
);

process.exit(await proc.exited);

import { m } from "@raceiq/client-platform/messages";
import { AccSetupJsonSchema, setupFileFormat, setupFileRejectReason } from "@raceiq/shared/racing/setups/file-formats";
import type { InspectedCarSetup } from "../../../contracts";
import type { StartGameId } from "../../../contracts/start";

type SetupPayload = { fileName: string } & ({ contentBase64: string; content?: never } | { content: string; contentBase64?: never });

export interface ReadSetupFile {
  payload: SetupPayload;
  carKey: string | null;
}

const BASE64_CHUNK = 8192;

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
  return btoa(binary);
}

/** Validates a dropped or browsed setup file; throws an Error whose message is ready to show. */
export async function readSetupFile(
  gameId: StartGameId,
  file: File,
  inspect: (contentBase64: string) => Promise<InspectedCarSetup>,
): Promise<ReadSetupFile> {
  const rejected = setupFileRejectReason(gameId, file.name);
  if (rejected) throw new Error(rejected);
  if (setupFileFormat(gameId).payload === "binary") {
    const contentBase64 = await fileToBase64(file);
    const info = await inspect(contentBase64).catch(() => {
      throw new Error(m.experiment_setup_read_error());
    });
    return { payload: { fileName: file.name, contentBase64 }, carKey: info.carName ?? info.carModel };
  }
  const content = await file.text();
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    throw new Error(m.setup_file_invalid());
  }
  const parsed = AccSetupJsonSchema.safeParse(json);
  if (!parsed.success) throw new Error(m.setup_file_invalid());
  return { payload: { fileName: file.name, content }, carKey: parsed.data.carName };
}

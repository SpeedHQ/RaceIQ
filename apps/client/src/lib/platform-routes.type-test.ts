import type { AppType } from "@raceiq/backend/routes/index";
import type { PlatformRoutes } from "@raceiq/client-platform/rpc/platform-routes";
import type { ExtractSchema } from "hono/types";

type Backend = ExtractSchema<AppType>;
type Platform = ExtractSchema<PlatformRoutes>;
type Accepts<Real, Declared> = Real extends { input: infer RealInput; output: infer RealOutput }
  ? Declared extends { input: infer Input; output: infer Output }
    ? [Input] extends [RealInput] ? unknown extends Output ? true : [RealOutput] extends [Output] ? true : false : false
    : false
  : false;

type Mismatch = {
  [Path in keyof Platform]: {
    [Method in keyof Platform[Path]]: Path extends keyof Backend
      ? Method extends keyof Backend[Path]
        ? false extends Accepts<Backend[Path][Method], Platform[Path][Method]> ? `${Path & string} ${Method & string}` : never
        : `${Path & string} ${Method & string}`
      : `${Path & string} ${Method & string}`;
  }[keyof Platform[Path]];
}[keyof Platform];

// fallow-ignore-next-line unused-export -- tsc checks this route contract at compile time; nothing imports it
export const mismatches = [] as Mismatch[] satisfies never[];

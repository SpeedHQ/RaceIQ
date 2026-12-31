export class SplitFailure extends Error {
  // fallow-ignore-next-line unused-class-member -- Effect.catchTag and typed error channels discriminate failures by _tag
  readonly _tag = "SplitFailure";
  readonly code: "IO" | "FORMAT" | "VERIFY" | "GAME" | "SOURCE_REVISION" | "PROTOCOL" | "UNKNOWN";
  constructor(code: "IO" | "FORMAT" | "VERIFY" | "GAME" | "SOURCE_REVISION" | "PROTOCOL" | "UNKNOWN", message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

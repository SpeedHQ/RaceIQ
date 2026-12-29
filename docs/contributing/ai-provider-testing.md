# AI provider testing

Provider internals and live test commands. Users configure providers with the [OpenAI-compatible](../../user-docs/guides/openai-compatible-ai.md) and [DeepSeek](../../user-docs/guides/deepseek-ai.md) guides.

## DeepSeek provider

| Capability | Detail |
| --- | --- |
| Endpoint | Fixed `https://api.deepseek.com`; no endpoint field |
| Chat completions | OpenAI-compatible `/chat/completions` |
| Model list | `GET /models`; preselects `deepseek-flash`, also offers `deepseek-v4-pro`; falls back to a built-in list and logs the failure under `[AI]` |
| Tool calls | Supported, so the driver coach keeps every tool (`record_drill`, `compare_laps`, …) |
| Reasoning | Switched off for analysis requests, so the answer keeps the whole output budget |
| Context window | 1,000,000 tokens |
| Image input | `deepseek-flash` only; `deepseek-v4-pro` is text-only |
| JSON output | Structured requests ask for `json_object` with the schema in the prompt, because DeepSeek rejects `json_schema` |

DeepSeek is not handled by the OpenAI-compatible provider. Auto-tune uses the provider and model selected for auto-tune, or the analysis settings when those fields are empty; unsupported providers produce an error instead of switching providers.

## AI quality evaluations

Save the provider API key in **Settings → AI**, then select the evaluation model explicitly:

```sh
EVALS_PROVIDER=deepseek EVALS_MODEL=deepseek-flash bun run test:ai
EVALS_PROVIDER=deepseek EVALS_MODEL=deepseek-flash bun run ai:baseline
```

`EVALS_MODEL` is required; evaluation runs do not select a fallback model. DeepSeek evaluation requests disable thinking, matching production analysis requests.

In Linux source checkouts the development keystore is process-local and in memory, so a key saved in a running server is unavailable to a separate evaluation CLI process. macOS and Windows use their OS credential stores.

## Local LM Studio smoke test

With LM Studio running:

```sh
LM_STUDIO_E2E=1 bun test packages/assistant/test/integration/ai/providers/lm-studio-e2e.test.ts
```

Optional variables: `LM_STUDIO_BASE_URL`, `LM_STUDIO_MODEL`. If authentication is required, save the OpenAI-compatible API key in Settings. The test skips when `CI` is set.

### Thinking options: live check

LM Studio can answer 200 and ignore a `reasoning_effort` value, so its documentation or a scripted server cannot show that On or Off works. Until this check passes, both values in `LM_STUDIO_REASONING_WIRE` (`packages/assistant/src/ai/lm-studio-metadata.ts`) stay `null`, and Settings shows On and Off as unavailable.

Use LM Studio 0.4.8 or later with the model downloaded:

```sh
LM_STUDIO_E2E=1 LM_STUDIO_MODEL=qwen/qwen3.5-9b bun test packages/assistant/test/integration/ai/providers/lm-studio-e2e.test.ts
```

The run tries each candidate value three times, then runs a chat with a tool call, a lap analysis and a comparison with Model default and with On. It prints the values that worked under `values for LM_STUDIO_REASONING_WIRE`.

The check passes for an option only if the whole test passes and a value is printed for it. Copy that value into `LM_STUDIO_REASONING_WIRE`, and record the LM Studio version and the printed results in the pull request. Leave an option without a printed value at `null`.

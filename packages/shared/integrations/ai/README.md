# AI integration

Shared AI prompt utilities for chat, setup guidance, and UI-facing diagnostics.

## Purpose
- Centralize user-visible prompt fragments used by server-side assistants.
- Keep AI output language handling and policy text in one place.
- Keep exports minimal and serializable for server and client prompt assembly.

## Key modules
- `prompt-snippets.ts`
  - `TRACK_GUIDE_PROMPT`
  - `ADJUSTMENT_FORMAT_PROMPT`
- `language.ts`
  - `aiLanguageName`
  - `aiLanguageInstruction`
- `context-window.ts`
  - `contextWindowFor`
- `providers.ts`
  - `AI_PROVIDERS`, `AiProvider`, and `isAiProvider` define browser-safe provider metadata.
- `tool-widgets.ts`
  - `TOOL_WIDGET_SCHEMAS` describes the chat tool results that the UI shows as cards.

## Browser vs Node boundary
- All modules are pure and can run in browser bundles.
- `contextWindowFor` is currently UI-only by contract comment, but still pure and import-safe.
- `aiLanguageInstruction` is server-facing prompt text, currently used in AI prompt builders.

## Dependency direction
- `language.ts` depends on `packages/shared/platform/i18n/locales.ts`.
- Consumers import these leaves directly:
  - Server prompts: `packages/shared/integrations/ai/language`, `packages/shared/integrations/ai/prompt-snippets`
  - Client UI helpers: `packages/shared/integrations/ai/context-window`
- No re-export barrel used in this domain.

## Add/extend safely
- Add new prompt policy text as a new named export in `prompt-snippets.ts`.
- Keep `aiLanguageInstruction` strict: return empty string for English baseline unless a translated language is requested.
- Add/adjust context limits in `context-window.ts` only for explicit provider/model behavior, return `undefined` when unknown.
- When adding a provider, register its metadata in `providers.ts` and implement its adapter and Mastra model mapping in `packages/assistant`. Unsupported providers must fail rather than fall back to another provider.
- Prefer leaf imports, e.g. `import { ADJUSTMENT_FORMAT_PROMPT } from "@shared/integrations/ai/prompt-snippets"`.

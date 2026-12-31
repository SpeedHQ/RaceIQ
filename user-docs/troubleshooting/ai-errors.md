# AI features not working

Each AI feature (analysis, **AI Chat**, **Setup Engineer**, **Driver Profile**) has its own provider setting in **Settings → AI Analysis**. Setting up one feature doesn't set up the others.

| What you see | Try this |
| --- | --- |
| "API key not set" | Paste the key for the provider used by **that** feature and save. |
| 401 or "unauthorized" | The key was revoked or pasted with extra spaces. Paste it again. |
| **Load models** shows nothing | Check that the provider is running and a model is loaded. Endpoints usually end in `/v1`. |
| DeepSeek model list is the short built-in list | RaceIQ couldn't reach DeepSeek. You can still pick a model and save. |
| Works on the PC but the provider runs on another machine | Allow LAN access in the provider and use its network address instead of `localhost`. |
| Answers are very slow | Pick a smaller model, or give the provider more GPU in its settings. |

Setup guides: [OpenAI-compatible providers](../guides/openai-compatible-ai.md), [DeepSeek](../guides/deepseek-ai.md).

Still failing? Send a [diagnostic export](get-help.md#send-a-diagnostic-export). It records AI errors.

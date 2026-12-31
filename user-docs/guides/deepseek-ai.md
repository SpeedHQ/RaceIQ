# DeepSeek AI setup

Use DeepSeek for lap analysis, AI chat, auto-tune and driver profiles.

## Before you start

- A DeepSeek API key from <https://platform.deepseek.com/api_keys>.

## Set it up

1. Open **Settings → AI Analysis**.
2. Set **Provider** to **DeepSeek**.
3. Paste your key into **DeepSeek API Key**.
4. Select **Load models**. `deepseek-flash` is selected for you. `deepseek-v4-pro` is also available.
5. Save.
6. To use DeepSeek for **AI Chat**, **Setup Engineer** or **Driver Profile** too, repeat these steps in their sections.

There is no endpoint to enter. RaceIQ connects to DeepSeek directly, and your key is stored in your system's credential store.

## Which model?

| Model | Good for |
| --- | --- |
| `deepseek-flash` | Most people. Fast, and it can read images. |
| `deepseek-v4-pro` | Text-only. |

## Something wrong?

See [AI features not working](../troubleshooting/ai-errors.md).

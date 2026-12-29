# OpenAI-compatible AI setup

Run AI on your own PC with LM Studio, Ollama or Unsloth Studio, or use a hosted service such as OpenRouter or LiteLLM.

## 1. Start your provider

### LM Studio

1. Install [LM Studio](https://lmstudio.ai/) and load a model from **Discover** or **Local**.
2. Open the **Developer** tab and start the server.
3. Copy the endpoint. It is usually `http://localhost:1234/v1`.

### Ollama

1. Start Ollama and load a model.
2. Use its OpenAI-compatible endpoint, usually `http://localhost:11434/v1`.

### Unsloth Studio

1. Start [Unsloth Studio](https://unsloth.ai/) and load a model.
2. Create an API key in Studio's API settings.
3. The endpoint is `http://localhost:8888/v1`. Use your own port if you started Studio with `-p <port>`.

### OpenRouter

1. Copy your OpenRouter API key.
2. The endpoint is `https://openrouter.ai/api/v1`.

### OpenCode Go

1. Copy your OpenCode Console API key.
2. The endpoint is `https://opencode.ai/inference/go/openai/v1`. The address without `/go` bills pay-as-you-go instead of your Go subscription.
3. Pick a model without `-free` in its name. OpenCode only allows free models inside its own app.

## 2. Connect RaceIQ

1. Open **Settings → AI Analysis**.
2. Set **Provider** to **OpenAI-compatible**.
3. Paste the endpoint into **Endpoint**.
4. If your provider needs a key, paste it into **OpenAI-compatible API Key**.
5. Select **Load models**, pick a model, and save.

## Where your data goes

With a local provider (`localhost`), your laps never leave your PC. With a hosted provider, RaceIQ sends requests straight to that service, and its privacy policy applies.

## Something wrong?

See [AI features not working](../troubleshooting/ai-errors.md).

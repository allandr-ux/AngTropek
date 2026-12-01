# AngTropek AI Gateway

A local-first, **OmniRoute-style** AI gateway & router for **Google Gemini** and **Google AI Studio** with separate quota pools, automatic `429` failover + cooldowns, a built-in Web Dashboard, and Claude Desktop / DeepSeek Harness (`dsh`) / IDE support.

---

## Quick Start (Local OmniRoute Mode)

```bash
npm install
npm run build
npm start
# Or install globally as a CLI:
npm link
angtropek
```

Open the local dashboard at **`http://localhost:20128`** to:
- Copy your auto-generated **Gateway API Key** (`angtropek key` also prints it)
- Add, toggle, or remove **Gemini** and **AI Studio** API keys (stored in `~/.angtropek/config.json`)
- Edit **Claude Desktop** model aliases (`claude-opus-*`, `claude-sonnet-*`, `claude-haiku-*`) and the `429` fallback chain
- Watch **live request logs**, latencies, and `429` key cooldowns

CLI commands:
- `angtropek` or `angtropek start [--port 20128]` — start the gateway & dashboard
- `angtropek key` — print your gateway key
- `angtropek path` — print your config file path

---

## Client Setup

### Claude Desktop (Gateway Inference Mode)
1. **Help** → **Troubleshooting** → **Enable Developer Mode**.
2. **Developer** → **Configure Third-Party Inference…**
3. Set:
   - **Inference Provider:** `Gateway`
   - **Credential kind:** `Static API key`
   - **Gateway base URL:** `http://localhost:20128/gemini` *(or `/aistudio` for your AI Studio pool)*
   - **Gateway API key:** *(copied from dashboard or `angtropek key`)*
   - **Gateway auth scheme:** `Bearer` or `x-api-key`
4. Click **Test Connection** → **Apply Changes**, then restart Claude Desktop.

### DeepSeek Harness (`dsh`) & Other IDEs
1. **Settings** → **Models** → **Add a custom provider**.
2. Base URL:
   - **OpenAI Chat Completions:** `http://localhost:20128/v1`
   - **Gemini API:** `http://localhost:20128/v1beta`
   *(Prefix with `/gemini` or `/aistudio` to pin a specific quota.)*
3. Enter your Gateway API key and click **Fetch available models**.

---

## Optional Cloud Hosting (Render / Vercel)
Environment variables (`GATEWAY_API_KEY`, `GEMINI_API_KEY`, `AISTUDIO_API_KEY`, etc.) in `.env` or Render/Vercel dashboards override `~/.angtropek/config.json` automatically. See `render.yaml` and `vercel.json`.

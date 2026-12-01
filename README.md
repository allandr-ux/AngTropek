# AngTropek AI Gateway

A lightweight, zero-database API gateway for **Google Gemini** (`GEMINI_API_KEY`) and **Google AI Studio** (`AISTUDIO_API_KEY`) with separate quota isolation, deployable on **Render** or **Vercel**.

Supports:
- **Claude Desktop** (Gateway Inference Mode via `/v1/messages` Anthropic-to-Gemini translation)
- **DeepSeek Harness (`dsh`)** & IDEs (Cursor, Cline, Continue, OpenCode) via `/v1/chat/completions`, `/v1/messages`, or `/v1beta/*`

---

## Environment Variables

| Variable | Required | Description |
| :--- | :--- | :--- |
| `GATEWAY_API_KEY` | Yes | Single gateway key issued to your clients (comma-separated for multiple keys). |
| `GEMINI_API_KEY` | Yes* | Comma-separated API key(s) for your Google Gemini project quota (auto-failover on `429`). |
| `AISTUDIO_API_KEY` | Yes* | Comma-separated API key(s) for your separate Google AI Studio project quota (auto-failover on `429`). |
| `GEMINI_MODELS` | No | Optional override for `GET /v1/models`. When unset, `/v1/models` dynamically fetches all live `generateContent` models from Google. |
| `AISTUDIO_MODELS` | No | Optional override for AI Studio models in `GET /v1/models`. |
| `PORT` | No | Server port for local/Render (default: `3000`). |

*\*At least one of `GEMINI_API_KEY` or `AISTUDIO_API_KEY` must be set.*

---

## Quota Separation: Targeting Gemini vs. AI Studio

You can target each quota in two ways:
1. **By model prefix** (using the unified base URL):
   - `gemini/gemini-2.5-pro` → uses `GEMINI_API_KEY`
   - `aistudio/gemini-2.5-pro` → uses `AISTUDIO_API_KEY`
   - Unprefixed `gemini-2.5-pro` → defaults to `GEMINI_API_KEY` (or `AISTUDIO_API_KEY` if only that is set)
2. **By route prefix** (using separate Base URLs in clients that don't like `/` in model names):
   - `https://your-gateway.com/gemini` → always uses `GEMINI_API_KEY`
   - `https://your-gateway.com/aistudio` → always uses `AISTUDIO_API_KEY`

---

## Deploying

### Render
1. Push this repo to GitHub/GitLab.
2. Create a new **Blueprint** (uses `render.yaml`) or **Web Service** on Render:
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. Add `GATEWAY_API_KEY`, `GEMINI_API_KEY`, and `AISTUDIO_API_KEY` in Environment Variables.

### Vercel
1. Import the repo into Vercel (uses `vercel.json` + `api/index.ts`).
2. Add `GATEWAY_API_KEY`, `GEMINI_API_KEY`, and `AISTUDIO_API_KEY` in Project Settings → Environment Variables.
3. Deploy.

---

## Client Setup

### Claude Desktop (Gateway Inference Mode)
1. **Help** → **Troubleshooting** → **Enable Developer Mode**.
2. **Developer** → **Configure Third-Party Inference…**
3. Set:
   - **Inference Provider:** `Gateway`
   - **Credential kind:** `Static API key`
   - **Gateway base URL:** `https://your-gateway.onrender.com` *(or `/gemini` or `/aistudio` to pin a quota)*
   - **Gateway API key:** `<GATEWAY_API_KEY>`
   - **Gateway auth scheme:** `Bearer` or `x-api-key`
4. Click **Test Connection** → **Apply Changes**, then restart Claude Desktop.

### DeepSeek Harness (`dsh`) & Other IDEs
1. **Settings** → **Models** → **Add a custom provider**.
2. Choose your preferred protocol:
   - **OpenAI Chat Completions:** Base URL `https://your-gateway.onrender.com/v1`
   - **Anthropic Messages:** Base URL `https://your-gateway.onrender.com`
   - **Gemini API:** Base URL `https://your-gateway.onrender.com/v1beta`
   *(Or prefix with `/gemini` / `/aistudio` to pin a specific quota.)*
3. Enter `<GATEWAY_API_KEY>` and click **Fetch available models**.

# Coding Notes (TranslatorWeb)

Handoff for future edits and LLMs. Companion web app to [TranslatorApp](https://github.com/K0rnhulio/TranslatorApp).

## Architecture

- **Frontend:** React 19 + TypeScript + Vite (`src/`), built into `dist/`.
- **Backend:** Express 5 on Node 22+ (`server/index.mjs`, `server/google.mjs`) serving `dist/` and `/api/*`.
- **Container:** Multi-stage `Dockerfile` (Node 22 Alpine, exposes `3000`, healthcheck `GET /api/health`).

## Google Cloud / \$40 Credits Billing Notes (Critical)

- **Always use Vertex AI (`https://aiplatform.googleapis.com/v1/publishers/google/models/...:generateContent`)** and **Cloud Text-to-Speech (`https://texttospeech.googleapis.com/v1/text:synthesize`)** — NOT AI Studio (`generativelanguage.googleapis.com`), which uses a separate Prepay wallet and returns `HTTP 402` even when Google Cloud credits are available.
- **`VERTEX_API_KEY` (`AQ.…`):** Service-account-bound API key restricted strictly to **Agent Platform API (`aiplatform.googleapis.com`)**, with IAM role `roles/aiplatform.user` granted to the bound service account.
- **`GOOGLE_CLOUD_TTS_KEY` (`AIza…`):** Standard GCP API key restricted strictly to **Cloud Text-to-Speech API (`texttospeech.googleapis.com`)**. (`AQ.` keys are rejected with `401` by Cloud TTS.)
- **Models verified on Vertex AI (`asia-southeast1`):**
  - Fast text-to-text: `gemini-3.1-flash-lite` (`thinkingLevel: "MINIMAL"`)
  - Quality text-to-text: `gemini-3.5-flash` (`thinkingLevel: "MINIMAL"`)
  - Fallback TTS: `gemini-3.8-flash-lite-tts`
- **Cost:** Text-to-text on `gemini-3.1-flash-lite` is \$0.25 / 1M input tokens and \$1.50 / 1M output tokens (~0.004 cents per typical message). Cloud TTS Neural2 includes 1M free characters/month.

## Security & Coolify Notes

- `APP_PASSWORD` enables a timing-safe HMAC-SHA256 `HttpOnly` cookie session (`30 days`) with per-IP login rate limiting (10 failures / 15 min).
- `app.set("trust proxy", 1)` ensures `Secure` cookies work behind Coolify's Traefik TLS proxy.
- Never expose `VERTEX_API_KEY` or `GOOGLE_CLOUD_TTS_KEY` to `VITE_*` variables or client bundles.
- Never commit `.env` or secrets to git.

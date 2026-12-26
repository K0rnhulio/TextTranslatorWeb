# TranslatorWeb — Self-Hosted EN ↔ VI Text Translator

Fast, lightweight English ↔ Vietnamese text-to-text translator built for one-click **Coolify** self-hosting, powered by **Google Cloud Vertex AI** and **Cloud Text-to-Speech** (drawing directly from your Google Cloud billing credits, e.g., Google AI Ultra / \$40 GCP credits).

## Features

- **Focused EN ↔ VI UI:** Auto-detects English vs. Vietnamese, or lock a direction with one-click swap (`⇄`).
- **Vietnamese Tone & Pronoun Presets:** `Auto`, `Casual (bạn–mình)`, `Respectful (anh/chị–em)`, and `Formal`.
- **Two Vertex AI Speed/Quality Modes:**
  - **Fast (`gemini-3.1-flash-lite`):** ~350–600 ms text-to-text (\$0.25 / 1M input tokens, \$1.50 / 1M output tokens).
  - **Quality (`gemini-3.5-flash`):** Higher nuance for long or idiomatic text.
- **Listen / Speak Button (Cloud TTS):** Native EN & VI voices — **Fast (`Neural2`, ~200 ms, 1M free chars/month)** or **HD (`Chirp 3 HD`)**, Male/Female, `0.9x / 1.0x / 1.15x`, with automatic fallback to Vertex AI `gemini-3.8-flash-lite-tts` and in-memory browser replay cache.
- **Access Password / PIN Gate:** Set `APP_PASSWORD` in Coolify to protect your instance with a signed `HttpOnly` cookie and brute-force rate limiting.
- **Zero Keys in Browser:** All Google Cloud API keys stay strictly on the Node server.

## Deploy on Coolify

1. In Coolify, create a **New Resource → Public/Private Git Repository** and select `K0rnhulio/TextTranslatorWeb` (branch `main`).
2. **Build Pack:** Select **Dockerfile** (uses the included multi-stage `Dockerfile`, port `3000`, healthcheck `/api/health`).
3. **Environment Variables** (in Coolify → *Environment Variables*):

```env
VERTEX_API_KEY=AQ...
GOOGLE_CLOUD_TTS_KEY=AIza...
APP_PASSWORD=your-chosen-pin-or-password
```

4. Assign your domain (Coolify Traefik handles HTTPS automatically) and click **Deploy**.

## Local Development

```bash
cp .env.example .env
# Fill VERTEX_API_KEY and GOOGLE_CLOUD_TTS_KEY in .env
npm install
npm run dev
```

Frontend runs on `http://localhost:5173` (proxying `/api` to `http://localhost:3000`).

See [CODING.md](CODING.md) for Google Cloud / \$40 credit billing notes, Vertex AI endpoints, and architecture details.

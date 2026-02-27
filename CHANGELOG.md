# Changelog

## 5.0.0

- Reworked project from plugin-style layout to standalone runtime module.
- Added dedicated module runtime in `lib/runtime/client.ts`.
- Added `main.ts` server entrypoint with local proxy mode.
- Added OpenAI-compatible local API endpoints:
  - `POST /v1/responses`
  - `POST /v1/chat/completions`
  - `POST /v1/completions`
  - `GET /v1/models`
- Kept Ollama-compatible endpoints for convenience (`/api/*`).
- Added optional bearer auth for local API via `CODEX_PROXY_API_KEY`.
- Refreshed docs and repository structure for publish-ready state.

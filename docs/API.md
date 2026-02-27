# API Contract

Default local address: `http://127.0.0.1:11434`

## OpenAI-compatible endpoints

- `POST /v1/responses`
- `POST /v1/chat/completions`
- `POST /v1/completions`
- `GET /v1/models`

## Ollama-compatible endpoints

- `POST /api/chat`
- `POST /api/generate`
- `GET /api/tags`
- `GET /api/version`

## Health endpoint

- `GET /health`

## Authentication

If `CODEX_PROXY_API_KEY` is configured, clients must send:

`Authorization: Bearer <CODEX_PROXY_API_KEY>`

`/health` stays public for readiness checks.

## Notes

- Upstream transport is ChatGPT Codex backend (`/backend-api/codex/responses`).
- For `chat.completions`, tool definitions in Chat Completions format are mapped to Responses API tool format automatically.

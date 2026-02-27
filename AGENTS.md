# AGENTS.md

Guidance for coding agents working in this repository.

## Project scope

This repository is a standalone runtime and local API proxy for the ChatGPT Codex backend.

- Entry points:
  - module export: `index.ts`
  - CLI/server: `main.ts`
- Core runtime:
  - `lib/runtime/client.ts` (OAuth + fetch pipeline)
  - `lib/runtime/server.ts` (local HTTP API surface)

## Architecture

### Request flow

1. Load OAuth credentials from local auth store.
2. Refresh token if expired.
3. Rewrite `/responses` to Codex backend path.
4. Transform request body (model normalization, reasoning/text defaults, stateless fields).
5. Inject required Codex headers.
6. Send request to upstream backend.
7. Convert or stream response depending on mode.

### Local API contracts

- OpenAI-compatible:
  - `POST /v1/responses`
  - `POST /v1/chat/completions`
  - `POST /v1/completions`
  - `GET /v1/models`
- Ollama-compatible:
  - `POST /api/chat`
  - `POST /api/generate`
  - `GET /api/tags`
  - `GET /api/version`

## Environment variables

- `CODEX_PROXY_HOST`
- `CODEX_PROXY_PORT`
- `CODEX_PROXY_API_KEY`
- `CODEX_PROXY_DEBUG`
- `DEBUG_CODEX_PLUGIN`
- `ENABLE_PLUGIN_REQUEST_LOGGING`

## Development commands

```bash
npm run typecheck
npm test
npm run build
```

## Editing guidance

- Keep API adapters strict and deterministic.
- Preserve TypeScript strictness.
- Add/adjust tests with behavior changes.
- Prefer small focused patches over broad rewrites unless the task explicitly requires it.

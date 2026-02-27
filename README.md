# openai-codex-auth-runtime

Local proxy runtime for ChatGPT Codex backend with OpenAI-compatible API endpoints.

## Features

- OAuth login flow (PKCE + local callback server)
- Automatic token refresh
- GPT-5 family model normalization for Codex backend
- OpenAI-compatible local endpoints (`/v1/*`)
- Ollama-compatible convenience endpoints (`/api/*`)
- Optional bearer auth for local proxy

## Quick start

```bash
npm install
npm run build
node dist/main.js login
node dist/main.js
```

Server defaults: `http://127.0.0.1:11434`

## Endpoints

OpenAI contract:
- `POST /v1/responses`
- `POST /v1/chat/completions`
- `POST /v1/completions`
- `GET /v1/models`

Ollama-compatible:
- `POST /api/chat`
- `POST /api/generate`
- `GET /api/tags`
- `GET /api/version`

Health:
- `GET /health`

## Environment variables

- `CODEX_PROXY_HOST` (default `127.0.0.1`)
- `CODEX_PROXY_PORT` (default `11434`)
- `CODEX_PROXY_API_KEY` (optional bearer token for local API)
- `CODEX_PROXY_DEBUG=1` (print stack traces on startup/runtime failures)

## Example: OpenAI chat completion

```bash
curl http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.2-codex",
    "messages": [
      { "role": "user", "content": "Напиши hello world на Python" }
    ],
    "stream": false
  }'
```

## Programmatic usage

```ts
import { createCodexClient } from "./dist/index.js";

const client = createCodexClient();
await client.login();

const response = await client.fetch("/responses", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "gpt-5.2-codex",
    input: [{ type: "message", role: "user", content: "Hello" }]
  })
});

console.log(await response.text());
```

## Auth storage

- Tokens: `~/.openai-codex-auth/auth/openai.json`
- Cache: `~/.openai-codex-auth/cache/`
- Logs: `~/.openai-codex-auth/logs/`

## Development

```bash
npm run typecheck
npm test
npm run build
```

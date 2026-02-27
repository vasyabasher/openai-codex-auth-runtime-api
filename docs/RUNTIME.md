# Runtime & Env

## First run

```bash
npm install
npm run build
node dist/main.js login
node dist/main.js
```

## CLI commands

- `node dist/main.js` (default `serve`)
- `node dist/main.js serve --host 127.0.0.1 --port 11434`
- `node dist/main.js login [--manual]`
- `node dist/main.js fetch --url /responses --body @request.json`

## Environment variables

- `CODEX_PROXY_HOST` (default: `127.0.0.1`)
- `CODEX_PROXY_PORT` (default: `11434`)
- `CODEX_PROXY_API_KEY` (optional bearer token for local API)
- `CODEX_PROXY_DEBUG=1` (print error stack traces in `main.ts`)
- `DEBUG_CODEX_PLUGIN=1` (verbose runtime debug logs)
- `ENABLE_PLUGIN_REQUEST_LOGGING=1` (request/response stage logs)

## Auth/token storage

- OAuth tokens: `~/.openai-codex-auth/auth/openai.json`
- Cache: `~/.openai-codex-auth/cache/`
- Logs: `~/.openai-codex-auth/logs/`

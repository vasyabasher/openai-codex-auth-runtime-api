# Security Policy

## Supported versions

Only the latest release branch is supported with security updates.

## Reporting a vulnerability

Open an issue with the `security` label or contact the maintainer privately.

Include:
- affected endpoint(s)
- reproduction steps
- expected vs actual behavior
- potential impact

## Runtime hardening recommendations

- Bind to localhost unless remote access is required.
- Set `CODEX_PROXY_API_KEY` for bearer auth on local API endpoints.
- Never commit `~/.openai-codex-auth/auth/openai.json`.
- Rotate OAuth access by re-running login when credentials are suspected compromised.

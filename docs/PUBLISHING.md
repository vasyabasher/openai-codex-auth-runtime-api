# Publishing Checklist

1. Validate project health:
   - `npm run typecheck`
   - `npm test`
   - `npm run build`
2. Confirm README and docs match current behavior.
3. Confirm API endpoints (`/v1/*` and `/api/*`) with a local smoke test.
4. Bump `version` in `package.json`.
5. Publish:
   - npm: `npm publish`
   - GitHub: push tag/release notes.

## Recommended smoke tests

```bash
curl http://127.0.0.1:11434/health
curl http://127.0.0.1:11434/v1/models
curl http://127.0.0.1:11434/api/tags
```

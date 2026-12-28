# SM AI MUSIC

A mobile-first, Suno-inspired AI music studio interface.

## Included in the frontend

- Responsive dark music-studio design
- Create screen with prompt, style, language, target duration, voice, and lyrics mode
- My Songs library with in-browser playback and download links
- Connect API screen with provider type, base URL, model, auth header, generation path, status path, connection test, and connect actions
- Provider-neutral request/response contract documented in `API_INTEGRATION.md`

## Important: generation is not live yet

The frontend is committed, but there is no deployed backend or connected music provider yet. The Connect API screen requires these secure backend routes:

- `POST /api/providers/test`
- `POST /api/providers/connect`
- `GET /api/providers/status`
- `POST /api/generate`

A server-side adapter must be implemented for each provider's actual API format. A generic URL and key cannot make every unrelated API compatible. Store API secrets only in a secure server-side secret store; never in browser storage or GitHub. Provider API access and usage fees may apply.

See [`API_INTEGRATION.md`](./API_INTEGRATION.md) for the normalized API contract and security requirements.

## Publish the frontend

Enable GitHub Pages in repository Settings → Pages → Deploy from a branch → `main` → `/ (root)`. This publishes the UI only; real generation and API connection remain unavailable until the backend is deployed and configured.

# SM AI MUSIC

A mobile-first AI music studio starter inspired by modern text-to-song workflows.

## Current status

- Responsive dark music-studio interface
- Song prompt, optional lyrics, style, language, vocal style, and duration controls
- My Songs view with in-browser audio playback and download links
- Frontend expects a backend `POST /api/generate` endpoint

## Real song generation

The repository currently contains the frontend only. Real audio generation is **not connected yet**. To enable it, deploy a secure backend that:

1. Accepts the JSON request sent by `index.html` at `POST /api/generate`.
2. Calls a licensed music-generation provider using a server-side API key.
3. Returns `{ "tracks": [{ "title": "Song title", "audio_url": "https://..." }] }`.

Do not put provider API keys in browser JavaScript or commit secrets to this repository. Provider access and usage charges may apply.

## Run locally

Serve this directory with any static web server, then connect the backend route above. Opening the HTML file directly will show the interface, but generation will report that the API is not connected.

## Deploy

Enable GitHub Pages for the repository (Settings → Pages → Deploy from a branch → `main` → `/ (root)`) to publish the frontend. A separate backend deployment is required for actual song generation.

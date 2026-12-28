# SM AI MUSIC — Provider Integration Contract

The browser UI is provider-neutral. Real generation requires a deployed backend and a server-side adapter for the selected provider.

## Browser-facing endpoints

### POST /api/providers/test
Accepts a temporary provider configuration and validates authentication plus provider capability. Do not persist the submitted secret during a test.

### POST /api/providers/connect
Validates the provider configuration, then stores the API secret encrypted at rest in a server-side secret store. Return only a masked provider summary; never return the API key.

### GET /api/providers/status
Returns connection state, provider name, model name, and supported capabilities. Never return credentials.

### POST /api/generate
Request:
```json
{
  "prompt": "A Bengali emotional pop song",
  "style": "Emotional",
  "language": "Bengali",
  "duration_seconds": 180,
  "lyrics": "",
  "lyrics_mode": "auto",
  "voice": "Male",
  "title": "Untitled"
}
```

Response:
```json
{
  "tracks": [
    {
      "id": "provider-track-id",
      "title": "Song title",
      "audio_url": "https://provider-cdn.example/audio.mp3",
      "duration_seconds": 180
    }
  ]
}
```

The server should normalize provider-specific results into this response shape. If a provider returns an asynchronous task ID, the adapter polls its status endpoint and returns the final playable audio URL when ready.

## Adapter model

Implement one adapter per provider/API family. Each adapter translates the normalized request into that provider's exact authentication, request body, polling, and response format. A base URL and API key alone cannot make arbitrary APIs compatible.

Suggested adapter interface:
- `validateCredentials(config)`
- `generate(normalizedRequest, config)`
- `getTask(taskId, config)`
- `normalizeTrack(providerResponse)`

## Security requirements

- Keep provider secrets on the backend only. Never put them in frontend JavaScript, localStorage, source control, or public build variables.
- Encrypt stored credentials at rest; restrict access to the app owner/admin.
- Use HTTPS, validate provider URLs, block localhost/private-network destinations to prevent SSRF, set timeouts and response-size limits, and rate-limit generation.
- Do not log API keys or full Authorization headers.
- Do not claim a provider is connected until the backend has verified it.
- Use only providers and API access that the user is authorized to use.

## Current implementation status

The repository frontend includes the Create, My Songs, and Connect API screens. The endpoints above are an integration contract, not a deployed backend. Until a server-side adapter and secure secret store are deployed, the UI will correctly report that connection/generation is unavailable.

## Deployment environment (required before Connect works)

Configure these variables in the Render service environment:
- `DATABASE_URL`: Neon pooled PostgreSQL connection string for the SM AI MUSIC database.
- `ENCRYPTION_KEY`: 64-character hex key (32 random bytes) used by AES-256-GCM.
- `ADMIN_TOKEN`: a long, private admin token. Enter the same value in the Connect API screen.

Provider API keys are encrypted with AES-256-GCM and stored in PostgreSQL. The browser never receives a saved provider key. The backend refuses provider connections until durable storage and admin authentication are configured.

## Provider compatibility

The generic adapter sends a JSON POST body containing `prompt`, `style`, `language`, `duration_seconds`, `lyrics`, `lyrics_mode`, `voice`, `title`, and optional `model`. It accepts common audio URL fields such as `audio_url`, `audioUrl`, `url`, or `download_url`. For asynchronous providers, configure a status path containing `{task_id}`; the server polls it for a playable audio URL.

This is a configurable REST adapter, not a universal translator for every proprietary API. Providers with different payloads, signatures, or response formats need a provider-specific adapter. A valid provider API account and access key are still required.

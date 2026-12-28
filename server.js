const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const dns = require('node:dns').promises;
const { URL } = require('node:url');

const PORT = process.env.PORT || 3000;
let provider = null; // Runtime-only until a durable secret store is configured.

function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
function privateIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('10.') || ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) || ip === '0.0.0.0' || ip.startsWith('169.254.') ||
    ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:');
}
async function safeUrl(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error('Use a public HTTPS API URL.');
  const records = await dns.lookup(u.hostname, { all: true });
  if (!records.length || records.some(x => privateIp(x.address))) throw new Error('Private or local API hosts are not allowed.');
  return u;
}
function request(url, options = {}, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: options.method || 'GET', headers: options.headers || {}, timeout: 90000 }, r => {
      let raw = '';
      r.setEncoding('utf8');
      r.on('data', c => { raw += c; if (raw.length > 4_000_000) req.destroy(new Error('Provider response too large.')); });
      r.on('end', () => {
        let data; try { data = JSON.parse(raw); } catch { data = { raw }; }
        if ((r.statusCode < 200 || r.statusCode >= 300) && ![404, 405].includes(r.statusCode)) return reject(new Error(data.error?.message || data.message || 'Provider returned HTTP ' + r.statusCode));
        resolve(data);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Provider request timed out.')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
async function readBody(req) {
  let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 100000) throw new Error('Request too large.'); }
  return raw ? JSON.parse(raw) : {};
}
function findAudio(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return null;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && /^(audio_url|audioUrl|audio|url|download_url|downloadUrl|stream_url)$/i.test(k) && /^https:\/\//i.test(v)) return v;
  }
  for (const v of Object.values(obj)) { const found = findAudio(v, depth + 1); if (found) return found; }
  return null;
}
const app = http.createServer(async (req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {\n    try { const html = fs.readFileSync(path.join(__dirname, 'index.html')); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(html); } catch { return json(res, 500, { error: 'Frontend file missing.' }); }\n  }\n  if (req.method === 'GET' && req.url === '/healthz') return json(res, 200, { ok: true, app: 'SM AI MUSIC API' });
  if (req.method === 'GET' && req.url === '/api/providers/status') return json(res, 200, { connected: !!provider, provider: provider?.provider || null, model: provider?.model || null, persistence: 'runtime-only' });
  try {
    if (req.method !== 'POST') return json(res, 404, { error: 'Not found' });
    const body = await readBody(req);
    if (req.url === '/api/providers/test' || req.url === '/api/providers/connect') {
      const base = await safeUrl(body.base_url);
      const endpoint = body.generation_path || '/';
      const testUrl = new URL(endpoint, base).toString();
      await safeUrl(testUrl);
      const headers = { 'accept': 'application/json', ...(body.auth_header === 'x-api-key' ? { 'x-api-key': body.api_key } : { authorization: 'Bearer ' + body.api_key }) };
      // A lightweight GET verifies reachability/auth without starting a paid generation.
      await request(base.toString(), { method: 'GET', headers });
      if (req.url.endsWith('/connect')) {
        provider = { provider: body.provider || 'custom', base_url: base.toString(), api_key: body.api_key, model: body.model || '', auth_header: body.auth_header || 'Bearer', generation_path: endpoint };
        return json(res, 200, { connected: true, message: 'Provider connected for this running server instance.', persistence: 'runtime-only' });
      }
      return json(res, 200, { ok: true, message: 'API host and authentication check passed.' });
    }
    if (req.url === '/api/generate') {
      if (!provider) return json(res, 409, { error: 'Connect a compatible music API first.' });
      const endpoint = new URL(provider.generation_path, provider.base_url).toString();
      await safeUrl(endpoint);
      const headers = { 'content-type': 'application/json', 'accept': 'application/json' };
      headers[provider.auth_header === 'x-api-key' ? 'x-api-key' : 'authorization'] = provider.auth_header === 'x-api-key' ? provider.api_key : 'Bearer ' + provider.api_key;
      const payload = {
        prompt: body.prompt, style: body.style, language: body.language,
        duration_seconds: body.duration_seconds, lyrics: body.lyrics || '',
        lyrics_mode: body.lyrics_mode || 'auto', voice: body.voice || 'Male',
        title: body.title || 'SM AI MUSIC'
      };
      if (provider.model) payload.model = provider.model;
      const result = await request(endpoint, { method: 'POST', headers }, JSON.stringify(payload));
      const audio = findAudio(result);
      if (!audio) return json(res, 202, { status: 'processing_or_unmapped', provider_response: result, message: 'Provider accepted the request, but its audio URL field needs mapping.' });
      return json(res, 200, { tracks: [{ id: result.id || result.task_id || 'generated', title: result.title || payload.title, audio_url: audio, duration_seconds: body.duration_seconds }] });
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) { return json(res, 400, { error: e.message || 'Request failed.' }); }
});
app.listen(PORT, () => console.log('SM AI MUSIC API listening on ' + PORT));

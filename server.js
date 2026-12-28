const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const dns = require('node:dns').promises;
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { URL } = require('node:url');

const PORT = process.env.PORT || 3000;
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 3 }) : null;
const encryptionKey = Buffer.from(process.env.ENCRYPTION_KEY || '', 'hex');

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
function encryptSecret(secret) {
  if (encryptionKey.length !== 32) throw new Error('Server encryption is not configured.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return { encrypted: encrypted.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}
function decryptSecret(row) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(row.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(row.auth_tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(row.encrypted_key, 'base64')), decipher.final()]).toString('utf8');
}
async function getVideoProvider() {
  if (!pool || encryptionKey.length !== 32) return null;
  const { rows } = await pool.query('SELECT * FROM video_provider_config WHERE id=1');
  if (!rows.length) return null;
  const r=rows[0];
  return {base_url:r.base_url,api_key:decryptSecret(r),model:r.model,generation_path:r.generation_path,status_path:r.status_path||''};
}
async function getProvider() {
  if (!pool || encryptionKey.length !== 32) return null;
  const { rows } = await pool.query('SELECT * FROM provider_config WHERE id=1');
  if (!rows.length) return null;
  const r = rows[0];
  return { provider: r.provider, base_url: r.base_url, api_key: decryptSecret(r), model: r.model, auth_header: r.auth_header, generation_path: r.generation_path, status_path: r.status_path || '' };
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
function findVideo(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 7) return null;
  for (const [k,v] of Object.entries(obj)) if (typeof v==='string' && /^(video_url|videoUrl|output_url|outputUrl|video|mp4_url)$/i.test(k) && /^https:\\/\\//i.test(v)) return v;
  for (const v of Object.values(obj)) { const found=findVideo(v,depth+1); if(found) return found; }
  return null;
}
function authorized(req) {
  const supplied = req.headers['x-admin-token'] || '';
  const expected = process.env.ADMIN_TOKEN || '';
  return !!expected && supplied.length === expected.length && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}
const app = http.createServer(async (req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    try { const html = fs.readFileSync(path.join(__dirname, 'index.html')); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(html); } catch { return json(res, 500, { error: 'Frontend file missing.' }); }
  }
  if (req.method === 'GET' && req.url === '/healthz') return json(res, 200, { ok: true, app: 'SM AI MUSIC API' });
  if (req.method === 'GET' && req.url.startsWith('/api/media/download?')) {
    try {
      const params=new URL(req.url,'http://localhost').searchParams;
      const target=await safeUrl(params.get('url')||'');
      https.get(target,{headers:{'user-agent':'SM-AI-MUSIC/1.0'}},remote=>{
        if(remote.statusCode<200||remote.statusCode>=300){remote.resume();return json(res,502,{error:'Media provider download failed.'});}
        const type=String(remote.headers['content-type']||'application/octet-stream').split(';')[0];
        if(!type.startsWith('audio/')&&!type.startsWith('video/')){remote.resume();return json(res,415,{error:'Only generated audio/video files can be downloaded.'});}
        const ext=type==='video/mp4'?'.mp4':type==='audio/mpeg'?'.mp3':'';
        res.writeHead(200,{'content-type':type,'content-disposition':'attachment; filename="sm-ai-music'+ext+'"','cache-control':'no-store'});
        remote.pipe(res);
      }).on('error',()=>{if(!res.headersSent)json(res,502,{error:'Media download could not be completed.'});});
    } catch(e){return json(res,400,{error:e.message||'Invalid media URL.'});}
    return;
  }
  if (req.method === 'GET' && req.url === '/api/video/providers/status') { try { const p=await getVideoProvider(); return json(res,200,{connected:!!p,configured:!!pool&&encryptionKey.length===32&&!!process.env.ADMIN_TOKEN}); } catch { return json(res,503,{error:'Video provider status unavailable.'}); } }
  if (req.method === 'GET' && req.url === '/api/providers/status') {
    try { const p = await getProvider(); return json(res, 200, { connected: !!p, configured: !!pool && encryptionKey.length === 32 && !!process.env.ADMIN_TOKEN, provider: p?.provider || null, model: p?.model || null, persistence: 'encrypted-postgres' }); }
    catch { return json(res, 503, { error: 'Provider status unavailable.' }); }
  }
  try {
    if (req.method !== 'POST') return json(res, 404, { error: 'Not found' });
    const body = await readBody(req);
    if (req.url === '/api/video/providers/test' || req.url === '/api/video/providers/connect') {
      if (!pool || encryptionKey.length !== 32) return json(res,503,{error:'Secure storage is not configured yet.'});
      if (!authorized(req)) return json(res,401,{error:'Admin token is missing or incorrect.'});
      if (!body.api_key || !body.base_url) return json(res,400,{error:'Video API URL and key are required.'});
      const base=await safeUrl(body.base_url);
      const endpoint=body.generation_path||'/';
      await safeUrl(new URL(endpoint,base).toString());
      const headers={accept:'application/json',authorization:'Bearer '+body.api_key};
      await request(base.toString(),{method:'GET',headers});
      if(req.url.endsWith('/connect')) {
        const secret=encryptSecret(body.api_key);
        await pool.query(`INSERT INTO video_provider_config (id,base_url,model,generation_path,status_path,encrypted_key,iv,auth_tag,updated_at)
          VALUES (1,$1,$2,$3,$4,$5,$6,$7,NOW())
          ON CONFLICT (id) DO UPDATE SET base_url=EXCLUDED.base_url,model=EXCLUDED.model,generation_path=EXCLUDED.generation_path,status_path=EXCLUDED.status_path,encrypted_key=EXCLUDED.encrypted_key,iv=EXCLUDED.iv,auth_tag=EXCLUDED.auth_tag,updated_at=NOW()`,
          [base.toString(),body.model||'',endpoint,body.status_path||'',secret.encrypted,secret.iv,secret.tag]);
        return json(res,200,{connected:true,message:'Video API connected and saved securely.'});
      }
      return json(res,200,{ok:true,message:'Video API host and authentication check passed.'});
    }
    if (req.url === '/api/video/generate') {
      const provider=await getVideoProvider();
      if(!provider) return json(res,409,{error:'Connect a compatible video-generation API first.'});
      const endpoint=new URL(provider.generation_path,provider.base_url).toString();
      await safeUrl(endpoint);
      const headers={'content-type':'application/json',accept:'application/json',authorization:'Bearer '+provider.api_key};
      const payload={prompt:body.prompt,lyrics:body.lyrics||'',lyrics_mode:body.lyrics_mode||'auto',style:body.style,language:body.language,title:body.title,audio_url:body.audio_url,duration_seconds:body.duration_seconds};
      if(provider.model) payload.model=provider.model;
      let result=await request(endpoint,{method:'POST',headers},JSON.stringify(payload));
      let video=findVideo(result);
      const taskId=result.id||result.task_id||result.taskId||result.data?.id||result.data?.task_id;
      if(!video&&provider.status_path&&taskId) {
        const statusUrl=new URL(provider.status_path.replace('{task_id}',encodeURIComponent(taskId)),provider.base_url).toString();
        await safeUrl(statusUrl);
        for(let attempt=0;attempt<60&&!video;attempt++) {
          await new Promise(resolve=>setTimeout(resolve,3000));
          result=await request(statusUrl,{method:'GET',headers});
          video=findVideo(result);
          const state=String(result.status||result.data?.status||'').toLowerCase();
          if(['failed','error','cancelled','canceled'].includes(state)) throw new Error('Video generation failed: '+state);
        }
      }
      if(!video) return json(res,202,{status:'processing_or_unmapped',message:'Video provider did not return a video URL. Check response mapping and task status path.'});
      return json(res,200,{video:{video_url:video,title:body.title||'SM AI MUSIC video'}});
    }
    if (req.url === '/api/providers/test' || req.url === '/api/providers/connect') {
      if (!pool || encryptionKey.length !== 32) return json(res, 503, { error: 'Secure storage is not configured yet. Complete the server environment setup first.' });
      if (!authorized(req)) return json(res, 401, { error: 'Admin token is missing or incorrect.' });
      if (!body.api_key || !body.base_url) return json(res, 400, { error: 'API URL and API key are required.' });
      const base = await safeUrl(body.base_url);
      const endpoint = body.generation_path || '/';
      await safeUrl(new URL(endpoint, base).toString());
      const headers = { accept: 'application/json', ...(body.auth_header === 'x-api-key' ? { 'x-api-key': body.api_key } : { authorization: 'Bearer ' + body.api_key }) };
      await request(base.toString(), { method: 'GET', headers });
      if (req.url.endsWith('/connect')) {
        const secret = encryptSecret(body.api_key);
        await pool.query(`INSERT INTO provider_config (id, provider, base_url, model, auth_header, generation_path, status_path, encrypted_key, iv, auth_tag, updated_at)
          VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
          ON CONFLICT (id) DO UPDATE SET provider=EXCLUDED.provider, base_url=EXCLUDED.base_url, model=EXCLUDED.model, auth_header=EXCLUDED.auth_header, generation_path=EXCLUDED.generation_path, status_path=EXCLUDED.status_path, encrypted_key=EXCLUDED.encrypted_key, iv=EXCLUDED.iv, auth_tag=EXCLUDED.auth_tag, updated_at=NOW()`,
          [body.provider || 'custom', base.toString(), body.model || '', body.auth_header || 'Bearer', endpoint, body.status_path || '', secret.encrypted, secret.iv, secret.tag]);
        return json(res, 200, { connected: true, message: 'Provider connected and saved securely.' });
      }
      return json(res, 200, { ok: true, message: 'API host and authentication check passed.' });
    }
    if (req.url === '/api/generate') {
      const provider = await getProvider();
      if (!provider) return json(res, 409, { error: 'Connect a compatible music API first.' });
      const endpoint = new URL(provider.generation_path, provider.base_url).toString();
      await safeUrl(endpoint);
      const headers = { 'content-type': 'application/json', accept: 'application/json' };
      headers[provider.auth_header === 'x-api-key' ? 'x-api-key' : 'authorization'] = provider.auth_header === 'x-api-key' ? provider.api_key : 'Bearer ' + provider.api_key;
      const payload = { prompt: body.prompt, style: body.style, language: body.language, duration_seconds: body.duration_seconds, lyrics: body.lyrics || '', lyrics_mode: body.lyrics_mode || 'auto', voice: body.voice || 'Male', title: body.title || 'SM AI MUSIC' };
      if (provider.model) payload.model = provider.model;
      let result = await request(endpoint, { method: 'POST', headers }, JSON.stringify(payload));
      let audio = findAudio(result);
      const taskId = result.id || result.task_id || result.taskId || result.data?.id || result.data?.task_id;
      if (!audio && provider.status_path && taskId) {
        const statusUrl = new URL(provider.status_path.replace('{task_id}', encodeURIComponent(taskId)), provider.base_url).toString();
        await safeUrl(statusUrl);
        for (let attempt = 0; attempt < 60 && !audio; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 3000));
          result = await request(statusUrl, { method: 'GET', headers });
          audio = findAudio(result);
          const state = String(result.status || result.data?.status || '').toLowerCase();
          if (['failed', 'error', 'cancelled', 'canceled'].includes(state)) throw new Error('Provider generation failed: ' + state);
        }
      }
      if (!audio) return json(res, 202, { status: 'processing_or_unmapped', message: 'Provider did not return a playable audio URL. Check its response mapping and status endpoint.' });
      return json(res, 200, { tracks: [{ id: taskId || 'generated', title: result.title || result.data?.title || payload.title, audio_url: audio, duration_seconds: body.duration_seconds }] });
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) { return json(res, 400, { error: e.message || 'Request failed.' }); }
});
async function start() {
  if (pool && encryptionKey.length === 32) {
    await pool.query(`CREATE TABLE IF NOT EXISTS video_provider_config (id INTEGER PRIMARY KEY CHECK (id=1), base_url TEXT NOT NULL, model TEXT NOT NULL, generation_path TEXT NOT NULL, status_path TEXT NOT NULL DEFAULT '', encrypted_key TEXT NOT NULL, iv TEXT NOT NULL, auth_tag TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query(`CREATE TABLE IF NOT EXISTS provider_config (
    id INTEGER PRIMARY KEY CHECK (id=1), provider TEXT NOT NULL, base_url TEXT NOT NULL, model TEXT NOT NULL,
    auth_header TEXT NOT NULL, generation_path TEXT NOT NULL, status_path TEXT NOT NULL DEFAULT '', encrypted_key TEXT NOT NULL, iv TEXT NOT NULL,
    auth_tag TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  }
  app.listen(PORT, () => console.log('SM AI MUSIC API listening on ' + PORT));
}
start().catch(e => { console.error('Startup failed:', e.message); process.exit(1); });

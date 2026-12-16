import { DurableObject } from 'cloudflare:workers';
import { createState, processAlarm, processIngest, serializeContext, serializeMarkers } from './telegram-ingest/marker-tracker.mjs';

const enc = new TextEncoder();

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const unb64u = (s) => Uint8Array.from(
  atob(String(s).replace(/-/g, '+').replace(/_/g, '/')),
  (c) => c.charCodeAt(0)
);

const key = (secret) => crypto.subtle.importKey(
  'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']
);

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

async function signToken(payload, secret) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await key(secret), enc.encode(body));
  return `${body}.${b64u(sig)}`;
}

export async function verifyToken(token, secret) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await key(secret), unb64u(sig), enc.encode(body));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64u(body)));
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

async function sameSecret(received, expected) {
  // Порожній або не заданий секрет ніколи не авторизує запит.
  if (!expected || String(expected).length < 16 || !received) return false;
  const a = enc.encode(String(received || '')), b = enc.encode(String(expected || ''));
  const macKey = await key(expected);
  const [x, y] = await Promise.all([
    crypto.subtle.sign('HMAC', macKey, a),
    crypto.subtle.sign('HMAC', macKey, b),
  ]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = u.length ^ v.length;
  for (let i = 0; i < u.length; i += 1) diff |= u[i] ^ v[i];
  return diff === 0;
}

const ALERTS_ALLOWED = new Set([
  'alerts/active.json',
  'iot/active_air_raid_alerts_by_oblast.json',
  'iot/active_air_raid_alerts.json',
]);
const ALERTS_CACHE_SEC = 10;

const MAX_INGEST_BYTES = 48 * 1024;
const UA_BOUNDS = { minLat: 43, maxLat: 53.5, minLon: 21, maxLon: 41.5 };
function sameOrigin(origin, url) {
  if (!origin) return true;
  try { return new URL(origin).origin === url.origin; } catch { return false; }
}
const validPoint = (p) => {
  const lat = Number(p?.lat ?? p?.latitude), lon = Number(p?.lon ?? p?.longitude ?? p?.lng);
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= UA_BOUNDS.minLat && lat <= UA_BOUNDS.maxLat && lon >= UA_BOUNDS.minLon && lon <= UA_BOUNDS.maxLon;
};
function validIngestPayload(payload) {
  if (!payload || typeof payload !== 'object' || !payload.ai || !Array.isArray(payload.ai.targets)) return false;
  return payload.ai.targets.every((target) => {
    const p = target.coordinates || target.position;
    const dest = target.destination_coordinates || target.destination;
    if (p && !validPoint(p)) return false;
    if (dest && !validPoint(dest)) return false;
    if (Array.isArray(target.route_coordinates) && target.route_coordinates.length > 16) return false;
    if (Array.isArray(target.route_coordinates) && !target.route_coordinates.every(validPoint)) return false;
    if (target.waypoints_coordinates != null && (!Array.isArray(target.waypoints_coordinates)
      || target.waypoints_coordinates.length > 8 || !target.waypoints_coordinates.every(validPoint))) return false;
    // «з Брянщини» — точка напрямку може бути за кордоном, але не деінде на планеті.
    const from = target.from_coordinates;
    if (from != null) {
      const lat = Number(from.lat), lon = Number(from.lon);
      if (!(lat >= 40 && lat <= 57 && lon >= 18 && lon <= 48)) return false;
    }
    return true;
  });
}

async function samePassword(a, b, secret) {
  if (!a || !b) return false;
  const k = await key(secret);
  const [x, y] = await Promise.all([
    crypto.subtle.sign('HMAC', k, enc.encode(String(a))),
    crypto.subtle.sign('HMAC', k, enc.encode(String(b))),
  ]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = u.length ^ v.length;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // ── проксі alerts.in.ua (тільки білий список, з коротким edge-кешем) ──
    if (url.pathname === '/api/alerts' || url.pathname.startsWith('/api/alerts/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405);
      const apiPath = url.pathname.replace(/^\/api\/alerts\/?/, '') || 'alerts/active.json';
      if (!ALERTS_ALLOWED.has(apiPath)) return json({ error: 'not found' }, 404);
      if (!env.ALERTS_TOKEN) return json({ error: 'alerts not configured' }, 500);

      const cache = caches.default;
      const cacheKey = new Request(`https://alerts-cache.local/${apiPath}`);
      let cached = await cache.match(cacheKey);
      if (!cached) {
        let r;
        try {
          r = await fetch(`https://api.alerts.in.ua/v1/${apiPath}`, {
            headers: { Authorization: `Bearer ${env.ALERTS_TOKEN}` },
            signal: AbortSignal.timeout(8_000),
          });
        } catch {
          return json({ error: 'upstream unavailable' }, 502);
        }
        if (!r.ok) return json({ error: 'upstream error', status: r.status }, r.status === 429 ? 429 : 502);
        cached = new Response(await r.text(), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Last-Modified': r.headers.get('Last-Modified') || new Date().toUTCString(),
            'Cache-Control': `max-age=${ALERTS_CACHE_SEC}`,
          },
        });
        await cache.put(cacheKey, cached.clone());
      }
      const lastModified = cached.headers.get('Last-Modified') || '';
      const ims = request.headers.get('If-Modified-Since');
      const notModified = ims && lastModified && Date.parse(ims) >= Date.parse(lastModified);
      return new Response(notModified || request.method === 'HEAD' ? null : cached.body, {
        status: notModified ? 304 : 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Last-Modified': lastModified, 'Cache-Control': 'no-store' },
      });
    }

    if (url.pathname === '/ingest') {
      if (request.method !== 'POST' || !await sameSecret((request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), env.INGEST_SECRET)) return json({ error: 'unauthorized' }, 401);
      const length = Number(request.headers.get('Content-Length') || 0);
      if (length > MAX_INGEST_BYTES) return json({ error: 'bad request' }, 400);
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_INGEST_BYTES) return json({ error: 'bad request' }, 400);
      let payload;
      try { payload = JSON.parse(raw); } catch { return json({ error: 'bad request' }, 400); }
      if (!validIngestPayload(payload)) return json({ error: 'bad request' }, 400);
      return env.MARKERS.get(env.MARKERS.idFromName('global')).fetch('https://markers/ingest', { method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });
    }

    if (url.pathname === '/ingest/context') {
      if (!await sameSecret((request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), env.INGEST_SECRET)) return json({ error: 'unauthorized' }, 401);
      const channel = url.searchParams.get('channel') || '';
      const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit') || 12)));
      const target = new URL(`https://markers/context?channel=${encodeURIComponent(channel)}&limit=${limit}`);
      return env.MARKERS.get(env.MARKERS.idFromName('global')).fetch(target);
    }

    if (url.pathname === '/api/markers') {
      if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected websocket' }, 426);
      const origin = request.headers.get('Origin');
      if (!sameOrigin(origin, url)) return json({ error: 'forbidden' }, 403);
      return env.MARKERS.get(env.MARKERS.idFromName('global')).fetch(request);
    }

    // ── вхід в адмінку ────────────────────────────────────────────
    if (url.pathname === '/api/admin/login') {
      if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
      if (!env.ADMIN_PASSWORD || !env.ADMIN_SECRET) return json({ error: 'admin not configured' }, 500);

      let password = '';
      try { ({ password } = await request.json()); } catch {}

      if (!await samePassword(password, env.ADMIN_PASSWORD, env.ADMIN_SECRET)) {
        await new Promise((r) => setTimeout(r, 500));
        return json({ error: 'bad password' }, 401);
      }

      const exp = Date.now() + 12 * 60 * 60 * 1000;
      return json({ token: await signToken({ role: 'admin', exp }, env.ADMIN_SECRET), exp });
    }

    // ── перевірка токена ──────────────────────────────────────────
    if (url.pathname === '/api/admin/check') {
      const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      const data = env.ADMIN_SECRET ? await verifyToken(token, env.ADMIN_SECRET) : null;
      return data ? json({ ok: true, exp: data.exp }) : json({ ok: false }, 401);
    }
    if (url.pathname === '/api/presence') {
  if (!env.PRESENCE) return json({ error: 'presence not configured' }, 500);
  if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected websocket' }, 426);
  const origin = request.headers.get('Origin');
  if (!sameOrigin(origin, url)) return json({ error: 'forbidden' }, 403);
  return env.PRESENCE.get(env.PRESENCE.idFromName('global')).fetch(request);
}

if (url.pathname === '/api/admin/online') {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!env.ADMIN_SECRET || !await verifyToken(token, env.ADMIN_SECRET)) return json({ ok: false }, 401);
  if (!env.PRESENCE) return json({ error: 'presence not configured' }, 500);
  const r = await env.PRESENCE.get(env.PRESENCE.idFromName('global')).fetch('https://presence/count');
  return json(await r.json());
}

    return env.ASSETS.fetch(request);
  },
};



export class MarkerState extends DurableObject {
  async load() { return (await this.ctx.storage.get('state')) || createState(); }
  async save(state, alarmAt) {
    await this.ctx.storage.put('state', state);
    if (alarmAt) await this.ctx.storage.setAlarm(alarmAt); else await this.ctx.storage.deleteAlarm();
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ingest') {
      const payload = await request.json();
      const now = Date.now();
      const result = processIngest(await this.load(), payload, now);
      await this.save(result.state, result.nextAlarmAt);
      for (const log of result.logs) console.warn('[markers]', log);
      for (const item of result.events) this.broadcast(this.serializeEvent(item, now));
      return json({ ok: true, events: result.events.length });
    }
    if (url.pathname === '/context') {
      const markers = serializeContext(await this.load(), {
        channelId: url.searchParams.get('channel') || '',
        limit: Number(url.searchParams.get('limit') || 12),
        now: Date.now(),
      });
      return json({ markers, serverTime: Date.now() });
    }
    if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected websocket' }, 426);
    if (this.ctx.getWebSockets().length >= 500) return json({ error: 'too many connections' }, 503);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    const now = Date.now();
    server.send(JSON.stringify({ type: 'marker:snapshot', serverTime: now, markers: serializeMarkers(await this.load(), now) }));
    return new Response(null, { status: 101, webSocket: client });
  }
  broadcast(message) {
    const raw = JSON.stringify({ ...message, serverTime: Date.now() });
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(raw); } catch {} }
  }
  serializeEvent(item, now) {
    if (!item?.marker) return item;
    const [marker] = serializeMarkers({ markers: { [item.marker.id]: item.marker } }, now);
    return { ...item, marker };
  }
  async alarm() {
    const now = Date.now();
    const result = processAlarm(await this.load(), now);
    await this.save(result.state, result.nextAlarmAt);
    for (const item of result.events) this.broadcast(this.serializeEvent(item, now));
  }
  webSocketMessage() {}
  webSocketClose() {}
  webSocketError() {}
}

// Хто зараз на мапі: кожна відкрита вкладка тримає вебсокет. Число бачить лише адмін (/api/admin/online);
// відвідувачам нічого не розсилаємо. Пінг «p» відповідає сам Cloudflare («o») — об'єкт не прокидається.
export class Presence extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('p', 'o'));
  }
  async fetch(request) {
    if (new URL(request.url).pathname === '/count') return json({ online: this.online() });
    if (this.ctx.getWebSockets().length >= 2_000) return json({ error: 'too many connections' }, 503);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);   // hibernation: не жере CPU між подіями
    return new Response(null, { status: 101, webSocket: client });
  }
  // сокет, що саме закривається, ще в списку — рахуємо лише відкриті
  online() { return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1).length; }
  webSocketMessage() {}
  webSocketClose(ws, code) { try { ws.close(code === 1005 ? 1000 : code, 'bye'); } catch {} }
  webSocketError(ws) { try { ws.close(1011, 'error'); } catch {} }
}
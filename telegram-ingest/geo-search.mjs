/**
 * Пошук невідомих населених пунктів у межах області.
 *
 * Порядок: локальний довідник (уже з ініціалами) → Nominatim → Wikipedia
 * geosearch. Усе кешується на диск і серіалізується, щоб не перевищити
 * ліміт публічних API. Результат завжди перевіряється по межі України.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLocation, normalizeName, nearbyNames, regionCentroid } from './gazetteer.mjs';
import { OSM_PLACES } from './osm-places-data.mjs';

// однойменні села з OSM (у довіднику громад буває лише одне з кількох): назва|область → точки
let osmNamesakes = null;
function namesakesOf(name, region) {
  if (!osmNamesakes) {
    osmNamesakes = new Map();
    for (const p of OSM_PLACES) {
      for (const n of Array.isArray(p[0]) ? p[0].slice(0, 1) : [p[0]]) {
        const k = normalizeName(n) + '|' + regionKey(p[3]);
        if (!osmNamesakes.has(k)) osmNamesakes.set(k, []);
        osmNamesakes.get(k).push({ lat: p[1], lon: p[2], name: n });
      }
    }
  }
  return osmNamesakes.get(normalizeName(name) + '|' + regionKey(region)) || [];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_FILE = process.env.GEO_CACHE_FILE || path.join(__dirname, 'logs', 'geo-cache.json');
const CACHE_TTL_MS = 30 * 24 * 60 * 60_000;      // знайдено
const MISS_TTL_MS = 6 * 60 * 60_000;              // точно не знайдено — перепитаємо згодом
const UA_BOUNDS = { minLat: 43, maxLat: 53.5, minLon: 21, maxLon: 41.5 };

const enabled = process.env.GEO_SEARCH_ENABLED !== 'false';
const nominatimUrl = (process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '');
const wikipediaUrl = (process.env.WIKIPEDIA_API_URL || 'https://uk.wikipedia.org/w/api.php');
const userAgent = process.env.GEO_USER_AGENT || 'FlightWatch/1.0 (telegram-ingest; contact: flightwatch)';
const timeoutMs = Math.max(2_000, Number(process.env.GEO_TIMEOUT_MS || 6_000));
const minIntervalMs = Math.max(300, Number(process.env.GEO_MIN_INTERVAL_MS || 1_100));

let cache = new Map();
try {
  if (fs.existsSync(CACHE_FILE)) {
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    cache = new Map(Object.entries(raw));
  }
} catch { cache = new Map(); }

let saveTimer = 0;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = 0;
    try {
      fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
      fs.writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(cache)), 'utf8');
    } catch {}
  }, 1_500);
  saveTimer.unref?.();
}

function cached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  const ttl = entry.value?.ok ? CACHE_TTL_MS : MISS_TTL_MS;
  if (Date.now() - entry.at > ttl) return null;
  return entry.value;
}
function store(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 5_000) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 1_000);
    for (const [name] of oldest) cache.delete(name);
  }
  saveSoon();
}

let chain = Promise.resolve();
let lastCall = 0;
function rateLimited(task) {
  chain = chain.then(async () => {
    const wait = lastCall + minIntervalMs - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCall = Date.now();
    return task();
  });
  const result = chain;
  // Помилка одного запиту не ламає чергу, але доходить до викликача.
  chain = chain.catch(() => null);
  return result;
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': userAgent, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const inBounds = (lat, lon) => lat >= UA_BOUNDS.minLat && lat <= UA_BOUNDS.maxLat && lon >= UA_BOUNDS.minLon && lon <= UA_BOUNDS.maxLon;
const finite = (n) => Number.isFinite(Number(n));
const regionKey = (value) => normalizeName(value).replace(/^м\.\s*/, '').replace(/ область$/, '').trim();

function resultFromExternal(entry, method) {
  const [lat, lon] = entry.coords;
  if (!finite(lat) || !finite(lon) || !inBounds(Number(lat), Number(lon))) return null;
  return {
    ok: true,
    method,
    entry: { name: entry.name, coords: [Number(lat), Number(lon)], region: entry.region || '', source: entry.source },
    coordinates: { lat: Number(lat), lon: Number(lon) },
    matchedName: entry.name,
    score: null,
  };
}

function centerFor(region, near) {
  if (near && finite(near.lat) && finite(near.lon)) return { lat: Number(near.lat), lon: Number(near.lon), local: true };
  return regionCentroid(region);
}

function viewbox(center, span) {
  const [west, east] = [center.lon - span, center.lon + span];
  const [south, north] = [center.lat - span * 0.72, center.lat + span * 0.72];
  return `${west},${north},${east},${south}`;
}

async function nominatim(name, region, near) {
  const center = centerFor(region, near);
  const queries = [region ? `${name}, ${region}, Україна` : `${name}, Україна`];
  if (region) queries.push(`${name}, Україна`);
  for (const query of queries) {
    const params = new URLSearchParams({
      q: query,
      format: 'jsonv2',
      limit: '6',
      countrycodes: 'ua',
      'accept-language': 'uk',
      addressdetails: '1',
    });
    if (center) {
      params.set('viewbox', viewbox(center, center.local ? 0.9 : 1.6));
      params.set('bounded', '1');
    }
    const rows = await rateLimited(() => fetchJson(`${nominatimUrl}/search?${params}`));
    if (!Array.isArray(rows) || !rows.length) continue;
    const usable = rows
      .map((row) => ({
        name: row.name || String(row.display_name || '').split(',')[0],
        coords: [row.lat, row.lon],
        region,
        source: 'nominatim',
        type: row.type,
      }))
      .filter((row) => finite(row.coords[0]) && finite(row.coords[1]) && inBounds(Number(row.coords[0]), Number(row.coords[1])));
    if (usable.length) return resultFromExternal(usable[0], 'nominatim') || null;
  }
  return null;
}

async function wikipedia(name, region, near) {
  const center = centerFor(region, near);
  if (!center) return null;
  const params = new URLSearchParams({
    action: 'query',
    list: 'geosearch',
    gscoord: `${center.lat}|${center.lon}`,
    gsradius: '10000',
    gslimit: '30',
    format: 'json',
    origin: '*',
  });
  const data = await rateLimited(() => fetchJson(`${wikipediaUrl}?${params}`));
  const rows = Array.isArray(data?.query?.geosearch) ? data.query.geosearch : [];
  const wanted = normalizeName(name);
  const match = rows.find((row) => {
    const title = normalizeName(row.title);
    return title === wanted || title.startsWith(`${wanted} `) || title.startsWith(`${wanted}(`) || title.includes(wanted);
  });
  if (!match) return null;
  return resultFromExternal({ name: match.title, coords: [match.lat, match.lon], region, source: 'wikipedia' }, 'wikipedia');
}

/**
 * Розв'язує назву: локально, потім у мережі. Повертає той самий контракт,
 * що й findLocation, плюс method.
 */
function haversine(a, b) {
  const r = Math.PI / 180;
  const x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, x)));
}

export async function resolvePlace(name, { region = null, near = null, district = null, community = null, entries = undefined } = {}) {
  const local = findLocation(name, region, entries, { near, district, community });
  // Назви немає в довіднику області рядка, і знайшлось село-тезка в іншій області («Розумівка» запорізька → дніпровська):
  // спершу шукаємо онлайн саме в цій області
  if (local.ok && enabled && region && /national/.test(String(local.method || '')) && regionKey(local.entry?.region) !== regionKey(region)) {
    const key = `${normalizeName(name)}|${regionKey(region)}|own`;
    let own = cached(key);
    if (!own) {
      try { own = await nominatim(name, region, near); } catch { own = null; }
      store(key, own || { ok: false });
    }
    if (own?.ok) return own;
    return local;
  }
  // «в районі Лозуватки на Солонцюватку»: у довіднику громад одна Лозуватка (за 110 км), а в OSM є ще дві — одна за 48 км.
  // Відомо, біля чого ціль (near), — беремо найближчу тезку в області рядка (до 60 км), якщо вона помітно ближча
  // (перевірений обласний довідник — Тернувате біля Донеччини 12.12 — тезкою не перебиваємо)
  if (local.ok && near && Number.isFinite(near.lat) && region && !['major-city', 'regional-verified'].includes(local.method)) {
    const own = haversine(near, local.coordinates);
    const best = namesakesOf(String(name).replace(/\s*\(.*$/, '').trim(), region)
      .map((p) => ({ p, d: haversine(near, p) })).sort((a, b) => a.d - b.d)[0];
    // 15.12: Осьмаки за 29 км проти 43 — помітно ближча (на 10 км і на чверть), ніж довідникова
    if (best && best.d <= 60 && best.d + 10 < own && best.d <= own * 0.75) {
      return { ok: true, entry: { name: best.p.name, coords: [best.p.lat, best.p.lon], region, source: 'osm' }, coordinates: { lat: best.p.lat, lon: best.p.lon }, matchedName: best.p.name, method: 'nearest-osm-namesake' };
    }
  }
  if (local.ok) return local;
  if (!enabled) return local;
  if (local.reason !== 'not-found' && local.reason !== 'ambiguous') return local;
  // Кілька однойменних сіл, і відомо, де ціль: беремо найближче (до 60 км). Онлайн-пошук місця цілі не знає
  // й повертає довільне з них — «Березівка» за 65 км замість тієї, що на курсі.
  // лише варіанти в області рядка: інакше «Перегонівка» на Кіровоградщині стає київською, бо якір випадково там
  const ownVariants = (local.variants || []).filter((v) => region && regionKey(v.region) === regionKey(region));
  if (local.reason === 'ambiguous' && near && Number.isFinite(near.lat) && ownVariants.length) {
    const ranked = ownVariants.map((v) => ({ v, d: haversine(near, { lat: v.coords[0], lon: v.coords[1] }) })).sort((x, y) => x.d - y.d);
    if (ranked[0].d <= 60) {
      const v = ranked[0].v;
      return { ok: true, entry: v, coordinates: { lat: v.coords[0], lon: v.coords[1] }, matchedName: String(v.name).replace(/\s*[.(].*$/, '').trim(), method: 'nearest-variant' };
    }
  }

  const key = `${normalizeName(name)}|${regionKey(region)}`;
  const hit = cached(key);
  if (hit) return hit;

  try {
    const found = await nominatim(name, region, near) || await wikipedia(name, region, near);
    const value = found || local;
    store(key, value);
    return value;
  } catch {
    return local;
  }
}

export async function resolveTargetSmart(target, { near = null, entries = undefined } = {}) {
  const name = target?.location_name ?? target?.location;
  if (!name) return { ok: false, reason: 'empty-name', name };
  return resolvePlace(name, {
    region: target?.region || null,
    near: target?.near || near,
    district: target?.district || null,
    community: target?.community || null,
    entries,
  });
}

/** Підказки «вайбу» регіону: центр і сусідні назви, які AI бачить у промпті. */
export function regionHints(region, near = null) {
  if (!region) return { region: null, center: null, nearby: [] };
  return {
    region,
    center: regionCentroid(region),
    nearby: nearbyNames(region, near, 14),
  };
}

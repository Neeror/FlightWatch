/**
 * Окуповані території (DeepState) і кордон України — для відсіву хибних іконок із загальних карт.
 * На таких картах у червоній зоні й за кордоном — авіація та місця пуску, які ШІ плутає з дронами.
 *
 * «Глибоко в зоні ворога» = (окупована територія або суходіл за кордоном) і далі за bufferKm
 * від ЛІНІЇ ФРОНТУ. Відступ рахуємо лише від фронту, а не від державного кордону чи узбережжя:
 * літаки біля кордону з РФ — теж відсіюємо, а ціль на фронті або в морі лишається.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FRONT_LINE } from '../public/data/front-line.js';

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data');

function ringsOf(geo) {
  const out = [];
  for (const feature of geo?.features || [geo]) {
    const g = feature?.geometry || feature;
    if (g?.type === 'Polygon') out.push(g.coordinates[0]);
    else if (g?.type === 'MultiPolygon') for (const polygon of g.coordinates) out.push(polygon[0]);
  }
  return out;
}

function readRings(file) {
  try {
    return ringsOf(JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8')));
  } catch (error) {
    console.warn(`[occupied] не вдалося прочитати ${file}:`, error.message);
    return [];
  }
}

function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Відстань від точки до відрізка, км (плоска проєкція навколо точки — для буфера досить). */
function segKm(lon, lat, a, b) {
  const kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 110.57;
  const ax = (a[0] - lon) * kx, ay = (a[1] - lat) * ky, bx = (b[0] - lon) * kx, by = (b[1] - lat) * ky;
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

let cache = null;
let freshRings = null;   // свіжі межі з DeepState (refreshOccupied), інакше — файл із public/data
let freshDate = null;
function load() {
  if (cache) return cache;
  const occFile = (() => { try { return fs.readdirSync(dataDir).filter((f) => /^deepstatemap.*\.geojson$/i.test(f)).sort().at(-1); } catch { return null; } })();
  const occupied = freshRings || (occFile ? readRings(occFile) : []);
  const border = readRings('ukraine-adm0-simplified.geojson');
  // Сітка вершин кордону (0.1°) — швидко знайти, чи лежить відрізок контуру DeepState на кордоні/узбережжі.
  const grid = new Map();
  for (const ring of border) for (const [x, y] of ring) {
    const key = `${Math.round(x * 10)}:${Math.round(y * 10)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push([x, y]);
  }
  const nearBorder = (x, y) => {
    const cx = Math.round(x * 10), cy = Math.round(y * 10);
    for (let i = -1; i <= 1; i += 1) for (let j = -1; j <= 1; j += 1) {
      for (const p of grid.get(`${cx + i}:${cy + j}`) || []) {
        if (Math.hypot((p[0] - x) * 111 * Math.cos(y * Math.PI / 180), (p[1] - y) * 111) < 4) return true;
      }
    }
    return false;
  };
  const front = [];
  for (const ring of occupied) {
    for (let i = 1; i < ring.length; i += 1) {
      const a = ring[i - 1], b = ring[i];
      if (!nearBorder((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) front.push([a, b]);
    }
  }
  cache = { occupied, border, front, date: freshDate || occFile?.match(/(\d{8})/)?.[1] || null };
  return cache;
}

const DEEPSTATE_BASE = 'https://raw.githubusercontent.com/cyterat/deepstate-map-data/main/data/deepstatemap_data_';
const ymd = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

/**
 * Підтягує найсвіжіші межі окупації (той самий архів DeepState, що й мапа на сайті):
 * сьогодні, інакше вчора/позавчора. Без мережі лишаються попередні межі.
 */
export async function refreshOccupied({ fetchImpl = globalThis.fetch, now = new Date() } = {}) {
  for (let back = 0; back < 3; back += 1) {
    const date = ymd(new Date(now.getTime() - back * 86_400_000));
    if (date === freshDate) return { date, updated: false };
    try {
      const res = await fetchImpl(DEEPSTATE_BASE + date + '.geojson', { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) continue;
      const rings = ringsOf(await res.json());
      if (rings.length < 3) continue;   // порожній чи битий файл — не міняємо межі на нього
      freshRings = rings;
      freshDate = date;
      cache = null;
      return { date, updated: true, rings: rings.length };
    } catch (error) {
      if (back === 2) console.warn('[occupied] DeepState недоступний:', error.message);
    }
  }
  return { date: load().date, updated: false };
}

export function occupiedDataDate() { return load().date; }

function isSea(lat, lon) {
  return lat < 46.7 || (lon > 34.8 && lon < 39.3 && lat < 47.3);
}

export function isOccupied(point) {
  const lat = Number(point?.lat), lon = Number(point?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return load().occupied.some((ring) => inRing(lon, lat, ring));
}

export function isForeignLand(point) {
  const lat = Number(point?.lat), lon = Number(point?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const { border } = load();
  if (!border.length || border.some((ring) => inRing(lon, lat, ring))) return false;
  return !isSea(lat, lon);
}

/** Окупована територія або суходіл РФ/Білорусі, глибше за bufferKm від лінії фронту. */
export function isDeepEnemyArea(point, bufferKm = 12) {
  const occupied = isOccupied(point);
  if (!occupied && !isForeignLand(point)) return false;
  const lat = Number(point.lat), lon = Number(point.lon);
  const { front, border } = load();
  // за кордоном біля самого кордону — можливо, ціль уже заходить (з Курщини на Сумщину): лишаємо
  if (!occupied) for (const ring of border) for (let i = 1; i < ring.length; i += 1) if (segKm(lon, lat, ring[i - 1], ring[i]) <= 8) return false;
  for (const [a, b] of front) if (segKm(lon, lat, a, b) <= bufferKm) return false;
  return true;
}

/** Підконтрольні прибережні міста: іконка в морі біля них — ціль, що заходить на місто (Одеса, Ізмаїл…). */
const COAST_CITIES = [
  [45.35, 28.84], [45.45, 29.27], [45.40, 29.59], [46.19, 30.35], [46.07, 30.47], [46.30, 30.65],
  [46.48, 30.72], [46.62, 31.10], [46.67, 31.20], [46.61, 31.55], [46.97, 32.00],
];
/**
 * Іконка з карти всієї України, яку не ставимо (користувач 12.12): на окупованій території (далі frontKm від фронту),
 * за кордоном (далі borderKm від кордону) або в морі далеко від підконтрольних міст (далі seaKm). Повертає причину або null.
 */
export function nationalMapReject(point, { frontKm = 5, borderKm = 3, seaKm = 35 } = {}) {
  const lat = Number(point?.lat), lon = Number(point?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { border } = load();
  if (!border.length) return null;
  if (border.some((ring) => inRing(lon, lat, ring))) {
    if (!isOccupied(point)) return null;
    // відступ — від лінії бойового зіткнення (як на мапі), а не від контуру DeepState: той іде й узбережжям (Бердянськ)
    for (let i = 1; i < FRONT_LINE.length; i += 1) if (segKm(lon, lat, FRONT_LINE[i - 1], FRONT_LINE[i]) <= frontKm) return null;
    return 'occupied';
  }
  if (isSea(lat, lon)) {
    const kx = 111.32 * Math.cos(lat * Math.PI / 180);
    const near = COAST_CITIES.some(([y, x]) => Math.hypot((x - lon) * kx, (y - lat) * 110.57) <= seaKm);
    return near ? null : 'sea';
  }
  for (const ring of border) for (let i = 1; i < ring.length; i += 1) if (segKm(lon, lat, ring[i - 1], ring[i]) <= borderKm) return null;
  return 'abroad';
}

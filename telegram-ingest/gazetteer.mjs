import { cities } from '../public/data/locations.js';
import { MAJOR_CITIES } from './major-cities.mjs';
import { REGIONAL_PLACES } from './regional-places.mjs';
import { OSM_PLACES } from './osm-places-data.mjs';

// Keep this list in the same order as the exported `cities` groups in locations.js.
// The length assertion below makes a silent group reorder/addition fail at startup.
export const REGION_BY_GROUP_INDEX = Object.freeze([
  'Київська область', 'Житомирська область', 'Чернігівська область', 'Сумська область',
  'Харківська область', 'Дніпропетровська область', 'Запорізька область', 'Херсонська область',
  'Миколаївська область', 'Одеська область', 'Кіровоградська область', 'Черкаська область',
  'Полтавська область', 'Вінницька область', 'Хмельницька область', 'Чернівецька область',
  'Тернопільська область', 'Івано-Франківська область', 'Закарпатська область', 'Волинська область',
  'Рівненська область', 'Львівська область', 'Луганська область', 'Донецька область',
]);
if (cities.length !== REGION_BY_GROUP_INDEX.length) {
  throw new Error(`Gazetteer region mapping mismatch: cities=${cities.length}, regions=${REGION_BY_GROUP_INDEX.length}`);
}

const normalize = (value) => String(value ?? '')
  .toLocaleLowerCase('uk-UA')
  .replace(/[’ʼ`]/g, "'")
  .replace(/ґ/g, 'г')
  .replace(/[–—-]/g, ' ')
  .replace(/[.,]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

export function normalizeName(value) { return normalize(value); }

/** Координати-орієнтири: центр області та кілька сусідніх назв для AI. */
const REGION_POINTS = new Map();
export function regionCentroid(region) {
  const wanted = regionKey(region);
  if (REGION_POINTS.has(wanted)) return REGION_POINTS.get(wanted);
  const rows = GAZETTEER.filter((entry) => regionKey(entry.region) === wanted && entry.coords);
  let point = null;
  if (rows.length) {
    const sum = rows.reduce((acc, entry) => [acc[0] + entry.coords[0], acc[1] + entry.coords[1]], [0, 0]);
    point = { lat: sum[0] / rows.length, lon: sum[1] / rows.length };
  }
  REGION_POINTS.set(wanted, point);
  return point;
}

export function nearbyNames(region, near = null, limit = 14) {
  const wanted = regionKey(region);
  const rows = GAZETTEER.filter((entry) => regionKey(entry.region) === wanted && entry.coords);
  if (!rows.length) return [];
  const center = near && Number.isFinite(near.lat) ? near : regionCentroid(region);
  if (!center) return rows.slice(0, limit).map((entry) => entry.name);
  return rows
    .map((entry) => ({ name: entry.name, d: distanceKm([center.lat, center.lon], entry.coords) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map((entry) => entry.name);
}

function parseName(value) {
  const source = String(value ?? '').trim();
  const open = source.indexOf('(');
  if (open < 0) return { base: normalize(source), district: '', community: '' };
  const base = normalize(source.slice(0, open));
  const inside = source.slice(open + 1, source.lastIndexOf(')') > open ? source.lastIndexOf(')') : source.length);
  const parts = inside.split(',').map((part) => normalize(part)).filter(Boolean);
  return { base, district: parts[0] || '', community: parts[1] || '' };
}

function bareBase(value) { return parseName(value).base; }

// Covers common Ukrainian locative/genitive/accusative endings. This is only a
// fallback after exact/parentheses matching and is never allowed to pick ties.
function stemVariants(value) {
  const word = bareBase(value);
  if (!word) return [];
  const variants = new Set([word]);
  for (const suffix of ['ями', 'ами', 'ові', 'еві', 'єві', 'ою', 'ею', 'ами', 'ями', 'ах', 'ях', 'ом', 'ем', 'ою', 'єю', 'а', 'у', 'и', 'і', 'о', 'е', 'ю', 'я']) {
    if (word.length > suffix.length + 2 && word.endsWith(suffix)) variants.add(word.slice(0, -suffix.length));
  }
  // e.g. Борисполя -> Бориспіль; this handles the common -іль/-оля alternation.
  if (word.endsWith('оля') && word.length > 4) variants.add(`${word.slice(0, -3)}іль`);
  return [...variants];
}

function regionKey(value) { return normalize(value).replace(/^м\.\s*/, '').replace(/ область$/, '').trim(); }
function includesRegion(value, wanted) {
  if (!wanted) return true;
  const a = regionKey(value), b = regionKey(wanted);
  return Boolean(a && b && (a === b || a.includes(b) || b.includes(a)));
}
function distanceKm(a, b) {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function deduplicate(entries) {
  const result = [];
  for (const entry of entries) {
    const duplicate = result.find((existing) => existing.base === entry.base && distanceKm(existing.coords, entry.coords) <= 2);
    if (!duplicate) result.push(entry);
  }
  return result;
}

function buildCatalog(groups) {
  const entries = groups.flatMap((group, groupIndex) => (group || []).map((raw) => {
    const parsed = parseName(raw.name);
    return { ...raw, ...parsed, region: REGION_BY_GROUP_INDEX[groupIndex] };
  }));
  return deduplicate(entries);
}

export const GAZETTEER = buildCatalog(cities);

function scopedEntries(entries, region, district, community) {
  return entries.filter((entry) => includesRegion(entry.region, region)
    && (!district || entry.district.includes(normalize(district)) || normalize(district).includes(entry.district))
    && (!community || entry.community.includes(normalize(community)) || normalize(community).includes(entry.community)));
}

// Довідник інколи має хибні координати: «Тростянець (Гайсинський район, Тростянецька громада)» стоїть на однойменному селі
// під Вінницею (49.10), а смт — біля Гайсина (48.51). Якщо пункт далеко від центру свого району, а в OpenStreetMap є тезка
// в цьому районі (удвічі ближче до його центру) — беремо її.
const districtCentres = new Map();
function districtCentre(entry) {
  const stem = String(entry.district || '').replace(/\s*район\s*$/u, '').replace(/(?:ський|цький|зький)$/u, '');
  if (stem.length < 3 || !entry.region) return null;
  const key = stem + '|' + entry.region;
  if (!districtCentres.has(key)) {
    const c = GAZETTEER.find((e) => e.region === entry.region && e.base && e.base.length >= stem.length && e.base.startsWith(stem)
      && String(e.community || '').startsWith(e.base.slice(0, Math.max(4, e.base.length - 2))) && /міськ/u.test(String(e.community || '')));
    districtCentres.set(key, c?.coords || null);
  }
  return districtCentres.get(key);
}
let osmByName = null;
function checkedCoords(entry) {
  // лише центри громад (смт, міста): для села за 60 км від райцентру OSM-тезка біля райцентру — найімовірніше інше село
  const base = String(entry.base || '');
  if (!base || !String(entry.community || '').startsWith(base.slice(0, Math.max(4, base.length - (base.length >= 7 ? 2 : 1))))) return entry.coords;
  const centre = entry.district ? districtCentre(entry) : null;
  if (!centre) return entry.coords;
  const own = distanceKm(entry.coords, centre);
  if (own <= 50) return entry.coords;
  if (!osmByName) {
    osmByName = new Map();
    for (const p of OSM_PLACES) {
      const k = normalize(Array.isArray(p[0]) ? p[0][0] : p[0]) + '|' + p[3];
      if (!osmByName.has(k)) osmByName.set(k, []);
      osmByName.get(k).push([p[1], p[2]]);
    }
  }
  const alt = (osmByName.get(entry.base + '|' + entry.region) || []).map((c) => ({ c, d: distanceKm(c, centre) })).sort((a, b) => a.d - b.d)[0];
  if (!alt || alt.d >= own * 0.6 || alt.d > 45) return entry.coords;
  // стара точка біля міста (≤12 км) — найпевніше, справжнє місце з хибним районом («Дубляни» під Львовом): не рухаємо
  const nearTown = GAZETTEER.some((e) => e !== entry && e.region === entry.region && e.coords && /міськ/u.test(String(e.community || ''))
    && String(e.community || '').startsWith(String(e.base || '').slice(0, 4)) && distanceKm(e.coords, entry.coords) <= 12);
  return nearTown ? entry.coords : alt.c;
}

function result(entry, method, score = null) {
  const [lat, lon] = checkedCoords(entry) || [];
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  // На мапу йде чиста назва, без «(район, громада)» з довідника.
  // (у кількох записах перед дужкою стоїть зайва крапка: «Солоне .(Якимівський район…)»)
  const clean = String(entry.name || '').replace(/\s*\(.*$/, '').replace(/[\s.]+$/, '').trim() || entry.name;
  return { ok: true, entry, coordinates: { lat, lon }, matchedName: clean, method, score };
}

function failure(reason, name, variants = []) { return { ok: false, reason, name, variants }; }

function useInitials(name) {
  const raw = String(name ?? '');
  const letters = normalize(raw).replace(/[^а-яіїєґ\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (letters.length >= 2 && letters.every((part) => part.length === 1)) return letters;
  if (/\./.test(raw) && letters.length === 1 && letters[0].length >= 2 && letters[0].length <= 3) return [...letters[0]];
  return [];
}

function matchesInitials(base, initials) {
  const words = base.split(/[\s-]+/).filter(Boolean);
  if (words.length !== initials.length) return false;
  return words.every((word, index) => word[0] === initials[index]);
}

function nearestMatch(matches, near) {
  if (!matches.length || !near || !Number.isFinite(near.lat)) return null;
  const ranked = matches
    .map((entry) => ({ entry, d: distanceKm([near.lat, near.lon], entry.coords) }))
    .sort((a, b) => a.d - b.d);
  if (ranked.length === 1) return ranked[0].entry;
  if (ranked[0].d + 2 < ranked[1].d) return ranked[0].entry;
  return null;
}

const REGIONAL_INDEX = REGIONAL_PLACES.map(([name, lat, lon, region]) => ({
  name, coords: [lat, lon], region, source: 'regional-verified', ...parseName(name),
}));
/** Перевірений пункт цієї області: точна назва або відмінок («Оріхова», «Василівку»). */
function regionalPlace(query, region) {
  const scoped = REGIONAL_INDEX.filter((p) => includesRegion(p.region, region));
  const exact = scoped.find((p) => p.base === query.base);
  if (exact) return exact;
  const stems = new Set(stemVariants(query.base));
  const hits = scoped.filter((p) => stemVariants(p.base).some((st) => stems.has(st)));
  return hits.length === 1 ? hits[0] : null;
}

const MAJOR_INDEX = MAJOR_CITIES.map((city) => ({
  city,
  keys: new Set([city.name, ...city.aliases].flatMap((n) => stemVariants(n))),
}));
function majorCity(query) {
  if (query.district) return null; // явно вказано район — це не обласний центр
  const exactNames = (item) => [item.city.name, ...item.city.aliases].map((n) => bareBase(n));
  // «Покровське», «Олександрівське» — окремі села, а не відмінок «Покровська»: основа збігається, назва — ні.
  const adjectiveForm = /(ськ|цьк|зьк)е$/.test(query.base);
  const hit = MAJOR_INDEX.find((item) => {
    if (exactNames(item).includes(query.base)) return true;
    if (adjectiveForm) return false;
    return stemVariants(query.base).some((stem) => item.keys.has(stem));
  });
  if (!hit) return null;
  return { ...hit.city, ...parseName(hit.city.name) };
}

export function findLocation(name, region, entries = GAZETTEER, context = {}) {
  const query = parseName(name);
  if (!query.base) return failure('empty-name', name);
  if (entries === GAZETTEER) {
    const major = majorCity(query);
    if (major) return result(major, 'major-city');
  }
  if (entries === GAZETTEER && region) {
    const local = regionalPlace(query, region);
    if (local) return result(local, 'regional-verified');
  }
  const preparedEntries = entries.map((entry) => entry.base ? entry : ({ ...entry, ...parseName(entry.name) }));
  let pool = scopedEntries(preparedEntries, region, context.district || query.district, context.community || query.community);
  // Невідома або хибно вказана область не повинна ховати реальне місто.
  if (!pool.length) pool = preparedEntries;
  if (!pool.length) return failure('not-found', name);

  const full = pool.filter((entry) => normalize(entry.name) === normalize(name));
  if (full.length === 1) return result(full[0], 'exact');
  if (full.length > 1) return failure('ambiguous', name, full);

  // «М. Л» → Михайло-Лукашеве: ініціали слів назви в межах області/району.
  const initials = useInitials(name);
  if (initials.length) {
    const byInitials = pool.filter((entry) => matchesInitials(entry.base, initials));
    if (byInitials.length === 1) return result(byInitials[0], 'initials');
    if (byInitials.length > 1) {
      const nearest = nearestMatch(byInitials, context.near);
      if (nearest) return result(nearest, 'initials-nearest');
      return failure('ambiguous', name, byInitials);
    }
  }

  const withoutParentheses = pool.filter((entry) => entry.base === query.base);
  if (withoutParentheses.length === 1) return result(withoutParentheses[0], 'without-parentheses');
  if (withoutParentheses.length > 1) {
    const nearest = nearestMatch(withoutParentheses, context.near);
    if (nearest) return result(nearest, 'without-parentheses-nearest');
    return failure('ambiguous', name, withoutParentheses);
  }

  const queryStems = new Set(stemVariants(query.base));
  const stemMatches = pool.filter((entry) => stemVariants(entry.base).some((stem) => queryStems.has(stem)));
  if (stemMatches.length === 1) return result(stemMatches[0], 'stem');
  if (stemMatches.length > 1) {
    const nearest = nearestMatch(stemMatches, context.near);
    if (nearest) return result(nearest, 'stem-nearest');
    return failure('ambiguous', name, stemMatches);
  }

  // Якщо область указана хибно — та сама назва шукається по всій країні.
  if (preparedEntries !== pool) {
    const nationalExact = preparedEntries.filter((entry) => normalize(entry.name) === normalize(name));
    if (nationalExact.length === 1) return result(nationalExact[0], 'exact-national');
    if (nationalExact.length > 1) {
      const nearest = nearestMatch(nationalExact, context.near);
      if (nearest) return result(nearest, 'exact-national-nearest');
    }
    const nationalBase = preparedEntries.filter((entry) => entry.base === query.base);
    if (nationalBase.length === 1) return result(nationalBase[0], 'without-parentheses-national');
    if (nationalBase.length > 1) {
      const nearest = nearestMatch(nationalBase, context.near);
      if (nearest) return result(nearest, 'without-parentheses-national-nearest');
    }
    const nationalStem = preparedEntries.filter((entry) => stemVariants(entry.base).some((stem) => queryStems.has(stem)));
    if (nationalStem.length === 1) return result(nationalStem[0], 'stem-national');
    if (nationalStem.length > 1) {
      const nearest = nearestMatch(nationalStem, context.near);
      if (nearest) return result(nearest, 'stem-national-nearest');
    }
  }

  // High-threshold fuzzy fallback. It cannot resolve a tie.
  const distance = (a, b) => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
      let diagonal = row[0]; row[0] = i;
      for (let j = 1; j <= b.length; j += 1) {
        const old = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
        diagonal = old;
      }
    }
    return row[b.length];
  };
  const ranked = pool.map((entry) => ({ entry, score: 1 - distance(query.base, entry.base) / Math.max(query.base.length, entry.base.length, 1) }))
    .filter((item) => item.score >= 0.92).sort((a, b) => b.score - a.score);
  if (ranked.length === 1 || (ranked.length > 1 && ranked[0].score > ranked[1].score + 0.03)) return result(ranked[0].entry, 'fuzzy', ranked[0].score);
  return failure(ranked.length ? 'ambiguous' : 'not-found', name, ranked.slice(0, 8).map((item) => item.entry));
}

export function resolveTarget(target, entries = GAZETTEER) {
  const locationName = target?.location_name ?? target?.location;
  const found = findLocation(locationName, target?.region, entries, {
    district: target?.district,
    community: target?.community,
    near: target?.near || target?.previous?.position || null,
  });
  return found;
}

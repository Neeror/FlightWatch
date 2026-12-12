/**
 * Мікрорайони, місцевості, урочища й водосховища з OpenStreetMap (osm-places-data.mjs).
 * Загальний довідник знає лише населені пункти; канали ж пишуть «на Поскот», «Кушугум», «Полуторка»,
 * «Кам'янське водосховище». Тут — пошук такої назви в області каналу.
 */
import { OSM_PLACES } from './osm-places-data.mjs';
import { normalizeName } from './gazetteer.mjs';

// Обласні центри: мікрорайон без уточнення міста — це мікрорайон обласного центру (канал пише про своє місто).
export const OBLAST_CAPITALS = Object.freeze({
  'Вінницька область': [49.2331, 28.4682], 'Волинська область': [50.7472, 25.3254], 'Дніпропетровська область': [48.4647, 35.0462],
  'Донецька область': [48.7389, 37.5844], 'Житомирська область': [50.2547, 28.6587], 'Закарпатська область': [48.6208, 22.2879],
  'Запорізька область': [47.8388, 35.1396], 'Івано-Франківська область': [48.9226, 24.7111], 'Київська область': [50.4501, 30.5234],
  'Кіровоградська область': [48.5079, 32.2623], 'Луганська область': [48.574, 39.3078], 'Львівська область': [49.8397, 24.0297],
  'Миколаївська область': [46.975, 31.9946], 'Одеська область': [46.4825, 30.7233], 'Полтавська область': [49.5883, 34.5514],
  'Рівненська область': [50.6199, 26.2516], 'Сумська область': [50.9077, 34.7981], 'Тернопільська область': [49.5535, 25.5948],
  'Харківська область': [49.9935, 36.2304], 'Херсонська область': [46.6354, 32.6169], 'Хмельницька область': [49.4229, 26.9871],
  'Черкаська область': [49.4444, 32.0598], 'Чернівецька область': [48.2921, 25.9358], 'Чернігівська область': [51.4982, 31.2893],
});

const km = (a, b) => {
  const r = Math.PI / 180;
  const x = Math.sin((b[0] - a[0]) * r / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin((b[1] - a[1]) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, x)));
};

// назва (нормалізована) → записи
const INDEX = new Map();
for (const [names, lat, lon, region, kind] of OSM_PLACES) {
  const entry = { name: names[0], lat, lon, region, kind };
  for (const n of names) {
    const k = normalizeName(n);
    if (!k) continue;
    (INDEX.get(k) || INDEX.set(k, []).get(k)).push(entry);
  }
}

// відмінки: «на Полуторку», «біля Кушугума», «над Поскотом»
function keys(name) {
  const k = normalizeName(String(name).replace(/^(район|мкр\.?|мікрорайон|ж\/м|урочище|селище)\s+/iu, ''));
  if (!k) return [];
  return [...new Set([k, k.replace(/(ю|у|і|ом|ем|а|ах|ові|ці)$/u, ''), k.replace(/(у|ю)$/u, 'а'), k.replace(/(у|ю)$/u, 'я'),
    k.replace(/(ом|а|у)$/u, ''), k.replace(/ій$/u, 'а'), k.replace(/(ого|ому)$/u, 'е'), k.replace(/(ого|ому)$/u, 'ий')])].filter((x) => x.length >= 3);
}

function lookup(name) {
  for (const k of keys(name)) { const hit = INDEX.get(k); if (hit?.length) return hit; }
  return [];
}

const hit = (e, method) => ({ ok: true, coordinates: { lat: e.lat, lon: e.lon }, matchedName: e.name, method, entry: { name: e.name, region: e.region, osm: e.kind } });

/**
 * Мікрорайон обласного центру (до 25 км від центру): «Поскот» в одеському каналі, «Полуторка» в запорізькому.
 */
export function findCityDistrict(name, region) {
  const centre = OBLAST_CAPITALS[region];
  if (!centre) return null;
  const list = lookup(name).filter((e) => e.region === region && e.kind === 'n' && km([e.lat, e.lon], centre) <= 25);
  if (!list.length) return null;
  list.sort((a, b) => km([a.lat, a.lon], centre) - km([b.lat, b.lon], centre));
  // на мапі — назва, як її пише канал («Олексіївка»), а не назва обʼєкта OSM («ГК Украина»)
  const h = hit(list[0], 'osm-district');
  return h ? { ...h, matchedName: String(name).replace(/^[^,]+,\s*/u, '') } : h;
}

/**
 * Будь-яка місцевість OSM в одній з областей (урочище, хутір, водосховище, мікрорайон іншого міста).
 * Кілька однойменних — лише найближча до якоря (на 10+ км ближча за другу), інакше не вгадуємо.
 */
export function findOsmPlace(name, regions, near = null, { exact = false } = {}) {
  // exact: лише точна назва — «Богодухівський район» не стає випадковим урочищем зі схожим коренем
  const list = (exact ? INDEX.get(normalizeName(name)) || [] : lookup(name)).filter((e) => !regions?.length || regions.includes(e.region));
  if (!list.length) return null;
  if (list.length === 1) return hit(list[0], 'osm');
  if (!near) return null;
  const ranked = list.map((e) => ({ e, d: km([near.lat, near.lon], [e.lat, e.lon]) })).sort((a, b) => a.d - b.d);
  return ranked[0].d + 10 < ranked[1].d ? hit(ranked[0].e, 'osm') : null;
}

/** Усі пункти з точно такою назвою в областях (однойменні села однієї області). */
export function findOsmNamesakes(name, regions) {
  return (INDEX.get(normalizeName(name)) || []).filter((e) => !regions?.length || regions.includes(e.region)).map((e) => hit(e, 'osm-namesake'));
}

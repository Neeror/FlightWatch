/**
 * «з Брянщини», «з моря», «з Харківщини» — звідки ціль заходить.
 * Це не точка, а напрямок: сервер ставить ціль на підльоті до міста з цього боку.
 */
import { normalizeName, regionCentroid } from './gazetteer.mjs';
import { MAJOR_CITIES } from './major-cities.mjs';

// Точки за межами України (або на кордоні), звідки заходять цілі.
const FOREIGN = [
  [/брянщ|брянськ/, { lat: 52.6, lon: 33.6 }],
  [/курщ|курськ/, { lat: 51.6, lon: 35.6 }],
  [/б[єе]лгородщ|бєлгород|белгород/, { lat: 50.7, lon: 36.9 }],
  [/вороне/, { lat: 51.0, lon: 39.2 }],
  [/ростов/, { lat: 47.5, lon: 39.8 }],
  [/б[іи]лорус|білорусі/, { lat: 52.0, lon: 28.0 }],
  // цілими словами: «Кримка», «Азовське» (село), «Чорнобиль», «Чорноморськ» — не напрямки
  [/(^|\s)(криму?|кримом)(\s|$)|кримськ\S* (пів|напр)/, { lat: 45.4, lon: 34.0 }],
  [/азовськ\S* мор|(^|\s)азову?(\s|$)/, { lat: 46.4, lon: 36.8 }],
  [/(^|\s)мор[яеію]?(\s|$)|акватор/, { lat: 45.6, lon: 31.2 }],
  [/придністров|молдов/, { lat: 47.2, lon: 29.3 }],
];

// «Харківщина» → «Харківська область» (для центру області з довідника).
const OBLAST = [
  [/вінниччин|вінницьк/, 'Вінницька область'], [/волин/, 'Волинська область'],
  [/луганщ|луганск/, 'Луганська область'], [/дніпропетровщ|дніпровщ|днепропетровщ|днепровщ/, 'Дніпропетровська область'],
  [/донеччин|донеч/, 'Донецька область'], [/житомирщ/, 'Житомирська область'],
  [/закарпат/, 'Закарпатська область'], [/запоріжж?щ|запорізьк|запорожь/, 'Запорізька область'],
  [/франківщ/, 'Івано-Франківська область'], [/київщ|киевщ/, 'Київська область'],
  [/кіровоградщ|кропивниччин/, 'Кіровоградська область'], [/львівщ/, 'Львівська область'],
  [/миколаївщ|николаевщ/, 'Миколаївська область'], [/одещ|одесщ/, 'Одеська область'],
  [/полтавщ/, 'Полтавська область'], [/рівненщ/, 'Рівненська область'],
  [/сумщ/, 'Сумська область'], [/тернопільщ/, 'Тернопільська область'],
  [/харківщ|харьковщ|слобожанщ/, 'Харківська область'], [/херсонщ/, 'Херсонська область'],
  [/хмельниччин|хмельниччин/, 'Хмельницька область'], [/черкащ|черкасщ/, 'Черкаська область'],
  [/чернівеччин|чернівщ|буковин/, 'Чернівецька область'], [/чернігівщ|черниговщ/, 'Чернігівська область'],
];

/**
 * Назва області з заголовка каналу → офіційна: «Тернопільщина», «Рівне:», «Запорізька обл.» →
 * «Тернопільська область». Невідоме повертаємо як є.
 */
export function canonicalRegion(value) {
  const raw = String(value ?? '').replace(/[:：]\s*$/u, '').trim();
  if (!raw) return null;
  const text = normalizeName(raw);
  for (const [re, oblast] of OBLAST) if (re.test(text)) return oblast;
  // «Тернопільська область», «Харківська обл.» — за першим словом офіційної назви
  const first = text.split(/\s+/)[0];
  const official = OBLAST.find(([, oblast]) => normalizeName(oblast).split(' ')[0] === first);
  if (official) return official[1];
  // заголовок-місто: «Рівне:», «Хмельницький:» — область цього міста
  const city = MAJOR_CITIES.find((c) => normalizeName(c.name) === text || c.aliases.some((a) => normalizeName(a) === text));
  if (city?.region) return city.region;
  return raw;
}

// Кардинальні напрямки у полі «звідки» («із заходу», «з півночі», «пн-сх»): це не точка,
// а сторона, з якої ціль заходить. Повертаємо КУРС руху (куди летить), тобто протилежний бік.
const CARD_N = /^(північ|півночі|північно|північний|північного|північному|північна|північної|пн)$/;
const CARD_S = /^(південь|півдня|південно|південний|південного|південному|південна|південної|пд)$/;
const CARD_E = /^(схід|сходу|східно|східний|східного|східному|східна|східної|сх)$/;
const CARD_W = /^(захід|заходу|західно|західний|західного|західному|західна|західної|зх)$/;
const CARD_COMBO = { пнсх: 'NE', пнзх: 'NW', пдсх: 'SE', пдзх: 'SW' };
const CARD_PREP = new Set(['', 'з', 'зі', 'зо', 'від', 'с', 'на']);

/**
 * «захід», «з заходу», «північно-східний», «пн-зх» → курс руху цілі (градуси), або null,
 * якщо це не чистий напрямок (напр. назва міста «Південне» лишиться нерозпізнаною).
 */
export function cardinalCourse(name) {
  const text = normalizeName(name);
  if (!text) return null;
  const axes = { N: false, S: false, E: false, W: false };
  for (const token of text.split(' ')) {
    if (CARD_PREP.has(token)) continue;
    if (CARD_COMBO[token]) { for (const a of CARD_COMBO[token]) axes[a] = true; continue; }
    if (CARD_N.test(token)) axes.N = true;
    else if (CARD_S.test(token)) axes.S = true;
    else if (CARD_E.test(token)) axes.E = true;
    else if (CARD_W.test(token)) axes.W = true;
    else return null; // стороннє слово — це не чистий напрямок, а місце
  }
  let from = null;
  if (axes.N && axes.E) from = 45; else if (axes.N && axes.W) from = 315;
  else if (axes.S && axes.E) from = 135; else if (axes.S && axes.W) from = 225;
  else if (axes.N) from = 0; else if (axes.S) from = 180;
  else if (axes.E) from = 90; else if (axes.W) from = 270;
  if (from == null) return null;
  return (from + 180) % 360; // заходить із цього боку → летить у протилежний
}

/** Повертає { lat, lon, label } напрямку заходу або null, якщо це не назва краю. */
export function directionPoint(name) {
  const text = normalizeName(name);
  if (!text) return null;
  for (const [re, point] of FOREIGN) if (re.test(text)) return { ...point, label: String(name) };
  for (const [re, oblast] of OBLAST) {
    if (re.test(text)) {
      const c = regionCentroid(oblast);
      return c ? { lat: c.lat, lon: c.lon, label: String(name) } : null;
    }
  }
  return null;
}

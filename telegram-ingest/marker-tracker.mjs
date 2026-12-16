/**
 * Трекер повітряних цілей.
 *
 * Модель навмисно така сама, як у живих мап: ціль має route (підтверджені
 * точки), швидкість і t0. Клієнт дораховує положення між оновленнями, тому
 * маркер рухається плавно навіть коли повідомлення приходять рідко.
 *
 * Швидкість рахується з двох останніх підтверджених точок і часу між ними,
 * а не береться на віру з тексту. Якщо виміряти неможливо — профіль типу цілі.
 */

export const TRACKER_CONFIG = Object.freeze({
  maxHistory: 12,
  maxOvershootKm: 80,
  dedupeWindowMs: 3 * 60_000,
  dedupeRadiusKm: 20,
  mergeRadiusKm: 40,
  maxSegmentSpeedKmh: 4_500,
  defaultLifeMin: 45,
  maxCount: 40,
  /** Видалена ціль ще стільки тримається в стані (не показується) — щоб пізнє оновлення її відродило. */
  softDeleteMs: 10 * 60_000,
  /** Наступний «курс на Y» того ж каналу в межах цього радіуса від попереднього X — та сама ціль. */
  chainRadiusKm: 80,
  chainWindowMs: 20 * 60_000,
  /** Ціль із загальної карти, яку текстовий канал підтвердив нещодавно, новий знімок не прибирає. */
  snapshotTextGraceMs: 10 * 60_000,
  regionalLeadMs: 10 * 60_000,
  // ШІ інколи пропускає іконку на одній карті — прибираємо лише після стількох карт поспіль без неї
  snapshotMissLimit: 2,
  stale: Object.freeze({
    uav: Object.freeze({ lostAfterMs: 15 * 60_000, deleteAfterMs: 25 * 60_000 }),
    jet: Object.freeze({ lostAfterMs: 15 * 60_000, deleteAfterMs: 25 * 60_000 }),
    missile: Object.freeze({ lostAfterMs: 6 * 60_000, deleteAfterMs: 12 * 60_000 }),
    kab: Object.freeze({ lostAfterMs: 15 * 60_000, deleteAfterMs: 30 * 60_000 }),
    other: Object.freeze({ lostAfterMs: 15 * 60_000, deleteAfterMs: 25 * 60_000 }),
  }),
});

/** Діапазони швидкості за типом. Використовуються для фолбеку й обмеження. */
export const SPEED_PROFILE = Object.freeze({
  // Герань-2 по маршруту ~140 км/год (крейсерська 150–185); Герань-4 320–380; Герань-5 400–600; 5К5 ~700, у пікіруванні до 1000
  shahed: Object.freeze([110, 200]),
  // реактивні: виміряно по каналах 1–10.12 (пряма між двома точками, без кружляння) — медіана ~540 км/год
  // модель не названа: Герань-4 320–380 (до 500), Герань-5 400–600 — орієнтовно, тож не вище 650
  jetuav: Object.freeze([300, 600]), // 11.12: 650–845 на мапі — «надто велика»
  geran5: Object.freeze([400, 650]),
  geran5k5: Object.freeze([450, 1000]),
  recon: Object.freeze([90, 180]),
  molnia: Object.freeze([100, 180]),
  fpv: Object.freeze([70, 150]),
  // 16.12 від користувача: Х-101 крейсерська 680–720, макс до 1000; Калібр 650–900; Іскандер-К 830–936
  x101: Object.freeze([650, 1000]),
  kalibr: Object.freeze([650, 900]),
  iskk: Object.freeze([800, 950]),
  filin: Object.freeze([650, 1000]), // швидкість Філіна ще не дана — як Х-101
  band: Object.freeze([450, 750]),
  ball: Object.freeze([1800, 4_000]),
  kab: Object.freeze([450, 900]),
  other: Object.freeze([100, 400]),
});
const DEFAULT_SPEED = Object.freeze({
  shahed: 140, jetuav: 350, geran5: 500, geran5k5: 700, recon: 130, molnia: 140, fpv: 105,
  x101: 700, kalibr: 750, iskk: 880, filin: 700, band: 560, ball: 2_600, kab: 650, other: 180,
});

const EARTH_KM = 6371;
const rad = (n) => n * Math.PI / 180;
const deg = (n) => n * 180 / Math.PI;
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

export function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(Math.min(1, x)));
}

const angleDiff = (a, b) => { const d = Math.abs(((a - b) % 360) + 360) % 360; return d > 180 ? 360 - d : d; };

export function initialBearing(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

export function destinationPoint(a, bearing, km) {
  const d = km / EARTH_KM, b = rad(bearing), lat = rad(a.lat), lon = rad(a.lon);
  const lat2 = Math.asin(Math.sin(lat) * Math.cos(d) + Math.cos(lat) * Math.sin(d) * Math.cos(b));
  const lon2 = lon + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat), Math.cos(d) - Math.sin(lat) * Math.sin(lat2));
  return { lat: deg(lat2), lon: ((deg(lon2) + 540) % 360) - 180 };
}

const UA_BOUNDS = { minLat: 43, maxLat: 53.5, minLon: 21, maxLon: 41.5 };
export function normalizePosition(value) {
  const lat = Number(value?.lat ?? value?.latitude);
  const lon = Number(value?.lon ?? value?.lng ?? value?.longitude);
  if (!finite(lat) || !finite(lon) || lat < UA_BOUNDS.minLat || lat > UA_BOUNDS.maxLat || lon < UA_BOUNDS.minLon || lon > UA_BOUNDS.maxLon) return null;
  return { lat, lon };
}

function normalizeRoute(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const point of value) {
    const position = normalizePosition(point?.coordinates || point?.position || point);
    if (position) out.push(position);
    if (out.length >= TRACKER_CONFIG.maxHistory) break;
  }
  return out;
}

export function kindOfTarget(target) { return kindOf(target); }
export function typeKey(target) {
  const s = String(target?.type ?? target?.category ?? '').toLowerCase();
  // FPV і Ланцет — короткий радіус (до ~40 км): підлітають близько й далі цілі не летять
  if (/fpv|фпв|ланцет|lancet/.test(s)) return 'fpv';
  if (/молнія|молния|molni/.test(s)) return 'molnia';
  if (/реактив|jet|(герань|geran)[-\s]?[345]|5\s?[кk]\s?5/.test(s)) return 'jetuav';
  if (/розвід|recon|орлан|zala|supercam|мерлін|merlin|лел[еє]к/.test(s)) return 'recon';
  if (/бандерол|banderol|с[- ]?8000/.test(s)) return 'band';
  // Іскандер-К — крилата (з суші), не балістика; Філін — крилата ракета (користувач 16.12)
  if (/(іскандер|искандер|iskander)[-\s]?[кk](?![а-яіїєa-z])|філін|filin/.test(s)) return 'x101';
  if (/баліст|баллист|іскандер|искандер|кинжал|кінжал|циркон|кн-?2[34]/.test(s)) return 'ball';
  if (/каб|kab|авіабомб|фаб|умпк/.test(s)) return 'kab';
  if (/х[- ]?101|kh[- ]?101|х[- ]?555|х[- ]?55\b|калібр|kalibr|крилат|крилата|ракет|missile/.test(s)) return 'x101';
  if (/шахед|shahed|герань|geran|мопед|дрон|бпла|uav/.test(s)) return 'shahed';
  return 'other';
}

/** Невідомий тип («ціль», «unknown») може бути будь-якою з відомих — зливаємо з нею. */
// «Невідомий БпЛА» може бути будь-яким дроном, але не КАБом: КАБ — лише КАБ (живе хвилини, падає — не плутати з дронами)
function kindFits(markerKind, kind) {
  if (markerKind === kind) return true;
  if (markerKind === 'kab' || kind === 'kab') return false;
  return markerKind === 'other' || kind === 'other';
}

/** Канал уточнив тип цілі, яку досі знали як «невідому», — беремо уточнений. */
// «Все ж обидва реактивні», «виявився реактивним», «це не шахед, а реактив» — канал виправляє тип цілі, яку сам же назвав
const TYPE_CORRECTION_RE = /вс[еі]\s*ж|виявив|виявилис|насправді|уточнен|не\s+шахед/iu;
function upgradeType(marker, target, payload = null) {
  if (kindOf(target) === 'other') return;
  if (marker.kind === 'other' || (['uav', 'shahed'].includes(marker.kind) && kindOf(target) === 'jet' && TYPE_CORRECTION_RE.test(String(payload?.text || '')))) {
    marker.kind = kindOf(target);
    marker.type = labelType(target);
    marker.typeKey = typeKey(target);
    return;
  }
  // Модель реактивного: «Реактивний БпЛА» → «Герань-5К5» (карта StrategicaviationT, канал назвав модель).
  // Загальна назва не стирає модель; нова модель заміняє стару. Швидкість — за моделлю, якщо її ще не виміряно.
  if (marker.kind !== 'jet' || kindOf(target) !== 'jet') return;
  const model = (v) => /5\s?[кk]\s?5/iu.test(v) ? 'geran5k5' : /(герань|geran)[-\s]?5/iu.test(v) ? 'geran5' : null;
  const next = model(labelType(target));
  if (!next || next === model(String(marker.type || ''))) return;
  // швидкість не міняємо: модель з карти — орієнтир, швидкість рахуємо з повідомлень (користувач 11.12)
  marker.type = labelType(target);
  if (marker.speedKmh) marker.speedKmh = clampSpeed(marker, marker.speedKmh);
}

function kindOf(target) {
  const key = typeKey(target);
  if (key === 'ball' || key === 'x101' || key === 'band') return 'missile';
  if (key === 'kab') return 'kab';
  if (key === 'jetuav') return 'jet';
  if (key === 'shahed' || key === 'recon' || key === 'molnia' || key === 'fpv') return 'uav';
  return 'other';
}

function labelType(target) { return String(target?.type ?? target?.category ?? 'інше').slice(0, 60); }
function sourceKey(payload) { return `${payload.channelId ?? payload.channel_id ?? payload.chatRef ?? 'unknown'}:${payload.id ?? payload.messageId ?? 'unknown'}`; }
// Область навмисно не входить у текст для зіставлення: інакше «відбій у місті X»
// збігається з кожною ціллю тієї ж області.
function targetText(target) {
  return [target?.location_name, target?.location, target?.from_location, target?.target_point, target?.targetPoint, ...(target?.route || [])]
    .filter(Boolean).join(' ').toLowerCase();
}
function markerText(marker) {
  return [marker.location, marker.targetPoint, marker.destination?.label, ...(marker.routeText || []), ...(marker.mentions || [])]
    .filter(Boolean).join(' ').toLowerCase();
}

/** Час фіксу — час публікації повідомлення, а не прийому сервером (ШІ може думати десятки секунд). */
export const MAX_MESSAGE_LAG_MS = 15 * 60_000;
export function messageTime(payload, now) {
  const raw = Number(payload?.date);
  if (!Number.isFinite(raw) || raw <= 0) return now;
  const ms = raw < 1e12 ? raw * 1000 : raw;
  return Math.min(now, Math.max(now - MAX_MESSAGE_LAG_MS, ms));
}
function staleConfig(marker) {
  const c = TRACKER_CONFIG.stale[marker.kind] || TRACKER_CONFIG.stale.other;
  // FPV летить кілька хвилин (батарея): без нових вісток за 8 хв його вже немає — не висить 15 хв поруч із наступним FPV
  return shortType(marker) === 'fpv' ? { ...c, lostAfterMs: Math.min(c.lostAfterMs, 8 * 60_000) } : c;
}
/**
 * Зведення перелічило N цілей над Україною («1х на Красносільське, 1х на Барбуське»), а ми впізнали менше
 * (Барбуське не знайдено) — не знаємо, котрої з наших бракує: нікого не прибираємо.
 */
function summaryCovered(payload, claimed, state) {
  let listed = 0;
  for (const line of String(payload?.text || '').split(/\n|(?=\s-\s*\d)|(?=▪|•)/u)) {
    if (/брянщ|брянськ|курщ|курськ|бєлгород|білгород|білорус|росі[яїю]/iu.test(line)) continue;
    for (const m of line.matchAll(/(?:^|[\s(•▪-])(\d+)\s*(?:х|x|од\.?|реактив|шахед|бпла|ударн|молні)/giu)) listed += Number(m[1]);
  }
  const have = [...claimed].reduce((sum, id) => sum + (state.markers[id]?.count || 1), 0);
  return !listed || have >= listed;
}
/** «Станом на 19:13: 1х реактивний на Брянщині» — над областю нікого: усі цілі лише за кордоном. */
function abroadOnly(payload) {
  const lines = String(payload?.text || '').split(/\n|(?=\s-\s*\d)/u).filter((l) => /\d+\s*(?:х|x)\b|\d+\s*(?:х|x)\s/iu.test(l));
  return lines.length > 0 && lines.every((l) => /брянщ|брянськ|курщ|курськ|бєлгород|білгород|білорус|росі[яїю]/iu.test(l));
}
/**
 * «1х реактивний на Брянщині», «2 реактивні над брянською» (обласний канал): цілі ще в Росії, але зайдуть —
 * здебільшого в сектор Сновськ–Городня. Запам'ятовуємо, скільки їх чекати (порада користувача 11.12).
 */
const ABROAD_LINE_RE = /брянщ|брянськ|курщ|курськ|бєлгород|білгород/iu;
function noteAbroad(state, payload, at) {
  if (!isRegionalSource(payload)) return;
  let n = 0;
  for (const line of String(payload?.text || '').split(/\n|(?=\s-\s*\d)/u)) {
    if (!ABROAD_LINE_RE.test(line) || /з\s+(брянщ|курщ|бєлгород|білгород)/iu.test(line) && /\sна\s+(?!брянщ|курщ|бєлгород|білгород)\S/iu.test(line)) continue;
    const m = line.match(/(?:^|[\s(•▪-])(\d+)\s*(?:х|x)?(?=\s|$)/u) || line.match(/(\d+)\s*(?:х|x)/u);
    n += m ? Number(m[1]) : /реактив|шахед|бпла|дрон/iu.test(line) ? 1 : 0;
  }
  if (!n) return;
  const region = String(payload.region || '').toLowerCase().trim();
  state.abroad = state.abroad || {};
  state.abroad[region] = { count: Math.min(n, 12), at };
}
/** Рядок про ціль, що заходить з півночі / з Брянщини, коли такі очікуються: це НОВА ціль, а не продовження старої. */
function freshEntry(state, payload, target, at) {
  const region = String(target?.region || payload?.region || '').toLowerCase().trim();
  const wait = state.abroad?.[region];
  if (!wait || wait.count <= 0 || at - wait.at > 25 * 60_000) return false;
  const from = String(target?.from_location || target?.from || '');
  return /брянщ|брянськ|курщ|курськ|бєлгород|білгород|північ|росі/iu.test(from)
    || rowSays(payload, target, /з\s+півночі|з\s+брянщ|з\s+курщ|нов(ий|і|а)\b/iu);
}
function takeEntry(state, payload, target) {
  const region = String(target?.region || payload?.region || '').toLowerCase().trim();
  if (state.abroad?.[region]) state.abroad[region].count -= 1;
}
/** Північна межа України (Білорусь, Росія) — грубо, по прикордонних пунктах: lon → lat. */
const NORTH_LIMIT = [[23.6, 51.6], [25.0, 51.9], [26.0, 51.9], [27.5, 51.6], [28.5, 51.5], [30.3, 51.3], [30.6, 51.5], [31.3, 52.1],
  [31.78, 52.09], [32.58, 52.18], [33.16, 52.26], [34.04, 52.19], [34.26, 51.79], [34.76, 51.21], [35.25, 51.02], [35.47, 50.43],
  [36.19, 50.33], [36.94, 50.29], [37.39, 50.07], [37.67, 49.85], [38.3, 49.9], [40.2, 49.6]];
function abroadPoint(p) {
  if (!p || p.lon < NORTH_LIMIT[0][0] || p.lon > NORTH_LIMIT.at(-1)[0]) return false;
  for (let i = 0; i + 1 < NORTH_LIMIT.length; i += 1) {
    const [x1, y1] = NORTH_LIMIT[i], [x2, y2] = NORTH_LIMIT[i + 1];
    if (p.lon >= x1 && p.lon <= x2) return p.lat > y1 + (y2 - y1) * (p.lon - x1) / (x2 - x1) + 0.03;
  }
  return false;
}
/** Ключ швидкості: реактивні різняться моделлю (Герань-5, 5К5), решта — як typeKey. */
function speedKey(marker) {
  const s = String(marker?.type ?? marker?.category ?? '').toLowerCase();
  if (/філін|filin/.test(s)) return 'filin';
  if (/(іскандер|искандер|iskander)[-\s]?[кk](?![а-яіїєa-z])/.test(s)) return 'iskk';
  if (/калібр|калибр|kalibr/.test(s)) return 'kalibr';
  if (/5\s?[кk]\s?5/.test(s)) return 'geran5k5';
  if (/(герань|geran)[-\s]?5/.test(s)) return 'geran5';
  return typeKey(marker) !== 'other' ? typeKey(marker) : (marker?.typeKey || 'other');
}
function profileFor(marker) { return SPEED_PROFILE[speedKey(marker)] || SPEED_PROFILE.other; }
/**
 * Ланцюжок цілі: пункти, які канали називали по черзі («Біленьке → Нове Запоріжжя → …»), з часом повідомлення.
 * Зберігається в стані цілі й іде на клієнт; з нього ж рахуємо швидкість.
 */
function addChainLink(marker, name, point, at, payload) {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return;
  const chain = marker.chain || (marker.chain = []);
  const last = chain[chain.length - 1];
  if (last && haversineKm(last, point) < 1) return;
  chain.push({ name: name || null, lat: point.lat, lon: point.lon, at, src: `${payload?.chatRef || payload?.channelId || ""}/${payload?.id ?? ""}` });
  if (chain.length > 30) chain.splice(0, chain.length - 30);
}
/** «Молнія» й FPV — окремі цілі, не шахед: з іншими дронами не зливаємо (і навпаки). Невідомий тип — підходить будь-кому. */
function shortType(v) { const k = speedKey(v); return k === 'molnia' || k === 'fpv' ? k : 'other'; }
function typeClash(marker, target) {
  if (!target || kindOf(target) === 'other' || marker.kind === 'other') return false;
  return shortType(marker) !== shortType(target);
}
// Ціль над містом (міський канал веде по районах: «Заводи → ГЕС → Бородок») кружляє — це не 500 км/год (користувач 13.12)
const CITY_MAX_KMH = 250, CITY_DEFAULT_KMH = 200;
function inCity(v) {
  if (!/,/.test(String(v?.destination?.label || v?.target_point || v?.targetPoint || ''))) return false;
  // ще летить до міста (15.12: m-12 за 15 км від Запоріжжя повзла 250 і відстала) — звичайна швидкість
  const d = v?.destination && Number.isFinite(v.destination.lat) ? v.destination : null;
  return !(d && v.position && haversineKm(v.position, d) > 15);
}
function clampSpeed(marker, value) {
  const [min, prof] = profileFor(marker);
  const max = inCity(marker) ? Math.min(prof, CITY_MAX_KMH) : prof;
  // Нижня межа — чверть крейсерської: реактивний, що кружляє над районом, повзе 100 км/год, а не 400.
  // і не вище 100 км/год: будь-який БпЛА може повзти 100 (5К5 теж)
  return Math.round(Math.min(max, Math.max(Math.min(100, Math.max(40, min * 0.25)), value)));
}
function defaultSpeed(marker) {
  const base = DEFAULT_SPEED[speedKey(marker)] ?? DEFAULT_SPEED.other;
  return inCity(marker) ? Math.min(base, CITY_DEFAULT_KMH) : base;
}

function event(type, marker) { return { type, marker: structuredClone(marker) }; }

/** Повідомлення, з яких зібрана ціль: щоб відповідь «Впав💥» знайшла саме її. */
function noteMessage(marker, payload, target = null) {
  // гілки, якими канали ведуть ціль: відповідь і її предки (щоб розрізняти дві паралельні гілки одного каналу)
  if (payload?.replyTo != null) {
    const ch = String(payload.channelId ?? '');
    const refs = [payload.replyTo, ...(Array.isArray(payload.threadIds) ? payload.threadIds : [])].map((id) => `${ch}:${id}`);
    marker.threadRefs = [...new Set([...(marker.threadRefs || []), ...refs])].slice(-40);
  }
  // область останнього рядка про ціль («Миколаївщина: →Баштанка» від загального каналу) — навіть коли місце веде обласний
  if (target?.region) marker.rowRegion = { region: String(target.region), at: messageTime(payload, Date.now()) };
  // «→ЧЗВ/Житомирщина»: область, куди ціль піде після пункту (точкою на мапі не стає — пам'ятаємо назвою)
  const nextObl = (Array.isArray(target?.route) ? target.route : []).filter((r) => /област|щин|ччин/i.test(String(r || '')));
  if (nextObl.length) marker.nextOblasts = [...new Set([...(marker.nextOblasts || []), ...nextObl.map(String)])].slice(-4);
  // Назви, що канал писав про ціль, навіть не знайдені на мапі («Богатирівка»): щоб «Богатирівка зник» знайшов саме її.
  const said = [target?.mentioned, target?.location_name, target?.target_point, ...(target?.said_names || [])].filter(Boolean).map(String);
  if (said.length) marker.mentions = [...new Set([...(marker.mentions || []), ...said])].slice(-12);
  // «кружляє» у статусі рядка (і кругова стрілка іконки на карті → статус «кружляє») — кружляє на місці
  if (target && LOITER_RE.test(String(target.status || ''))) marker.loiter = true;
  else if (payload?.text && target) {
    if (rowSays(payload, target, LOITER_RE)) marker.loiter = true;
    else if (target.target_point || target.targetPoint) marker.loiter = false;
  }
  if (payload?.id == null) return;
  const ref = `${payload.channelId ?? ''}:${payload.id}`;
  marker.messages = [...(marker.messages || []).filter((m) => m !== ref), ref].slice(-12);
  // рядок зведення, з якого ціль: «Другий бере на Біленьке» у відповідь на «Загалом 1 на … 1 руслом на … 1 від …» — ціль 2-го рядка
  const rows = Array.isArray(payload.ai?.targets) ? payload.ai.targets : [];
  const row = target ? rows.indexOf(target) : -1;
  if (row >= 0 && rows.length >= 2) marker.rowRefs = [...(marker.rowRefs || []).filter((r) => !r.startsWith(ref + '#')), `${ref}#${row}`].slice(-8);
  // пост, на який відповідали про цю ціль: інша відповідь на нього ж — про неї ж
  const parent = payload.replyTo ?? payload.parentId;
  if (parent != null) {
    const pref = `${payload.channelId ?? ''}:${parent}`;
    marker.replyParents = [...(marker.replyParents || []).filter((m) => m !== pref), pref].slice(-6);
  }
}
function markersForReply(state, payload) {
  const parent = payload?.replyTo ?? payload?.parentId;
  if (parent == null) return [];
  const ref = `${payload.channelId ?? ''}:${parent}`;
  return liveMarkers(state).filter((m) => (m.messages || []).includes(ref));
}
const isDeleted = (m) => m?.status === 'deleted';

/**
 * Обласний канал (у конфігу є область) — головне джерело: акустика, точне місце.
 * Загальноукраїнські канали й карти лише шліфують: курс далі, точки маршруту.
 */
const isRegionalSource = (payload) => Boolean(payload?.region);
const regionalFresh = (marker, at) => Boolean(marker?.regionalAt && at - marker.regionalAt < TRACKER_CONFIG.regionalLeadMs);
function isTopLevelTyped(payload) {
  const text = String(payload?.text || '').toLowerCase();
  // Лише пост про одну ціль («Реактивний далі на Х»); зведення «2 в районі Ріпок, 1 біля Славутича» — стан уже відомих цілей.
  return payload?.replyTo == null && TYPE_WORD_RE.test(text) && !/(^|\s)\d+\s?[хx]?\s/u.test(text)
    && (Array.isArray(payload?.ai?.targets) ? payload.ai.targets.length : 1) <= 1 && !summaryText(text)
    // «Фіксується Реактив на Бородок!» після «Реактива не фіксуємо» — ту саму ціль знову помітили, це не окрема
    && !/фіксу[єю]ться|знову|з[ʼ'’]?явив|вилі?з/u.test(text);
}
function threadLed(marker, channel, at) {
  const by = marker.replyChannel != null ? String(marker.replyChannel) : String(marker.channelId ?? '');
  return Boolean(marker.replyAt && at - marker.replyAt <= 5 * 60_000 && by === channel);
}
function markSource(marker, payload, at) {
  if (isRegionalSource(payload)) {
    if (at >= (marker.regionalAt || 0) && payload?.region) marker.regionalRegion = String(payload.region);
    marker.regionalAt = Math.max(marker.regionalAt || 0, at);
  }
  // ціль веде гілка відповідей цього каналу
  if (payload?.replyTo != null && at >= (marker.replyAt || 0)) { marker.replyAt = at; marker.replyChannel = String(payload.channelId ?? ''); }
}

// «+1», «новий», «ще два», «другий», «інший» — у відповіді з'явилась ІНША ціль, не продовження.
/** Батьківський пост — зведення кількох цілей: відповідь на нього не вказує, яку саме ціль продовжує. */
export function parentIsSummary(payload) { return summaryText(payload?.parentText); }
function summaryText(raw) {
  const text = String(raw || '').toLowerCase()
    // «2х реактивні тримають курс» → одна група (тип одразу після «2х» — та сама згадка, не друга ціль)
    .replace(/\d+\s?[хx](?=[\s.,]|$)\s*(?:(?:реактивн|ударн|розвідувальн)\S*(?:\s+бпла)?|шахед\S*|бпла|мопед\S*|молні\S*)?/gu, '#')
    .replace(/(реактивн\S*|ударн\S*|розвідувальн\S*)\s+бпла/gu, '$1');     // «Реактивний БпЛА» → одна ціль
  return (text.match(/#|реактив|шахед|бпла|мопед|молні|fpv|фпв/gu) || []).length >= 2;
}
// «+3, загалом 9» — канал оновив кількість ТІЄЇ Ж групи (усього 9), а не повідомив про нову ціль
export const NEW_TARGET_RE = /^(?![\s\S]*(?:загалом|всього|усього|разом уже|разом вже)\s*\d)[\s\S]*?(?:(^|[\s(])\+\s?(\d|реактив|шахед|ударн|бпла|мопед|молні|ціль|дрон|ракет|каб|невідом|герань|fpv|фпв)|(^|\s)нов(ий|а|і|их)(?=\s|$|[.,!])|(^|\s)ще\s+(\d|од|дв|тр|пар|реактив|шахед|бпла|мопед|молні|дрон|герань|ціл)|(^|\s)(черговий|чергова|наступн(ий|а))\s+(реактив|шахед|бпла|мопед|молні|дрон|герань)|(^|\s)друг(ий|а|і)(?=\s|$|[.,!])(?![^.!?\n]{0,30}(також|теж)\s+(тут|там|з ним|разом))|(^|\s)інш(ий|а|і)(?=\s|$|[.,!])|(^|\s)трет(ій|я)(?=\s|$|[.,!])|(^|\s)додатков)/iu;
// Слово-тип у тексті: відповідь «КАБ на Х» під постом про шахед — окрема ціль.
const TYPE_WORD_RE = /шахед|мопед|бпла|дрон|реактив|ракет|бандерол|каб|умпк|молні|fpv|фпв|балісти|калібр|герань|крилат|швидкісн|орлан|розвід|ланцет|іскандер|кинджал/iu;

/**
 * Регіональні канали ведуть ціль гілкою відповідей: «Бандероль на Дніпро» → «Тополя» → «Квартал».
 * Відповідь без явної нової цілі — та сама ціль, що й у батьківського поста (ШІ часто не дає id).
 */
/** «Далі в район Ніжина. Новий над брянською.» — «новий» стосується другого речення, не першого рядка. */
/**
 * «Новий» стосується саме цього рядка? Загальний пост на кілька областей: «Житомирщина: РБпЛА північніше Овруча.
 * Новий з Брянщини на Чернігівщину» — «новий» лише про чернігівську ціль, овруцька — та сама, що вже летить.
 */
// «Новий Буг», «Нова Одеса», «Нове Запоріжжя» — назва місця, а не «нова ціль»: прибираємо перед перевіркою
const placeless = (text) => String(text || '').replace(/(^|[^\p{L}])Нов(?:ий|а|е|і|о|у|ого|ої|ій)\s+(?!Реактив|Шахед|Ударн|Бп|БП|Молні|Герань|Дрон|Ракет)[А-ЯІЇЄҐ][\p{L}\-']*/gu, '$1МІСЦЕ');
function saysNew(payload, target) { return rowSays(payload, target, NEW_TARGET_RE); }
// «кружляє біля Х», «баражує» — ціль тримається району, а не летить далі прямим курсом
const LOITER_RE = /кружля|кружить|баражу|барражу|нарізає кола|робить кола/iu;
function rowSays(payload, target, re) {
  const text = placeless(payload?.text);
  if (!re.test(text)) return false;
  const parts = text.split(/\n|\s[-–—◦▪•]\s|[◦▪•]|(?<=[.!?])\s+|(?=[✈🛵]?\s*\*{0,2}[А-ЯІЇЄҐ][а-яіїєґ']+(?:щина|ччина|нь|ля|область)\*{0,2}\s*:)/u).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2 || !target) return true;
  const stems = [target.target_point, target.targetPoint, target.location_name, target.from_location, ...(target.said_names || [])]
    .filter(Boolean).map((x) => String(x).toLowerCase().replace(/[^а-яіїєґ' ]/gu, '').trim().slice(0, 5)).filter((x) => x.length >= 4);
  if (!stems.length) return true;
  const mine = parts.filter((p) => stems.some((st) => p.toLowerCase().includes(st)));
  return mine.length ? mine.some((p) => re.test(p)) : true;
}
function rowSaysNew(payload, index = 0) {
  const text = placeless(payload?.text).trim();
  if (index === 0 && CONTINUE_RE.test(text)) return NEW_TARGET_RE.test(text.split(/(?<=[.!?])\s+|\n/u)[0]);
  return NEW_TARGET_RE.test(text);
}
/** Чи могла ціль за час від останньої вістки опинитися біля точки рядка (місце або куди летить). */
function reachable(marker, target, at) {
  const point = normalizePosition(target?.coordinates) || normalizePosition(target?.destination_coordinates);
  // «Пролітає на Х» без точного місця: ціль уже біля Х, а не в умовній точці старту
  const from = (marker?.approx && normalizePosition(marker.destination)) || marker?.position;
  if (!point || !from) return true;
  const hours = Math.max(0, at - (marker.lastSeenAt || at)) / 3_600_000;
  const [, hi] = profileFor(marker);
  return haversineKm(from, point) <= 60 + hi * hours * 1.2;
}
// «Другий підходить до Нового Запоріжжя» окремим постом одразу після зведення каналу «Загалом 1 Піски 1 Мар'ївка … 1 Василівка …»:
// порядкове слово — номер рядка останнього зведення (не старше 6 хв), а не нова ціль
function latestSummaryRow(state, payload, target, rows, claimed, at) {
  const text = String(payload?.text || '');
  const word = (text.match(/^\s*(перш|друг|трет|четверт)(?:ий|ого|а|ій)(?=$|[^\p{L}])/iu) || [])[1];
  if (!word || rows !== 1) return null;
  const n = ['перш', 'друг', 'трет', 'четверт'].indexOf(word.toLowerCase());
  const channel = String(payload.channelId ?? '');
  const fresh = recallableMarkers(state).filter((m) => at - (m.lastSeenAt || 0) <= 6 * 60_000 && kindFits(m.kind, kindOf(target)));
  const ids = fresh.flatMap((m) => (m.rowRefs || []).filter((r) => r.startsWith(channel + ':')).map((r) => Number(r.slice(channel.length + 1).split('#')[0])));
  if (!ids.length) return null;
  const last = Math.max(...ids);
  const hit = fresh.filter((m) => !claimed.has(m.id) && (m.rowRefs || []).includes(`${channel}:${last}#${n}`));
  return hit.length === 1 && reachable(hit[0], target, at) ? hit[0] : null;
}
function replyMarker(state, payload, target, rows, claimed, index = 0, at = messageTime(payload, Date.now())) {
  const parent = payload?.replyTo ?? payload?.parentId;
  // «Пролітає на Сеньківку» у відповідь на «1х на Мохнатин, 1х на Брянщині»: рядок про ту, що заходить ззовні, —
  // не внутрішня ціль із переліку (Мохнатин), а та, що була за кордоном
  if (FROM_OUTSIDE_RE.test(String(target?.from_location || ''))) return null;
  if (parent == null) return latestSummaryRow(state, payload, target, rows, claimed, at);
  const text = String(payload?.text || '');
  // «Перший … Другий …» про пару з гілки: перший рядок — та сама група, «другий» тут не нова ціль (її відщепить пізніше)
  const pairWording = /перш/iu.test(text) && /(^|[^\p{L}])друг(ий|а|ого)?([^\p{L}]|$)/iu.test(text);
  const pairFirst = index === 0 && pairWording;
  const ref = `${payload.channelId ?? ''}:${parent}`;
  const kind = kindOf(target);
  let found = recallableMarkers(state).filter((m) => !claimed.has(m.id) && (m.messages || []).includes(ref));
  // батьківське повідомлення не дало цілі («Далі на Михайлівку» без розмітки, «Дорозвідка») — ідемо вгору гілкою
  if (!found.length) {
    for (const up of Array.isArray(payload?.threadIds) ? payload.threadIds : []) {
      const r = `${payload.channelId ?? ''}:${up}`;
      const hit = recallableMarkers(state).filter((m) => !claimed.has(m.id) && (m.messages || []).includes(r));
      if (hit.length) { found = hit; break; }
      // предок належить зовсім іншій (видаленій) цілі — далі не шукаємо
      if (Object.values(state.markers).some((m) => (m.messages || []).includes(r))) break;
    }
  }
  // «Шахед … + реактивний …» → «Перший на Новопокровку Другий на Марганець»: батьківський пост уже дав дві окремі цілі —
  // «другий» тут одна з них, а не нова (нова — лише відщеплення від групи ×2)
  const pairOfParent = pairWording && index > 0 && recallableMarkers(state).filter((m) => (m.messages || []).includes(ref)).length >= 2;
  // «Другий бере на Біленьке/Вищетарасівку» — один рядок із порядковим словом у відповідь на зведення: ціль того рядка зведення
  const ordWord = (text.match(/(?:^|[^\p{L}])(перш|друг|трет|четверт)(?:ий|ого|а|ій)(?=$|[^\p{L}])/iu) || [])[1];
  if (ordWord && rows === 1 && !pairWording) {
    const n = ['перш', 'друг', 'трет', 'четверт'].indexOf(ordWord.toLowerCase());
    const hit = recallableMarkers(state).filter((m) => !claimed.has(m.id) && (m.rowRefs || []).includes(`${ref}#${n}`) && kindFits(m.kind, kind));
    if (hit.length === 1) return hit[0];
  }
  // «Останній на Запоріжжя» у відповідь на «Перший … Другий …»: остання з цілей гілки (найпізніша), а не нова («ще 2х» — про інших)
  if (rows === 1 && /^\s*останн(ій|я|ього)(?=$|[^\p{L}])/iu.test(text)) {
    const ofParent = found.filter((m) => kindFits(m.kind, kind)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (ofParent.length) return ofParent[0];
  }
  if (!pairFirst && !pairOfParent && rowSaysNew(payload, index)) return null;
  // «Перший на Софіївку Другий на Марганець» у відповідь на пост, що дав рівно стільки ж цілей: рядки — за порядком появи
  if (pairWording && rows >= 2) {
    const ofParent = recallableMarkers(state).filter((m) => (m.messages || []).includes(ref))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || Number(String(a.id).replace(/\D/g, '')) - Number(String(b.id).replace(/\D/g, '')));
    if (ofParent.length === rows && ofParent[index] && !claimed.has(ofParent[index].id)) return ofParent[index];
  }
  const fits = found.filter((m) => kindFits(m.kind, kind) || !TYPE_WORD_RE.test(text));
  // Батьківський пост вів кілька цілей («1 від космосу на піски 1 від кушугума на Полуторку»):
  // «Від Пісків до Розумівки» — та, що летіла на Піски.
  if (fits.length > 1) {
    const byRow = pickByRow(fits, target);
    if (byRow) return byRow;
  }
  // Батьківський пост — шахед і реактивний: рядок про реактивний — рівно одна ціль цього типу, без вагань
  const sameType = found.filter((m) => m.kind === kind && !typeClash(m, target));
  const parentKinds = new Set(recallableMarkers(state).filter((m) => (m.messages || []).includes(ref)).map((m) => m.kind));
  if (sameType.length === 1 && parentKinds.size >= 2 && parentKinds.has(kind)) return sameType[0];
  // Відповідь на зведення з кількома цілями («1х на Гірськ, 2х на Брянщині») — не знаємо, про яку мова.
  if (parentIsSummary(payload)) return null;
  if (fits.length === 1) return fits[0];
  if (!found.length && rows === 1) {
    // Сам батьківський пост цілі не дав, але на нього вже відповідали про одну ціль — це вона ж.
    const siblings = recallableMarkers(state).filter((m) => !claimed.has(m.id) && (m.replyParents || []).includes(ref)
      && (kindFits(m.kind, kind) || !TYPE_WORD_RE.test(text)));
    // Дві гілки від одного поста за 2 хв: «на Дорогинку» і «на Тихоновичі» за 115 км — це дві різні цілі (ціль так не літає).
    if (siblings.length === 1 && reachable(siblings[0], target, at)) return siblings[0];
  }
  if (fits.length > 1 && rows === 1) {
    const exact = fits.filter((m) => m.kind === kind);
    return (exact.length ? exact : fits).sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0];
  }
  return null;
}
const stem = (v) => String(v || '').toLowerCase().replace(/^.*,\s*/u, '').replace(/[’'ʼ`]/gu, '').trim();
function sameName(a, b) {
  const x = stem(a), y = stem(b);
  if (!x || !y) return false;
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i += 1;
  return i >= Math.max(4, Math.min(x.length, y.length) - 2);
}
/** Ціль, на яку вказує рядок відповіді: її точка X = «від X» / «над X» відповіді (за місцем або назвою). */
function pickByRow(fits, target) {
  const at = normalizePosition(target.coordinates);
  const names = [target.location_name, target.from_location].filter(Boolean);
  const scored = fits.map((m) => {
    const labels = [m.destination?.label, m.targetPoint, ...(m.mentions || [])];
    const km = at && m.destination ? haversineKm(at, m.destination) : Infinity;
    const named = names.some((n) => labels.some((l) => sameName(n, l)));
    // назва, яку канал писав про ціль, важить більше за близькість (сусідні райони міста за 3 км)
    return { m, score: named ? -1 : km <= 10 ? km : Infinity };
  }).filter((x) => Number.isFinite(x.score)).sort((a, b) => a.score - b.score);
  if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return null;
  return scored[0].m;
}
function liveMarkers(state) { return Object.values(state.markers).filter((m) => !isDeleted(m)); }
/** Живі цілі плюс ті, що зникли за часом і ще 10 хв лежать у пам'яті — нове повідомлення їх повертає. */
function recallableMarkers(state) {
  return Object.values(state.markers).filter((m) => !isDeleted(m) || m.deletedReason === 'timeout');
}

/**
 * М'яке видалення: ціль зникає з мапи одразу, але ще softDeleteMs лежить у стані.
 * Збита/скасована ціль не відроджується; зникла за часом — відроджується новим повідомленням.
 */
function softDelete(marker, reason, now) {
  // Ціль зникла з радарів: де вона далі — невідомо. Замираємо в точці, де її бачили останньою,
  // щоб відроджена новим повідомленням стартувала звідти, а не з розрахунку на 40 км далі.
  if (!isDeleted(marker)) freezeAt(marker, now);
  marker.status = 'deleted';
  marker.deletedAt = now;
  marker.deletedReason = reason;
  return { type: 'marker:delete', id: marker.id, reason };
}
function freezeAt(marker, now) {
  if (!marker.position || marker.estimated || !marker.t0 || !marker.speedKmh || !Number.isFinite(now)) return;
  const elapsedKm = Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh;
  if (!elapsedKm || (!marker.destination && !Number.isFinite(marker.bearing))) return;
  const path = futurePath(marker, { steer: false });
  const w = walk(marker, elapsedKm);
  // крок коридору (1 км після останнього пункту) — не пункт: рахуємо лише справжні
  let passed = Math.min(path.length, path.length - Math.max(0, w.remaining.length - (futurePath(marker).length - path.length)));
  const allDone = path.length > 0 && passed >= path.length;
  if (marker.rejoin && passed > 0) { marker.rejoin = null; passed -= 1; if (!passed && w.remaining.length) { marker.position = { lat: w.pos.lat, lon: w.pos.lon }; marker.bearing = w.bearing; marker.t0 = now; return; } }
  // усі точки пройдено — пам'ятаємо останню X (за нею ланцюжок курсів шукає ту саму ціль)
  if (allDone) { const wps = marker.waypoints || []; if (wps.length) marker.destination = wps[wps.length - 1]; marker.waypoints = []; }
  else if (passed > 0) { const wps = marker.waypoints || []; marker.destination = wps[passed - 1]; marker.waypoints = wps.slice(passed); }
  marker.position = { lat: w.pos.lat, lon: w.pos.lon };
  marker.bearing = w.bearing;
  marker.t0 = now;
}
function revive(marker, at = null) {
  if (!isDeleted(marker)) return;
  if (Number.isFinite(at)) marker.t0 = at;
  delete marker.deletedAt;
  delete marker.deletedReason;
  marker.status = 'active';
}

function nextAlarm(state, now) {
  const times = Object.values(state.markers).flatMap((m) => {
    if (isDeleted(m)) return [(m.deletedAt || now) + TRACKER_CONFIG.softDeleteMs];
    const c = staleConfig(m);
    const seen = new Date(m.lastSeenAt).getTime();
    // ціль біля ДКУ (до 60 км) — перевіряємо щохвилини, чи не вилетіла за кордон
    const p = m.position;
    const nearBorder = p && ['uav', 'jet', 'other'].includes(m.kind) && nearestBorderPoint(p) && haversineKm(nearestBorderPoint(p), p) < 60;
    return nearBorder ? [seen + c.lostAfterMs, now + 60_000] : [seen + c.lostAfterMs];
  }).filter((n) => n > now);
  return times.length ? Math.min(...times) : null;
}

const AVIATION = /авіаці|авиаци|літак|самол[её]т|винищувач|бомбардувальник|(?<![\p{L}])(ту-?(95|22|160)|міг-?\d|су-?\d|іл-?76|il-?76|а-?50|a-?50)|aircraft/iu;
export function isAviation(target) {
  const type = String(target?.type ?? target?.category ?? '');
  return AVIATION.test(type) && !/каб|бомба|ракет|бпла|дрон/i.test(type);
}

export function createState() { return { markers: {}, seenSources: {}, nextId: 1 }; }

function candidateId(payload, target) {
  const value = target?.target_id ?? target?.targetId ?? target?.marker_id ?? payload?.target_id ?? payload?.targetId;
  return value == null ? null : String(value);
}

function mergeCandidate(state, target, position, at = Date.now(), claimed = new Set(), payload = null) {
  const kind = kindOf(target);
  if (!position) return null;
  const channel = String(payload?.channelId ?? '');
  const topLevelTyped = payload && isTopLevelTyped(payload);
  // «+ реактив від X», «новий», «ще один» — канал прямо каже, що це інша ціль, ніж ті, що ВІН уже веде.
  const announcedNew = payload && !position?.err && saysNew(payload, target) && target?.position_source !== 'map';
  // Точка з карти всієї України гуляє на 20–60 км між знімками — радіус злиття ширший.
  const errKm = target?.position_source === 'map' ? Number(target.position_error_km) || 0 : 0;
  const radius = Math.min(80, Math.max(TRACKER_CONFIG.mergeRadiusKm, 2.5 * errKm));
  // Порівнюємо з розрахунковою позицією на момент повідомлення: шахед за 10 хв пролітає 25+ км.
  let best = null, bestKm = Infinity;
  for (const m of recallableMarkers(state)) {
    // ціль, уже взята цим повідомленням, — інша іконка тієї ж карти, не зливаємо
    if (!kindFits(m.kind, kind) || typeClash(m, target) || m.estimated || claimed.has(m.id)) continue;
    // FPV і «Молнія» літають коротко й недалеко: окремий пост (не відповідь у гілці) — новий дрон, якщо стара вже
    // «не фіксується» чи далі 10 км («Балабине фпв» → за 10 хв «Хортицький фпв» — інший FPV, а не той самий)
    if (['fpv', 'molnia'].includes(shortType(m)) && payload?.replyTo == null && (isDeleted(m) || haversineKm(m.position, position) > 10)) continue;
    // відповідь в ІНШІЙ гілці того ж каналу («Від Привітного курс Федорівка» ↩ гілка Б), а ціль канал щойно вів своєю гілкою А
    // («Пролітає Лукашеве») — це дві різні цілі, хоч і поруч (12.12)
    if (payload?.replyTo != null && threadLed(m, channel, at) && !(m.messages || []).includes(`${channel}:${payload.replyTo}`)
      && Object.values(state.markers).some((o) => o.id !== m.id && (o.messages || []).includes(`${channel}:${payload.replyTo}`))) continue;
    // …і так само, коли батько гілки сам без цілі («Півколо/ГЕС»): предки цього повідомлення (threadIds) і повідомлення,
    // якими канал вів ціль, не перетинаються, а ціль канал вів іншою гілкою — це інша ціль (12.12: «Наталівка» і «Бабурка»)
    if (payload?.replyTo != null && Array.isArray(payload.threadIds) && payload.threadIds.length && payload.threadIds.length < 6) {
      const anc = new Set([payload.replyTo, ...payload.threadIds].map((id) => `${channel}:${id}`));
      const own = (m.messages || []).filter((r) => r.startsWith(`${channel}:`));
      if (own.length && !own.some((r) => anc.has(r)) && (m.threadRefs || []).some((r) => r.startsWith(`${channel}:`))
        && !(m.threadRefs || []).some((r) => anc.has(r))) continue;
    }
    // Канал веде цю ціль гілкою відповідей, а тут окремий пост з типом цілі — інша ціль.
    // Окремий пост із точним місцем за 15 км від цілі гілки — це вона ж (канал просто не відповів у гілку).
    // …або саме в пункті, куди гілка її щойно вела («На Краснопілля» → окремий пост «Краснопілля/Шевчік/Тополя/ЮМЗ»)
    const atThreadDest = !errKm && threadLed(m, channel, at) && m.destination && at - (m.courseAt || 0) <= 5 * 60_000
      && haversineKm(normalizePosition(m.destination) || m.destination, position) <= 5;
    // (карта каналу — знімок його ж цілей, у тому числі тих, що він веде гілкою: правило не для неї)
    if (topLevelTyped && target?.position_source !== 'map' && threadLed(m, channel, at) && !atThreadDest && (errKm || Math.min(haversineKm(guessAt(m, at) || m.position, position), haversineKm(m.position, position)) > 15)) continue;
    // Відповідь на ІНШИЙ пост цього ж каналу (інша гілка): ціль, якої той пост не стосується і чия позиція лише
    // оцінка (старт від кордону), або батьківський пост уже веде іншу ціль — це не вона.
    if (payload?.replyTo != null && (m.messages || []).some((r) => r.startsWith(`${channel}:`))) {
      const parentRef = `${channel}:${payload.replyTo}`;
      if (!(m.messages || []).includes(parentRef)
        && (m.approx || Object.values(state.markers).some((o) => o.id !== m.id && (o.messages || []).includes(parentRef)))) continue;
    }
    if (announcedNew && (String(m.channelId ?? '') === channel || (m.messages || []).some((r) => r.startsWith(`${channel}:`)))) continue;
    // Ціль лише з курсом (місце орієнтовне, відома тільки точка X): точний фікс далеко від X — інша ціль,
    // навіть якщо орієнтовна точка старту випадково поруч (старт від кордону).
    // група з тією ж кількістю (≥2) — рідкісний збіг: «3 нові від Сеньківки» і «3 реактивні від Городні» — та сама трійка
    const sameGroup = (Number(target?.count) || 1) >= 2 && (Number(target?.count) || 1) === (m.count || 1);
    if (m.approx && m.destination && !errKm && !sameGroup) {
      const dest = normalizePosition(m.destination);
      const span = dest && m.position ? haversineKm(m.position, dest) : 0;
      // фікс уже ЗА пунктом призначення (далі від старту, ніж пункт): ціль лише з курсом туди не могла так далеко проскочити
      const pastDest = dest && m.position && haversineKm(m.position, position) > span;
      // …але щойно (≤6 хв) поставлена з рядка зведення загального каналу «Дніпропетровщина: →Томаківка» (старт — здогад від фронту),
      // а обласний за 2 хв: «Новий реактивний повз Новопокровку» (29 км за Томаківкою) — це вона, «новий» лише для області
      const guessed = !m.speedMeasured && at - (m.createdAt || 0) <= 6 * 60_000 && target?.region && oblastKey(m.region) === oblastKey(target.region);
      // обласний рядок летить у той самий пункт («1 Любеч-Славутич», а загальний вів «→Славутич» здогадом з іншого боку) — та сама ціль
      const sameDestName = sameName(target?.target_point || target?.targetPoint, m.destination?.label);
      if (dest && haversineKm(dest, position) > (sameDestName ? 40 : pastDest ? (guessed ? 35 : 15) : Math.max(30, span * 0.5))) continue;
    }
    const here = guessAt(m, at) || m.position;
    // стара база (точка останнього оновлення) — лише з штрафом за пройдене відтоді: ціль, що вже відлетіла на 20 км,
    // не перехоплює точку з карти в іншої, яка поруч зараз (11.12: карта біля Петропавлівки пішла реактивному, що вже летів на Лозову)
    let km = Math.min(haversineKm(here, position), haversineKm(m.position, position) + 0.5 * haversineKm(m.position, here));
    const real = freshFix(m, at);
    if (real) km = Math.min(km, haversineKm(real, position));
    if (m.approx && m.destination) km = Math.min(km, segmentKm(position, m.position, normalizePosition(m.destination) || m.position));
    // Точна позиція щойно (текст): далі, ніж ціль могла пролетіти за цей час, — це інша ціль.
    if (!m.approx && !errKm && !atThreadDest) {
      const dtH = Math.max(0, at - (m.lastSeenAt || m.t0 || at)) / 3_600_000;
      const reach = Math.max(25, profileFor(m)[1] * 1.6 * dtH);
      if (km > reach) continue;
    }
    if (atThreadDest && bestKm > 1) { best = m; bestKm = 1; continue; }
    if (km <= radius && km < bestKm) { best = m; bestKm = km; continue; }
    // Фікс попереду по курсі цілі, куди вона встигла б долетіти («від Покровського на Запорізьку обл» → «Комишуваха»): та сама ціль.
    if (!errKm && m.position && (m.destination || Number.isFinite(m.bearing)) && m.region !== undefined) {
      const dtH = Math.max(0, at - (m.lastSeenAt || m.t0 || at)) / 3_600_000;
      const reach = profileFor(m)[1] * 1.3 * dtH + 10;
      const fromLast = haversineKm(m.position, position);
      const heading = m.destination ? initialBearing(m.position, normalizePosition(m.destination) || m.position) : m.bearing;
      const off = Math.abs(((initialBearing(m.position, position) - heading + 540) % 360) - 180);
      const score = km * 1.5;
      if (fromLast <= reach && fromLast <= 80 && off <= 35 && score < bestKm) { best = m; bestKm = score; }
    }
  }
  return best;
}

/**
 * Напрямки, звідки цілі здебільшого заходять (кордон, лінія фронту, море).
 * Потрібні, щоб «курс на X» без поточного місця показати з правильного боку.
 */
export const ENTRY_POINTS = Object.freeze([
  { lat: 52.25, lon: 32.6 },  // Чернігівщина, з Брянщини
  { lat: 51.35, lon: 34.4 },  // Сумщина
  { lat: 50.4, lon: 36.6 },   // Харківщина, з Бєлгородщини
  { lat: 49.4, lon: 38.4 },   // Луганщина
  { lat: 48.2, lon: 38.0 },   // Донеччина
  { lat: 47.3, lon: 35.9 },   // Запорізький фронт
  { lat: 46.15, lon: 33.6 },  // Херсонщина / Крим
  { lat: 45.6, lon: 31.2 },   // Чорне море
]);
export const APPROACH_KM = 35;

/** Кордон з РФ (Чернігівщина → Харківщина): прикордонні населені пункти з довідника, з заходу на схід. */
export const NORTH_BORDER = Object.freeze([
  { lat: 52.087, lon: 31.776 }, // Сеньківка
  { lat: 52.178, lon: 32.582 }, // Семенівка
  { lat: 52.261, lon: 33.161 }, // Гремяч
  { lat: 52.185, lon: 34.036 }, // Середина-Буда
  { lat: 51.785, lon: 34.261 }, // Есмань
  { lat: 51.211, lon: 34.762 }, // Хотінь
  { lat: 51.021, lon: 35.251 }, // Миропілля
  { lat: 50.429, lon: 35.471 }, // Велика Писарівка
  { lat: 50.334, lon: 36.185 }, // Козача Лопань
  { lat: 50.287, lon: 36.936 }, // Вовчанськ
  // Великий Бурлук лежить за ~20 км від кордону: лінія через нього проходила південніше Приколотного (КАБ «від кордону» летів на північ)
  { lat: 50.225, lon: 37.36 }, // кордон біля Приколотного
  { lat: 50.06, lon: 37.70 }, // кордон східніше Великого Бурлука
  { lat: 49.852, lon: 37.671 }, // Дворічна
]);
const BORDER_START_KM = 120;
/** Лінія фронту — та сама, що на мапі (public/data/front-line.js, [lon, lat]). */
import { corridorAhead } from './default-routes.mjs';
import { FRONT_LINE as FRONT_LINE_LONLAT } from '../public/data/front-line.js';
const FRONT_LINE = FRONT_LINE_LONLAT.map(([lon, lat]) => ({ lat, lon }));
/** Найближча точка ламаної. */
// «з ТОТ на X» (користувач 12.12): ціль уже перетнула фронт і летить нашим боком — точка заходу на лінії фронту біля X
const FROM_TOT_RE = /(^|[^\p{L}])(тот|окупован)/iu;
function totEntry(destination) {
  const f = destination ? nearestOnLine(FRONT_LINE, destination) : null;
  if (!f || f.km > 80) return null;
  return destinationPoint(f.point, initialBearing(f.point, destination), Math.min(3, f.km / 2));
}
function nearestOnLine(line, p) {
  let best = null, bestKm = Infinity;
  for (let i = 0; i + 1 < line.length; i += 1) {
    const a = line[i], b = line[i + 1];
    for (let k = 0; k <= 20; k += 1) {
      const q = { lat: a.lat + (b.lat - a.lat) * k / 20, lon: a.lon + (b.lon - a.lon) * k / 20 };
      const km = haversineKm(q, p);
      if (km < bestKm) { best = q; bestKm = km; }
    }
  }
  return best ? { point: best, km: bestKm } : null;
}
/** «Молнія», FPV: запускають з-за ЛБЗ або з-за кордону — стартують з найближчої точки фронту чи кордону (користувач 11.12). */
export function frontStart(destination, { frontFirst = false } = {}) {
  // старт — з боку ворога: точка лінії має бути далі від середини України, ніж сам пункт (груба лінія фронту
  // проходить південніше Приколотного — звідти КАБ «летів би» з нашого тилу на Росію)
  const MID = { lat: 49.0, lon: 31.5 }, own = haversineKm(destination, MID);
  const outward = (c) => c && haversineKm(c.point, MID) >= own - 1 ? c : null;
  const a = outward(nearestOnLine(FRONT_LINE, destination)), b = outward(nearestOnLine(NORTH_BORDER, destination));
  // КАБ скидають з-за ЛБЗ (на Ізюм — з Донеччини/Луганщини), від кордону — лише якщо фронт далеко
  // …але біля самого кордону з Бєлгородщиною (Козача Лопань за 3 км) — з-за кордону, а не з фронту за 60 км
  const best = frontFirst && a && a.km > 1 && a.km <= 120 && !(b && b.km + 30 < a.km) ? a : [a, b].filter(Boolean).sort((x, y) => x.km - y.km)[0];
  // пункт на самому кордоні (до лінії ≤1 км): пуск — за кілька км з того боку
  if (best && best.km <= 1) return destinationPoint(destination, initialBearing(MID, destination), 8);
  return best && best.km <= 120 ? best.point : null;
}
/** Найближча до точки точка кордону (по відрізках між прикордонними пунктами). */
function nearestBorderPoint(p, score = (q) => haversineKm(q, p)) {
  let best = null, bestScore = Infinity;
  for (let i = 0; i + 1 < NORTH_BORDER.length; i += 1) {
    const a = NORTH_BORDER[i], b = NORTH_BORDER[i + 1];
    for (let k = 0; k <= 10; k += 1) {
      const q = { lat: a.lat + (b.lat - a.lat) * k / 10, lon: a.lon + (b.lon - a.lon) * k / 10 };
      const v = score(q);
      if (v < bestScore) { best = q; bestScore = v; }
    }
  }
  return best;
}
/** Нова ціль «курсом на X» біля кордону з РФ: заходить від кордону, а не з'являється за 35 км до X. */
export function borderStart(destination, from = null) {
  // «з Брянщини на Сновськ»: заходить найкоротшим шляхом до пункту — центр сусідньої області лише трохи зсуває точку входу
  // (15.12: з центру Брянщини виходило «від Семенівки», а ціль зайшла біля Городні)
  const q = from ? nearestBorderPoint(destination, (p) => haversineKm(p, destination) + 0.3 * haversineKm(p, from)) : nearestBorderPoint(destination);
  if (!q) return null;
  const km = haversineKm(q, destination);
  // Ближче фронт (Луганщина, Донеччина, південь) — заходить звідти, не з північного кордону.
  const front = Math.min(...ENTRY_POINTS.slice(3).map((p) => haversineKm(p, destination)));
  return km <= BORDER_START_KM && km > 3 && (from || km <= front) ? q : null;
}

export function approachPoint(destination, course = null, approachKm = APPROACH_KM) {
  if (Number.isFinite(course)) return destinationPoint(destination, (course + 180) % 360, approachKm);
  let best = ENTRY_POINTS[0], bestKm = Infinity;
  for (const p of ENTRY_POINTS) {
    const km = haversineKm(p, destination);
    if (km < bestKm) { best = p; bestKm = km; }
  }
  if (bestKm < 1) return { ...best };
  const back = Math.min(approachKm, bestKm * 0.5);
  return destinationPoint(destination, initialBearing(destination, best), back);
}

/** Той самий «курс на X» з іншого каналу — це та сама ціль, а не нова. */
/** Рядок каже, звідки летить («зі сходу» → курс ~270°): ціль, якій до цього міста летіти в інший бік, — не вона. */
function headingFits(marker, target, destination, at) {
  const deg = Number(target?.course_deg);
  if (target?.course_deg == null || !Number.isFinite(deg) || !destination) return true;
  const here = guessAt(marker, at) || marker.position;
  if (!here || haversineKm(here, destination) < 15) return true;
  const diff = Math.abs(((initialBearing(here, destination) - deg) % 360 + 540) % 360 - 180);
  return diff <= 100;
}
function sameCourseMarker(state, target, destination, at, claimed = new Set()) {
  const kind = kindOf(target);
  // найближчий курс; зникла ціль поступається живій
  let best = null, bestScore = Infinity;
  for (const m of liveMarkers(state)) {
    if (!kindFits(m.kind, kind) || typeClash(m, target) || claimed.has(m.id) || !m.destination || at - m.lastSeenAt > 20 * 60_000) continue;
    const km = haversineKm(m.destination, destination);
    const score = km + (isDeleted(m) ? 15 : 0);
    const sameRegion = String(m.region || '').toLowerCase().trim() === String(target.region || '').toLowerCase().trim();
    const limit = OBLAST_DEST_RE.test(String(target.target_point || '')) && sameRegion ? 120 : 15;
    if (km <= limit && score < bestScore) { best = m; bestScore = score; }
  }
  return best;
}

/**
 * Інший канал про ту саму ціль пише своє місто: «Бандероль на Чугуїв» після «на Печеніги».
 * Курс без позиції, того ж виду, на місто поруч із поточним місцем чи курсом свіжої цілі
 * іншого каналу — та сама ціль (якщо текст не каже «+1», «ще одна», «новий»).
 */
/** Назва пункту ряду збігається з пунктом чи наступними точками цілі (без «/р-н», відмінків не розрізняємо). */
function sameNamed(marker, target) {
  const norm = (x) => String(x || '').toLowerCase().replace(/\/.*$|\(.*\)|р-н|район/gu, '').replace(/[^а-яіїєґ']/gu, '').slice(0, 7);
  const name = norm(target?.target_point || target?.targetPoint);
  if (name.length < 4) return false;
  return [marker.destination?.label, marker.targetPoint, ...(marker.waypoints || []).map((w) => w?.name)].some((x) => norm(x) === name);
}
/**
 * Загальний канал веде ціль далі (той самий чи інший канал, і через межу області): «Одещина: →Кодима», «Вінниччина: →Піщанка»,
 * «→Могилів-Подільський». Ціль уже біля свого пункту (≤25 км), новий пункт — далі по ходу (≤45° від напряму
 * «попередній пункт → поточний», ≤120 км) — та сама; ближча до нового пункту краща. Ціль, яку веде обласний канал, — ні.
 */
function nationalContinuation(state, payload, target, destination, at, claimed) {
  if (isRegionalSource(payload) || saysNew(payload, target)) return null;
  const kind = kindOf(target);
  // «→Кременчук з Кіровоградщини»: не ціль, що вже летить у цій (Полтавській) області
  const fromOblast = String(target.from_location || '');
  const fromElsewhere = OBLAST_DEST_RE.test(fromOblast) && oblastKey(fromOblast) !== oblastKey(target.region || '');
  let best = null, bestGap = Infinity;
  for (const m of liveMarkers(state)) {
    if (claimed.has(m.id) || !kindFits(m.kind, kind) || typeClash(m, target) || m.regionalAt || !m.destination) continue;
    if (fromElsewhere && oblastKey(m.region) === oblastKey(target.region || '')) continue;
    if (at - m.lastSeenAt > 15 * 60_000 || at < m.lastSeenAt - 60_000) continue;
    const dest = normalizePosition(m.destination);
    const here = guessAt(m, at) || m.position;
    if (!dest || !here || haversineKm(here, dest) > 25) continue;
    const gap = haversineKm(dest, destination);
    if (gap < 5 || gap > 120) continue;
    const from = m.prevDest && haversineKm(m.prevDest, dest) > 5 ? m.prevDest : (m.position && haversineKm(m.position, dest) > 5 ? m.position : null);
    const travel = from ? initialBearing(from, dest) : (m.afterBearing ?? m.bearing);
    if (!Number.isFinite(travel) || angleDiff(travel, initialBearing(dest, destination)) > 45) continue;
    if (gap < bestGap) { best = m; bestGap = gap; }
  }
  if (best) return best;
  // Обласний канал дав лише точку («реактивний в районі Горбанів», Черкащина), без курсу; за 3 хв загальний:
  // «Київщина: →Богуслав». Ціль у сусідній області ще не ведеться жодна, точка свіжа (≤8 хв) і до пункту ≤110 км —
  // це вона пішла далі, а не нова. Найближча до пункту.
  const targetRegion = canonicalOblast(target.region || '');
  const live = liveMarkers(state).filter((m) => kindFits(m.kind, kind) && !typeClash(m, target));
  if (targetRegion && live.some((m) => canonicalOblast(m.region || '') === targetRegion)) return null;
  for (const m of live) {
    if (claimed.has(m.id) || m.destination || m.approx || Number.isFinite(m.bearing) || !m.regionalAt) continue;
    if (at - m.lastSeenAt > 8 * 60_000 || at < m.lastSeenAt - 60_000) continue;
    const here = normalizePosition(m.position);
    const gap = here ? haversineKm(here, destination) : Infinity;
    if (gap < 15 || gap > 110) continue;
    if (gap < bestGap) { best = m; bestGap = gap; }
  }
  return best;
}
function crossChannelCourse(state, payload, target, destination, at, claimed) {
  // «Додатково з'явився реактивний курсом на Кременчук» — нова для цього каналу, але інший канал щойно (≤4 хв)
  // поставив нову ціль на той самий пункт: це вона ж
  if (saysNew(payload, target) && !isRegionalSource(payload)) {
    const kind = kindOf(target);
    const channel = String(payload.channelId ?? '');
    const twin = liveMarkers(state).find((m) => !claimed.has(m.id) && kindFits(m.kind, kind) && !typeClash(m, target)
      && String(m.channelId ?? '') !== channel && at - (m.createdAt || 0) <= 4 * 60_000 && at >= (m.createdAt || 0) - 60_000
      && m.destination && haversineKm(m.destination, destination) <= 5);
    return twin || null;
  }
  if (saysNew(payload, target) || freshEntry(state, payload, target, at)) return null;
  const kind = kindOf(target);
  const channel = String(payload.channelId ?? '');
  let best = null, bestKm = Infinity;
  for (const m of liveMarkers(state)) {
    // «✈️БпЛА» загального каналу й реактивний з обласного — часто той самий дрон
    const sameKind = kindFits(m.kind, kind) || (m.kind === 'jet' && kind === 'uav') || (m.kind === 'uav' && kind === 'jet');
    if (claimed.has(m.id) || !sameKind || typeClash(m, target) || String(m.channelId ?? '') === channel) continue;
    if (at - m.lastSeenAt > 12 * 60_000 || at < m.lastSeenAt - 60_000) continue;
    // рядок зведення «Дніпропетровщина: →Кринички/Кам'янське» — про ціль, що вже В тій області; ціль, яку щойно вів обласний канал
    // ІНШОЇ області («БпЛА над Кушугумом», Запоріжжя), — не вона, хіба що її власний пункт поруч із названим
    // (ціль лише з карти, що летить носом через межу, — може бути вона: карта місця не каже точно)
    if (!isRegionalSource(payload) && target.region && regionalFresh(m, at) && m.regionalRegion
      && m.textAt && at - m.textAt < TRACKER_CONFIG.regionalLeadMs
      && oblastKey(m.regionalRegion) !== oblastKey(target.region)
      && !(m.destination && haversineKm(normalizePosition(m.destination) || m.destination, destination) <= 40)) continue;
    const here = guessAt(m, at) || m.position;
    const approach = Number(target.course_deg ?? target.courseDeg);
    if (Number.isFinite(approach) && here) {
      // ціль заходить на X з боку, протилежного курсу; та, що вже там (до 70 км), — вона
      const side = Math.abs(((initialBearing(destination, here) - (approach + 180)) % 360 + 540) % 360 - 180);
      const d = haversineKm(here, destination);
      if (side <= 45 && d <= 70 && d < bestKm) { best = m; bestKm = d; continue; }
    }
    let km = Math.min(m.destination ? haversineKm(m.destination, destination) : Infinity, here ? haversineKm(here, destination) : Infinity);
    // та сама назва, що в пункті/шляху цілі цієї області («Харківщина: →Слобожанське» при реактивному на Слобожанське):
    // загальний канал не бачить цілей обласного й міг узяти однойменне село деінде (11.12: Слобожанське на Лозівщині)
    if (inLeadRegion(m, target) && sameNamed(m, target)) km = Math.min(km, 1);
    // маркер ще доганяє точку з карти, а справжня ціль уже там (fix) — рахуємо і від неї
    const real = freshFix(m, at);
    if (real) km = Math.min(km, haversineKm(real, destination));
    // ціль без пункту (лише точка з карти) летить носом на назване місто — загальний канал каже, куди саме вона летить
    const from = real || here;
    if (!m.destination && from && Number.isFinite(m.afterBearing ?? m.bearing)) {
      const d = haversineKm(from, destination);
      if (d > 5 && d <= 90 && angleDiff(m.afterBearing ?? m.bearing, initialBearing(from, destination)) <= 45) km = Math.min(km, 29);
    }
    // Схема (користувач 11.12): карта поставила ціль без курсу, далі текст «курсом на X» — це та ціль з карти, що біля X
    // (до 90 км) і не летить носом геть від X; ближча до X — краща. Текстом її ще ніхто не вів.
    if (!m.destination && !m.textAt && from && inLeadRegion(m, target) && at - (m.createdAt || at) <= 15 * 60_000) {
      const d = haversineKm(from, destination);
      const brg = m.afterBearing ?? m.bearing;
      const away = Number.isFinite(brg) && d > 10 && angleDiff(brg, initialBearing(from, destination)) > 70;
      if (d <= 90 && !away) km = Math.min(km, 20 + 9 * d / 90);
    }
    // «новий на північ Чернігівщини» (курс лише на область) і «на Городню» тієї ж області — та сама ціль
    const oblastOnly = /област/i.test(String(m.destination?.label || ''));
    const sameRegion = String(m.region || '').toLowerCase() === String(target.region || '').toLowerCase()
      || (oblastOnly && String(m.destination?.label || '').toLowerCase().trim() === String(target.region || '').toLowerCase().trim());
    // ціль, що вже йде з області на іншу («→ Житомирщина»), — не та, яку загальний канал шле вглиб («на Кагарлик»)
    const leaving = oblastOnly && here && m.destination
      && angleDiff(initialBearing(here, m.destination), initialBearing(here, destination)) > 90;
    if (leaving) continue;
    if (oblastOnly && sameRegion && km > 30) km = 29.9;
    // загальний канал називає місто ДАЛІ по ходу цілі обласного каналу («на Осьмаки» → «→Ніжин»): це вона ж, лише дальній пункт
    if (km > 30 && sameRegion && !isRegionalSource(payload) && regionalFresh(m, at) && here && m.destination) {
      const dest = normalizePosition(m.destination);
      const ahead = dest && haversineKm(dest, destination) <= 120 && haversineKm(here, destination) > haversineKm(here, dest)
        && angleDiff(initialBearing(here, dest), initialBearing(dest, destination)) <= 60;
      if (ahead) km = 29.8;
    }
    // та сама група (≥2, однакова кількість) від іншого загального каналу щойно: «→В.Олександрівка/Миколаївщина (2х)» і
    // «2х на Березнегувате з Херсонщини» (33 км далі по ходу) — одна пара, канали лише назвали різні пункти
    const group = parseCount(target.count);
    if (km > 30 && group >= 2 && group === (m.count || 1) && !isRegionalSource(payload) && at - (m.createdAt || at) <= 6 * 60_000
      && Math.min(m.destination ? haversineKm(m.destination, destination) : Infinity, here ? haversineKm(here, destination) : Infinity) <= 60) km = 29.7;
    if (km <= 30 && km < bestKm) { best = m; bestKm = km; }
  }
  return best;
}

/**
 * Загальноукраїнський канал про область, де є обласний канал: якщо обласний зараз веде ціль
 * того ж виду в цій області — це вона (найближча до названого міста), нову не створюємо.
 */
function nationalSameOblast(state, target, destination, waypoints, at, claimed) {
  const region = String(target.region || '').toLowerCase().trim();
  if (!region) return null;
  const kind = kindOf(target);
  const points = [destination, ...(waypoints || [])];
  let best = null, bestKm = Infinity;
  for (const m of liveMarkers(state)) {
    if (claimed.has(m.id) || isDeleted(m) || !kindFits(m.kind, kind) || typeClash(m, target) || at - m.lastSeenAt > TRACKER_CONFIG.chainWindowMs) continue;
    if (String(m.region || '').toLowerCase().trim() !== region || parseCount(target.count) > (m.count || 1)) continue;
    const here = guessAt(m, at) || m.position;
    if (!here) continue;
    // одна з названих точок — та, куди ціль уже летить («Корець/Рівне» при «→ Рівне»)
    if (!m.destination) continue;
    const km = Math.min(...points.map((p) => haversineKm(m.destination, p)));
    if (km <= 15 && km < bestKm) { best = m; bestKm = km; }
  }
  return best;
}

/** Обласний канал веде ціль лише над своєю областю: «Рівненщина: на Клевань з Волині» — луцький канал уже не указ. */
function inLeadRegion(marker, target) {
  const r = String(target?.region || '').toLowerCase().trim();
  return !r || !marker.region || r === String(marker.region).toLowerCase().trim();
}

function regionalLeadFor(state, payload, target, destination, at, claimed) {
  if (isRegionalSource(payload) || saysNew(payload, target)) return null;
  const region = String(target.region || '').toLowerCase().trim();
  const covered = (payload?.coveredRegions || []).map((r) => String(r).toLowerCase().trim());
  if (!region || !covered.includes(region)) return null;
  const kind = kindOf(target);
  let best = null, bestKm = Infinity;
  for (const m of liveMarkers(state)) {
    if (claimed.has(m.id) || !regionalFresh(m, at) || String(m.region || '').toLowerCase().trim() !== region) continue;
    if (!(m.kind === kind || (m.kind === 'jet' && kind === 'uav') || (m.kind === 'uav' && kind === 'jet')) || typeClash(m, target)) continue;
    const here = guessAt(m, at) || m.position;
    const km = here ? haversineKm(here, destination) : Infinity;
    // «Найближчий на Кагарлик» — не та ціль, що вже йде з області на Житомирщину (протилежний бік)
    if (here && m.destination && km > 25 && OBLAST_DEST_RE.test(String(m.destination.label || ''))
      && angleDiff(initialBearing(here, m.destination), initialBearing(here, destination)) > 100) continue;
    if (km <= 120 && km < bestKm) { best = m; bestKm = km; }
  }
  return best;
}

/**
 * Канал веде одну ціль серією: «Рівне: курсом на Забороль» → «курсом на Великий Житин».
 * Новий «курс на Y» того ж каналу, того ж виду й області, з Y неподалік попереднього X —
 * продовження тієї ж цілі, а не нова.
 */
// Повний стан області від обласного каналу: «Наразі в області: …», «Станом на 17:58: …»
const EDIT_CLOSED_RE = /❎|неактуальн|не актуальн/iu;
const REGION_SUMMARY_RE = /наразі в області|загальна по (реактив|шахед|бпла|ціл)|^[^\p{L}\d]*станом на \d/iu;
/**
 * «1 реактивний на Сонячне 1 реактивний на Новосергіївку 1 реактивний на Виводове» — обласний канал щохвилини
 * перелічує всі свої цілі. Без «+», «ще», «новий» і не у відповідь — це повний перелік, як «Наразі в області».
 */
function rosterText(payload) {
  const text = String(payload?.text || '');
  if (/\+|(^|\s)ще\s|нов(ий|і|а)\b|черг|додатков/iu.test(text)) return false;
  let rows = text.match(/(^|[\s.,;])\d+\s*(?:х\s*)?(?:реактив|реакив|шахед|бпла|ударн|молні)/giu) || [];
  // «реактив кічкас реактив на марганець реактив улянівка» (міський канал без цифр): слово типу повторене перед кожним
  // місцем — це теж перелік усіх цілей над містом зараз (а «реактив: бородок богатирівка» — маршрут однієї)
  // «1 Бородок 1 ГЕС», «1 Великий Луг 1 Сонячне» (міський канал, теж у гілці): «1» перед кожним місцем — перелік
  const lead = text.match(/(^|[\s.,;])1\s+(?=[\p{Lu}\p{Ll}])(?!(?:х|x|од|хв|км)\b)/gu) || [];
  if (rows.length < 2 && lead.length >= 2 && /^\s*1\s+\S/u.test(text)) rows = lead;
  if (rows.length < 2 && payload?.replyTo == null) {
    const bare = text.match(/(^|[\s.,;])(?:реактив|реакив|шахед|бпла|ударн|молні)[\p{L}]*(?=\s+(?:на\s+|тот\s+)?[\p{L}\d])/giu) || [];
    if (bare.length >= 2) rows = bare;
  }
  // відповідь теж буває повним переліком («1 реактивний на Володимирівське 1 на Біленьке 1 на Малі Щербаки» у гілці) —
  // якщо текст починається з рядка переліку; інакше відповідь — про одну ціль гілки
  if (payload?.replyTo != null && !(rows.length >= 2 && /^\s*\d+\s*(?:х\s*)?(?:реактив|реакив|шахед|бпла|ударн|молні|[\p{Lu}\p{Ll}])/iu.test(text))) return false;
  return rows.length >= 2 && (payload?.ai?.targets || []).filter((t) => t && !isClearStatus(t)).length >= 2;
}
const regionSummary = (payload) => isRegionalSource(payload) && (REGION_SUMMARY_RE.test(String(payload?.text || '')) || rosterText(payload));
const oblastKey = (s) => String(s || "").toLowerCase().replace(/[^а-яіїєґ]/gu, "").slice(0, 6);
const canonicalOblast = (s) => String(s || "").toLowerCase().trim();
// Назва області («Харківщина», «Вінниччина», «Буковина», «Запорізька область»), але не місто на «-щина» (Сахновщина)
const OBLAST_DEST_RE = /област|(?:^|[\s(,])(?:вінни|волин|дніпропетров|доне|кур|брян|бєлгород|білгород|житомир|закарпат|запоріж|франків|київ|кіровоград|луган|львів|миколаїв|оде|полтав|рівнен|сум|тернопіль|харків|херсон|хмельни|черка|чернігів|буковин|слобожан|галич|поділл)[а-яіїєґ'’]*(?:щин|ччин)[аиуі]?(?=$|[\s),.])|(?:^|[\s(,])(?:буковин[аиуі]|волин[ьі]|закарпатт[яі])(?=$|[\s),.])/iu;
const CONTINUE_RE = /^(далі|потім|продовжує|тримає курс|прямує далі|рухається далі|летить далі)/iu;
const FROM_OUTSIDE_RE = /брянщ|брянськ|курщ|курськ|бєлгород|білгород|білорус|росі|ростов|воронеж|луганщ|донеччин|крим|тот|окупован|кордон/iu;
function courseSuccessor(state, payload, target, destination, at, claimed) {
  // «+1 на Y», «ще один», «новий» — канал прямо каже, що це інша ціль
  if (saysNew(payload, target)) return null;
  // «2 реактива з Луганщини на Х», «з Брянщини на Y» — заходять ззовні: це нові цілі, не продовження тих, що вже всередині
  if ((target.from_coordinates || target.from_location) && FROM_OUTSIDE_RE.test(String(target.from_location || ''))) return null;
  // «заходить з Полтавщини на Богданівку» (черкаський канал): ціль іде з сусідньої області — не та, що вже летить усередині
  const fromOblast = String(target.from_location || '');
  const fromElsewhere = OBLAST_DEST_RE.test(fromOblast) && oblastKey(fromOblast) !== oblastKey(target.region || payload.region || '');
  const kind = kindOf(target);
  const channel = String(payload.channelId ?? '');
  const region = String(target.region || payload.region || '').toLowerCase().trim();
  // Окреме (не відповідь) повідомлення з типом цілі в каналі, що веде цілі гілками:
  // «Реактивний далі на Х» — це інша ціль, ніж та, що зараз у гілці.
  const topLevelTyped = isTopLevelTyped(payload);
  let best = null, bestKm = Infinity;
  for (const m of liveMarkers(state)) {
    if (claimed.has(m.id) || !kindFits(m.kind, kind) || typeClash(m, target) || !m.destination) continue;
    if (topLevelTyped && threadLed(m, channel, at)) continue;
    // заходить з іншої області: лише ціль, що прийшла саме звідти («з Кіровоградщини» — та, що була на Кіровоградщині)
    // заходить з іншої області: не та ціль, яку цей канал уже двічі бачив над своїми пунктами (вона вже всередині)
    // (але «Черкащина: →Сміла з Полтавщини» — саме та, що летить Полтавщиною, хоч канал і вів її там кілька разів)
    if (fromElsewhere && oblastKey(m.region) !== oblastKey(fromOblast)
      && (m.history || []).filter((h) => String(h.source?.channelId ?? '') === channel).length >= 2) continue;
    // «Полтавщина: →Кременчук з Кіровоградщини»: ціль, що вже летить Полтавщиною (Кобеляки → Білики → Семенівка), — не вона
    // (канал щонайменше двічі писав про неї в цій області; одна карта/згадка — ще ні: «з Кіровоградщини на Затишок»)
    if (fromElsewhere && oblastKey(m.region) === oblastKey(target.region || payload.region || '')
      && (m.messages || []).filter((r) => r.startsWith(`${channel}:`)).length >= 2) continue;
    // канал вів цю ціль (навіть якщо останнім її оновив інший канал)
    if (String(m.channelId ?? '') !== channel && !(m.messages || []).some((r) => r.startsWith(`${channel}:`))) continue;
    if (at - m.lastSeenAt > TRACKER_CONFIG.chainWindowMs || at < m.lastSeenAt - 60_000) continue;
    const mRegion = String(m.region || '').toLowerCase().trim();
    let km = haversineKm(m.destination, destination);
    // «Волинь: → Цумань», далі той самий канал «на Рівне» / «повз Оржів від Цумані»: ціль перейшла межу області —
    // та сама, якщо нове місто поруч із нею самою або з її наступними точками
    if (region && mRegion && region !== mRegion) {
      const here = guessAt(m, at) || m.position;
      km = Math.min(km, here ? haversineKm(here, destination) : Infinity, ...(m.waypoints || []).map((w) => haversineKm(w, destination)));
      // «Черкащина: →Сміла з Полтавщини» — канал сам каже, звідки: ціль, яку він вів Полтавщиною, хоч до Сміли й 100 км
      if (fromElsewhere && oblastKey(m.region) === oblastKey(fromOblast) && km <= 150) km = Math.min(km, TRACKER_CONFIG.chainRadiusKm - 1);
      else if (km > 40) continue;
    }
    // зникла ціль поступається живій з подібним курсом: про живу канал писав щойно
    const score = km + (isDeleted(m) ? 15 : 0);
    if (km <= TRACKER_CONFIG.chainRadiusKm && score < bestKm) { best = m; bestKm = score; }
  }
  return best;
}

function blendSpeed(marker, measured, w = 0.5) {
  if (!Number.isFinite(measured)) return marker.speedKmh;
  // Швидкості орієнтовні: канали пишуть із запізненням, тож «виміряна» з двох повідомлень гуляє вдвічі.
  // Тримаємо біля типової для моделі (±25%) і зсуваємо потроху.
  const base = defaultSpeed(marker);
  const [lo, hi] = profileFor(marker);
  // будь-який БпЛА може йти й 100 км/год (кружляє, зустрічний вітер, обходить ППО) — нижня межа не вище 100
  const m = Math.min(hi, Math.max(Math.min(lo, 100), measured));
  // вимірювання важить 50% (загальні канали — 25%): стартова швидкість лише здогад, але одне запізніле повідомлення не розганяє ціль
  // (13.12: реактивні з 550 майже ніколи не падали нижче 400)
  return (marker.speedKmh || base) * (1 - w) + m * w;
}

/** Зсув між фіксами менший за їх сумарну похибку (точки з карти ±10–20 км) — це шум, не рух. */
function beyondNoise(previous, position, errKm = 0) {
  const noise = 2 * ((Number(previous?.err) || 0) + (Number(errKm) || 0));
  return haversineKm(previous, position) > Math.max(0.05, noise);
}

function speedFrom(previous, position, publishedAt, marker, errKm = 0) {
  if (!previous || !previous.at) return null;
  const hours = (publishedAt - previous.at) / 3_600_000;
  if (!(hours > 0)) return null;
  const distance = haversineKm(previous, position);
  if (!beyondNoise(previous, position, errKm)) return null;
  const candidate = distance / hours;
  return candidate <= TRACKER_CONFIG.maxSegmentSpeedKmh ? candidate : null;
}

function applyFix(marker, position, publishedAt, source, explicitSpeed, explicitBearing, errKm = 0) {
  // де маркер зараз на мапі — від нього й поведемо, без стрибка (користувач 11.12: «не телепортуй цілі»)
  // орієнтовна ціль (старт — здогад від кордону чи центру області) — її місце вигадане: перший справжній фікс ставить її туди, де вона є,
  // інакше маркер ще хвилини летить зі здогаду й проскакує пункт («курсом на Теплик», а він уже за Тепликом)
  const shown = marker.position && marker.t0 && !marker.estimated && !marker.approx && publishedAt > marker.t0 ? positionAt(marker, publishedAt) : null;
  // Орієнтовна позиція не годиться для виміру швидкості — перший справжній фікс стає базою.
  // орієнтовний старт (від кордону) — для швидкості не годиться, але показує, звідки ціль ішла
  const approxStart = marker.approx && marker.position ? { ...marker.position } : null;
  if (marker.approx) marker.history = [];
  const previous = marker.history.at(-1);
  if (previous && publishedAt <= previous.at + 500) {
    // та сама секунда — не плодимо дублі точок, але освіжаємо час
    marker.lastSeenAt = Math.max(marker.lastSeenAt, publishedAt);
    marker.updatedAt = publishedAt;
  }
  const measured = speedFrom(previous, position, publishedAt, marker, errKm);
  const wanted = Number(explicitSpeed);
  const speed = Number.isFinite(wanted) && wanted > 0 ? wanted
    : measured != null ? blendSpeed({ ...marker, speedKmh: marker.cruiseKmh || marker.speedKmh }, measured) : (marker.cruiseKmh || marker.speedKmh || defaultSpeed(marker));
  marker.speedKmh = clampSpeed(marker, speed);
  // нова оцінка крейсерської (виміряна чи явна) — далі від неї
  marker.cruiseKmh = marker.speedKmh;
  if (measured != null) marker.speedMeasured = true;
  const bearing = Number.isFinite(Number(explicitBearing))
    ? (Number(explicitBearing) + 360) % 360
    : previous && beyondNoise(previous, position, errKm) ? initialBearing(previous, position)
      : approxStart && haversineKm(approxStart, position) > 10 ? initialBearing(approxStart, position) : marker.bearing;
  if (Number.isFinite(bearing)) marker.bearing = bearing;
  // FPV / Молнія без курсу й без пункту: летять з-за ЛБЗ углиб — курс від найближчої точки фронту (а не стоїть на місці)
  else if (['fpv', 'molnia'].includes(shortType(marker)) && !marker.destination) {
    const f = nearestOnLine(FRONT_LINE, position);
    if (f && f.km > 0.5 && f.km < 60) { marker.bearing = initialBearing(f.point, position); marker.fpvInward = true; }
  }
  // Ціль віддаляється від своєї точки X («на Глибочицю», а далі «Черняхів», «Вільськ», «Пулини») — X пройдено:
  // далі летить наступною точкою маршруту або за спостереженим рухом, а не назад до X.
  const dest = normalizePosition(marker.destination);
  const from = previous || approxStart;
  // «курсом на Брусилів», а далі «Коростишів» — точка вже за Брусиловом (по той бік від старту): X пройдено
  const beyond = dest && from && haversineKm(position, dest) > 5 && haversineKm(from, dest) > 5
    && angleDiff(initialBearing(from, dest), initialBearing(dest, position)) < 75;
  // «Повз Біленьке вздовж перетину на північ», а пункт (Дніпрорудне) — на південь: явний курс від пункту скасовує його
  const turnedAway = dest && Number.isFinite(Number(explicitBearing)) && haversineKm(position, dest) > 5
    && angleDiff((Number(explicitBearing) + 360) % 360, initialBearing(position, dest)) > 100;
  // ціль уже була біля пункту (≤4 км: «Тепличне» поруч з Аеропортом) і тепер від нього віддаляється («Ліве», «Зелений Яр») — пункт пройдено
  const reached = previous && haversineKm(previous, dest || previous) <= 4 && haversineKm(position, dest || position) > haversineKm(previous, dest || previous) + 1.5;
  if (dest && (turnedAway || (from && !errKm && (beyond || reached || (previous && haversineKm(position, dest) > haversineKm(previous, dest) + 5))))) {
    const next = (marker.waypoints || []).find((w) => !from || haversineKm(position, w) < haversineKm(from, w));
    marker.waypoints = next ? (marker.waypoints || []).slice(marker.waypoints.indexOf(next) + 1) : [];
    marker.destination = next || null;
    marker.passedDestAt = publishedAt;
    marker.targetPoint = next?.name || next?.label || null;
  }

  if (!previous || publishedAt > previous.at + 500) {
    marker.history = [...(marker.history || []), { ...position, at: publishedAt, source, ...(errKm ? { err: Math.round(errKm) } : {}) }].slice(-TRACKER_CONFIG.maxHistory);
  }
  glideTo(marker, shown, position, publishedAt, errKm);
  marker.lastSeenAt = publishedAt;
  marker.updatedAt = publishedAt;
  revive(marker);
  marker.status = 'active';
  marker.estimated = false;
  marker.approx = false;
  return true;
}

function distanceToDestination(marker, position) {
  if (!marker.destination) return null;
  const dest = normalizePosition(marker.destination);
  return dest ? { dest, km: haversineKm(position, dest) } : null;
}

/** Майбутній шлях: точка призначення, далі точки «на А/Б» по черзі. */
function futurePath(marker, { steer = true } = {}) {
  const dest = marker.destination ? normalizePosition(marker.destination) : null;
  const rejoin = marker.rejoin ? normalizePosition(marker.rejoin) : null;
  // маркер проскочив пункт раніше за справжню ціль: до нього назад не ведемо (тримає свій курс, поки не прийде нова точка)
  const held = dest && marker.holdDest && haversineKm(marker.holdDest, dest) < 0.5;
  if (!dest || held) return rejoin ? [rejoin] : [];
  const rest = (marker.waypoints || []).map(normalizePosition).filter(Boolean);
  const path = [...(rejoin ? [rejoin] : []), dest, ...rest];
  // типовий маршрут (Ріпки–Славутич → ЧЗВ → уздовж кордону…): переліт після останнього пункту — уздовж коридору, а не по прямій.
  // Крок у 1 км у тому напрямку стає останньою точкою шляху: і сервер, і клієнт далі ведуть ціль цим курсом (≤25 км)
  const cityPart = /,/.test(String(marker.destination?.label || ''));
  if (steer && !marker.loiter && !cityPart && marker.kind !== 'missile' && marker.kind !== 'kab' && !['fpv', 'molnia'].includes(shortType(marker))) {
    const last = path.at(-1), prev = path.length > 1 ? path.at(-2) : normalizePosition(marker.position);
    if (prev && haversineKm(prev, last) > 2) {
      // далі звичним коридором до ~70 км (ЧЗВ після Славутича), точки позначені steer — це здогад, не пункти каналу
      for (const q of corridorAhead(last, initialBearing(prev, last))) path.push({ ...q, steer: true });
    }
  }
  return path;
}

/**
 * Справжня ціль зараз у fix, а маркер на мапі — в shown. Не перестрибуємо: маркер летить від shown.
 * Є куди далі (пункт призначення) — прямо туди, зі швидкістю, з якою прибуде разом зі справжньою.
 * Пункту немає — спершу до fix (наздоганяє за ~2 хв), далі тим самим курсом.
 * Розрив понад 80 км — це вже не похибка розрахунку, а інша точка: ставимо як є.
 */
/** Справжня ціль за останньою точкою з карти/тексту, поки маркер її доганяє (до 10 хв), — з поправкою на рух після неї. */
function freshFix(marker, at) {
  const f = marker.fix;
  if (!f || !Number.isFinite(f.lat) || !(at >= f.at) || at - f.at > 10 * 60_000) return null;
  // після точки текст уже дав курс (ціль повела далі) — стара точка більше не «де вона зараз»
  if (marker.courseAt && marker.courseAt > f.at) return null;
  const brg = Number.isFinite(marker.afterBearing) ? marker.afterBearing : marker.bearing;
  const km = Math.min(8, ((at - f.at) / 3_600_000) * (marker.cruiseKmh || marker.speedKmh || 0));
  return Number.isFinite(brg) && km > 0.5 ? destinationPoint(f, brg, km) : { lat: f.lat, lon: f.lon };
}
function glideTo(marker, shown, fix, at, errKm = 0) {
  // поточна швидкість буває тимчасово знижена (маркер попереду справжньої цілі «чекає» її) — крейсерською її не робимо,
  // інакше кожна наступна точка ще раз множить на 0.3 і реактивний повзе 150 км/год (12.12, Кувечичі–Жукотки)
  const cruise = (marker.cruiseKmh && !(marker.speedKmh >= marker.cruiseKmh) ? marker.cruiseKmh : marker.speedKmh) || defaultSpeed(marker);
  marker.cruiseKmh = cruise;
  marker.fix = { lat: fix.lat, lon: fix.lon, at };
  marker.rejoin = null;
  marker.holdDest = null;
  const gap = shown ? haversineKm(shown, fix) : 0;
  if (!shown || gap <= 1 || gap > 80) { marker.position = fix; marker.t0 = at; return; }
  // зсув у межах похибки карти — шум: маркер лишається де є, швидкість і курс не чіпаємо
  if (errKm && gap <= 2 * errKm) { marker.position = { lat: shown.lat, lon: shown.lon }; marker.t0 = at; return; }
  const [lo, hi] = profileFor(marker);
  const dest = normalizePosition(marker.destination);
  marker.position = { lat: shown.lat, lon: shown.lon };
  marker.t0 = at;
  // маркер уже проскочив пункт, до якого справжня ціль (fix) ще летить: не розвертаємо його назад до пункту —
  // він лишається де є і повільно тримає свій курс, поки справжня не наздожене (поворот на 90–180° сам по собі — неправда)
  if (dest && haversineKm(fix, dest) > 3 && haversineKm(shown, dest) > 3
    && angleDiff(initialBearing(fix, dest), initialBearing(shown, dest)) > 90) {
    marker.bearing = Number.isFinite(marker.bearing) ? marker.bearing : initialBearing(fix, dest);
    marker.speedKmh = Math.round(Math.max(lo * 0.5, cruise * 0.3));
    marker.rejoin = null;
    marker.holdDest = { lat: dest.lat, lon: dest.lon };
    return;
  }
  if (dest && haversineKm(fix, dest) > 3) {
    marker.speedKmh = Math.round(Math.min(hi, Math.max(lo * 0.5, cruise * haversineKm(shown, dest) / haversineKm(fix, dest))));
  } else {
    // пункту немає: справжня ціль у fix і летить далі своїм курсом — цілимось туди, де вона буде за 3 хв,
    // щоб маркер, який трохи проскочив уперед по курсу, не розвертався назад
    const brg = Number.isFinite(marker.bearing) ? marker.bearing : initialBearing(shown, fix);
    // де маркер відносно справжньої цілі: уздовж її курсу (along > 0 — попереду) і вбік
    const d = haversineKm(fix, shown), rel = (initialBearing(fix, shown) - brg) * Math.PI / 180;
    const along = d * Math.cos(rel), side = Math.abs(d * Math.sin(rel));
    marker.afterBearing = brg;
    if (along > -2 && side < 12) {
      // маркер уже на курсі й попереду (чи поряд) — не розвертаємо: летить тим самим курсом, повільніше, поки справжня не наздожене
      marker.bearing = brg;
      marker.speedKmh = Math.round(Math.max(lo * 0.5, along > 2 ? cruise * 0.5 : cruise));
    } else {
      // точка повернення на курс — завжди попереду маркера по курсу (не позаду): маркер, що відхилився вбік,
      // сходиться під кутом, а не розвертається назад
      const aim = destinationPoint(fix, brg, Math.max(0, along) + cruise * 3 / 60);
      marker.rejoin = { lat: aim.lat, lon: aim.lon };
      marker.speedKmh = Math.round(Math.min(hi, Math.max(lo * 0.5, haversineKm(shown, aim) / (3 / 60))));
    }
  }
}

/** Де ціль і куди дивиться через elapsedKm від бази, з урахуванням ламаного шляху й перельоту. */
const NO_DEST_DRIFT_KM = 8;
function walk(marker, elapsedKm) {
  let from = { ...marker.position };
  let bearing = Number.isFinite(marker.bearing) ? marker.bearing : 0;
  let left = elapsedKm;
  const path = futurePath(marker);
  for (let i = 0; i < path.length; i += 1) {
    const point = path[i];
    const km = haversineKm(from, point);
    if (km < 0.05) continue;
    const legBearing = initialBearing(from, point);
    if (left <= km) return { pos: destinationPoint(from, legBearing, left), bearing: legBearing, remaining: path.slice(i), overLeft: null };
    left -= km;
    // на точці повороту курс — уздовж відрізка, яким ціль долетіла; огризок < 3 км (ціль уже майже там) напрямку не задає
    if (km >= 3 || point.steer || !Number.isFinite(marker.bearing)) bearing = (initialBearing(point, from) + 180) % 360;
    from = point;
  }
  // Ракета чи КАБ на точці призначення — ціль удару: далі не летить. Район чи об'єкт міста («на Хортицький») — теж.
  // Дрон летить далі тим самим курсом, доки не мине 15 хв тиші. Але раз канал ще не написав, куди далі, —
  // ми, найпевніше, переоцінили швидкість: за пунктом сповільнюємо вдвічі (користувач 11.12: «швидкість постійно регулювати»).
  const cityPart = /,/.test(String(marker.destination?.label || ''));
  // FPV має малий радіус: після точки ще до 12 км (у напрямку від фронту), не 25
  const cap = marker.loiter ? 0 : ['fpv', 'molnia'].includes(shortType(marker)) ? 12 : marker.kind === 'missile' || marker.kind === 'kab' || cityPart ? 2 : 25; // далі 25 км після точки не вгадуємо — ціль замирає (реактивний за 60 км проскакував наступну ланку й вертався)
  // наздогнали точку з карти — далі справжнім курсом цілі (стрілка), а не напрямом наздоганяння
  if (marker.rejoin && !marker.destination && Number.isFinite(marker.afterBearing)) bearing = marker.afterBearing;
  // без пункту призначення (лише фікс з карти чи «над X») далі ніж на 8 км не вгадуємо: ціль могла кружляти,
  // а карта й так приходить із запізненням (користувач 11.12: «біля Межової», а маркер відлетів на 40 км)
  // курс словами з гілки («на Північ») — далі звичайні 25 км, а не 8, як для точки з карти
  const capEff = path.length || (marker.textCourseAt && marker.textCourseAt >= (marker.fix?.at || 0)) ? cap : Math.min(cap, NO_DEST_DRIFT_KM);
  let over = Math.min(capEff, path.length ? left * 0.5 : left);
  // за кордон (Росія, Білорусь) «далі тим самим курсом» не ведемо: ціль у нас уже не відстежують
  let blocked = false;
  if (over > 0 && Number.isFinite(over)) {
    let ok = 0;
    for (let d = 2; d <= over + 2; d += 2) { if (abroadPoint(destinationPoint(from, bearing, Math.min(d, over)))) { blocked = true; break; } ok = Math.min(d, over); }
    over = ok;
  } else if (over > 0) {
    over = 0;
  }
  // скільки ще ціль може пролетіти після останньої точки: клієнт, отримавши нову базу, не дає їй ще раз «повних» 25 км
  // (інакше маркер, що довго на мапі, повзе без кінця, а потім розвертається до справжньої точки)
  const overLeft = blocked ? 0 : Math.max(0, capEff - over);
  return { pos: over > 0 ? destinationPoint(from, bearing, over) : from, bearing, remaining: [], overLeft };
}

function headingFor(marker, now = null) {
  if (now != null && marker.position && marker.t0 && marker.speedKmh && !marker.estimated && futurePath(marker).length) {
    const elapsedKm = Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh;
    return walk(marker, elapsedKm).bearing;
  }
  // пункт уже пройдено (holdDest) — ціль тримає свій курс, а не дивиться назад на пройдений пункт (самовільний розворот без даних, 13.12)
  if (marker.destination && !(marker.holdDest && Number.isFinite(marker.bearing))) {
    const dest = normalizePosition(marker.destination);
    if (dest && marker.position && haversineKm(marker.position, dest) > 0.05) return initialBearing(marker.position, dest);
  }
  // Курс невідомий (ціль з карти без стрілки й без міста призначення) — не вигадуємо північ.
  return Number.isFinite(marker.bearing) ? marker.bearing : null;
}

// Для зіставлення: де зникла ціль МОГЛА б бути зараз (на мапі вона стоїть у точці, де її втратили).
function segmentKm(p, a, b) {
  const k = Math.cos((p.lat * Math.PI) / 180) * 111.32;
  const ax = a.lon * k, ay = a.lat * 110.57, bx = b.lon * k, by = b.lat * 110.57, px = p.lon * k, py = p.lat * 110.57;
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function guessAt(marker, at) {
  return positionAt(isDeleted(marker) ? { ...marker, status: 'active' } : marker, at);
}
export function positionAt(marker, now = Date.now()) {
  if (!marker?.position) return null;
  if (isDeleted(marker)) return { ...marker.position };
  if (marker.estimated || !marker.t0 || !marker.speedKmh) return { ...marker.position };
  // Без точки призначення й без виміряного курсу напрямку не знаємо — ціль стоїть.
  if (!marker.destination && !Number.isFinite(marker.bearing)) return { ...marker.position };
  const elapsedKm = Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh;
  if (!elapsedKm) return { ...marker.position };
  return walk(marker, elapsedKm).pos;
}

const GENERIC_WORDS = new Set([
  'область', 'області', 'район', 'районі', 'місто', 'міста', 'село', 'села', 'громада',
  'бпла', 'дрон', 'дрони', 'ракета', 'ракети', 'крилата', 'балістика', 'ціль', 'цілі',
  'курс', 'курсом', 'напрямок', 'напрямку', 'над', 'біля', 'рухається', 'прямує',
]);

function cancellationMatches(marker, target, payload) {
  const kind = String(target?.type ?? target?.category ?? '');
  if (kind && kindOf(target) !== marker.kind && kindOf(target) !== 'other') return false;

  const tokens = targetText(target)
    .split(/[^\p{L}\p{N}_'’-]+/u)
    .filter((part) => part.length >= 4 && !GENERIC_WORDS.has(part));
  const text = markerText(marker);
  if (tokens.length) {
    // Названо конкретне місце — гасимо лише цілі, повʼязані саме з ним.
    const words = new Set(text.split(/[^\p{L}\p{N}_'’-]+/u).filter(Boolean));
    return tokens.some((part) => words.has(part) || [...words].some((w) => w.length >= 5 && part.length >= 5 && w.slice(0, -2) === part.slice(0, -2)));
  }
  // Місця не названо — це відбій по області: гасимо цілі лише цієї області.
  const region = String(target?.region || payload?.region || '').toLowerCase().trim();
  // ціль із загальної карти без області, яку потім вів обласний канал, — належить його області
  if (!region || String(marker.region || marker.regionalRegion || '').toLowerCase().trim() !== region) return false;
  // ціль, яку останнім вів обласний канал іншої області (перелетіла до сусідів), відбій цієї області не гасить
  const other = String(marker.regionalRegion || '').toLowerCase().trim();
  return !(other && other !== region);
}

function isClearStatus(target) {
  if (target?.is_cancelled || target?.isCancelled) return true;
  if (String(target?.mode || '').toLowerCase() === 'clear') return true;
  return /відбій|чисто|збит|знищ|уражен|впав|вибух|чули|мінус|загроза минула|не підтвердж|зникл/i
    .test(String(target?.status || ''));
}

function parseCount(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 2) return 1;
  return Math.min(TRACKER_CONFIG.maxCount, n);
}

function ensureMarker(state, payload, target, position, now, id) {
  const markerId = id || `m-${state.nextId++}`;
  const created = {
    id: markerId,
    kind: kindOf(target),
    type: labelType(target),
    typeKey: typeKey(target),
    status: 'active',
    count: parseCount(target.count),
    position: position || null,
    history: [],
    routeText: [],
    speedKmh: defaultSpeed(target),
    bearing: null,
    destination: null,
    estimated: !position,
    location: target.location_name || target.location || null,
    region: target.region || payload.region || null,
    createdRegion: target.region || payload.region || null,
    targetPoint: target.target_point || target.targetPoint || null,
    directionText: target.direction || null,
    channelId: payload.channelId ?? null,
    channel: payload.chat || null,
    createdAt: now,
    // «… з Кіровоградщини» — звідки прилетіла (область); для ланцюжка через межу областей
    fromRegion: /област|щин/i.test(String(target?.from_location || '')) ? String(target.from_location) : null,
    lastSeenAt: now,
    updatedAt: now,
    t0: now,
  };
  state.markers[markerId] = created;
  return created;
}

/** «Другий реактивний також тут», «обидва», «приєднався» — дві цілі злились в одну групу. */
const JOIN_RE = /(друг(ий|а)|обидва|обидві|обоє|також|теж|разом|приєдн|ще один тут|обидв)/iu;

const GROUP_COUNT_RE = /\d+\s*(?:х|x|од\.|одиниц|шахед|бпла|реактив|молні|дрон)|(?:вже|загалом|всього|усього|тут)\s*\d/iu;
function setCount(marker, target, payload, at, grown) {
  const before = marker.count || 1;
  const explicit = target?.count != null && Number(target.count) >= 1;
  // Обласний канал у гілці цієї цілі пише точну кількість («Вже 4 од.», «6х (включно з новими)», «4 одиниці локаційно») — так і є.
  const ownThread = isRegionalSource(payload) && payload.replyTo != null
    && (marker.messages || []).includes(`${payload.channelId ?? ''}:${payload.replyTo}`) && String(marker.channelId ?? '') === String(payload.channelId ?? '');
  if (regionSummary(payload)) marker.count = parseCount(target.count);
  // «1 повз Вербки» у гілці групи — це одна з них, не нова кількість; кількість — лише явним «Nх», «N од.», «вже N», «загалом N».
  else if (ownThread && explicit && GROUP_COUNT_RE.test(String(payload.text || ''))) marker.count = parseCount(target.count);
  else if (isRegionalSource(payload) || !regionalFresh(marker, at)) marker.count = Math.max(before, parseCount(target.count));
  if ((marker.count || 1) > before) grown.push({ marker, by: marker.count - before });
}

export function processIngest(inputState, payload, now = Date.now()) {
  const state = structuredClone(inputState || createState());
  const events = [], logs = [];
  const source = sourceKey(payload);
  const at = messageTime(payload, now);
  const targets = Array.isArray(payload.ai?.targets) ? payload.ai.targets : [];

  // Правки та відповіді приходять з тим самим id джерела — не відкидаємо їх.
  const isEdit = Boolean(payload.isEdit || payload.kind === 'edit' || payload.editedMessageId);
  if (state.seenSources[source] && !isEdit) {
    return { state, events, logs: ['duplicate source ignored'], nextAlarmAt: nextAlarm(state, now) };
  }
  state.seenSources[source] = now;
  for (const [key, value] of Object.entries(state.seenSources)) if (value < now - TRACKER_CONFIG.dedupeWindowMs * 4) delete state.seenSources[key];

  // Цілі, вже зачеплені цим повідомленням: два рядки одного поста — дві різні цілі.
  const claimed = new Set();
  const grown = [];
  // Правка поста: канал дописав/змінив рядки. Цілі, створені з оригіналу, — ті самі; нові лише зайві рядки.
  const editPool = isEdit ? recallableMarkers(state).filter((m) => (m.messages || []).includes(source))
    .sort((a, b) => (Number(String(a.id).replace(/\D/g, '')) || 0) - (Number(String(b.id).replace(/\D/g, '')) || 0)) : [];
  // Канал відредагував свій пост позначкою «оновлено ❎» / «неактуально» — ціль з цього поста закрита (користувач 11.12).
  if (isEdit && editPool.length && EDIT_CLOSED_RE.test(String(payload.text || ''))) {
    for (const m of editPool) if (!isDeleted(m)) events.push(softDelete(m, 'cancelled', now));
    logs.push(`edit closed: ${editPool.map((m) => m.id).join(', ')}`);
    return { state, events, logs, nextAlarmAt: nextAlarm(state, now) };
  }
  // Відповідь у гілці цілі без нової цілі («Дорозвідка», «Висота 200м»): запамʼятовуємо її при цілі,
  // щоб наступна відповідь уже на неї («Вилізло на Кудашівку») знайшла ту саму ціль і шукала місце поруч з нею.
  if (!targets.length && payload.replyTo != null) {
    const parentRef = `${payload.channelId ?? payload.channel_id ?? payload.chatRef ?? 'unknown'}:${payload.replyTo}`;
    for (const m of Object.values(state.markers)) {
      if (!(m.messages || []).includes(parentRef) || m.messages.includes(source)) continue;
      m.messages = [...m.messages, source].slice(-40);
      logs.push(`thread ${m.id} +${source}`);
    }
    return { state, events, logs, nextAlarmAt: nextAlarm(state, now) };
  }
  // Рядок згадує місце, яке канал писав про конкретну ціль («від Малого»): ця ціль — його, інші рядки її не беруть.
  const reserved = new Map();
  for (const target of targets) {
    if (!target?.mentioned || target.target_id) continue;
    // відмінки: «Малого» = «Малий», «Богатирівки» = «Богатирівка» — порівнюємо основу
    const stem = (v) => { const w = String(v).toLowerCase(); return w.slice(0, Math.max(3, w.length - 3)); };
    const word = stem(target.mentioned);
    const named = recallableMarkers(state).filter((m) => !claimed.has(m.id) && kindFits(m.kind, kindOf(target))
      && at - m.lastSeenAt <= TRACKER_CONFIG.chainWindowMs && (m.mentions || []).some((x) => stem(x) === word));
    if (named.length === 1) { reserved.set(target, named[0].id); claimed.add(named[0].id); }
  }
  // Зведення загального каналу з кількома рядками («Харківщина: →Сахновщина, →Ізюм, →Барвінкове»): ціль, що вже летить
  // саме на пункт одного з рядків, — цього рядка; інші рядки її не забирають (інакше «→Барвінкове» народжує дубль).
  if (!isRegionalSource(payload) && targets.filter((t) => t && !t.target_id).length >= 2) {
    for (const target of targets) {
      if (!target || target.target_id || reserved.has(target) || isClearStatus(target) || String(target.mode || '').toLowerCase() !== 'course') continue;
      const dest = normalizePosition(target.destination_coordinates);
      if (!dest) continue;
      const own = liveMarkers(state).filter((m) => !claimed.has(m.id) && kindFits(m.kind, kindOf(target)) && !typeClash(m, target)
        && m.destination && at - m.lastSeenAt <= TRACKER_CONFIG.chainWindowMs && haversineKm(m.destination, dest) <= 3);
      if (own.length === 1) { reserved.set(target, own[0].id); claimed.add(own[0].id); }
    }
  }
  // Зведення обласного каналу («Наразі в області: 1 на Шевченкове, 1 на Барвінкове») — нові курси для всіх цілей разом.
  // Зіставляємо весь список одразу (найменша сумарна розбіжність), а не рядок за рядком: інакше перший рядок забирає чужу ціль.
  if (regionSummary(payload)) {
    const region = String(payload.region || '').toLowerCase().trim();
    // і «1 на A», і «1 від X на Y» (over з місцем)
    const rows = targets.filter((t) => t && !t.target_id && !reserved.has(t) && !isClearStatus(t)
      && ((String(t.mode || '').toLowerCase() === 'course' && normalizePosition(t.destination_coordinates))
        || (String(t.mode || '').toLowerCase() === 'over' && normalizePosition(t.coordinates))));
    // і ціль, яку попередній перелік (хвилину тому) пропустив: переліки щохвилини «гублять» і повертають цілі —
    // повертаємо ту саму, а не ставимо нову поруч (головне джерело дублів і хибних цілей, 12.12)
    // ціль, яку інший рядок цього ж переліку вже несе за id («1 Соцмісто» → m-3), — не для решти рядків (13.12: обидва рядки сіли на m-3, а другу прибрало)
    const rowIds = new Set(targets.map((t) => t?.target_id || t?.targetId).filter(Boolean));
    const pool = Object.values(state.markers).filter((m) => !claimed.has(m.id) && !rowIds.has(m.id) && (m.destination || m.position)
      && (!isDeleted(m) || (['summary', 'timeout'].includes(m.deletedReason) && at - (m.deletedAt || 0) <= 6 * 60_000))
      && String(m.region || '').toLowerCase().trim() === region && at - m.lastSeenAt <= TRACKER_CONFIG.chainWindowMs
      && ['jet', 'uav', 'other'].includes(m.kind));
    if (rows.length && pool.length && rows.length <= 6 && pool.length <= 7) {
      const cost = rows.map((t) => {
        const dest = normalizePosition(t.destination_coordinates);
        const pos = normalizePosition(t.coordinates);
        const names = [t.location_name, t.from_location, ...(t.said_names || [])].filter(Boolean);
        return pool.map((m) => {
          if (!kindFits(m.kind, kindOf(t))) return Infinity;
          const here = guessAt(m, at) || m.position;
          // «1 від кушугума на Полуторку» — ціль, що летіла на Кушугум / Полуторку (за назвою, навіть не знайденою на мапі)
          const labels = [m.destination?.label, m.targetPoint, ...(m.mentions || [])];
          const countGap = 0; // кількість у переліку — не штраф: регресія 9.12 дала дубль «2 на Берестин»
          if (names.some((n) => labels.some((l) => sameName(n, l)))) return countGap;
          // зведення повторює пункт, який ціль уже пройшла (гілка відтоді дала новий) — це вона ж
          // (слабше за ціль, що летить туди зараз: та має пункт саме тут)
          if (dest && (m.pastDests || []).some((p) => haversineKm(p, dest) < 1.5)) return 8;
          const d = [];
          if (dest) { if (m.destination) d.push(haversineKm(m.destination, dest)); if (here) d.push(haversineKm(here, dest)); }
          if (pos) { if (here) d.push(haversineKm(here, pos)); if (m.destination) d.push(haversineKm(m.destination, pos)); }
          const km = d.length ? Math.min(...d) : Infinity;
          // «1 реактивний на Кушугум» без місця: це ціль, що вже летить приблизно туди. Ціль по інший бік міста, що летить
          // в інший бік (від Томаківки на захід), рядок не перетягує — розворот на 90°+ сам по собі неправда (користувач 12.12)
          // «2 реактивних на Берестин» — це пара ×2, а не одиночна ціль (кількість у переліку — сильна прикмета): countGap вище
          if (dest && !pos && here && haversineKm(here, dest) > 15) {
            const h = headingFor(m, at);
            if (Number.isFinite(h)) {
              const off = angleDiff(h, initialBearing(here, dest));
              // протилежний курс — великий штраф, а не заборона: перелік обласного каналу повний, і якщо іншої цілі немає — це вона
              // штрафи лише впорядковують кандидатів, а не викидають ціль з повного переліку (інакше її видалять і поставлять дубль)
              if (km <= TRACKER_CONFIG.chainRadiusKm) return Math.min(km + (parseCount(t.count) > 1 || (m.count || 1) > 1 ? 0 : off * 0.3 + (off > 90 ? 40 : 0)) + countGap, TRACKER_CONFIG.chainRadiusKm - 1);
            }
          }
          return km <= TRACKER_CONFIG.chainRadiusKm ? Math.min(km + countGap, TRACKER_CONFIG.chainRadiusKm - 1) : Infinity;
        });
      });
      const MISS = TRACKER_CONFIG.chainRadiusKm;
      let bestSum = Infinity, bestPick = null;
      const pick = [];
      const walkRows = (i, used, sum) => {
        if (sum >= bestSum) return;
        if (i === rows.length) { bestSum = sum; bestPick = [...pick]; return; }
        for (let j = 0; j < pool.length; j += 1) {
          if (used & (1 << j) || !Number.isFinite(cost[i][j])) continue;
          pick[i] = j; walkRows(i + 1, used | (1 << j), sum + cost[i][j]);
        }
        pick[i] = -1; walkRows(i + 1, used, sum + MISS);
      };
      walkRows(0, 0, 0);
      (bestPick || []).forEach((j, i) => {
        if (j < 0) return;
        reserved.set(rows[i], pool[j].id);
        claimed.add(pool[j].id);
      });
    }
  }
  // «1 північніше Городні / 1 на Сновськ»: рядок з місцем певніший за голий курс — хай першим бере свою ціль,
  // інакше курс «на Сновськ» забирає ціль, що стоїть біля Городні, а для Городні народжується зайва.
  const placed = (t) => String(t?.mode || '').toLowerCase() === 'over' && normalizePosition(t?.coordinates) && !t?.map_snapshot && t?.position_source !== 'map';
  const ordered = [...targets.filter(placed), ...targets.filter((t) => !placed(t))];
  // «1 на Барвінкове, 1 на Ізюм» у відповідь на «2 на Барвінкове»: обидва рядки несуть id групи.
  // Id лишає рядок, ближчий до курсу групи (з його часткою), інші — окремі цілі.
  const idOwner = new Map();
  const shared = new Map();
  for (const t of targets) {
    const id = t && !isClearStatus(t) ? candidateId(payload, t) : null;
    if (id && state.markers[id]) shared.set(id, [...(shared.get(id) || []), t]);
  }
  for (const [id, rows] of shared) {
    if (rows.length < 2) continue;
    const m = state.markers[id];
    const dest = m.destination ? normalizePosition(m.destination) : null;
    const score = (t) => { const p = normalizePosition(t.destination_coordinates) || normalizePosition(t.coordinates); return dest && p ? haversineKm(dest, p) : 0; };
    const owner = [...rows].sort((a, b) => score(a) - score(b))[0];
    idOwner.set(id, owner);
    if (rows.reduce((sum, t) => sum + parseCount(t.count), 0) === (m.count || 1) && (m.count || 1) >= 2) {
      logs.push(`group ${id} split by rows: ×${m.count} → ×${parseCount(owner.count)}`);
      m.count = parseCount(owner.count);
    }
  }
  for (const target of ordered) {
    // Авіацію (тактичну/стратегічну) на мапі не показуємо.
    if (isAviation(target)) { logs.push(`aviation skipped: ${source}`); continue; }
    const ownId = candidateId(payload, target);
    const targetId = ownId && idOwner.has(ownId) && idOwner.get(ownId) !== target ? null : ownId;
    let byId = targetId ? state.markers[targetId] || null : null;
    // Збиту/скасовану ціль не воскрешаємо; зникла за часом — та сама ціль, відроджуємо.
    if (byId && isDeleted(byId) && !['timeout', 'summary'].includes(byId.deletedReason)) byId = null;
    // КАБ ≠ реактивний: id чужого виду (вгадали за назвою місця) — не та ціль
    if (byId && !isClearStatus(target) && !kindFits(byId.kind, kindOf(target))) { logs.push(`id ${byId.id}: інший вид — не та ціль`); byId = null; }
    let viaReply = Boolean(byId && target.via_reply);
    if (!byId && editPool.length && !isClearStatus(target)) {
      const kind = kindOf(target);
      const free = editPool.filter((m) => !claimed.has(m.id) && kindFits(m.kind, kind));
      const label = String(target.target_point || target.location_name || '').toLowerCase();
      const same = free.find((m) => label && [m.destination?.label, m.location, ...(m.mentions || [])].some((x) => String(x || '').toLowerCase().includes(label))) || free[0];
      if (same) { byId = same; viaReply = true; logs.push(`edit → ${same.id}`); }
    }
    if (!byId && reserved.has(target) && normalizePosition(target.coordinates) && String(target.mode || '').toLowerCase() === 'over') {
      byId = state.markers[reserved.get(target)] || null;
      if (byId) { viaReply = true; logs.push(`summary → ${byId.id}`); }
    }
    if (!byId && !isClearStatus(target)) {
      byId = replyMarker(state, payload, target, targets.length, claimed, targets.indexOf(target), at);
      viaReply = Boolean(byId);
      if (byId) logs.push(`reply chain → ${byId.id}`);
      // «2 на Барвінкове» → відповідь «1 на Барвінкове, 1 на Ізюм»: група розписана по рядках — цей рядок бере свою частку
      const live = targets.filter((t) => t && !isClearStatus(t) && !isAviation(t));
      if (byId && live.length >= 2 && (byId.count || 1) >= 2
        && live.reduce((sum, t) => sum + parseCount(t.count), 0) === (byId.count || 1) && parseCount(target.count) < (byId.count || 1)) {
        logs.push(`group ${byId.id} split by rows: ×${byId.count} → ×${parseCount(target.count)}`);
        // звідси стартують решта рядків цього поста («другий на Запоріжжя» — від групи, а не з-за ЛБЗ)
        byId.rowSplitFrom = { at, pos: { ...(guessAt(byId, at) || byId.position) } };
        byId.count = parseCount(target.count);
      }
    }
    // «2х тримають курс на Замглай» → дві відповіді на нього: «Далі на Замглай» і «Далі на Пакуль» — група розійшлася:
    // друга гілка відділяє одну ціль (далі кожна відповідь іде своєю гілкою)
    if (byId && payload.replyTo != null && !isClearStatus(target) && !isDeleted(byId)) {
      const dest = normalizePosition(target.destination_coordinates) || normalizePosition(target.coordinates);
      const br = byId.branch;
      if ((byId.count || 1) >= 2 && isRegionalSource(payload) && br && br.parent === String(payload.replyTo)
        && br.id !== String(payload.id) && at - br.at <= 5 * 60_000 && dest && br.dest && haversineKm(dest, br.dest) > 10) {
        const from = { ...(guessAt(byId, at) || byId.position) };
        byId.count = (byId.count || 1) - 1;
        const twin = ensureMarker(state, payload, { ...target, count: 1 }, from, at);
        twin.count = 1;
        events.push(event('marker:update', byId), event('marker:create', twin));
        logs.push(`group ${byId.id} branched → ${twin.id}`);
        byId = twin;
        viaReply = true;
      }
      if (!(byId.branch && byId.branch.parent === String(payload.replyTo))) {
        byId.branch = { parent: String(payload.replyTo), id: String(payload.id), at, dest };
      }
    }
    const rawMode = String(target.mode || '').toLowerCase();
    if (rawMode === 'touch') {
      if (byId && !isDeleted(byId)) { noteMessage(byId, payload, target); byId.lastSeenAt = Math.max(byId.lastSeenAt || 0, at); logs.push(`thread continues ${byId.id}`); }
      const turn = Number(target.course_deg);
      if (byId && !isDeleted(byId) && target.course_deg != null && Number.isFinite(turn) && at >= (byId.t0 || 0)) {
        // гілка каже лише напрямок («Завертає вздовж перетину на Північ»): від того місця, де ціль зараз, тим курсом
        const here = positionAt(byId, at) || byId.position;
        if (here) {
          byId.position = { lat: here.lat, lon: here.lon };
          byId.t0 = at;
          byId.destination = null;
          byId.waypoints = [];
          byId.bearing = turn;
          byId.afterBearing = turn;
          byId.rejoin = false;
          byId.courseAt = at;
          byId.textCourseAt = at;
          byId.textAt = at;
          byId.updatedAt = now;
          logs.push(`thread course ${byId.id} → ${Math.round(turn)}°`);
          events.push(event('marker:update', byId));
        }
      }
      continue;
    }
    const explicitPosition = normalizePosition(target.coordinates || target.position);
    let destination = normalizePosition(target.destination_coordinates || target.destination || target.target_point_coordinates);
    const explicitSpeed = target.speed_kmh ?? target.speedKmh;
    const explicitBearing = target.course_deg ?? target.courseDeg ?? target.bearing;

    if (isClearStatus(target)) {
      const ids = new Set();
      if (byId && !isDeleted(byId)) ids.add(byId.id);
      // «Впав💥» у відповідь на повідомлення — гасимо ціль, створену тим повідомленням.
      if (!ids.size) {
        // Відповідь на пост про кілька цілей: якщо назване місце — лише ціль із цим місцем.
        // ціль, яку цей же пост щойно назвав живою («1 на Великий Бурлук, інші не відстежуються»), не гасимо
        let replied = markersForReply(state, payload).filter((m) => !claimed.has(m.id));
        if (replied.length > 1 && targetText(target)) {
          const named = replied.filter((m) => cancellationMatches(m, target, payload));
          if (!named.length) logs.push(`cancellation ambiguous: ${replied.length} targets in replied post`);
          replied = named;
        }
        // «Вибух» у відповідь на «2 реактиви Ліве, 1 Бабурка» — одна подія, невідомо яка з цілей: не гасимо жодну
        // (зникне сама за 15 хв тиші). «Впали», «Падають», «всі збиті» — про всі.
        replied = replied.filter((m) => m.kind === kindOf(target) || m.kind === 'other' || kindOf(target) === 'other');
        if (replied.length > 1 && !targetText(target) && !/впали|падають|збит|мінус\s*(всі|усі|\d)|всі|усі|інш|(ю|я)ться(?=\s|$|[.,!⚠])/iu.test(String(payload?.text || ''))) {
          logs.push(`cancellation ambiguous: ${replied.length} targets in replied post`);
          replied = [];
        }
        for (const marker of replied) ids.add(marker.id);
      }
      if (!ids.size && !(payload?.replyTo != null && !targetText(target))) {
        // Відповідь без місця на повідомлення, якого ми не відстежуємо, — невідомо, про яку ціль: нічого не гасимо.
        const matched = liveMarkers(state).filter((marker) => cancellationMatches(marker, target, payload));
        // Без місця — це «чисто» по області: гасимо лише якщо ціль одна, інакше незрозуміло, яку збили.
        if (targetText(target) || matched.length === 1 || /^(clear|lost)$/i.test(String(target?.status || '')) && /чисто|відбій/i.test(String(payload?.text || ''))
          // наклейка «Область чиста» (тексту немає) — статус рядка каже, що чисто по всій області
          || !targetText(target) && /чист/i.test(String(target?.status || ''))) {
          for (const marker of matched) ids.add(marker.id);
        } else if (matched.length) logs.push(`cancellation ambiguous: ${matched.length} targets in region`);
      }
      // «По шахедам чисто наразі» у відповідь на гілку — чисто по всій області, не лише ця гілка
      if (!targetText(target) && /чист/i.test(String(target?.status || '')) && (target?.region || payload?.region)) {
        for (const m of liveMarkers(state)) if (!claimed.has(m.id) && (speedKey(m) !== 'fpv' || typeKey(target) === 'fpv') && cancellationMatches(m, target, payload)) ids.add(m.id);
      }
      // «Область чисто» — і загублені («без фіксації») цілі цієї області більше не повертаємо: новий БпЛА — нова ціль
      if (!targetText(target) && /чист|відбій/i.test(String(target?.status || '')) && (target?.region || payload?.region)) {
        for (const m of Object.values(state.markers)) if (isDeleted(m) && m.deletedReason === 'timeout' && cancellationMatches(m, target, payload)) m.deletedReason = 'cancelled';
      }
      // загальнонаціональний канал: «Наразі БПЛА не фіксуються» — по всій країні. Гасимо дрони й реактивні,
      // крім тих, що обласний канал вів останні 5 хв (він знає краще).
      if (!ids.size && !payload?.region && !target?.region && !targetText(target) && /не фіксу/i.test(String(target?.status || '') + ' ' + String(payload?.text || ''))) {
        for (const m of liveMarkers(state)) if (!claimed.has(m.id) && ['uav', 'jet', 'other'].includes(m.kind) && !(m.regionalAt && at - m.regionalAt < 5 * 60_000)) ids.add(m.id);
      }
      // пост, що створив ціль, відредаговано на «оновлено ❎» / «зникла» — гасимо ту ціль
      if (!ids.size && payload?.id != null) {
        const own = `${payload.channelId}:${payload.id}`;
        for (const m of liveMarkers(state)) if (!claimed.has(m.id) && (m.messages || []).includes(own) && (kindOf(target) === 'other' || kindFits(m.kind, kindOf(target)))) ids.add(m.id);
      }
      const downStatus = /^(down|hit|explosion)$|впав|збит|знищ|вибух|мінус/i.test(String(target?.status || ''));
      if (!ids.size && downStatus && !targetText(target) && !(target?.region || payload?.region)) {
        // Ні місця, ні області, ні відповіді: якщо в каналі лише одна свіжа ціль — це вона.
        const recent = liveMarkers(state).filter((m) => String(m.channelId ?? '') === String(payload.channelId ?? '')
          && at - m.lastSeenAt <= 15 * 60_000);
        if (recent.length === 1) ids.add(recent[0].id);
      }
      // «Дорозвідка», «без фіксації» — ціль загубили, а не збили: з мапи прибираємо, але 10 хв
      // тримаємо в пам'яті (як зниклу за часом) — нове повідомлення її поверне.
      const lost = /^(lost|clear)$|дорозвідк|без фіксац|не фіксу|зник|втрат/i.test(String(target?.status || '')) && !downStatus;
      // «Залишив межі Херсонщини. Локаційно чисто в області» — обласний канал знімає лише свою область: ціль, яку вже ведуть
      // над іншою областю (загальний канал: «Миколаївщина: →Баштанка»), летить далі
      if (isRegionalSource(payload) && !downStatus) {
        for (const id of [...ids]) {
          const m = state.markers[id];
          const now_ = m?.rowRegion?.region || m?.region;
          if (now_ && oblastKey(now_) !== oblastKey(payload.region)) { ids.delete(id); logs.push(`clear of ${payload.region} skips ${id} (now over ${now_})`); }
        }
      }
      for (const id of ids) {
        const m = state.markers[id];
        // «Мінус» про групу ×2: збито одну — решта летить далі
        const gone = parseCount(target?.count);
        if (downStatus && ids.size === 1 && (m.count || 1) > gone) {
          m.count = (m.count || 1) - gone;
          m.updatedAt = now;
          claimed.add(m.id);
          logs.push(`down 1 of group ${m.id}: ×${m.count + gone} → ×${m.count}`);
          events.push(event('marker:update', m));
          continue;
        }
        events.push(softDelete(m, lost ? 'timeout' : 'cancelled', now));
      }
      if (!ids.size) logs.push(`cancellation matched nothing: ${targetText(target) || source}`);
      continue;
    }

    let mode = rawMode || (explicitPosition ? 'over' : destination ? 'course' : 'unknown');
    let position = explicitPosition || normalizeRoute(target.route_coordinates)[0] || null;
    const waypoints = (Array.isArray(target.waypoints_coordinates) ? target.waypoints_coordinates : [])
      .map(normalizePosition).filter(Boolean).slice(0, 8);

    // ШІ інколи чіпляє id чужої цілі: стрибок, неможливий за швидкістю, — це інша ціль.
    if (byId && position && !byId.approx && !byId.estimated && !isDeleted(byId)) {
      const here = positionAt(byId, at) || byId.position;
      const km = haversineKm(here, position);
      const limit = Math.max(60, (profileFor(byId)[1] * 1.6) * Math.max(0, at - (byId.t0 || at)) / 3_600_000);
      // Перша точка цілі — єдина й, мабуть, хибна (село-тезка): гілка відповідей переносить ціль.
      const single = (byId.history || []).filter((h) => h.source !== 'route').length <= 1;
      // Переносимо лише в межах області (село-тезка поруч), а не через пів країни.
      const sameArea = km <= 150 && (!target.region || !byId.region || String(target.region).toLowerCase() === String(byId.region).toLowerCase());
      if (km > limit && viaReply && single && sameArea) {
        logs.push(`reply relocates ${byId.id} by ${Math.round(km)} km`);
        byId.position = { ...position }; byId.t0 = at; byId.history = [];
      } else if (km > limit && viaReply) {
        // Гілка відповідей веде ту саму ціль, а назва знайшлась як село-тезка далеко: точку ігноруємо.
        logs.push(`reply jump ${byId.id} ${Math.round(km)} km — position ignored`);
        // «Від Долинського на Хортицький»: точка — тезка, але курс у гілці той самий — веде далі
        if (!destination) { noteMessage(byId, payload); claimed.add(byId.id); continue; }
        position = null; mode = 'course';
      }
      else if (km > limit) { logs.push(`id jump ${byId.id} ${Math.round(km)} km — new target`); byId = null; }
    }

    let marker = byId || (position ? mergeCandidate(state, target, position, at, claimed, payload) : null);

    if (mode === 'course' && !position) {
      // «від Малого на Центр»: «Малий» на мапі не знайшли, але канал писав його про конкретну ціль — це вона.
      if (!marker && reserved.has(target)) {
        marker = state.markers[reserved.get(target)];
        logs.push(target.mentioned ? `mentioned «${target.mentioned}» → ${marker.id}` : `summary → ${marker.id}`);
      }
      // «+ новий з Брянщини» — інша ціль, хоч курс і збігається з наявною
      // «Реактивний на Максимівку зі сходу» (курс на захід) — не той, що летить туди із заходу
      // заходить з Брянщини, коли такі очікуються, — нова ціль: курсом до наявної не чіпляємо
      const fromAbroad = freshEntry(state, payload, target, at);
      const dirFits = (m) => (m && !fromAbroad && headingFits(m, target, destination, at) ? m : null);
      if (!marker && destination && !saysNew(payload, target)) marker = dirFits(sameCourseMarker(state, target, destination, at, claimed));
      // окремий пост з типом цілі в каналі, що веде цю ціль гілкою, — інша ціль
      // (зведення каналу, що зіставило рядок із ціллю його ж гілки, — не окремий пост: ціль та сама)
      if (marker && marker !== byId && !reserved.has(target) && isTopLevelTyped(payload) && threadLed(marker, String(payload.channelId ?? ''), at)) marker = null;
      // Той самий канал і інше (хоч і близьке) місто — це наступна ланка серії, не повтор.
      let catchUp = null;
      let chained = Boolean(marker && marker !== byId && marker.destination
        && String(marker.channelId ?? '') === String(payload.channelId ?? '')
        && haversineKm(marker.destination, destination) > 3);
      // Відповідь у гілці з новим пунктом («КОВШі / ТЕЦ» → «далі на Таврійський»): канал пише, коли ціль уже в попередньому пункті.
      if (!chained && marker && marker === byId && viaReply && marker.destination && haversineKm(marker.destination, destination) > 1) chained = true;
      if (!marker && destination) {
        marker = dirFits(courseSuccessor(state, payload, target, destination, at, claimed));
        // окремий (не відповідь) пост обласного каналу з типом і кількістю про інше місто далеко від пункту його ж цілі
        // («2 Ударних на Кочеток/Чугуїв» після «+ Ударний на Дергачі») — нова група, а не наступна ланка
        if (marker && isRegionalSource(payload) && payload.replyTo == null && String(marker.channelId ?? '') === String(payload.channelId ?? '')
          && TYPE_WORD_RE.test(String(payload.text || '')) && marker.destination && haversineKm(marker.destination, destination) > 30
          && (Number(target.count) || 1) !== (marker.count || 1)) marker = null;
        // «+ Ударний на Циркуни»: канал прямо каже «ще одна» — до цілі, яку ВІН уже веде, не чіпляємо
        // (до цілі, яку вели інші канали, — можна: для нього вона нова, а для мапи та сама)
        if (marker && saysNew(payload, target) && (String(marker.channelId ?? '') === String(payload.channelId ?? '')
          || (marker.messages || []).some((r) => String(r).startsWith(`${payload.channelId ?? ''}:`)))) marker = null;
        chained = Boolean(marker);
      }
      if (!marker && destination) marker = dirFits(regionalLeadFor(state, payload, target, destination, at, claimed));
      if (!marker && destination) {
        marker = dirFits(crossChannelCourse(state, payload, target, destination, at, claimed));
        if (marker) { chained = true; logs.push(`cross-channel → ${marker.id}`); }
        if (!marker) {
          marker = dirFits(nationalContinuation(state, payload, target, destination, at, claimed));
          if (marker) { chained = true; logs.push(`national continues → ${marker.id}`); }
        }
        // Загальний канал дав групу «3х на Городню», обласний пише про одну з них — відщеплюємо її, решта групи летить далі.
        const rowCount = parseCount(target.count);
        if (marker && (marker.count || 1) > rowCount && isRegionalSource(payload) && !regionalFresh(marker, at)) {
          const group = marker;
          marker = ensureMarker(state, payload, target, { ...(guessAt(group, at) || group.position) }, at);
          marker.approx = Boolean(group.approx);
          marker.estimated = false;
          marker.speedKmh = group.speedKmh;
          marker.destination = group.destination;
          group.count = (group.count || 1) - rowCount;
          group.updatedAt = now;
          events.push(event('marker:update', group));
          events.push(event('marker:create', marker));
          logs.push(`split ${group.id} → ${marker.id}`);
          marker.splitOf = group.id; group.splitInto = [...(group.splitInto || []), marker.id];
        }
      }
      // «Далі в район Ніжина», «Потім на X» — продовження цілі, яку вже ведуть, навіть якщо гілка обірвалась.
      if (!marker && destination && CONTINUE_RE.test(String(payload?.text || '').trim()) && !rowSaysNew(payload, targets.indexOf(target))) {
        const kind = kindOf(target);
        const region = String(target.region || payload.region || '').toLowerCase().trim();
        let bestKm = 150;
        for (const m of recallableMarkers(state)) {
          if (claimed.has(m.id) || !kindFits(m.kind, kind) || typeClash(m, target) || at - m.lastSeenAt > 12 * 60_000) continue;
          if (region && String(m.region || '').toLowerCase().trim() !== region) continue;
          const d = haversineKm(guessAt(m, at) || m.position, destination);
          if (d < bestKm) { marker = m; bestKm = d; }
        }
        if (marker) { chained = true; logs.push(`continues → ${marker.id}`); }
      }
      // «реактивний на Хрестителеве з Полтавської», коли гілка цього ж каналу щойно дала ціль над Хрестителевим —
      // канал підсумовує ту саму ціль (і уточнює тип), а не нову.
      if (!marker && destination && !saysNew(payload, target)) {
        const channel = String(payload.channelId ?? '');
        const kind = kindOf(target);
        const here = recallableMarkers(state).filter((m) => !claimed.has(m.id) && !isDeleted(m)
          && (kindFits(m.kind, kind) || m.kind === 'other' || m.type === 'unknown')
          && (m.messages || []).some((r) => r.startsWith(`${channel}:`)) && at - m.lastSeenAt <= 5 * 60_000
          && !m.approx && !m.estimated && m.position && haversineKm(m.position, destination) <= 12);
        if (here.length === 1) {
          marker = here[0];
          upgradeType(marker, target);
          logs.push(`same place → ${marker.id}`);
        }
      }
      // Загальний канал про ціль області, яку вже ведемо, але з іншою точкою («Корець/Рівне» при «Гоща → Рівне»,
      // «Біляївка/Буялик» при «на Буялик») — та сама ціль. Точка позаду цілі курс не перевертає.
      if (!marker && destination && !isRegionalSource(payload) && !saysNew(payload, target)) {
        const hit = nationalSameOblast(state, target, destination, waypoints, at, claimed);
        if (hit) {
          const here = guessAt(hit, at) || hit.position;
          const ahead = !here || !hit.destination
            || angleDiff(initialBearing(here, hit.destination), initialBearing(here, destination)) <= 90;
          if (!ahead) {
            logs.push(`same oblast ${hit.id}: «${target.target_point || ''}» позаду — курс лишаємо`);
            hit.lastSeenAt = Math.max(hit.lastSeenAt || 0, at);
            markSource(hit, payload, at);
            noteMessage(hit, payload, target);
            claimed.add(hit.id);
            continue;
          }
          marker = hit; chained = true;
          logs.push(`same oblast → ${hit.id}`);
        }
      }
      if (!marker && destination && OBLAST_DEST_RE.test(String(target.target_point || target.targetPoint || '')) && !normalizePosition(target.coordinates)) {
        // «Другий реактив вилетів в глиб Дніпропетровщини»: обласний канал веде кілька цілей — «перший/другий» за порядком появи
        const ord = /(?:^|[^а-яіїєґ'’])друг(?:ий|ого)(?=$|[^а-яіїєґ'’])/iu.test(String(payload.text || '')) ? 1
          : /(?:^|[^а-яіїєґ'’])перш(?:ий|ого)(?=$|[^а-яіїєґ'’])/iu.test(String(payload.text || '')) ? 0 : -1;
        const channel = String(payload.channelId ?? '');
        const own = ord >= 0 && isRegionalSource(payload) ? liveMarkers(state)
          .filter((m) => !claimed.has(m.id) && kindFits(m.kind, kindOf(target)) && !typeClash(m, target) && at - (m.lastSeenAt || 0) <= 15 * 60_000
            && (m.messages || []).some((r) => r.startsWith(channel + ':')))
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)) : [];
        if (own.length >= 2 && own[ord]) { marker = own[ord]; chained = true; logs.push(`ordinal ${ord + 1} of channel → ${marker.id}`); }
      }
      // Сусідній канал щойно сказав «вилетів в глиб Дніпропетровщини», а дніпровський пише «Реактив з південного сходу на Малософіївку»:
      // це та сама ціль, яку чекали (одна така, свіжа, недалеко), а не нова з-за кордону
      if (!marker && destination && isRegionalSource(payload) && !saysNew(payload, target) && target.region) {
        const incoming = liveMarkers(state).filter((m) => !claimed.has(m.id) && kindFits(m.kind, kindOf(target)) && !typeClash(m, target)
          && m.destination?.label && OBLAST_DEST_RE.test(m.destination.label) && oblastKey(m.destination.label) === oblastKey(target.region)
          && oblastKey(m.region) !== oblastKey(target.region) && at - (m.courseAt || m.lastSeenAt || 0) <= 12 * 60_000
          && haversineKm(guessAt(m, at) || m.position, destination) <= 150);
        if (incoming.length === 1) { marker = incoming[0]; chained = true; logs.push(`incoming → ${marker.id}`); }
      }
      // Дніпровський канал веде реактивний «Цей на Запоріжжя», за кілька хвилин запорізький: «Новий на Долинське/Хортицький» —
      // «новий» лише для запорізького каналу: та сама ціль, якщо вона одна, свіжа, з чужої області й летить у це ж місто (≤25 км)
      if (!marker && destination && isRegionalSource(payload) && target.region && !normalizePosition(target.coordinates)) {
        const channel = String(payload.channelId ?? '');
        const handed = liveMarkers(state).filter((m) => !claimed.has(m.id) && kindFits(m.kind, kindOf(target)) && !typeClash(m, target)
          && !(m.messages || []).some((r) => r.startsWith(channel + ':')) && oblastKey(m.region) !== oblastKey(target.region)
          && m.destination && !OBLAST_DEST_RE.test(m.destination.label || '') && haversineKm(m.destination, destination) <= 25
          && at - (m.courseAt || m.lastSeenAt || 0) <= 10 * 60_000 && haversineKm(guessAt(m, at) || m.position, destination) <= 60);
        if (handed.length === 1) { marker = handed[0]; chained = true; logs.push(`handed over → ${marker.id}`); }
      }
      // «на Дніпропетровщину»: точка між центрами областей позаду цілі (вона вже біля межі) — курс на центр області, а не назад
      const oblastCentre = normalizePosition(target.oblast_coordinates);
      if (marker && destination && oblastCentre) {
        const here = guessAt(marker, at) || marker.position;
        if (here && (haversineKm(here, destination) < 15 || angleDiff(initialBearing(here, destination), initialBearing(here, oblastCentre)) > 60)) {
          destination = oblastCentre;
          logs.push(`oblast course ${marker.id}: midpoint behind — to oblast centre`);
        }
      }
      // Без самовільних розворотів: новий пост «курсом на Малин» не розвертає на 170° ціль, що біля Лугин летить на Олевськ
      // (за 100+ км). Розворот приймаємо лише від гілки цієї цілі, її id чи повного переліку; інакше — це інша ціль
      // (виняток — «→Сміла з Полтавщини»: канал сам каже, що ціль приходить з області, де її вели)
      const handover = target.from_location && oblastKey(target.from_location) === oblastKey(marker?.region);
      // «Виліз реактивний на Аеропорт», «Фіксується…» — ціль знову помітили після втрати: вона могла розвернутись будь-куди
      const reacquired = /вилі?з|фіксу[єю]ться|з[ʼ'’]?явив|знову/iu.test(String(payload?.text || ''));
      if (marker && marker !== byId && !viaReply && !reserved.has(target) && destination && !handover && !reacquired) {
        const here = guessAt(marker, at) || marker.position, h = headingFor(marker, at);
        const off = here && Number.isFinite(h) ? angleDiff(h, initialBearing(here, destination)) : 0;
        if (here && haversineKm(here, destination) > 40 && off > 100) {
          logs.push(`turn ${Math.round(off)}° to ${target.target_point || ''} — not ${marker.id}`);
          marker = null; chained = false; catchUp = null;
        }
      }
      // «На Білокоровичі» → у відповідь «А цей на Олевськ»: пара ×2 розходиться — «цей/інший/другий» з іншим пунктом
      // відщеплює одну ціль з групи, а не розвертає всю пару
      if (marker && (marker.count || 1) > parseCount(target.count) && destination && marker.destination
        && haversineKm(normalizePosition(marker.destination) || marker.destination, destination) > 10
        && /(^|[^\p{L}])(а\s+)?(цей|ця|інш(ий|а)|друг(ий|а))(?=$|[^\p{L}])/iu.test(String(payload?.text || ''))) {
        const group = marker;
        marker = ensureMarker(state, payload, target, { ...(guessAt(group, at) || group.position) }, at);
        marker.approx = Boolean(group.approx);
        marker.estimated = false;
        marker.speedKmh = group.speedKmh;
        group.count = (group.count || 1) - parseCount(target.count);
        group.updatedAt = now;
        events.push(event('marker:update', group));
        events.push(event('marker:create', marker));
        logs.push(`split ${group.id} → ${marker.id}`);
        marker.splitOf = group.id; group.splitInto = [...(group.splitInto || []), marker.id];
        chained = false; catchUp = null;
      }
      if (!marker) {
        if (!destination) { logs.push(`course without destination: ${source}`); continue; }
        // Загальний канал запізнився: обласний щойно (до 6 хв) закрив ціль там («Охтирка — чути вибух»), а тут «→Охтирка» — не воскрешаємо
        if (!isRegionalSource(payload) && !saysNew(payload, target)) {
          const closed = Object.values(state.markers).find((m) => isDeleted(m) && ['cancelled', 'summary'].includes(m.deletedReason)
            && at - (m.deletedAt || 0) <= 6 * 60_000 && at >= (m.deletedAt || 0) - 60_000 && kindFits(m.kind, kindOf(target)) && inLeadRegion(m, target)
            && [m.position, m.destination].some((p) => p && haversineKm(normalizePosition(p) || p, destination) <= 20));
          if (closed) { logs.push(`national course to where ${closed.id} was just closed — ignored`); continue; }
        }
        // «+ реактивний на Донеччині курсує до Запорізької області» — ні місця, ні міста: нової цілі з цього не ставимо
        if (OBLAST_DEST_RE.test(String(target.target_point || target.targetPoint || '')) && !normalizePosition(target.coordinates)) {
          logs.push(`oblast-only course, no new target: ${source}`);
          continue;
        }
        // Канали здебільшого пишуть лише «курс на X». Поточного місця не знаємо,
        // тож ставимо ціль на підльоті до X (по курсу з повідомлення або з
        // найближчого напрямку заходу) і ведемо до X. approx=true — позиція орієнтовна.
        const from = normalizePosition(target.from_coordinates);
        // «з Брянщини» — заходить з того боку: курс від краю до міста.
        // «→А/Б»: після А летить на Б — отже до А підлітає з протилежного від Б боку.
        const next = waypoints.find((w) => haversineKm(w, destination) > 5);
        const course = Number.isFinite(Number(explicitBearing)) ? (Number(explicitBearing) + 360) % 360
          : from && haversineKm(from, destination) > 5 ? initialBearing(from, destination)
          : next ? initialBearing(destination, next) : null;
        // Біля кордону з РФ нова ціль заходить від кордону (з боку «з Брянщини», якщо сказано).
        const border = !Number.isFinite(Number(explicitBearing)) && !next ? borderStart(destination, from) : null;
        const isKab = kindOf(target) === 'kab';
        const shortRange = typeKey(target) === 'fpv' || typeKey(target) === 'molnia' || isKab;
        const launch = shortRange ? frontStart(destination, { frontFirst: isKab }) : null;
        // район чи об'єкт міста («новий шахед на Дніпровський р-н») — ціль уже на підльоті до міста, за кілька км
        const cityPart = /,/.test(String(target.target_point || target.targetPoint || ''));
        const tot = FROM_TOT_RE.test(String(target.from_location || '')) ? totEntry(destination) : null;
        // пункт біля фронту, звідки — не сказано (Ізюм, 15.12: летів з Луганщини, а не з півночі): заходить від найближчої точки фронту
        const nearFront = !launch && !tot && !target.from_location && !shortRange && !cityPart && !Number.isFinite(course) ? nearestOnLine(FRONT_LINE, destination) : null;
        const frontEntry = nearFront && nearFront.km > 3 && nearFront.km <= 70 && !(border && haversineKm(border, destination) + 5 < nearFront.km) ? nearFront.point : null;
        const start = launch || tot || frontEntry || (!shortRange && !cityPart && border) || approachPoint(destination, course, shortRange ? 12 : cityPart ? 6 : APPROACH_KM);
        const entering = freshEntry(state, payload, target, at);
        if (entering) logs.push(`fresh entry from abroad: ${source}`);
        if (border && !saysNew(payload, target) && !entering) {
          const kind = kindOf(target);
          const there = recallableMarkers(state).filter((m) => !claimed.has(m.id) && !isDeleted(m) && kindFits(m.kind, kind)
            && at - m.lastSeenAt <= 12 * 60_000 && Math.min(haversineKm(guessAt(m, at) || m.position, start), haversineKm(m.position, start)) <= 20
            && !(isTopLevelTyped(payload) && threadLed(m, String(payload.channelId ?? ''), at)));
          if (there.length === 1) {
            marker = there[0];
            logs.push(`border start → ${marker.id}`);
            marker.destination = { ...destination, label: target.target_point || target.targetPoint || null };
            marker.waypoints = waypoints;
            marker.courseAt = at;
            marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
            marker.updatedAt = now;
            noteMessage(marker, payload, target);
            claimed.add(marker.id);
            events.push(event('marker:update', marker));
            continue;
          }
        }
        // Загальне правило «1 ціль = 1 маркер»: нова ціль «курсом на X» ставиться на здогадану точку підльоту. Якщо там
        // (≤25 км) уже є ціль того ж типу, що летить приблизно туди ж (≤60°) чи без курсу (з карти), — це вона, а не нова.
        // «Новий реактивний з Запорізької» (дніпровський канал) — новий для ЦЬОГО каналу; ціль, яку щойно вів інший канал, — та сама
        if (!entering && start) {
          const kind = kindOf(target);
          const fresh = saysNew(payload, target);
          // «Далі на Дроздовицю» у гілці, чий початок загубився: ціль уже летить — шукаємо й біля пункту, а не лише біля здогаданого старту
          const goesOn = payload?.replyTo != null && /^\s*(далі|продовжу|рухається|тепер)/iu.test(String(payload?.text || ''));
          const near = liveMarkers(state).filter((m) => !claimed.has(m.id) && kindFits(m.kind, kind) && !typeClash(m, target)
            && !(fresh && String(m.channelId ?? '') === String(payload.channelId ?? ''))
            && at - m.lastSeenAt <= 15 * 60_000 && (m.count || 1) === parseCount(target.count)
            && !(payload?.replyTo != null && threadLed(m, String(payload.channelId ?? ''), at))
            && !(isTopLevelTyped(payload) && threadLed(m, String(payload.channelId ?? ''), at))
            && (() => { const p = guessAt(m, at) || m.position; if (!p || (haversineKm(p, start) > 25 && !(goesOn && haversineKm(p, destination) <= 30))) return false;
              const h = headingFor(m, at); return !Number.isFinite(h) || angleDiff(h, initialBearing(p, destination)) <= 60 || haversineKm(p, destination) < 5; })());
          if (near.length === 1) {
            marker = near[0];
            logs.push(`course to nearby same target → ${marker.id}`);
            marker.destination = { ...destination, label: target.target_point || target.targetPoint || null };
            marker.waypoints = waypoints;
            marker.courseAt = at;
            marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
            marker.updatedAt = now;
            noteMessage(marker, payload, target);
            claimed.add(marker.id);
            events.push(event('marker:update', marker));
            continue;
          }
        }
        // Група «×2», яку канал тепер розписав по рядках («1 від Оріхова на Тернувате / 1 південніше Оріхова на Тернувате»):
        // рядок відщеплює ціль від групи, яку вже взяв інший рядок цього ж поста, а не додає нову.
        const rowCount = parseCount(target.count);
        // у зведенні («Станом на…») кількості точні: зайвий рядок — нова ціль, а не частина групи з іншого рядка
        const inSummary = regionSummary(payload);
        // «Перший повз Солоне на Новоолександрівку, другий на Запоріжжя»: пара розходиться — другий від групи, хоч куди летить
        const firstSecond = /перш/iu.test(String(payload.text || '')) && /(^|[^\p{L}])друг(ий|а|ого)?([^\p{L}]|$)/iu.test(String(payload.text || ''));
        const group = inSummary ? null : [...claimed].map((id) => state.markers[id]).find((m) => m && !isDeleted(m) && kindFits(m.kind, kindOf(target))
          && (m.count || 1) > rowCount && m.destination && (firstSecond || haversineKm(m.destination, destination) <= 15));
        const rowSplit = group ? null : [...claimed].map((id) => state.markers[id]).find((m) => m && !isDeleted(m)
          && m.rowSplitFrom?.at === at && kindFits(m.kind, kindOf(target)));
        const splitFrom = group ? { ...(guessAt(group, at) || group.position) } : rowSplit ? { ...rowSplit.rowSplitFrom.pos } : null;
        if (rowSplit) logs.push(`row split ${rowSplit.id} → new`);
        marker = ensureMarker(state, payload, target, splitFrom || start, at);
        if (entering) takeEntry(state, payload, target);
        if (group) {
          group.count = (group.count || 1) - rowCount;
          group.updatedAt = now;
          events.push(event('marker:update', group));
          logs.push(`split ${group.id} → ${marker.id}`);
          marker.splitOf = group.id; group.splitInto = [...(group.splitInto || []), marker.id];
        }
        marker.estimated = false;
        marker.approx = true;
        marker.destination = { ...destination, label: target.target_point || target.targetPoint || null };
        marker.bearing = initialBearing(marker.position || start, destination);
        marker.speedKmh = clampSpeed(marker, Number(explicitSpeed) || defaultSpeed(marker));
        marker.waypoints = waypoints;
        marker.courseAt = at;
        addChainLink(marker, target.target_point || target.targetPoint || null, destination, at, payload);
        // обласний канал створив ціль лише курсом — він її й веде (загальний канал не перебиває курс і кількість)
        markSource(marker, payload, at);
        noteMessage(marker, payload, target);
        claimed.add(marker.id);
        events.push(event('marker:create', marker));
        continue;
      }
      revive(marker, at);
      upgradeType(marker, target, payload);
      // Зведення («Наразі в області: 🔻Реактивний на Шевченкове») повторює пункт, який ціль уже пройшла, хоча гілка після того
      // написала новий («далі на Балаклію») — курс не повертаємо назад (11.12/12.12, monitor1654)
      if (destination && regionSummary(payload) && (marker.pastDests || []).some((p) => haversineKm(p, destination) < 1.5)) {
        logs.push(`summary repeats passed point for ${marker.id} — course kept`);
        marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
        noteMessage(marker, payload, target);
        claimed.add(marker.id);
        continue;
      }
      // ціль веде обласний канал — курс загального каналу не ланка його ланцюжка (не міняє швидкість і попередній пункт)
      const nationalOverLead = !isRegionalSource(payload) && regionalFresh(marker, at) && inLeadRegion(marker, target);
      if (chained && marker.destination && destination && !nationalOverLead) {
        // Ціль долетіла до попереднього X і повернула на Y. Орієнтовну позицію підтягуємо до X:
        // канал пише новий курс, коли ціль уже там.
        // Ланцюжок (користувач 11.12): «на Біленьке» → «далі на Нове Запоріжжя». Канал пише наступну ланку, коли ціль
        // уже в попередньому пункті. Маркер не перестрибує: з того місця, де він зараз, повертає на нове місто,
        // а швидкість підлаштовується так, щоб він прибув туди тоді ж, коли й справжня ціль (вона зараз у X).
        const oldDest = normalizePosition(marker.destination);
        // Крейсерська — з відстані між сусідніми ланками за час між повідомленнями.
        if (oldDest && marker.prevDest && marker.courseAt && at > marker.courseAt) {
          const hours = (at - marker.courseAt) / 3_600_000;
          const measured = haversineKm(marker.prevDest, oldDest) / hours;
          const [lo, hi] = profileFor(marker);
          if (measured >= Math.max(30, lo * 0.15) && measured <= hi * 1.5) {
            // загальні канали пишуть зведеннями із запізненням — час між їхніми ланками шумний, важить менше
            marker.cruiseKmh = clampSpeed(marker, blendSpeed({ ...marker, speedKmh: marker.cruiseKmh || marker.speedKmh }, measured, isRegionalSource(payload) ? 0.5 : 0.25));
            marker.speedMeasured = true;
          }
        }
        const here = positionAt(marker, at) || marker.position;
        // новий пункт позаду X (між фіксом і X) — ціль ще не долетіла до X: це розбирає блок «overshoot» нижче
        const behind = oldDest && marker.position && Math.abs(((initialBearing(oldDest, destination) - initialBearing(marker.position, oldDest)) % 360 + 540) % 360 - 180) > 110;
        if (oldDest && here && !behind) {
          const cruise = marker.cruiseKmh || marker.speedKmh || defaultSpeed(marker);
          const realKm = haversineKm(oldDest, destination), shownKm = haversineKm(here, destination);
          if (realKm > 1 && shownKm > 1) {
            const [lo, hi] = profileFor(marker);
            catchUp = Math.round(Math.min(hi, Math.max(lo * 0.5, cruise * shownKm / realKm)));
            logs.push(`chain ${marker.id}: ${Math.round(shownKm)} км на місці ${Math.round(realKm)} — ${catchUp} км/год (крейсерська ${Math.round(cruise)})`);
          }
        }
        marker.prevDest = oldDest;
        if (oldDest) marker.pastDests = [...(marker.pastDests || []), { lat: oldDest.lat, lon: oldDest.lon }].slice(-6);
        logs.push(`course chain ${marker.id}: ${marker.destination.label || '?'} → ${target.target_point || target.targetPoint || '?'}`);
      }
      // Обласний канал щойно показав ціль (карта, «над X») без пункту, а загальний пише «курсом на» місце, де вона вже є
      // («2х на Шахтарське», а ціль кружляє біля Шахтарського й іде далі): назад до нього не розвертаємо.
      if (!isRegionalSource(payload) && regionalFresh(marker, at) && inLeadRegion(marker, target) && destination) {
        const here = positionAt(marker, at) || marker.position;
        const heading = headingFor(marker, at);
        // пункт позаду цілі (вона вже його пройшла) — загальний канал запізнився, не розвертаємо
        const behind = here && Number.isFinite(heading) && haversineKm(here, destination) > 3
          && Math.abs(((initialBearing(here, destination) - heading) % 360 + 540) % 360 - 180) > 110;
        if (here && (haversineKm(here, destination) < 15 && !marker.destination || behind)) {
          logs.push(`regional lead ${marker.id}: national course to where it already is / behind — ignored`);
          revive(marker, at);
          marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
          noteMessage(marker, payload, target);
          claimed.add(marker.id);
          continue;
        }
      }
      // Ціль веде обласний канал: загальний канал не перебиває його курс, лише додає «куди далі».
      if (!isRegionalSource(payload) && regionalFresh(marker, at) && inLeadRegion(marker, target) && marker.destination && destination) {
        const dest = normalizePosition(marker.destination);
        const here = positionAt(marker, at) || marker.position;
        const further = dest && here && haversineKm(dest, destination) > 5 && haversineKm(here, destination) > haversineKm(here, dest);
        if (further && !(marker.waypoints || []).some((w) => haversineKm(w, destination) < 5)) {
          // лише запам'ятовуємо: поки обласний канал свіжий, маркер не летить далі за його пункт по загальному курсу
          // (11.12: «→Ніжин» протягнув реактивний за Осьмаки, і наступна ланка «Кладьківка» опинилась позаду — розворот на 166°)
          marker.nationalNext = { ...destination, name: target.target_point || null, at };
          logs.push(`regional lead ${marker.id}: national next ${target.target_point || '?'} noted`);
        } else logs.push(`regional lead ${marker.id}: national course ignored`);
        revive(marker, at);
        marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
        marker.updatedAt = now;
        noteMessage(marker, payload, target);
        claimed.add(marker.id);
        events.push(event('marker:update', marker));
        continue;
      }
      if (destination && FROM_TOT_RE.test(String(target.from_location || ''))) {
        const entry = totEntry(destination), here = guessAt(marker, at) || marker.position, MID = { lat: 49.0, lon: 31.5 };
        // ціль ще «на окупованій» (далі від центру, ніж фронт біля X) — переносимо на точку заходу
        if (entry && here && haversineKm(here, MID) > haversineKm(entry, MID) + 2) {
          marker.position = { lat: entry.lat, lon: entry.lon }; marker.t0 = at;
          marker.rejoin = null; marker.holdDest = null; marker.approx = true;
          logs.push(`from TOT ${marker.id}: entry at front near ${target.target_point || '?'}`);
        }
      }
      // Ціль уже на мапі: переносимо базу в її розрахункову позицію на момент
      // повідомлення, щоб новий курс починався звідти, а не з давнього фіксу.
      if (!marker.estimated && at > (marker.t0 || 0)) {
        // Новий пункт позаду (між пройденими точками) — ціль різко повернула чи кружляє: розвертаємо від того місця,
        // де маркер зараз, без стрибка на пройдений відрізок (користувач 11.12).
        const here = positionAt(marker, at);
        if (here) { marker.position = here; marker.t0 = at; marker.rejoin = null; }
      }
      // той самий пункт ще раз («→Пологи» повтором чи правкою), а ціль його вже пролетіла — не розвертаємо назад (12.12)
      const oldDest = normalizePosition(marker.destination);
      if (destination && oldDest && haversineKm(oldDest, destination) <= 3 && !Number.isFinite(Number(explicitBearing))
        && marker.position && Number.isFinite(marker.bearing) && haversineKm(marker.position, destination) >= 3
        && angleDiff(marker.bearing, initialBearing(marker.position, destination)) > 100) {
        logs.push(`course repeat ${marker.id}: already past ${target.target_point || "?"} — keep heading`);
        // пункт пройдено: база — де маркер зараз, до пункту назад не ведемо (holdDest), летить своїм курсом
        const hereNow = guessAt(marker, at) || marker.position;
        if (hereNow) { marker.position = { lat: hereNow.lat, lon: hereNow.lon }; marker.t0 = at; }
        marker.holdDest = { lat: oldDest.lat, lon: oldDest.lon };
        marker.rejoin = null;
        revive(marker, at);
        marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
        marker.updatedAt = now;
        noteMessage(marker, payload, target);
        claimed.add(marker.id);
        events.push(event('marker:update', marker));
        continue;
      }
      marker.destination = destination
        ? { ...destination, label: target.target_point || target.targetPoint || null }
        : marker.destination;
      marker.bearing = Number.isFinite(Number(explicitBearing))
        ? (Number(explicitBearing) + 360) % 360
        // ціль уже в новому пункті (до нього < 3 км) — напрям з нуля не визначиш: лишаємо той, яким летіла
        : marker.position && destination && haversineKm(marker.position, destination) >= 3 ? initialBearing(marker.position, destination) : marker.bearing;
      const wantedSpeed = Number(explicitSpeed);
      marker.speedKmh = clampSpeed(marker, Number.isFinite(wantedSpeed) && wantedSpeed > 0 ? wantedSpeed : marker.cruiseKmh || marker.speedKmh || defaultSpeed(marker));
      // Ланцюжок (користувач 12.12): «далі на Y» — місце, де маркер зараз, і є X; звідти звичайною крейсерською на Y,
      // без підганяння швидкості під справжню відстань X→Y
      if (catchUp && !(Number.isFinite(wantedSpeed) && wantedSpeed > 0)) marker.speedKmh = Math.round(marker.cruiseKmh || marker.speedKmh || defaultSpeed(marker));
      if (destination) addChainLink(marker, target.target_point || target.targetPoint || null, destination, at, payload);
      marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
      marker.updatedAt = now;
      marker.status = 'active';
      marker.targetPoint = target.target_point || target.targetPoint || marker.targetPoint;
      marker.directionText = target.direction || marker.directionText;
      setCount(marker, target, payload, at, grown);
      if (destination) { marker.waypoints = waypoints; marker.courseAt = at; }
      // обласний канал веде ціль далі своєю областю — ціль уже в ній (перелетіла з сусідньої)
      if (destination && isRegionalSource(payload) && payload.region) marker.region = payload.region;
      markSource(marker, payload, at);
      // курс без місця («курсом на X») — не текстовий фікс: свіжу карту обласного каналу не блокує
      noteMessage(marker, payload, target);
      claimed.add(marker.id);
      events.push(event('marker:update', marker));
      continue;
    }

    if (!position) { logs.push(`target without explicit coordinates: ${source}`); continue; }

    const fixSource = { channelId: payload.channelId, messageId: payload.id, chat: payload.chat };
    const errKm = target.position_source === 'map' ? Math.min(60, Number(target.position_error_km) || 15) : 0;
    let keepLead = false;
    // Загальний канал дає точку цілі, яку веде обласний (з тим самим напрямком) — це вона; позицію лишає обласний.
    if (!marker && destination && !errKm) {
      const lead = regionalLeadFor(state, payload, target, destination, at, claimed);
      if (lead) { marker = lead; logs.push(`regional lead ${lead.id}: national fix`); }
    }
    if (!marker) {
      // Група «×2», розписана по рядках цього ж поста: рядок відщеплює з неї ціль, а не додає нову.
      const rowCount = parseCount(target.count);
      const group = [...claimed].map((id) => state.markers[id]).find((m) => m && !isDeleted(m) && kindFits(m.kind, kindOf(target))
        && (m.count || 1) > rowCount && (haversineKm(guessAt(m, at) || m.position, position) <= 30
          || (destination && m.destination && haversineKm(m.destination, destination) <= 30)));
      marker = ensureMarker(state, payload, target, position, at);
      if (group) {
        group.count = (group.count || 1) - rowCount;
        group.updatedAt = now;
        events.push(event('marker:update', group));
        logs.push(`split ${group.id} → ${marker.id}`);
        marker.splitOf = group.id; group.splitInto = [...(group.splitInto || []), marker.id];
      }
      applyFix(marker, position, at, fixSource, explicitSpeed, explicitBearing, errKm);
      markSource(marker, payload, at);
      noteMessage(marker, payload, target);
      events.push(event('marker:create', marker));
    } else {
      const last = marker.history?.at(-1);
      if (last && at < last.at - 500) {
        // повідомлення старше за останній фікс (затримка в черзі) — позицію не відкочуємо
        logs.push(`stale fix ignored for ${marker.id}: ${source}`);
        // …але модель з карти (Герань-5К5) — правда й для старішого знімка: тип беремо
        upgradeType(marker, target);
        noteMessage(marker, payload, target);
        claimed.add(marker.id);
        events.push(event('marker:update', marker));
        continue;
      }
      upgradeType(marker, target);
      // місце цілі, відомої лише з курсом (старт від кордону — здогад), карта виправляє: текст вів лише курс, не місце
      const textFresh = !marker.approx && marker.textAt && at - marker.textAt < TRACKER_CONFIG.snapshotTextGraceMs;
      const fromMap = target.map_snapshot || target.position_source === 'map';
      const followOnly = (fromMap && textFresh) || (!isRegionalSource(payload) && regionalFresh(marker, at) && inLeadRegion(marker, target) && !(fromMap && marker.approx));
      keepLead = followOnly && !isRegionalSource(payload) && regionalFresh(marker, at) && inLeadRegion(marker, target);
      // «Реактивний на Житомир повз Коростишів»: загальний канал підтверджує місце, яке дав обласний,
      // і каже, куди ціль летить далі — курс оновлюємо (місце лишається обласне).
      if (keepLead && !fromMap && destination) {
        const seen = guessAt(marker, at) || marker.position;
        if (seen && Math.min(haversineKm(position, seen), haversineKm(position, marker.position || seen)) <= 15) {
          keepLead = false;
          logs.push(`national confirms ${marker.id}: course → ${target.target_point || '?'}`);
        }
      }
      if (followOnly) {
        // Обласний текст щойно дав точне місце — карта (±20–40 км) чи загальний канал його не зсуває.
        // Карта лише поправляє курс, якщо курсу (міста призначення) немає.
        const here = positionAt(marker, at) || marker.position;
        const iconCourse = Number(target.course_deg ?? target.icon_course_deg);
        const toIcon = here ? initialBearing(here, position) : null;
        const backwards = here && Number.isFinite(marker.bearing) && angleDiff(toIcon, marker.bearing) > 100;
        // курс — куди дивиться іконка; іконка позаду (маркер її проскочив) — не розвертаємо; загальна карта обласний курс не чіпає
        if (fromMap && !target.map_snapshot && !marker.destination && here && haversineKm(here, position) > 8 && !(backwards && !Number.isFinite(iconCourse))) {
          marker.bearing = Number.isFinite(iconCourse) ? iconCourse : toIcon;
          marker.position = here; marker.t0 = at;
          logs.push(`map corrected course of ${marker.id} → ${Math.round(marker.bearing)}°`);
        }
        revive(marker, at);
        marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
        marker.updatedAt = now;
        logs.push(`regional/text position kept for ${marker.id}`);
      } else if (target.map_snapshot && textFresh) {
        // текстовий канал щойно дав точне місце — груба точка з загальної карти (±20–40 км) його не зсуває
        revive(marker, at);
        marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
        marker.updatedAt = now;
        logs.push(`map fix kept text position for ${marker.id}`);
      } else {
        applyFix(marker, position, at, fixSource, explicitSpeed, explicitBearing, errKm);
      }
      noteMessage(marker, payload, target);
      events.push(event('marker:update', marker));
    }

    // поворот іконки з карти — лише для малювання, поки курс не виміряно
    const iconCourse = Number(target.icon_course_deg);
    if (target.icon_course_deg != null && Number.isFinite(iconCourse)) marker.iconBearing = (iconCourse + 360) % 360;

    const route = normalizeRoute(target.route_coordinates);
    if (route.length > 1) {
      // проміжні точки маршруту з повідомлення — у шлейф, без зміни поточної позиції
      const points = route.slice(0, -1).map((p) => ({ ...p, at, source: 'route' }));
      marker.history = [...points, ...marker.history].slice(-TRACKER_CONFIG.maxHistory);
      marker.routeText = (target.route || []).slice(0, 12);
    }
    claimed.add(marker.id);
    if (keepLead) {
      // загальний канал про ціль, яку веде обласний: місце й курс не чіпаємо
    } else if (destination) {
      const prevDest = normalizePosition(marker.destination);
      marker.destination = { ...destination, label: target.target_point || target.targetPoint || null };
      marker.targetPoint = target.target_point || target.targetPoint || marker.targetPoint;
      marker.waypoints = waypoints;
      marker.courseAt = at;
      // «від Іршанська в сторону Черняхова»: доганяння до точки (glideTo) рахувалось ще зі старим пунктом —
      // перераховуємо з новим, інакше маркер летить старим курсом повз новий пункт (12.12)
      if (marker.fix?.at === at && (!prevDest || haversineKm(prevDest, destination) > 3) && marker.position
        && haversineKm(marker.position, marker.fix) > 1) {
        glideTo(marker, { ...marker.position }, { lat: marker.fix.lat, lon: marker.fix.lon }, at, errKm);
        if (!marker.rejoin && !marker.holdDest && haversineKm(marker.fix, destination) > 3) marker.rejoin = { lat: marker.fix.lat, lon: marker.fix.lon };
      }
    } else if (target.target_point || target.targetPoint) {
      const text = target.target_point || target.targetPoint;
      marker.targetPoint = text;
    }
    if (!keepLead) marker.location = target.location_name || target.location || marker.location || null;
    // іконка з карти обласного каналу може лежати в сусідній області (Radar_Dnipra малює й Запоріжжя): область цілі не перебиває
    const fromMap = target.map_snapshot || target.position_source === 'map';
    marker.region = (fromMap && marker.region) ? marker.region : (target.region || payload.region || marker.region || null);
    marker.directionText = target.direction || marker.directionText || null;
    setCount(marker, target, payload, at, grown);
    markSource(marker, payload, at);
    marker.channelId = payload.channelId ?? marker.channelId;
    // ціль, яку востаннє бачили лише на загальній карті каналу, належить його «знімку»
    if (target.map_snapshot) { marker.snapshotOf = String(payload.channelId ?? ''); marker.snapshotMiss = 0; }
    // текстовий фікс місця («над X»); точка з карти (навіть обласної) — ні: наступна карта має її оновити
    else if (target.position_source !== 'map') marker.textAt = at;
    marker.updatedAt = now;
  }

  // «Другий реактивний також тут, 2 на Високогірне»: група виросла, бо до неї долучилася інша ціль того ж каналу —
  // ту іншу прибираємо, інакше на мапі одна й та сама ціль двічі.
  // «2х реактивні тримають курс на Замглай» у гілці однієї з двох цілей, які канал вів окремо, — вони тепер разом:
  // друга ціль цього ж каналу поруч (≤60 км) вливається в групу
  const joinWord = JOIN_RE.test(String(payload.text || ''));
  const groupWord = !joinWord && payload.replyTo != null && GROUP_COUNT_RE.test(String(payload.text || ''));
  const channelPrefix = `${payload.channelId ?? ''}:`;
  if (grown.length && isRegionalSource(payload) && (joinWord || groupWord)) {
    for (const { marker, by } of grown) {
      const here = guessAt(marker, at) || marker.position;
      if (!here) continue;
      const others = Object.values(state.markers)
        .filter((m) => m.id !== marker.id && !isDeleted(m) && !claimed.has(m.id) && m.kind === marker.kind
          && (groupWord ? (m.messages || []).some((r) => String(r).startsWith(channelPrefix)) : String(m.region || '') === String(marker.region || ''))
          && (guessAt(m, at) || m.position))
        .map((m) => ({ m, km: haversineKm(here, guessAt(m, at) || m.position) }))
        .filter((x) => x.km <= (groupWord ? 60 : 40))
        .sort((a, b) => a.km - b.km);
      let left = by;
      for (const { m } of others) {
        if (left <= 0) break;
        left -= m.count || 1;
        events.push(softDelete(m, 'merged', now));
        logs.push(`joined ${m.id} → ${marker.id}`);
      }
    }
  }

  // Новий знімок загальної карти: іконки попереднього знімка цього каналу, яких тепер немає
  // і яких ніхто інший не підтвердив, — зникли з карти, отже прибираємо.
  if (targets.some((t) => t?.map_snapshot)) {
    const channel = String(payload.channelId ?? '');
    for (const m of liveMarkers(state)) {
      const confirmed = m.textAt && at - m.textAt < TRACKER_CONFIG.snapshotTextGraceMs;
      if (m.snapshotOf !== channel || claimed.has(m.id) || confirmed) continue;
      m.snapshotMiss = (m.snapshotMiss || 0) + 1;
      if (m.snapshotMiss >= TRACKER_CONFIG.snapshotMissLimit) events.push(softDelete(m, 'snapshot', now));
    }
  }

  // «Наразі в області: 1 на Лозову, 1 на Богодухів» — обласний канал перелічив УСІ цілі області.
  // Дрон цієї області, якого в переліку немає і про якого ніхто не писав щойно, — уже не летить тут.
  // Прибираємо м'яко: нове повідомлення про нього відродить.
  if (regionSummary(payload) && !/не відстежу|інші|решта/iu.test(String(payload.text || ''))
    && (claimed.size || abroadOnly(payload)) && summaryCovered(payload, claimed, state)) {
    const region = String(payload.region || '').toLowerCase().trim();
    // міський канал («1 Бородок 1 ГЕС» — усі в межах міста) перелічує лише цілі над містом: дрон за 60+ км від них
    // (на Пологи з Донеччини) у такому переліку й не мав бути (12.12)
    const listed = [...claimed].map((id) => state.markers[id]?.position).filter(Boolean);
    const local = listed.length >= 2 && listed.every((p) => listed.every((q) => haversineKm(p, q) <= 40));
    for (const m of liveMarkers(state)) {
      if (claimed.has(m.id) || String(m.region || '').toLowerCase().trim() !== region) continue;
      if (local && listed.every((p) => haversineKm(p, m.position) > 50)) continue;
      // щойно писав про ціль ІНШИЙ обласний канал — не чіпаємо (загальний канал обласному зведенню не указ); попереднє зведення цього ж каналу (щохвилини) — не захист
      const lastRef = String((m.messages || []).at(-1) || '');
      const byThisChannel = lastRef.startsWith(`${payload.channelId ?? ''}:`);
      if (!['jet', 'uav', 'other'].includes(m.kind) || (!byThisChannel && at - (m.regionalAt || 0) < 90_000)) continue;
      // «Вилетів на Київщину» — ціль уже в іншій області: обласне зведення її не перелічує, але вона летить
      const goneTo = String(m.destination?.label || '');
      if (OBLAST_DEST_RE.test(goneTo) && canonicalOblast(goneTo) !== region) continue;
      logs.push(`summary: ${m.id} not listed`);
      // обласний канал прямо сказав, що її вже немає: відродити може лише відповідь у її ж гілці, не чужий курс
      events.push(softDelete(m, 'summary', now));
    }
  }

  noteAbroad(state, payload, at);

  // Дубль «загальний канал + обласний»: ціль лише із загального каналу («→Яготин→Переяслав») і ціль обласного
  // («на Старе») — того ж виду, в тій самій області, поруч і в один бік. Це одна ціль: загальну вливаємо в обласну.
  for (const id of claimed) {
    const a = state.markers[id];
    if (!a || isDeleted(a)) continue;
    for (const b of liveMarkers(state)) {
      if (b === a || isDeleted(b) || !kindFits(a.kind, b.kind) || ['kab', 'missile'].includes(a.kind)) continue;
      // відщеплена від групи частина й решта групи — різні цілі, хоч і поруч
      if (a.splitOf === b.id || b.splitOf === a.id || (a.splitOf && a.splitOf === b.splitOf)) continue;
      if (String(a.region || '').toLowerCase().trim() !== String(b.region || '').toLowerCase().trim()) continue;
      const nat = !a.regionalAt && regionalFresh(b, at) ? a : !b.regionalAt && regionalFresh(a, at) ? b : null;
      if (!nat) continue;
      const reg = nat === a ? b : a;
      const pa = guessAt(nat, at) || nat.position, pb = guessAt(reg, at) || reg.position;
      if (!pa || !pb || haversineKm(pa, pb) > 40) continue;
      const da = nat.destination ? normalizePosition(nat.destination) : null, db = reg.destination ? normalizePosition(reg.destination) : null;
      if (da && db && haversineKm(da, db) > 40 && angleDiff(initialBearing(pa, da), initialBearing(pb, db)) > 60) continue;
      reg.messages = [...new Set([...(reg.messages || []), ...(nat.messages || [])])].slice(-40);
      reg.count = Math.max(reg.count || 1, nat.count || 1);
      // «→ЧЗВ/Житомирщина» загального каналу: курс веде обласний, але куди ціль піде далі (область) — запамʼятовуємо
      const hints = [nat.destination?.label, ...(nat.waypoints || []).map((w) => w?.name || w?.label), ...(nat.nextOblasts || [])].filter((s) => /област|щина|ччина/i.test(String(s || '')));
      if (hints.length) reg.nextOblasts = [...new Set([...(reg.nextOblasts || []), ...hints])].slice(-4);
      reg.updatedAt = now;
      logs.push(`national duplicate ${nat.id} → ${reg.id}`);
      events.push(softDelete(nat, 'merged', now));
      events.push(event('marker:update', reg));
      if (nat === a) break;
    }
  }

  // Ланцюжок через межу областей: стара ціль (мовчить ≥5 хв, без пункту) летіла носом туди, де щойно зʼявилась
  // нова ціль того ж виду (до 90 км, ±35°) — це вона ж (користувач 11.12: реактивний з-під Петропавлівки = той, що біля Лозової).
  for (const fresh of liveMarkers(state)) {
    if (!['uav', 'jet'].includes(fresh.kind) || now - (fresh.createdAt || 0) > 60_000) continue;
    const fp = positionAt(fresh, at) || fresh.position;
    for (const old of liveMarkers(state)) {
      // стара ціль без пункту або вже за своїм пунктом (летить далі невідомо куди)
      if (old === fresh || !kindFits(old.kind, fresh.kind) || shortType(old) !== shortType(fresh)) continue;
      // стара ще не долетіла до свого пункту — годиться, лише якщо вже майже там (≤ 20 км) і нова зʼявилась на здогад від кордону:
      // швидкість без вимірів — здогад (350), справжній реактивний міг уже пройти пункт (13.12)
      if (old.destination && futurePathFrom(old, at).length) {
        const od = normalizePosition(old.destination), op0 = positionAt(old, at) || old.position;
        if (!(fresh.approx || fresh.estimated) || old.speedMeasured || !od || !op0 || haversineKm(op0, od) > 20) continue;
      }
      if (at - (old.lastSeenAt || 0) < 5 * 60_000 || (old.createdAt || 0) >= (fresh.createdAt || 0)) continue;
      // відщеплена від групи частина й решта групи — різні цілі; інша кількість — теж
      if (fresh.splitOf === old.id || old.splitOf === fresh.id || (old.count || 1) !== (fresh.count || 1)) continue;
      // канал сказав, з якої області нова («на Кременчук з Кіровоградщини») — стара з іншої області це не вона
      if (fresh.fromRegion && old.region && oblastKey(fresh.fromRegion) !== oblastKey(old.region)) continue;
      const op = positionAt(old, at) || old.position;
      if (!op || !fp || !Number.isFinite(old.bearing)) continue;
      const d = haversineKm(op, fp);
      // стара летить носом туди, де нова, або нова летить туди, куди носом летіла стара (через неї)
      const fd0 = fresh.destination ? normalizePosition(fresh.destination) : null;
      const towardFresh = d <= 5 || angleDiff(old.bearing, initialBearing(op, fp)) <= 35;
      const towardDest = fd0 && haversineKm(op, fd0) <= 90 && angleDiff(old.bearing, initialBearing(op, fd0)) <= 60;
      // нова могла щойно стартувати від далекого кордону — тоді досить, що стара летіла носом на пункт нової
      if (!(d <= 90 && towardFresh || towardDest)) continue;
      fresh.messages = [...new Set([...(old.messages || []), ...(fresh.messages || [])])].slice(-40);
      fresh.chain = [...(old.chain || []), ...(fresh.chain || [])].slice(-30);
      // нова щойно зʼявилась (від кордону чи на підльоті) — насправді це стара: продовжує з того місця, де стара зараз
      const fd = fresh.destination ? normalizePosition(fresh.destination) : null;
      // канал назвав, де вона зараз («в районі Лозуватки»), — це місце вірніше за здогад, де мала б бути стара:
      // не тягнемо ціль назад за десятки км (там лишилась би поруч із чужою ціллю)
      const placed = fresh.location && !fresh.estimated && !fresh.approx && d > 25;
      if (!placed) {
        fresh.position = { lat: op.lat, lon: op.lon }; fresh.t0 = at; fresh.rejoin = null;
        if (fd) fresh.bearing = initialBearing(op, fd);
      }
      if (old.cruiseKmh || old.speedKmh) fresh.speedKmh = clampSpeed(fresh, old.cruiseKmh || old.speedKmh);
      logs.push(`cross-oblast chain ${old.id} → ${fresh.id}`);
      events.push(softDelete(old, 'merged', now));
      events.push(event('marker:update', fresh));
      fresh.chainedFrom = old.id;
      break;
    }
  }

  // Група через межу областей: житомирський канал «1×РБпЛА курсом на Народичі, за ним змейкою ще 2» (нова ×3 від кордону),
  // а з Чернігівщини через Водосховище / ЧЗВ «→Житомирщина» вже летять поодинці ті самі реактивні — це вони: зливаємо
  // (до кількості нової групи) ті, що летять у її область чи носом на неї.
  // «1×РБпЛА на Народичі, за ним змейкою ще 2» — «ще 2» тут про ту саму групу (за ним / слідом), а не нові цілі
  const saidNew = NEW_TARGET_RE.test(placeless(payload?.text)) && !/за\s+(ним|нею|ними)|слідом/iu.test(String(payload?.text || ''));
  for (const fresh of liveMarkers(state)) {
    // лише група, яку створило саме це повідомлення, і без «+2», «ще 2», «нові» (тоді канал прямо каже, що це інші цілі)
    if (saidNew || !isRegionalSource(payload) || !['uav', 'jet'].includes(fresh.kind) || (fresh.createdAt || 0) !== now || fresh.chainedFrom || (fresh.count || 1) < 2 || !fresh.region) continue;
    const fp = positionAt(fresh, at) || fresh.position;
    if (!fp) continue;
    const fd = fresh.destination ? normalizePosition(fresh.destination) : null;
    const into = oblastKey(fresh.region);
    const cands = liveMarkers(state).filter((old) => old !== fresh && kindFits(old.kind, fresh.kind) && shortType(old) === shortType(fresh)
      && (old.createdAt || 0) < (fresh.createdAt || 0) && oblastKey(old.region) !== into && !claimed.has(old.id))
      .map((old) => {
        const op = positionAt(old, at) || old.position;
        if (!op) return null;
        const d = Math.min(haversineKm(op, fp), fd ? haversineKm(op, fd) : Infinity);
        const labels = [old.destination?.label, ...(old.waypoints || []).map((w) => w?.name || w?.label), ...(old.nextOblasts || [])].filter(Boolean).map((s) => oblastKey(canonicalOblast(s)));
        const named = labels.includes(into);
        const nose = Number.isFinite(old.bearing) && (angleDiff(old.bearing, initialBearing(op, fp)) <= 45 || (fd && angleDiff(old.bearing, initialBearing(op, fd)) <= 45));
        return d <= 150 && (named || nose) ? { old, op, d } : null;
      }).filter(Boolean).sort((a, b) => a.d - b.d);
    let left = (fresh.count || 1);
    const taken = [];
    for (const c of cands) {
      if ((c.old.count || 1) > left) continue;
      left -= c.old.count || 1;
      taken.push(c);
      if (left <= 0) break;
    }
    if (!taken.length) continue;
    const lead = taken[0];
    for (const { old } of taken) {
      fresh.messages = [...new Set([...(old.messages || []), ...(fresh.messages || [])])].slice(-40);
      logs.push(`cross-oblast group ${old.id} → ${fresh.id}`);
      events.push(softDelete(old, 'merged', now));
    }
    fresh.position = { lat: lead.op.lat, lon: lead.op.lon }; fresh.t0 = at; fresh.rejoin = null; fresh.approx = false;
    if (fd) fresh.bearing = initialBearing(lead.op, fd);
    events.push(event('marker:update', fresh));
  }

  // Карта обласного каналу показує всю його область: шахед/реактивний цієї області, якого на карті немає
  // і про якого обласні канали останні 5 хв мовчать (лише загальний канал дав курс), — уже не там. Прибираємо (повернути можна).
  if (isRegionalSource(payload) && targets.length && targets.every((t) => t.position_source === 'map' && !t.map_snapshot)) {
    const reg = String(payload.region).toLowerCase().trim();
    for (const m of liveMarkers(state)) {
      if (claimed.has(m.id) || !['uav', 'jet'].includes(m.kind) || shortType(m) !== 'other') continue;
      if (String(m.region || '').toLowerCase().trim() !== reg) continue;
      if (at - (m.lastSeenAt || 0) < 3 * 60_000 || (m.regionalAt && at - m.regionalAt < 5 * 60_000)) continue;
      logs.push(`regional map has no ${m.id} — removed`);
      events.push(softDelete(m, 'timeout', now));
    }
  }

  // «Залишився 1 від МК на ТОТ»: обласний канал каже, скільки цілей ще в його області — зайві цілі, які вів цей канал
  // і яких пост не стосується, уже не тут (найдавніше бачені — першими). Повернути можна.
  const left = String(payload.text || '').match(/^\s*(?:за)?лиш(?:ив|ил)(?:ся|ась|ось|ося)\s+(\d+|один|одна|одне)(?=$|[^\p{L}\d])/iu);
  if (left && isRegionalSource(payload)) {
    const n = /^\d+$/.test(left[1]) ? Number(left[1]) : 1;
    const reg = String(payload.region || '').toLowerCase().trim();
    const channel = String(payload.channelId ?? '');
    const kinds = new Set(targets.filter(Boolean).map((t) => kindOf(t)));
    const mine = liveMarkers(state).filter((m) => String(m.region || '').toLowerCase().trim() === reg && at - (m.lastSeenAt || 0) <= 15 * 60_000
      && (m.messages || []).some((r) => r.startsWith(channel + ':')) && (!kinds.size || [...kinds].some((k) => kindFits(m.kind, k))));
    const keep = mine.filter((m) => claimed.has(m.id));
    const rest = mine.filter((m) => !claimed.has(m.id)).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
    for (const m of rest.slice(Math.max(0, n - keep.length))) {
      logs.push(`«залишився ${n}» — ${m.id} removed`);
      events.push(softDelete(m, 'timeout', now));
    }
  }

  // Подія знімається на півдорозі (до курсу, місця, кількості) — шлемо клієнтам підсумковий стан цілі.
  for (const e of events) if (e.marker?.id && state.markers[e.marker.id] && e.type !== 'marker:delete') e.marker = structuredClone(state.markers[e.marker.id]);
  return { state, events, logs, nextAlarmAt: nextAlarm(state, now) };
}

/** Ціль долетіла до ДКУ і летить далі за кордон (або вже там) — у нас її більше не ведуть: прибираємо (користувач 11.12). */
function leftUkraine(marker, now) {
  if (isDeleted(marker) || !['uav', 'jet', 'other'].includes(marker.kind) || marker.estimated) return false;
  const p = positionAt(marker, now);
  if (!p) return false;
  // ще за кордоном, але летить до пункту в Україні («на Сеньківку» — старт від кордону вийшов по той бік): заходить, а не вилітає
  const dest = normalizePosition(marker.destination);
  if (abroadPoint(p)) return !(dest && !abroadPoint(dest) && futurePathFrom(marker, now).length);
  if (futurePathFrom(marker, now).length) return false;
  const h = marker.t0 && marker.speedKmh ? walk(marker, Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh).bearing : marker.bearing;
  const before = positionAt(marker, now - 60_000);
  return Number.isFinite(h) && abroadPoint(destinationPoint(p, h, 3)) && before && haversineKm(before, p) < 0.5;
}

export function processAlarm(inputState, now = Date.now()) {
  const state = structuredClone(inputState || createState()), events = [];
  for (const marker of Object.values(state.markers)) {
    // дійшла до кордону й летить назовні — ховаємо, але як «зникла за часом»: на Чернігівщині цілі йдуть уздовж кордону
    // з Білоруссю й повертаються («Олешня» → «1х на Великий Зліїв»), тож перелік/гілка мають знайти саме її
    if (leftUkraine(marker, now)) { events.push(softDelete(marker, 'timeout', now)); continue; }
    if (isDeleted(marker)) {
      // остаточне видалення після 10 хв «кошика»
      if (now - (marker.deletedAt || 0) >= TRACKER_CONFIG.softDeleteMs) delete state.markers[marker.id];
      continue;
    }
    const age = now - marker.lastSeenAt, c = staleConfig(marker);
    // Без нових повідомлень ціль зникає з мапи одразу (без «втрачено зв'язок»),
    // а ще softDeleteMs лежить у пам'яті, поки її не видалить наступний alarm.
    // Ціль, про яку пишуть, живе скільки завгодно; зникає лише після тиші (15 хв для дронів).
    if (age >= c.lostAfterMs || marker.status === 'lost') {
      events.push(softDelete(marker, 'timeout', now));
    }
  }
  return { state, events, nextAlarmAt: nextAlarm(state, now) };
}

/** Скільки км ціль ще пролетить після останньої точки шляху (null — ще не дійшла до кінця шляху, клієнт рахує сам). */
function overLeftAt(marker, now) {
  if (marker.estimated || !marker.position || !marker.t0 || !marker.speedKmh) return 0;
  if (!marker.destination && !Number.isFinite(marker.bearing)) return 0;
  const elapsedKm = Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh;
  const w = walk(marker, elapsedKm);
  return w.overLeft == null ? null : Math.round(w.overLeft * 10) / 10;
}
function futurePathFrom(marker, now) {
  if (marker.estimated || !marker.position || !marker.t0 || !marker.speedKmh) return futurePath(marker).filter((p) => !p.steer);
  const elapsedKm = Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh;
  // коридор наперед — здогад, не пункт: ціль, що пройшла останній названий пункт, «вже за ним»
  return walk(marker, elapsedKm).remaining.filter((p) => !p.steer).map((p) => ({ lat: p.lat, lon: p.lon }));
}

export function serializeMarkers(state, now = Date.now()) {
  return Object.values(state?.markers || {})
    .filter((m) => m.status !== 'deleted' && m.status !== 'lost')
    .map((marker) => {
      const pos = positionAt(marker, now) || marker.position;
      return {
        ...structuredClone(marker),
        pos,
        route: (marker.history || []).slice(-12),
        // решта шляху від поточної точки — клієнт веде ціль по ній
        path: futurePathFrom(marker, now),
        overLeft: overLeftAt(marker, now),
        bearing: headingFor(marker, now),
        // курс словами з гілки без пункту: клієнт веде далі до 25 км, а не 8
        textCourse: Boolean(marker.textCourseAt && marker.textCourseAt >= (marker.fix?.at || 0)),
        speedKmh: marker.speedKmh || 0,
        t0: now,
        serverTime: now,
        ageSec: Math.max(0, Math.round((now - marker.lastSeenAt) / 1000)),
        lifeMin: marker.lifeMin || TRACKER_CONFIG.defaultLifeMin,
      };
    });
}

export function serializeContext(state, { channelId, now = Date.now(), maxAgeMs = 90 * 60_000, limit = 12 } = {}) {
  const wanted = channelId == null ? '' : String(channelId);
  const list = Object.values(state?.markers || {})
    .filter((m) => m.status !== 'deleted' && now - m.lastSeenAt <= maxAgeMs)
    // ціль, про яку канал уже писав (і курсом, і відповіддю в гілці), — теж його: «Красилівка» у відповідь має знайти ту, що летить на Гоголів
    .filter((m) => !wanted || String(m.channelId ?? '') === wanted || (m.history || []).some((h) => String(h.source?.channelId ?? '') === wanted)
      || (m.messages || []).some((ref) => String(ref).startsWith(`${wanted}:`)))
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .slice(0, limit);
  return list.map((m) => ({
    id: m.id,
    type: m.type,
    kind: m.kind,
    status: m.status,
    count: m.count || 1,
    // де ціль зараз (з урахуванням руху), а не база останнього оновлення: за нею шукається однойменне село поруч
    position: (!m.estimated && positionAt(m, now)) || m.position,
    route: (m.history || []).slice(-6),
    location: m.location,
    // де ціль зараз словами (останній пункт ланцюжка) і куди дивиться — нейронці, щоб пов'язати іконку карти / рядок із ціллю
    place: (m.chain || []).filter((c) => c?.name).at(-1)?.name || m.location || null,
    course: (() => { const h = headingFor(m, now); return Number.isFinite(h) ? Math.round(h) : null; })(),
    region: m.region,
    targetPoint: m.targetPoint,
    destination: m.destination ? { lat: m.destination.lat, lon: m.destination.lon, label: m.destination.label } : null,
    directionText: m.directionText,
    messages: (m.messages || []).slice(-6),
    speedKmh: m.speedKmh,
    bearing: m.bearing,
    ageSec: Math.round((now - m.lastSeenAt) / 1000),
    lastSeenAt: m.lastSeenAt,
  }));
}

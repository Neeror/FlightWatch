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
  maxCount: 8,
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
  shahed: Object.freeze([120, 220]),
  jetuav: Object.freeze([380, 650]),
  recon: Object.freeze([90, 180]),
  molnia: Object.freeze([100, 180]),
  fpv: Object.freeze([70, 150]),
  x101: Object.freeze([650, 950]),
  band: Object.freeze([450, 750]),
  ball: Object.freeze([1800, 4_000]),
  kab: Object.freeze([450, 900]),
  other: Object.freeze([100, 400]),
});
const DEFAULT_SPEED = Object.freeze({
  shahed: 160, jetuav: 480, recon: 130, molnia: 140, fpv: 105,
  x101: 780, band: 560, ball: 2_600, kab: 650, other: 180,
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

export function typeKey(target) {
  const s = String(target?.type ?? target?.category ?? '').toLowerCase();
  if (/fpv/.test(s)) return 'fpv';
  if (/молнія|молния|molni/.test(s)) return 'molnia';
  if (/реактив|jet|(герань|geran)[-\s]?[345]|5\s?[кk]\s?5/.test(s)) return 'jetuav';
  if (/розвід|recon|орлан|zala|supercam|мерлін|merlin|лел[еє]к/.test(s)) return 'recon';
  if (/бандерол|banderol|с[- ]?8000/.test(s)) return 'band';
  if (/баліст|баллист|іскандер|искандер|кинжал|кінжал|циркон|кн-?2[34]/.test(s)) return 'ball';
  if (/каб|kab|авіабомб|фаб|умпк/.test(s)) return 'kab';
  if (/х[- ]?101|kh[- ]?101|х[- ]?555|х[- ]?55\b|калібр|kalibr|крилат|крилата|ракет|missile/.test(s)) return 'x101';
  if (/шахед|shahed|герань|geran|мопед|дрон|бпла|uav/.test(s)) return 'shahed';
  return 'other';
}

/** Невідомий тип («ціль», «unknown») може бути будь-якою з відомих — зливаємо з нею. */
function kindFits(markerKind, kind) { return markerKind === kind || markerKind === 'other' || kind === 'other'; }

/** Канал уточнив тип цілі, яку досі знали як «невідому», — беремо уточнений. */
function upgradeType(marker, target) {
  if (marker.kind !== 'other' || kindOf(target) === 'other') return;
  marker.kind = kindOf(target);
  marker.type = labelType(target);
  marker.typeKey = typeKey(target);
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
function staleConfig(marker) { return TRACKER_CONFIG.stale[marker.kind] || TRACKER_CONFIG.stale.other; }
function profileFor(marker) { return SPEED_PROFILE[typeKey(marker)] || SPEED_PROFILE[marker.typeKey] || SPEED_PROFILE.other; }
function clampSpeed(marker, value) {
  const [min, max] = profileFor(marker);
  // Нижня межа — чверть крейсерської: реактивний, що кружляє над районом, повзе 100 км/год, а не 400.
  return Math.round(Math.min(max, Math.max(Math.max(40, min * 0.25), value)));
}
function defaultSpeed(marker) { return DEFAULT_SPEED[typeKey(marker)] ?? DEFAULT_SPEED.other; }

function event(type, marker) { return { type, marker: structuredClone(marker) }; }

/** Повідомлення, з яких зібрана ціль: щоб відповідь «Впав💥» знайшла саме її. */
function noteMessage(marker, payload, target = null) {
  // Назви, що канал писав про ціль, навіть не знайдені на мапі («Богатирівка»): щоб «Богатирівка зник» знайшов саме її.
  const said = [target?.mentioned, target?.location_name, target?.target_point, ...(target?.said_names || [])].filter(Boolean).map(String);
  if (said.length) marker.mentions = [...new Set([...(marker.mentions || []), ...said])].slice(-12);
  if (payload?.id == null) return;
  const ref = `${payload.channelId ?? ''}:${payload.id}`;
  marker.messages = [...(marker.messages || []).filter((m) => m !== ref), ref].slice(-12);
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
    && (Array.isArray(payload?.ai?.targets) ? payload.ai.targets.length : 1) <= 1 && !summaryText(text);
}
function threadLed(marker, channel, at) {
  const by = marker.replyChannel != null ? String(marker.replyChannel) : String(marker.channelId ?? '');
  return Boolean(marker.replyAt && at - marker.replyAt <= 5 * 60_000 && by === channel);
}
function markSource(marker, payload, at) {
  if (isRegionalSource(payload)) marker.regionalAt = Math.max(marker.regionalAt || 0, at);
  // ціль веде гілка відповідей цього каналу
  if (payload?.replyTo != null && at >= (marker.replyAt || 0)) { marker.replyAt = at; marker.replyChannel = String(payload.channelId ?? ''); }
}

// «+1», «новий», «ще два», «другий», «інший» — у відповіді з'явилась ІНША ціль, не продовження.
/** Батьківський пост — зведення кількох цілей: відповідь на нього не вказує, яку саме ціль продовжує. */
export function parentIsSummary(payload) { return summaryText(payload?.parentText); }
function summaryText(raw) {
  const text = String(raw || '').toLowerCase()
    .replace(/\d+\s?[хx](?=[\s.,]|$)\s*/gu, '#')                       // «2х реактивні» → одна ціль
    .replace(/(реактивн\S*|ударн\S*|розвідувальн\S*)\s+бпла/gu, '$1');     // «Реактивний БпЛА» → одна ціль
  return (text.match(/#|реактив|шахед|бпла|мопед|молні|fpv|фпв/gu) || []).length >= 2;
}
export const NEW_TARGET_RE = /(^|[\s(])\+\s?(\d|реактив|шахед|бпла|мопед|молні|ціль|дрон|ракет|каб)|(^|\s)нов(ий|а|і|их)(?=\s|$|[.,!])|(^|\s)ще\s+(\d|од|дв|тр|пар)|(^|\s)друг(ий|а|і)(?=\s|$|[.,!])(?![^.!?\n]{0,30}(також|теж)\s+(тут|там|з ним|разом))|(^|\s)інш(ий|а|і)(?=\s|$|[.,!])|(^|\s)трет(ій|я)(?=\s|$|[.,!])|(^|\s)додатков/iu;
// Слово-тип у тексті: відповідь «КАБ на Х» під постом про шахед — окрема ціль.
const TYPE_WORD_RE = /шахед|мопед|бпла|дрон|реактив|ракет|бандерол|каб|умпк|молні|fpv|фпв|балісти|калібр|герань|крилат|швидкісн|орлан|розвід|ланцет|іскандер|кинджал/iu;

/**
 * Регіональні канали ведуть ціль гілкою відповідей: «Бандероль на Дніпро» → «Тополя» → «Квартал».
 * Відповідь без явної нової цілі — та сама ціль, що й у батьківського поста (ШІ часто не дає id).
 */
/** «Далі в район Ніжина. Новий над брянською.» — «новий» стосується другого речення, не першого рядка. */
function rowSaysNew(payload, index = 0) {
  const text = String(payload?.text || '').trim();
  if (index === 0 && CONTINUE_RE.test(text)) return NEW_TARGET_RE.test(text.split(/(?<=[.!?])\s+|\n/u)[0]);
  return NEW_TARGET_RE.test(text);
}
function replyMarker(state, payload, target, rows, claimed, index = 0) {
  const parent = payload?.replyTo ?? payload?.parentId;
  if (parent == null) return null;
  const text = String(payload?.text || '');
  if (rowSaysNew(payload, index)) return null;
  const ref = `${payload.channelId ?? ''}:${parent}`;
  const kind = kindOf(target);
  const found = recallableMarkers(state).filter((m) => !claimed.has(m.id) && (m.messages || []).includes(ref));
  const fits = found.filter((m) => kindFits(m.kind, kind) || !TYPE_WORD_RE.test(text));
  // Батьківський пост вів кілька цілей («1 від космосу на піски 1 від кушугума на Полуторку»):
  // «Від Пісків до Розумівки» — та, що летіла на Піски.
  if (fits.length > 1) {
    const byRow = pickByRow(fits, target);
    if (byRow) return byRow;
  }
  // Відповідь на зведення з кількома цілями («1х на Гірськ, 2х на Брянщині») — не знаємо, про яку мова.
  if (parentIsSummary(payload)) return null;
  if (fits.length === 1) return fits[0];
  if (!found.length && rows === 1) {
    // Сам батьківський пост цілі не дав, але на нього вже відповідали про одну ціль — це вона ж.
    const siblings = recallableMarkers(state).filter((m) => !claimed.has(m.id) && (m.replyParents || []).includes(ref)
      && (kindFits(m.kind, kind) || !TYPE_WORD_RE.test(text)));
    if (siblings.length === 1) return siblings[0];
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
  const path = futurePath(marker);
  const w = walk(marker, elapsedKm);
  const passed = path.length - w.remaining.length;
  // усі точки пройдено — пам'ятаємо останню X (за нею ланцюжок курсів шукає ту саму ціль)
  if (path.length && !w.remaining.length) { const wps = marker.waypoints || []; if (wps.length) marker.destination = wps[wps.length - 1]; marker.waypoints = []; }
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
    return [seen + c.lostAfterMs];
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
  const announcedNew = payload && !position?.err && NEW_TARGET_RE.test(String(payload.text || '')) && target?.position_source !== 'map';
  // Точка з карти всієї України гуляє на 20–60 км між знімками — радіус злиття ширший.
  const errKm = target?.position_source === 'map' ? Number(target.position_error_km) || 0 : 0;
  const radius = Math.min(80, Math.max(TRACKER_CONFIG.mergeRadiusKm, 2.5 * errKm));
  // Порівнюємо з розрахунковою позицією на момент повідомлення: шахед за 10 хв пролітає 25+ км.
  let best = null, bestKm = Infinity;
  for (const m of recallableMarkers(state)) {
    // ціль, уже взята цим повідомленням, — інша іконка тієї ж карти, не зливаємо
    if (!kindFits(m.kind, kind) || m.estimated || claimed.has(m.id)) continue;
    // Канал веде цю ціль гілкою відповідей, а тут окремий пост з типом цілі — інша ціль.
    // Окремий пост із точним місцем за 15 км від цілі гілки — це вона ж (канал просто не відповів у гілку).
    if (topLevelTyped && threadLed(m, channel, at) && (errKm || Math.min(haversineKm(guessAt(m, at) || m.position, position), haversineKm(m.position, position)) > 15)) continue;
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
    if (m.approx && m.destination && !errKm) {
      const dest = normalizePosition(m.destination);
      const span = dest && m.position ? haversineKm(m.position, dest) : 0;
      if (dest && haversineKm(dest, position) > Math.max(30, span * 0.5)) continue;
    }
    const here = guessAt(m, at) || m.position;
    let km = Math.min(haversineKm(here, position), haversineKm(m.position, position));
    if (m.approx && m.destination) km = Math.min(km, segmentKm(position, m.position, normalizePosition(m.destination) || m.position));
    // Точна позиція щойно (текст): далі, ніж ціль могла пролетіти за цей час, — це інша ціль.
    if (!m.approx && !errKm) {
      const dtH = Math.max(0, at - (m.lastSeenAt || m.t0 || at)) / 3_600_000;
      const reach = Math.max(25, profileFor(m)[1] * 1.6 * dtH);
      if (km > reach) continue;
    }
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
  { lat: 50.065, lon: 37.385 }, // Великий Бурлук
  { lat: 49.852, lon: 37.671 }, // Дворічна
]);
const BORDER_START_KM = 120;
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
  const q = from ? nearestBorderPoint(destination, (p) => haversineKm(p, from) + haversineKm(p, destination)) : nearestBorderPoint(destination);
  if (!q) return null;
  const km = haversineKm(q, destination);
  // Ближче фронт (Луганщина, Донеччина, південь) — заходить звідти, не з північного кордону.
  const front = Math.min(...ENTRY_POINTS.slice(3).map((p) => haversineKm(p, destination)));
  return km <= BORDER_START_KM && km > 3 && (from || km <= front) ? q : null;
}

export function approachPoint(destination, course = null) {
  if (Number.isFinite(course)) return destinationPoint(destination, (course + 180) % 360, APPROACH_KM);
  let best = ENTRY_POINTS[0], bestKm = Infinity;
  for (const p of ENTRY_POINTS) {
    const km = haversineKm(p, destination);
    if (km < bestKm) { best = p; bestKm = km; }
  }
  if (bestKm < 1) return { ...best };
  const back = Math.min(APPROACH_KM, bestKm * 0.5);
  return destinationPoint(destination, initialBearing(destination, best), back);
}

/** Той самий «курс на X» з іншого каналу — це та сама ціль, а не нова. */
function sameCourseMarker(state, target, destination, at, claimed = new Set()) {
  const kind = kindOf(target);
  // найближчий курс; зникла ціль поступається живій
  let best = null, bestScore = Infinity;
  for (const m of recallableMarkers(state)) {
    if (!kindFits(m.kind, kind) || claimed.has(m.id) || !m.destination || at - m.lastSeenAt > 20 * 60_000) continue;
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
function crossChannelCourse(state, payload, target, destination, at, claimed) {
  if (NEW_TARGET_RE.test(String(payload?.text || ''))) return null;
  const kind = kindOf(target);
  const channel = String(payload.channelId ?? '');
  let best = null, bestKm = Infinity;
  for (const m of recallableMarkers(state)) {
    // «✈️БпЛА» загального каналу й реактивний з обласного — часто той самий дрон
    const sameKind = kindFits(m.kind, kind) || (m.kind === 'jet' && kind === 'uav') || (m.kind === 'uav' && kind === 'jet');
    if (claimed.has(m.id) || !sameKind || String(m.channelId ?? '') === channel) continue;
    if (at - m.lastSeenAt > 12 * 60_000 || at < m.lastSeenAt - 60_000) continue;
    const here = guessAt(m, at) || m.position;
    const approach = Number(target.course_deg ?? target.courseDeg);
    if (Number.isFinite(approach) && here) {
      // ціль заходить на X з боку, протилежного курсу; та, що вже там (до 70 км), — вона
      const side = Math.abs(((initialBearing(destination, here) - (approach + 180)) % 360 + 540) % 360 - 180);
      const d = haversineKm(here, destination);
      if (side <= 45 && d <= 70 && d < bestKm) { best = m; bestKm = d; continue; }
    }
    let km = Math.min(m.destination ? haversineKm(m.destination, destination) : Infinity, here ? haversineKm(here, destination) : Infinity);
    // «новий на північ Чернігівщини» (курс лише на область) і «на Городню» тієї ж області — та сама ціль
    const oblastOnly = /област/i.test(String(m.destination?.label || ''));
    const sameRegion = String(m.region || '').toLowerCase() === String(target.region || '').toLowerCase()
      || (oblastOnly && String(m.destination?.label || '').toLowerCase().trim() === String(target.region || '').toLowerCase().trim());
    // ціль, що вже йде з області на іншу («→ Житомирщина»), — не та, яку загальний канал шле вглиб («на Кагарлик»)
    const leaving = oblastOnly && here && m.destination
      && angleDiff(initialBearing(here, m.destination), initialBearing(here, destination)) > 90;
    if (leaving) continue;
    if (oblastOnly && sameRegion && km > 30) km = 29.9;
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
  for (const m of recallableMarkers(state)) {
    if (claimed.has(m.id) || isDeleted(m) || !kindFits(m.kind, kind) || at - m.lastSeenAt > TRACKER_CONFIG.chainWindowMs) continue;
    if (String(m.region || '').toLowerCase().trim() !== region || (m.count || 1) !== parseCount(target.count)) continue;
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
  if (isRegionalSource(payload) || NEW_TARGET_RE.test(String(payload?.text || ''))) return null;
  const region = String(target.region || '').toLowerCase().trim();
  const covered = (payload?.coveredRegions || []).map((r) => String(r).toLowerCase().trim());
  if (!region || !covered.includes(region)) return null;
  const kind = kindOf(target);
  let best = null, bestKm = Infinity;
  for (const m of recallableMarkers(state)) {
    if (claimed.has(m.id) || !regionalFresh(m, at) || String(m.region || '').toLowerCase().trim() !== region) continue;
    if (!(m.kind === kind || (m.kind === 'jet' && kind === 'uav') || (m.kind === 'uav' && kind === 'jet'))) continue;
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
const REGION_SUMMARY_RE = /наразі в області|загальна по (реактив|шахед|бпла|ціл)|^[^\p{L}\d]*станом на \d/iu;
const oblastKey = (s) => String(s || "").toLowerCase().replace(/[^а-яіїєґ]/gu, "").slice(0, 6);
const canonicalOblast = (s) => String(s || "").toLowerCase().trim();
const OBLAST_DEST_RE = /област|щин[аиуі]?$|[^\s]+щина/iu;
const CONTINUE_RE = /^(далі|потім|продовжує|тримає курс|прямує далі|рухається далі|летить далі)/iu;
const FROM_OUTSIDE_RE = /брянщ|брянськ|курщ|курськ|бєлгород|білгород|білорус|росі|ростов|воронеж|луганщ|донеччин|крим|тот|окупован|кордон/iu;
function courseSuccessor(state, payload, target, destination, at, claimed) {
  // «+1 на Y», «ще один», «новий» — канал прямо каже, що це інша ціль
  if (NEW_TARGET_RE.test(String(payload?.text || ''))) return null;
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
  for (const m of recallableMarkers(state)) {
    if (claimed.has(m.id) || !kindFits(m.kind, kind) || !m.destination) continue;
    if (topLevelTyped && threadLed(m, channel, at)) continue;
    // заходить з іншої області: лише ціль, що прийшла саме звідти («з Кіровоградщини» — та, що була на Кіровоградщині)
    // заходить з іншої області: не та ціль, яку цей канал уже двічі бачив над своїми пунктами (вона вже всередині)
    if (fromElsewhere && (m.history || []).filter((h) => String(h.source?.channelId ?? '') === channel).length >= 2) continue;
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
      if (km > 40) continue;
    }
    // зникла ціль поступається живій з подібним курсом: про живу канал писав щойно
    const score = km + (isDeleted(m) ? 15 : 0);
    if (km <= TRACKER_CONFIG.chainRadiusKm && score < bestKm) { best = m; bestKm = score; }
  }
  return best;
}

function blendSpeed(marker, measured) {
  if (!Number.isFinite(measured)) return marker.speedKmh;
  // Ковзне середнє: одне неточне повідомлення не кидає швидкість удвічі.
  return marker.speedMeasured ? marker.speedKmh * 0.5 + measured * 0.5 : measured;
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
    : measured != null ? blendSpeed(marker, measured) : (marker.speedKmh ?? defaultSpeed(marker));
  marker.speedKmh = clampSpeed(marker, speed);
  if (measured != null) marker.speedMeasured = true;
  const bearing = Number.isFinite(Number(explicitBearing))
    ? (Number(explicitBearing) + 360) % 360
    : previous && beyondNoise(previous, position, errKm) ? initialBearing(previous, position)
      : approxStart && haversineKm(approxStart, position) > 10 ? initialBearing(approxStart, position) : marker.bearing;
  if (Number.isFinite(bearing)) marker.bearing = bearing;
  // Ціль віддаляється від своєї точки X («на Глибочицю», а далі «Черняхів», «Вільськ», «Пулини») — X пройдено:
  // далі летить наступною точкою маршруту або за спостереженим рухом, а не назад до X.
  const dest = normalizePosition(marker.destination);
  const from = previous || approxStart;
  // «курсом на Брусилів», а далі «Коростишів» — точка вже за Брусиловом (по той бік від старту): X пройдено
  const beyond = dest && from && haversineKm(position, dest) > 5 && haversineKm(from, dest) > 5
    && angleDiff(initialBearing(from, dest), initialBearing(dest, position)) < 75;
  if (dest && from && !errKm && (beyond || (previous && haversineKm(position, dest) > haversineKm(previous, dest) + 5))) {
    const next = (marker.waypoints || []).find((w) => haversineKm(position, w) < haversineKm(from, w));
    marker.waypoints = next ? (marker.waypoints || []).slice(marker.waypoints.indexOf(next) + 1) : [];
    marker.destination = next || null;
    marker.passedDestAt = publishedAt;
    marker.targetPoint = next?.name || next?.label || null;
  }

  if (!previous || publishedAt > previous.at + 500) {
    marker.history = [...(marker.history || []), { ...position, at: publishedAt, source, ...(errKm ? { err: Math.round(errKm) } : {}) }].slice(-TRACKER_CONFIG.maxHistory);
  }
  marker.position = position;
  marker.t0 = publishedAt;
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
function futurePath(marker) {
  const dest = marker.destination ? normalizePosition(marker.destination) : null;
  if (!dest) return [];
  const rest = (marker.waypoints || []).map(normalizePosition).filter(Boolean);
  return [dest, ...rest];
}

/** Де ціль і куди дивиться через elapsedKm від бази, з урахуванням ламаного шляху й перельоту. */
function walk(marker, elapsedKm) {
  let from = { ...marker.position };
  let bearing = Number.isFinite(marker.bearing) ? marker.bearing : 0;
  let left = elapsedKm;
  const path = futurePath(marker);
  for (let i = 0; i < path.length; i += 1) {
    const point = path[i];
    const km = haversineKm(from, point);
    if (km < 0.05) continue;
    bearing = initialBearing(from, point);
    if (left <= km) return { pos: destinationPoint(from, bearing, left), bearing, remaining: path.slice(i) };
    left -= km;
    // на точці повороту курс — уздовж відрізка, яким ціль долетіла
    bearing = (initialBearing(point, from) + 180) % 360;
    from = point;
  }
  // Ракета чи КАБ на точці призначення — це ціль удару: далі не летить. Дрон може проскочити трохи далі.
  const cap = marker.kind === 'missile' || marker.kind === 'kab' ? 2 : Math.min(40, TRACKER_CONFIG.maxOvershootKm);
  const over = Math.min(cap, left);
  return { pos: over > 0 ? destinationPoint(from, bearing, over) : from, bearing, remaining: [] };
}

function headingFor(marker, now = null) {
  if (now != null && marker.position && marker.t0 && marker.speedKmh && !marker.estimated && futurePath(marker).length) {
    const elapsedKm = Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh;
    return walk(marker, elapsedKm).bearing;
  }
  if (marker.destination) {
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
  return Boolean(region && String(marker.region || '').toLowerCase().trim() === region);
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
    lastSeenAt: now,
    updatedAt: now,
    t0: now,
  };
  state.markers[markerId] = created;
  return created;
}

/** «Другий реактивний також тут», «обидва», «приєднався» — дві цілі злились в одну групу. */
const JOIN_RE = /(друг(ий|а)|обидва|обидві|обоє|також|теж|разом|приєдн|ще один тут|обидв)/iu;

function setCount(marker, target, payload, at, grown) {
  const before = marker.count || 1;
  if (isRegionalSource(payload) && REGION_SUMMARY_RE.test(String(payload.text || ''))) marker.count = parseCount(target.count);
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
  // Зведення обласного каналу («Наразі в області: 1 на Шевченкове, 1 на Барвінкове») — нові курси для всіх цілей разом.
  // Зіставляємо весь список одразу (найменша сумарна розбіжність), а не рядок за рядком: інакше перший рядок забирає чужу ціль.
  if (isRegionalSource(payload) && REGION_SUMMARY_RE.test(String(payload.text || ''))) {
    const region = String(payload.region || '').toLowerCase().trim();
    // і «1 на A», і «1 від X на Y» (over з місцем)
    const rows = targets.filter((t) => t && !t.target_id && !reserved.has(t) && !isClearStatus(t)
      && ((String(t.mode || '').toLowerCase() === 'course' && normalizePosition(t.destination_coordinates))
        || (String(t.mode || '').toLowerCase() === 'over' && normalizePosition(t.coordinates))));
    const pool = recallableMarkers(state).filter((m) => !claimed.has(m.id) && !isDeleted(m) && (m.destination || m.position)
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
          if (names.some((n) => labels.some((l) => sameName(n, l)))) return 0;
          const d = [];
          if (dest) { if (m.destination) d.push(haversineKm(m.destination, dest)); if (here) d.push(haversineKm(here, dest)); }
          if (pos) { if (here) d.push(haversineKm(here, pos)); if (m.destination) d.push(haversineKm(m.destination, pos)); }
          const km = d.length ? Math.min(...d) : Infinity;
          return km <= TRACKER_CONFIG.chainRadiusKm ? km : Infinity;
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
  for (const target of targets) {
    // Авіацію (тактичну/стратегічну) на мапі не показуємо.
    if (isAviation(target)) { logs.push(`aviation skipped: ${source}`); continue; }
    const targetId = candidateId(payload, target);
    let byId = targetId ? state.markers[targetId] || null : null;
    // Збиту/скасовану ціль не воскрешаємо; зникла за часом — та сама ціль, відроджуємо.
    if (byId && isDeleted(byId) && byId.deletedReason !== 'timeout') byId = null;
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
      byId = replyMarker(state, payload, target, targets.length, claimed, targets.indexOf(target));
      viaReply = Boolean(byId);
      if (byId) logs.push(`reply chain → ${byId.id}`);
    }
    const rawMode = String(target.mode || '').toLowerCase();
    if (rawMode === 'touch') {
      if (byId && !isDeleted(byId)) { noteMessage(byId, payload, target); byId.lastSeenAt = Math.max(byId.lastSeenAt || 0, at); logs.push(`thread continues ${byId.id}`); }
      continue;
    }
    const explicitPosition = normalizePosition(target.coordinates || target.position);
    const destination = normalizePosition(target.destination_coordinates || target.destination || target.target_point_coordinates);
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
        for (const marker of replied) ids.add(marker.id);
      }
      if (!ids.size && !(payload?.replyTo != null && !targetText(target))) {
        // Відповідь без місця на повідомлення, якого ми не відстежуємо, — невідомо, про яку ціль: нічого не гасимо.
        const matched = liveMarkers(state).filter((marker) => cancellationMatches(marker, target, payload));
        // Без місця — це «чисто» по області: гасимо лише якщо ціль одна, інакше незрозуміло, яку збили.
        if (targetText(target) || matched.length === 1 || /^(clear|lost)$/i.test(String(target?.status || '')) && /чисто|відбій/i.test(String(payload?.text || ''))) {
          for (const marker of matched) ids.add(marker.id);
        } else if (matched.length) logs.push(`cancellation ambiguous: ${matched.length} targets in region`);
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
      for (const id of ids) events.push(softDelete(state.markers[id], lost ? 'timeout' : 'cancelled', now));
      if (!ids.size) logs.push(`cancellation matched nothing: ${targetText(target) || source}`);
      continue;
    }

    const mode = rawMode || (explicitPosition ? 'over' : destination ? 'course' : 'unknown');
    const position = explicitPosition || normalizeRoute(target.route_coordinates)[0] || null;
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
        noteMessage(byId, payload);
        claimed.add(byId.id);
        continue;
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
      if (!marker && destination && !NEW_TARGET_RE.test(String(payload?.text || ''))) marker = sameCourseMarker(state, target, destination, at, claimed);
      // окремий пост з типом цілі в каналі, що веде цю ціль гілкою, — інша ціль
      if (marker && marker !== byId && isTopLevelTyped(payload) && threadLed(marker, String(payload.channelId ?? ''), at)) marker = null;
      // Той самий канал і інше (хоч і близьке) місто — це наступна ланка серії, не повтор.
      let chained = Boolean(marker && marker !== byId && marker.destination
        && String(marker.channelId ?? '') === String(payload.channelId ?? '')
        && haversineKm(marker.destination, destination) > 3);
      if (!marker && destination) {
        marker = courseSuccessor(state, payload, target, destination, at, claimed);
        chained = Boolean(marker);
      }
      if (!marker && destination) marker = regionalLeadFor(state, payload, target, destination, at, claimed);
      if (!marker && destination) {
        marker = crossChannelCourse(state, payload, target, destination, at, claimed);
        if (marker) { chained = true; logs.push(`cross-channel → ${marker.id}`); }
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
        }
      }
      // «Далі в район Ніжина», «Потім на X» — продовження цілі, яку вже ведуть, навіть якщо гілка обірвалась.
      if (!marker && destination && CONTINUE_RE.test(String(payload?.text || '').trim()) && !rowSaysNew(payload, targets.indexOf(target))) {
        const kind = kindOf(target);
        const region = String(target.region || payload.region || '').toLowerCase().trim();
        let bestKm = 150;
        for (const m of recallableMarkers(state)) {
          if (claimed.has(m.id) || !kindFits(m.kind, kind) || at - m.lastSeenAt > 12 * 60_000) continue;
          if (region && String(m.region || '').toLowerCase().trim() !== region) continue;
          const d = haversineKm(guessAt(m, at) || m.position, destination);
          if (d < bestKm) { marker = m; bestKm = d; }
        }
        if (marker) { chained = true; logs.push(`continues → ${marker.id}`); }
      }
      // «реактивний на Хрестителеве з Полтавської», коли гілка цього ж каналу щойно дала ціль над Хрестителевим —
      // канал підсумовує ту саму ціль (і уточнює тип), а не нову.
      if (!marker && destination && !NEW_TARGET_RE.test(String(payload?.text || ''))) {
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
      if (!marker && destination && !isRegionalSource(payload) && !NEW_TARGET_RE.test(String(payload?.text || ''))) {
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
      if (!marker) {
        if (!destination) { logs.push(`course without destination: ${source}`); continue; }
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
        const start = border || approachPoint(destination, course);
        if (border && !NEW_TARGET_RE.test(String(payload?.text || ''))) {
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
        // Група «×2», яку канал тепер розписав по рядках («1 від Оріхова на Тернувате / 1 південніше Оріхова на Тернувате»):
        // рядок відщеплює ціль від групи, яку вже взяв інший рядок цього ж поста, а не додає нову.
        const rowCount = parseCount(target.count);
        // у зведенні («Станом на…») кількості точні: зайвий рядок — нова ціль, а не частина групи з іншого рядка
        const inSummary = isRegionalSource(payload) && REGION_SUMMARY_RE.test(String(payload.text || ''));
        const group = inSummary ? null : [...claimed].map((id) => state.markers[id]).find((m) => m && !isDeleted(m) && kindFits(m.kind, kindOf(target))
          && (m.count || 1) > rowCount && m.destination && haversineKm(m.destination, destination) <= 15);
        const splitFrom = group ? { ...(guessAt(group, at) || group.position) } : null;
        marker = ensureMarker(state, payload, target, splitFrom || start, at);
        if (group) {
          group.count = (group.count || 1) - rowCount;
          group.updatedAt = now;
          events.push(event('marker:update', group));
          logs.push(`split ${group.id} → ${marker.id}`);
        }
        marker.estimated = false;
        marker.approx = true;
        marker.destination = { ...destination, label: target.target_point || target.targetPoint || null };
        marker.bearing = initialBearing(marker.position || start, destination);
        marker.speedKmh = clampSpeed(marker, Number(explicitSpeed) || defaultSpeed(marker));
        marker.waypoints = waypoints;
        marker.courseAt = at;
        noteMessage(marker, payload, target);
        claimed.add(marker.id);
        events.push(event('marker:create', marker));
        continue;
      }
      revive(marker, at);
      upgradeType(marker, target);
      if (chained && marker.destination && destination) {
        // Ціль долетіла до попереднього X і повернула на Y. Орієнтовну позицію підтягуємо до X:
        // канал пише новий курс, коли ціль уже там.
        const oldDest = normalizePosition(marker.destination);
        if (marker.approx && oldDest) {
          const here = positionAt(marker, at) || marker.position;
          if (haversineKm(here, oldDest) > 3) { marker.position = oldDest; marker.t0 = at; }
        }
        // Швидкість — з відстані між послідовними X за час між повідомленнями.
        if (oldDest && marker.prevDest && marker.courseAt && at > marker.courseAt) {
          const hours = (at - marker.courseAt) / 3_600_000;
          const measured = haversineKm(marker.prevDest, oldDest) / hours;
          const [lo, hi] = profileFor(marker);
          if (measured >= Math.max(30, lo * 0.15) && measured <= hi * 1.5) {
            marker.speedKmh = clampSpeed(marker, blendSpeed(marker, measured));
            marker.speedMeasured = true;
          }
        }
        marker.prevDest = oldDest;
        logs.push(`course chain ${marker.id}: ${marker.destination.label || '?'} → ${target.target_point || target.targetPoint || '?'}`);
      }
      // Ціль веде обласний канал: загальний канал не перебиває його курс, лише додає «куди далі».
      if (!isRegionalSource(payload) && regionalFresh(marker, at) && inLeadRegion(marker, target) && marker.destination && destination) {
        const dest = normalizePosition(marker.destination);
        const here = positionAt(marker, at) || marker.position;
        const further = dest && here && haversineKm(dest, destination) > 5 && haversineKm(here, destination) > haversineKm(here, dest);
        if (further && !(marker.waypoints || []).some((w) => haversineKm(w, destination) < 5)) {
          marker.waypoints = [...(marker.waypoints || []), { ...destination, name: target.target_point || null }].slice(0, 8);
          logs.push(`regional lead ${marker.id}: +waypoint ${target.target_point || '?'}`);
        } else logs.push(`regional lead ${marker.id}: national course ignored`);
        revive(marker, at);
        marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
        marker.updatedAt = now;
        noteMessage(marker, payload, target);
        claimed.add(marker.id);
        events.push(event('marker:update', marker));
        continue;
      }
      // Ціль уже на мапі: переносимо базу в її розрахункову позицію на момент
      // повідомлення, щоб новий курс починався звідти, а не з давнього фіксу.
      if (!marker.estimated && at > (marker.t0 || 0)) {
        const here = positionAt(marker, at);
        if (here) { marker.position = here; marker.t0 = at; }
      }
      marker.destination = destination
        ? { ...destination, label: target.target_point || target.targetPoint || null }
        : marker.destination;
      marker.bearing = Number.isFinite(Number(explicitBearing))
        ? (Number(explicitBearing) + 360) % 360
        : marker.position ? initialBearing(marker.position, destination || marker.position) : marker.bearing;
      const wantedSpeed = Number(explicitSpeed);
      marker.speedKmh = clampSpeed(marker, Number.isFinite(wantedSpeed) && wantedSpeed > 0 ? wantedSpeed : marker.speedKmh || defaultSpeed(marker));
      marker.lastSeenAt = Math.max(marker.lastSeenAt || 0, at);
      marker.updatedAt = now;
      marker.status = 'active';
      marker.targetPoint = target.target_point || target.targetPoint || marker.targetPoint;
      marker.directionText = target.direction || marker.directionText;
      setCount(marker, target, payload, at, grown);
      if (destination) { marker.waypoints = waypoints; marker.courseAt = at; }
      markSource(marker, payload, at);
      if (!target.map_snapshot) marker.textAt = at;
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
      }
      applyFix(marker, position, at, fixSource, explicitSpeed, explicitBearing, errKm);
      noteMessage(marker, payload, target);
      events.push(event('marker:create', marker));
    } else {
      const last = marker.history?.at(-1);
      if (last && at < last.at - 500) {
        // повідомлення старше за останній фікс (затримка в черзі) — позицію не відкочуємо
        logs.push(`stale fix ignored for ${marker.id}: ${source}`);
        continue;
      }
      upgradeType(marker, target);
      const textFresh = marker.textAt && at - marker.textAt < TRACKER_CONFIG.snapshotTextGraceMs;
      const fromMap = target.map_snapshot || target.position_source === 'map';
      const followOnly = (fromMap && textFresh) || (!isRegionalSource(payload) && regionalFresh(marker, at) && inLeadRegion(marker, target));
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
        if (fromMap && !marker.destination && here && haversineKm(here, position) > 8) {
          marker.bearing = initialBearing(here, position);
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
      marker.destination = { ...destination, label: target.target_point || target.targetPoint || null };
      marker.targetPoint = target.target_point || target.targetPoint || marker.targetPoint;
      marker.waypoints = waypoints;
      marker.courseAt = at;
    } else if (target.target_point || target.targetPoint) {
      const text = target.target_point || target.targetPoint;
      marker.targetPoint = text;
    }
    if (!keepLead) marker.location = target.location_name || target.location || marker.location || null;
    marker.region = target.region || payload.region || marker.region || null;
    marker.directionText = target.direction || marker.directionText || null;
    setCount(marker, target, payload, at, grown);
    markSource(marker, payload, at);
    marker.channelId = payload.channelId ?? marker.channelId;
    // ціль, яку востаннє бачили лише на загальній карті каналу, належить його «знімку»
    if (target.map_snapshot) { marker.snapshotOf = String(payload.channelId ?? ''); marker.snapshotMiss = 0; }
    else marker.textAt = at;
    marker.updatedAt = now;
  }

  // «Другий реактивний також тут, 2 на Високогірне»: група виросла, бо до неї долучилася інша ціль того ж каналу —
  // ту іншу прибираємо, інакше на мапі одна й та сама ціль двічі.
  if (grown.length && isRegionalSource(payload) && JOIN_RE.test(String(payload.text || ''))) {
    for (const { marker, by } of grown) {
      const here = guessAt(marker, at) || marker.position;
      if (!here) continue;
      const others = Object.values(state.markers)
        .filter((m) => m.id !== marker.id && !isDeleted(m) && !claimed.has(m.id) && m.kind === marker.kind
          && String(m.region || '') === String(marker.region || '') && (guessAt(m, at) || m.position))
        .map((m) => ({ m, km: haversineKm(here, guessAt(m, at) || m.position) }))
        .filter((x) => x.km <= 40)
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
  if (isRegionalSource(payload) && REGION_SUMMARY_RE.test(String(payload.text || '')) && !/не відстежу|інші|решта/iu.test(String(payload.text || ''))
    && claimed.size) {
    const region = String(payload.region || '').toLowerCase().trim();
    for (const m of liveMarkers(state)) {
      if (claimed.has(m.id) || String(m.region || '').toLowerCase().trim() !== region) continue;
      // щойно писав про ціль ІНШИЙ обласний канал — не чіпаємо (загальний канал обласному зведенню не указ); попереднє зведення цього ж каналу (щохвилини) — не захист
      const lastRef = String((m.messages || []).at(-1) || '');
      const byThisChannel = lastRef.startsWith(`${payload.channelId ?? ''}:`);
      if (!['jet', 'uav', 'other'].includes(m.kind) || (!byThisChannel && at - (m.regionalAt || 0) < 90_000)) continue;
      // «Вилетів на Київщину» — ціль уже в іншій області: обласне зведення її не перелічує, але вона летить
      const goneTo = String(m.destination?.label || '');
      if (OBLAST_DEST_RE.test(goneTo) && canonicalOblast(goneTo) !== region) continue;
      logs.push(`summary: ${m.id} not listed`);
      events.push(softDelete(m, 'timeout', now));
    }
  }

  // Подія знімається на півдорозі (до курсу, місця, кількості) — шлемо клієнтам підсумковий стан цілі.
  for (const e of events) if (e.marker?.id && state.markers[e.marker.id] && e.type !== 'marker:delete') e.marker = structuredClone(state.markers[e.marker.id]);
  return { state, events, logs, nextAlarmAt: nextAlarm(state, now) };
}

export function processAlarm(inputState, now = Date.now()) {
  const state = structuredClone(inputState || createState()), events = [];
  for (const marker of Object.values(state.markers)) {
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

function futurePathFrom(marker, now) {
  if (marker.estimated || !marker.position || !marker.t0 || !marker.speedKmh) return futurePath(marker);
  const elapsedKm = Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh;
  return walk(marker, elapsedKm).remaining.map((p) => ({ lat: p.lat, lon: p.lon }));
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
        bearing: headingFor(marker, now),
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
    .filter((m) => !wanted || String(m.channelId ?? '') === wanted || (m.history || []).some((h) => String(h.source?.channelId ?? '') === wanted))
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .slice(0, limit);
  return list.map((m) => ({
    id: m.id,
    type: m.type,
    kind: m.kind,
    status: m.status,
    count: m.count || 1,
    position: m.position,
    route: (m.history || []).slice(-6),
    location: m.location,
    region: m.region,
    targetPoint: m.targetPoint,
    directionText: m.directionText,
    messages: (m.messages || []).slice(-6),
    speedKmh: m.speedKmh,
    bearing: m.bearing,
    ageSec: Math.round((now - m.lastSeenAt) / 1000),
    lastSeenAt: m.lastSeenAt,
  }));
}

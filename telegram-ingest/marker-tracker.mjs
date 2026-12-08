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
  stale: Object.freeze({
    uav: Object.freeze({ lostAfterMs: 12 * 60_000, deleteAfterMs: 25 * 60_000 }),
    jet: Object.freeze({ lostAfterMs: 10 * 60_000, deleteAfterMs: 20 * 60_000 }),
    missile: Object.freeze({ lostAfterMs: 6 * 60_000, deleteAfterMs: 12 * 60_000 }),
    kab: Object.freeze({ lostAfterMs: 15 * 60_000, deleteAfterMs: 30 * 60_000 }),
    other: Object.freeze({ lostAfterMs: 12 * 60_000, deleteAfterMs: 25 * 60_000 }),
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
  if (/реактив|jet/.test(s)) return 'jetuav';
  if (/розвід|recon|орлан|zala|supercam|мерлін|merlin|лел[еє]к/.test(s)) return 'recon';
  if (/бандерол|banderol|с[- ]?8000/.test(s)) return 'band';
  if (/баліст|баллист|іскандер|искандер|кинжал|кінжал|циркон|кн-?2[34]/.test(s)) return 'ball';
  if (/каб|kab|авіабомб|фаб|умпк/.test(s)) return 'kab';
  if (/х[- ]?101|kh[- ]?101|х[- ]?555|х[- ]?55\b|калібр|kalibr|крилат|крилата|ракет|missile/.test(s)) return 'x101';
  if (/шахед|shahed|герань|geran|мопед|дрон|бпла|uav/.test(s)) return 'shahed';
  return 'other';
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
  return [marker.location, marker.targetPoint, marker.destination?.label, ...(marker.routeText || [])]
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
  return Math.round(Math.min(max, Math.max(min, value)));
}
function defaultSpeed(marker) { return DEFAULT_SPEED[typeKey(marker)] ?? DEFAULT_SPEED.other; }

function event(type, marker) { return { type, marker: structuredClone(marker) }; }

/** Повідомлення, з яких зібрана ціль: щоб відповідь «Впав💥» знайшла саме її. */
function noteMessage(marker, payload) {
  if (payload?.id == null) return;
  const ref = `${payload.channelId ?? ''}:${payload.id}`;
  marker.messages = [...(marker.messages || []).filter((m) => m !== ref), ref].slice(-12);
}
function markersForReply(state, payload) {
  const parent = payload?.replyTo ?? payload?.parentId;
  if (parent == null) return [];
  const ref = `${payload.channelId ?? ''}:${parent}`;
  return Object.values(state.markers).filter((m) => (m.messages || []).includes(ref));
}
function nextAlarm(state, now) {
  const times = Object.values(state.markers).flatMap((m) => {
    const c = staleConfig(m);
    const seen = new Date(m.lastSeenAt).getTime();
    return [seen + c.lostAfterMs, seen + c.deleteAfterMs];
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

function mergeCandidate(state, target, position) {
  const kind = kindOf(target);
  const at = position || null;
  if (!at) return null;
  return Object.values(state.markers).find((m) => m.kind === kind
    && !m.estimated
    && haversineKm(m.position, at) <= TRACKER_CONFIG.mergeRadiusKm
    && m.status !== 'deleted') || null;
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
function sameCourseMarker(state, target, destination, at) {
  const kind = kindOf(target);
  return Object.values(state.markers).find((m) => m.kind === kind
    && m.destination
    && haversineKm(m.destination, destination) <= 15
    && at - m.lastSeenAt <= 20 * 60_000) || null;
}

function speedFrom(previous, position, publishedAt, marker) {
  if (!previous || !previous.at) return null;
  const hours = (publishedAt - previous.at) / 3_600_000;
  if (!(hours > 0)) return null;
  const distance = haversineKm(previous, position);
  if (distance < 0.05) return null;
  const candidate = distance / hours;
  return candidate <= TRACKER_CONFIG.maxSegmentSpeedKmh ? candidate : null;
}

function applyFix(marker, position, publishedAt, source, explicitSpeed, explicitBearing) {
  // Орієнтовна позиція не годиться для виміру швидкості — перший справжній фікс стає базою.
  if (marker.approx) marker.history = [];
  const previous = marker.history.at(-1);
  if (previous && publishedAt <= previous.at + 500) {
    // та сама секунда — не плодимо дублі точок, але освіжаємо час
    marker.lastSeenAt = Math.max(marker.lastSeenAt, publishedAt);
    marker.updatedAt = publishedAt;
  }
  const measured = speedFrom(previous, position, publishedAt, marker);
  const wanted = Number(explicitSpeed);
  const speed = Number.isFinite(wanted) && wanted > 0 ? wanted : (measured ?? marker.speedKmh ?? defaultSpeed(marker));
  marker.speedKmh = clampSpeed(marker, speed);
  const bearing = Number.isFinite(Number(explicitBearing))
    ? (Number(explicitBearing) + 360) % 360
    : previous ? initialBearing(previous, position) : marker.bearing;
  if (Number.isFinite(bearing)) marker.bearing = bearing;

  if (!previous || publishedAt > previous.at + 500) {
    marker.history = [...(marker.history || []), { ...position, at: publishedAt, source }].slice(-TRACKER_CONFIG.maxHistory);
  }
  marker.position = position;
  marker.t0 = publishedAt;
  marker.lastSeenAt = publishedAt;
  marker.updatedAt = publishedAt;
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

function headingFor(marker) {
  if (marker.destination) {
    const dest = normalizePosition(marker.destination);
    if (dest && marker.position) return initialBearing(marker.position, dest);
  }
  return marker.bearing || 0;
}

export function positionAt(marker, now = Date.now()) {
  if (!marker?.position) return null;
  if (marker.estimated || !marker.t0 || !marker.speedKmh) return { ...marker.position };
  // Без точки призначення й без виміряного курсу напрямку не знаємо — ціль стоїть.
  if (!marker.destination && !Number.isFinite(marker.bearing)) return { ...marker.position };
  const elapsedKm = Math.max(0, (now - marker.t0) / 3_600_000) * marker.speedKmh;
  if (!elapsedKm) return { ...marker.position };
  const bearing = headingFor(marker);
  const toDest = distanceToDestination(marker, marker.position);
  if (toDest && elapsedKm <= toDest.km) {
    // ціль ще не долетіла до точки призначення — ведемо по відрізку
    return destinationPoint(marker.position, initialBearing(marker.position, toDest.dest), elapsedKm);
  }
  const base = toDest ? toDest.dest : marker.position;
  const overshootKm = Math.min(TRACKER_CONFIG.maxOvershootKm, toDest ? elapsedKm - toDest.km : elapsedKm);
  return destinationPoint(base, bearing, overshootKm);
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

  for (const target of targets) {
    // Авіацію (тактичну/стратегічну) на мапі не показуємо.
    if (isAviation(target)) { logs.push(`aviation skipped: ${source}`); continue; }
    const targetId = candidateId(payload, target);
    const byId = targetId ? state.markers[targetId] : null;
    const rawMode = String(target.mode || '').toLowerCase();
    const explicitPosition = normalizePosition(target.coordinates || target.position);
    const destination = normalizePosition(target.destination_coordinates || target.destination || target.target_point_coordinates);
    const explicitSpeed = target.speed_kmh ?? target.speedKmh;
    const explicitBearing = target.course_deg ?? target.courseDeg ?? target.bearing;

    if (isClearStatus(target)) {
      const ids = new Set();
      if (byId) ids.add(byId.id);
      // «Впав💥» у відповідь на повідомлення — гасимо ціль, створену тим повідомленням.
      if (!ids.size) for (const marker of markersForReply(state, payload)) ids.add(marker.id);
      if (!ids.size) {
        for (const marker of Object.values(state.markers)) {
          if (cancellationMatches(marker, target, payload)) ids.add(marker.id);
        }
      }
      const downStatus = /^(down|hit|explosion)$|впав|збит|знищ|вибух|мінус/i.test(String(target?.status || ''));
      if (!ids.size && downStatus && !targetText(target) && !(target?.region || payload?.region)) {
        // Ні місця, ні області, ні відповіді: якщо в каналі лише одна свіжа ціль — це вона.
        const recent = Object.values(state.markers).filter((m) => String(m.channelId ?? '') === String(payload.channelId ?? '')
          && at - m.lastSeenAt <= 15 * 60_000);
        if (recent.length === 1) ids.add(recent[0].id);
      }
      for (const id of ids) {
        delete state.markers[id];
        events.push({ type: 'marker:delete', id, reason: 'cancelled' });
      }
      if (!ids.size) logs.push(`cancellation matched nothing: ${targetText(target) || source}`);
      continue;
    }

    const mode = rawMode || (explicitPosition ? 'over' : destination ? 'course' : 'unknown');
    const position = explicitPosition || normalizeRoute(target.route_coordinates)[0] || null;
    let marker = byId || (position ? mergeCandidate(state, target, position) : null);

    if (mode === 'course' && !position) {
      if (!marker && destination) marker = sameCourseMarker(state, target, destination, at);
      if (!marker) {
        if (!destination) { logs.push(`course without destination: ${source}`); continue; }
        // Канали здебільшого пишуть лише «курс на X». Поточного місця не знаємо,
        // тож ставимо ціль на підльоті до X (по курсу з повідомлення або з
        // найближчого напрямку заходу) і ведемо до X. approx=true — позиція орієнтовна.
        const from = normalizePosition(target.from_coordinates);
        // «з Брянщини» — заходить з того боку: курс від краю до міста.
        const course = Number.isFinite(Number(explicitBearing)) ? (Number(explicitBearing) + 360) % 360
          : from && haversineKm(from, destination) > 5 ? initialBearing(from, destination) : null;
        const start = approachPoint(destination, course);
        marker = ensureMarker(state, payload, target, start, at);
        marker.estimated = false;
        marker.approx = true;
        marker.destination = { ...destination, label: target.target_point || target.targetPoint || null };
        marker.bearing = initialBearing(start, destination);
        marker.speedKmh = clampSpeed(marker, Number(explicitSpeed) || defaultSpeed(marker));
        noteMessage(marker, payload);
        events.push(event('marker:create', marker));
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
      marker.count = Math.max(marker.count || 1, parseCount(target.count));
      noteMessage(marker, payload);
      events.push(event('marker:update', marker));
      continue;
    }

    if (!position) { logs.push(`target without explicit coordinates: ${source}`); continue; }

    const fixSource = { channelId: payload.channelId, messageId: payload.id, chat: payload.chat };
    if (!marker) {
      marker = ensureMarker(state, payload, target, position, at);
      applyFix(marker, position, at, fixSource, explicitSpeed, explicitBearing);
      noteMessage(marker, payload);
      events.push(event('marker:create', marker));
    } else {
      const last = marker.history?.at(-1);
      if (last && at < last.at - 500) {
        // повідомлення старше за останній фікс (затримка в черзі) — позицію не відкочуємо
        logs.push(`stale fix ignored for ${marker.id}: ${source}`);
        continue;
      }
      applyFix(marker, position, at, fixSource, explicitSpeed, explicitBearing);
      noteMessage(marker, payload);
      events.push(event('marker:update', marker));
    }

    const route = normalizeRoute(target.route_coordinates);
    if (route.length > 1) {
      // проміжні точки маршруту з повідомлення — у шлейф, без зміни поточної позиції
      const points = route.slice(0, -1).map((p) => ({ ...p, at, source: 'route' }));
      marker.history = [...points, ...marker.history].slice(-TRACKER_CONFIG.maxHistory);
      marker.routeText = (target.route || []).slice(0, 12);
    }
    if (destination) marker.destination = { ...destination, label: target.target_point || target.targetPoint || null };
    else if (target.target_point || target.targetPoint) {
      const text = target.target_point || target.targetPoint;
      marker.targetPoint = text;
    }
    marker.location = target.location_name || target.location || marker.location || null;
    marker.region = target.region || payload.region || marker.region || null;
    marker.directionText = target.direction || marker.directionText || null;
    marker.count = Math.max(marker.count || 1, parseCount(target.count));
    marker.channelId = payload.channelId ?? marker.channelId;
    marker.updatedAt = now;
  }

  return { state, events, logs, nextAlarmAt: nextAlarm(state, now) };
}

export function processAlarm(inputState, now = Date.now()) {
  const state = structuredClone(inputState || createState()), events = [];
  for (const marker of Object.values(state.markers)) {
    const age = now - marker.lastSeenAt, c = staleConfig(marker);
    const lifeMs = (marker.lifeMin || TRACKER_CONFIG.defaultLifeMin) * 60_000;
    if (age >= c.deleteAfterMs || now - marker.createdAt >= lifeMs + c.deleteAfterMs) {
      delete state.markers[marker.id];
      events.push({ type: 'marker:delete', id: marker.id, reason: 'timeout' });
    } else if (age >= c.lostAfterMs && marker.status === 'active') {
      marker.status = 'lost';
      events.push(event('marker:update', marker));
    }
  }
  return { state, events, nextAlarmAt: nextAlarm(state, now) };
}

export function serializeMarkers(state, now = Date.now()) {
  return Object.values(state?.markers || {})
    .filter((m) => m.status !== 'deleted')
    .map((marker) => {
      const pos = positionAt(marker, now) || marker.position;
      return {
        ...structuredClone(marker),
        pos,
        route: (marker.history || []).slice(-12),
        bearing: headingFor(marker),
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
    speedKmh: m.speedKmh,
    bearing: m.bearing,
    ageSec: Math.round((now - m.lastSeenAt) / 1000),
    lastSeenAt: m.lastSeenAt,
  }));
}

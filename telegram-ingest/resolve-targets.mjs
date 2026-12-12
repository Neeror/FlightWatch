/**
 * Перетворення відповіді ШІ на цілі з координатами для Worker.
 *
 * Джерела позиції, за пріоритетом:
 *   1. назва місця з тексту/підпису (довідник) — точно;
 *   2. точка на карті-картинці, прив'язаній за підписаними містами — ±10–20 км;
 *   3. лише курс на місто — сервер сам поставить ціль на підльоті.
 * Курс: стрілка на карті → course_deg; «з Брянщини» → напрямок заходу.
 * route з ШІ — майбутні точки ПІСЛЯ target_point → waypoints_coordinates.
 */
import fs from 'node:fs';
import { findLocation, regionCentroid } from './gazetteer.mjs';
import { findLandmark as curatedLandmark } from './city-landmarks.mjs';
import { findCityDistrict, findOsmPlace, findOsmNamesakes } from './osm-places.mjs';

// Район обласного центру: спершу вручну перевірені, далі мікрорайони з OpenStreetMap
const findLandmark = (name, region) => curatedLandmark(name, region) || findCityDistrict(name, region);
import { NEW_TARGET_RE, parentIsSummary, kindOfTarget } from './marker-tracker.mjs';
import { georeference, imageSize, bearingDeg, validXY } from './map-georef.mjs';
import { directionPoint, canonicalRegion, cardinalCourse } from './directions.mjs';
import { isDeepEnemyArea, nationalMapReject } from './occupied.mjs';
import { mapIgnoresOccupied, mapArrowIsTrail } from './channel-profiles.mjs';

const R = 6371;
const toRad = (n) => n * Math.PI / 180;
export function distanceKm(a, b) {
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function isCancelledTarget(target) {
  return Boolean(target?.is_cancelled || target?.isCancelled)
    || /^(clear|hit|down|explosion)$/i.test(String(target?.status || ''))
    || /відбій|чисто|збит|знищ|уражен|впав|вибух|чули|мінус|не підтверд|зникл/i.test(String(target?.status || ''));
}

export function modeOf(target) {
  const mode = String(target?.mode || '').toLowerCase();
  if (isCancelledTarget(target)) return 'clear';
  const hasDest = Boolean(target?.target_point || target?.targetPoint);
  const hasPlace = Boolean(target?.location_name || target?.location || validXY(target?.map));
  // «курс» без міста призначення, але з місцем — ціль над місцем, що летить за course_deg.
  if (mode === 'course' && !hasDest && hasPlace) return 'over';
  if (mode === 'over' || mode === 'course' || mode === 'clear') return mode;
  if (hasDest) return hasPlace ? 'over' : 'course';
  return hasPlace ? 'over' : 'unknown';
}

/** Ціль, на повідомлення про яку відповідає цей пост (гілка відповідей обласного каналу). */
function replyPrevious(context, payload, target = null) {
  if (payload?.replyTo == null || NEW_TARGET_RE.test(String(payload?.text || '')) || parentIsSummary(payload)) return null;
  // З батьківського поста вийшло кілька цілей (карта, зведення) — невідомо, про яку відповідь.
  const kind = target ? kindOfTarget(target) : 'other';
  // батько без цілі (службове повідомлення посеред гілки) — шукаємо за предками гілки
  const refs = [payload.replyTo, ...(Array.isArray(payload.threadIds) ? payload.threadIds : [])].map((id) => `${payload.channelId ?? ''}:${id}`);
  const ref = refs.find((r) => context.some((m) => (m.messages || []).includes(r))) || refs[0];
  const found = context.filter((m) => (m.messages || []).includes(ref) && (!m.kind || m.kind === kind || (m.kind !== 'kab' && kind !== 'kab' && (m.kind === 'other' || kind === 'other'))));
  return found.length === 1 ? found[0] : null;
}

function pickPrevious(context, target) {
  const id = target?.target_id ?? target?.targetId;
  if (id) {
    const exact = context.find((marker) => marker.id === id);
    if (exact) return exact;
  }
  const name = String(target?.location_name || '').toLowerCase();
  if (name) {
    // лише ціль того ж виду: «КАБи повз Розумівку» — не реактивний, що стоїть біля Розумівки
    const kind = kindOfTarget(target);
    const fits = (m) => !m.kind || m.kind === kind || (m.kind !== 'kab' && kind !== 'kab' && (m.kind === 'other' || kind === 'other'));
    const byName = context.find((marker) => fits(marker) && String(marker.location || marker.targetPoint || '').toLowerCase() === name);
    if (byName) return byName;
  }
  return null;
}

/** Усі можливі координати підпису: з областю каналу, по країні, і варіанти неоднозначної назви. */
function refCandidates(name, region, locate) {
  const out = [];
  const push = (lat, lon) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (!out.some((c) => distanceKm(c, { lat, lon }) < 3)) out.push({ lat, lon });
  };
  for (const found of [locate(name, region), region ? locate(name, null) : null]) {
    if (!found) continue;
    if (found.ok) push(found.coordinates.lat, found.coordinates.lon);
    else for (const v of (found.variants || []).slice(0, 8)) push(v.coords?.[0], v.coords?.[1]);
  }
  return out;
}

/**
 * Карта часто охоплює кілька областей, тож область каналу не мусить вирішувати, яке
 * з однойменних сіл мається на увазі. Спершу прив'язка за однозначними підписами,
 * потім неоднозначні беремо ті, що лягають на цю прив'язку.
 */
function georefWithCandidates(rawRefs, size, region, locate) {
  const refs = rawRefs.filter((r) => r?.name && validXY(r)).map((r) => ({ ...r, cands: refCandidates(r.name, region, locate) }))
    .filter((r) => r.cands.length);
  const unique = refs.filter((r) => r.cands.length === 1).map((r) => ({ ...r, ...r.cands[0] }));
  let fit = unique.length >= 3 ? georeference(unique, size) : { ok: false };
  if (fit.ok && refs.length > unique.length) {
    const tol = Math.max(25, 3 * fit.errorKm);
    const chosen = refs.map((r) => {
      if (r.cands.length === 1) return { ...r, ...r.cands[0] };
      const guess = fit.toLatLon(r);
      const best = r.cands.map((c) => ({ c, d: distanceKm(c, guess) })).sort((a, b) => a.d - b.d)[0];
      return best && best.d <= tol ? { ...r, ...best.c } : null;
    }).filter(Boolean);
    const refit = georeference(chosen, size);
    if (refit.ok) fit = refit;
  }
  if (!fit.ok) fit = georeference(refs.map((r) => ({ ...r, ...r.cands[0] })), size);
  return fit;
}

/** Прив'язка кожної карти з відповіді ШІ: image → georef. */
export function buildGeorefs(analysis, { region = null, readFile = fs.readFileSync, locate = findLocation } = {}) {
  const out = new Map();
  const files = analysis?.imageFiles || [];
  for (const map of analysis?.maps || []) {
    const index = Number(map?.image ?? 0);
    if (String(map?.kind || 'targets') !== 'targets') { out.set(index, { ok: false, reason: `kind:${map?.kind}` }); continue; }
    let size = null;
    try { if (files[index]) size = imageSize(readFile(files[index])); } catch {}
    const ref = georefWithCandidates(map.refs || [], size, region, locate);
    if (ref?.ok) ref.aspect = size?.width && size?.height ? size.width / size.height : 1;
    out.set(index, ref);
  }
  return out;
}

/**
 * analysis — відповідь ШІ; context — активні цілі з Worker; resolveName(name, target, near) — async.
 * Повертає масив цілей для POST /ingest.
 */
/**
 * Курс зі стрілки — надійний. Курс лише з повороту іконки ШІ читає нестабільно (між прогонами
 * та сама іконка дає 100° і 315°), тому він іде тільки на малювання, не в рух: ціль стоїть,
 * доки наступна точка не дасть виміряний курс.
 */
function setMapCourse(target, course, iconOnly) {
  // ніс іконки на карті — це і є напрямок польоту (користувач 12.12: «з карти курс є, а пише курс невідомий»)
  if (iconOnly) target.icon_course_deg = course;
  target.course_deg = course;
}

const OBLAST_WORD = /(щин|област|обл\.?$)/iu;
const FAR_KM = 130;

/**
 * Геокодер з урахуванням каналу:
 *  - «Тополя», «Шевчик», «Вантовий» — орієнтир міста області (раніше за села-тезки поруч із містом);
 *  - «на Полтавщину» — центр області (лише як курс, не як позиція);
 *  - регіональний канал: село-тезка з іншої області далі ніж за 130 км від центру області — хибний збіг, відкидаємо.
 */
/** Пункт — центр своєї громади («Черняхівська селищна громада» для Черняхова). */
function isCommunityCentre(entry) {
  const base = String(entry?.base || entry?.name || '').toLowerCase().replace(/\(.*$/u, '').trim();
  const community = String(entry?.community || '').toLowerCase().trim();
  // «Кринички» → «Криничанська»: основа міняється в прикметнику — порівнюємо без двох останніх літер
  return Boolean(base && community && community.startsWith(base.slice(0, Math.max(4, base.length - (base.length >= 7 ? 2 : 1)))));
}

export function channelAwareResolver(resolveName, channelRegion, context = []) {
  const centre = channelRegion ? regionCentroid(channelRegion) : null;
  // Де зараз і куди летять живі цілі: «→Білики» (Полтавщина) — то селище біля Кобеляк, куди летить ціль,
  // а не однойменне село під Лубнами
  const livePoints = (Array.isArray(context) ? context : []).flatMap((m) => [m?.position, m?.destination])
    .filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon));
  const closestLive = (p) => livePoints.reduce((d, q) => Math.min(d, distanceKm(p, q)), Infinity);
  return async function resolve(name, target, near, { asDestination = false, trusted = true } = {}) {
    const region = target?.region || null;
    const regions = [...new Set([region, channelRegion].filter(Boolean))];
    const nearCity = (r) => {
      const c = findLandmark('Центр', r)?.coordinates;
      return !near || !c || distanceKm(near, c) <= 80;
    };
    let farLandmark = null;
    for (const r of regions) {
      const hit = findLandmark(name, r);
      if (hit && nearCity(r)) return hit;
      if (hit && !farLandmark) farLandmark = hit;
    }
    if (OBLAST_WORD.test(String(name))) {
      const oblast = canonicalRegion(name);
      const c = oblast ? regionCentroid(oblast) : null;
      if (c && asDestination) return { ok: true, coordinates: { lat: c.lat, lon: c.lon }, matchedName: oblast, method: 'oblast' };
      if (c) return { ok: false, reason: 'oblast-not-a-point', name };
    }
    // «над брянською», «з Курщини», «Білорусь» — ще за кордоном: не точка на мапі
    if (directionPoint(name) && !OBLAST_WORD.test(String(name)) || /брянщ|брянськ|курщ|курськ|бєлгород|білгород|білорус|(^|\s)росі[яїю]/iu.test(String(name))) {
      return { ok: false, reason: 'abroad', name };
    }
    const found = await resolveName(name, target, near);
    // Довідник знає однойменне село області, але далеко від цілі, а OpenStreetMap — поруч з нею («Підгірне» біля Новосолоного,
    // а не на півдні області): беремо те, що поруч.
    // лише від надійного якоря (попереднє місце цієї ж цілі, карта): випадкова ціль каналу — не підказка («Лука» біля Києва)
    if (trusted && found?.ok && near && !(found.entry && isCommunityCentre(found.entry) && distanceKm(near, found.coordinates) <= 80) && !['landmark', 'major-city', 'regional-verified'].includes(found.method) && distanceKm(near, found.coordinates) > 25) {
      // двоє однойменних сіл в області (Осьмаки біля Мени й під Сосницею): поруч із ціллю — те, про яке канал
      const osmNear = findOsmPlace(name, regions, near, { exact: true });
      const far = distanceKm(near, found.coordinates);
      if (osmNear && distanceKm(near, osmNear.coordinates) <= 40 && (far > 80 || distanceKm(near, osmNear.coordinates) * 2 < far)) return osmNear;
    }
    // Без надійного якоря: однойменні пункти області — той, біля якого вже летить жива ціль (≤40 км), а знайдений далеко (>80 км)
    // Перевірений пункт області (регіональний довідник) — лише коли тезка просто біля живої цілі (≤15 км), а він сам за 40+ км:
    // «1 Михайлівка 1 Річне» за ціллю біля Підпорожнянки — Михайлівка під Запоріжжям, а не на ТОТ
    if (found?.ok && livePoints.length && found.method === 'regional-verified' && closestLive(found.coordinates) > 40) {
      const twin = findOsmNamesakes(name, regions).filter((t) => distanceKm(t.coordinates, found.coordinates) > 20)
        .map((t) => ({ t, d: closestLive(t.coordinates) })).sort((a, b) => a.d - b.d)[0];
      if (twin && twin.d <= 15) return twin.t;
    }
    if (found?.ok && livePoints.length && !['landmark', 'major-city', 'regional-verified'].includes(found.method) && closestLive(found.coordinates) > 50) {
      // (або ближче, 50–80 км, коли тезка зовсім поруч з ціллю, ≤20 км: «Юрківка» біля Текучі, а не під Звенигородкою)
      const far = closestLive(found.coordinates);
      const twins = findOsmNamesakes(name, regions).filter((t) => distanceKm(t.coordinates, found.coordinates) > 20);
      const best = twins.map((t) => ({ t, d: closestLive(t.coordinates) })).sort((a, b) => a.d - b.d)[0];
      if (best && (far > 80 ? best.d <= 40 : best.d <= 20)) return best.t;
    }
    // Ціль-«якір» далеко від міста, але назва — і район міста, і село: беремо ближче до якоря.
    // Якір буває хибним (сусідня область, попередня помилка) — тож лише порівняння, не заборона.
    if (farLandmark && (!found?.ok || distanceKm(near, farLandmark.coordinates) <= distanceKm(near, found.coordinates) + 15)) return farLandmark;
    if (found?.ok && centre && found.method !== 'major-city' && found.method !== 'landmark') {
      const entryRegion = found.entry?.region || null;
      const inScope = entryRegion && regions.includes(canonicalRegion(entryRegion));
      if (!inScope && distanceKm(found.coordinates, centre) > FAR_KM) {
        // однойменне місце в іншій області — спершу район/мікрорайон міста каналу («Соцмісто», «Півколо»)
        for (const r of regions) { const hit = findLandmark(name, r); if (hit) return hit; }
        // село області каналу, якого немає в загальному довіднику («Росішки», «Богуслав» на Дніпропетровщині) — з OpenStreetMap
        const osm = findOsmPlace(name, regions, near);
        if (osm) return osm;
        return { ok: false, reason: 'far-from-channel', name, variants: [found.entry].filter(Boolean) };
      }
    }
    // «1 на Черняхів» у київському каналі: на Київщині — лише село Кагарлицької громади, а поруч, на Житомирщині, —
    // смт, центр Черняхівської громади. Канали пишуть так про відомий пункт — беремо центр громади.
    if (!found?.ok || (found.entry && found.method !== 'regional-verified' && found.method !== 'landmark' && !isCommunityCentre(found.entry))) {
      const all = findLocation(name, null);
      const centres = (all?.variants || (all?.ok && all.entry ? [all.entry] : [])).filter((v) => v.region !== found?.entry?.region && isCommunityCentre(v)
        // від центру області каналу або (загальний канал) області рядка: «Полтавщина: →Семенівка» — не житомирська за 400 км
        && [centre, region ? regionCentroid(canonicalRegion(region)) : null].filter(Boolean).every((c) => distanceKm({ lat: v.coords[0], lon: v.coords[1] }, c) <= 150));
      if (centres.length === 1) {
        const v = centres[0];
        return { ok: true, entry: v, coordinates: { lat: v.coords[0], lon: v.coords[1] }, matchedName: name, method: 'community-centre' };
      }
    }
    if (!found?.ok) {
      for (const r of regions) {
        const hit = findLandmark(name, r);
        if (hit) return hit;
      }
      // урочище, хутір, водосховище, мікрорайон іншого міста області — з OpenStreetMap
      const osm = findOsmPlace(name, regions, near);
      if (osm) return osm;
    }
    return found;
  };
}

export async function resolveTargets(analysis, payload, context, { resolveName: rawResolve, georefs = null, onResolved = null, onUnresolved = null, liveContext = null } = {}) {
  const resolveName = channelAwareResolver(rawResolve, canonicalRegion(payload?.region) || null, liveContext || context);
  const near = context[0]?.position || null;
  const maps = georefs || buildGeorefs(analysis, { region: canonicalRegion(payload.region) });
  const out = [];
  const replyRows = [];

  for (const target of analysis?.targets || []) {
    const replied = !target.target_id && target.mode !== 'clear' ? replyPrevious(context, payload, target) : null;
    // «Новий реактивний над Бабуркою»: ціль, що вже стоїть «над Бабуркою», — не вона (за назвою місця id не підставляємо)
    const saysNewHere = !target.target_id && NEW_TARGET_RE.test(String(payload?.text || ''));
    const previous = (saysNewHere ? null : pickPrevious(context, target)) || replied;
    const mode = modeOf(target);
    // «Тернопільщина:», «Рівне:» → офіційна назва області: і для пошуку, і для зіставлення серій.
    const region = canonicalRegion(target.region || payload.region || previous?.region) || null;
    const cleaned = { ...target, mode, region, target_id: target.target_id || previous?.id || null };
    // назви як їх написав канал («Піски», «Полуторка») — щоб відповідь «Від Пісків…» знайшла саме цю ціль
    cleaned.said_names = [target.target_point || target.targetPoint, target.location_name, target.from_location, ...(Array.isArray(target.route) ? target.route : [])].filter(Boolean).map(String);
    if (replied && previous === replied) { cleaned.via_reply = true; replyRows.push(cleaned); }
    delete cleaned.coordinates;
    delete cleaned.destination_coordinates;
    delete cleaned.route_coordinates;
    delete cleaned.waypoints_coordinates;
    delete cleaned.map;

    if (mode === 'clear') { out.push(cleaned); continue; }

    // Карта: якщо ціль узята з картинки, а картинка — не карта цілей, ігноруємо.
    let mapPos = null, mapHead = null, mapError = null, iconOnly = false;
    if (target.map && validXY(target.map)) {
      const ref = maps.get(Number(target.map.image ?? 0));
      if (ref && !ref.ok && String(ref.reason || '').startsWith('kind:')) continue;
      if (ref?.ok) {
        mapPos = ref.toLatLon(target.map);
        const head = { x: target.map.head_x, y: target.map.head_y };
        if (validXY(head) && mapArrowIsTrail(payload?.chatRef)) {
          // стрілка пройденого шляху: ціль на вістрі; x,y — точка на останньому відрізку перед наконечником
          const q = { x: head.x + (head.x - target.map.x) * 0.3, y: head.y + (head.y - target.map.y) * 0.3 };
          mapPos = ref.toLatLon(head);
          mapHead = validXY(q) ? ref.toLatLon(q) : null;
        } else if (validXY(head)) mapHead = ref.toLatLon(head);
        else if (target.map.heading_img != null && Number.isFinite(Number(target.map.heading_img))) {
          // Іконка без стрілки: ніс дивиться під кутом h на картинці → крок 2% висоти в цей бік,
          // переведений у координати з урахуванням повороту карти.
          const h = Number(target.map.heading_img) * Math.PI / 180;
          const q = { x: target.map.x + 0.02 * Math.sin(h) / (ref.aspect || 1), y: target.map.y - 0.02 * Math.cos(h) };
          if (validXY(q)) { mapHead = ref.toLatLon(q); iconOnly = true; }
        }
        mapError = ref.errorKm;
        // карта всієї України (загальний канал): іконки на окупованій, за кордоном і далеко в морі не ставимо
        if ((mapIgnoresOccupied(payload?.chatRef) || !payload?.region) && nationalMapReject(mapPos)) {
          onUnresolved?.({ ...target, region }, { reason: 'map-' + nationalMapReject(mapPos) });
          continue;
        }
        // загальна карта — повний знімок ситуації від каналу: сервер прибере його старі іконки, яких тут немає
        if (mapIgnoresOccupied(payload?.chatRef)) cleaned.map_snapshot = true;
      }
    }

    // «над Гірманкою → на Андріївку»: тезку пункту шукаємо біля місця, де ціль зараз (Андріївок на Чернігівщині кілька, 12.12)
    let overAnchor = null;
    if (!previous?.position && !mapPos && mode !== 'course' && target.location_name && (target.target_point || target.targetPoint)) {
      const here = await resolveName(target.location_name, { ...target, region }, near, {});
      if (here?.ok && here.coordinates) overAnchor = here.coordinates;
    }
    const anchor = previous?.position || mapPos || overAnchor || near;
    const trusted = Boolean(previous?.position || mapPos);

    // Точка призначення і подальші точки маршруту.
    const destName = target.target_point || target.targetPoint || (mode === 'course' ? target.location_name : null);
    let dest = null;
    if (destName) {
      dest = await resolveName(destName, { ...target, region }, anchor, { asDestination: true, trusted });
      // ціль уже над конкретним пунктом («Затишок по кордону далі у Вінницьку») — курс від нього на саму область, без середини між центрами
      if (dest?.ok && dest.method === 'oblast' && !mapPos && !previous && !(mode !== 'course' && target.location_name)) {
        // «Пішов на Харківщину» з Дніпропетровщини: ціль ще у своїй області й летить до межі.
        // Точка призначення — посередині між центрами областей, захід — з боку своєї області.
        const homeName = canonicalRegion(payload?.region) || (region !== dest.matchedName ? region : null);
        const home = homeName && homeName !== dest.matchedName ? regionCentroid(homeName) : null;
        if (home) {
          // центр самої області — для цілі, що вже пройшла середину («північним перетином на Дніпропетровщину» біля Вільнянська)
          cleaned.oblast_coordinates = { ...dest.coordinates };
          dest = { ...dest, coordinates: { lat: (home.lat + dest.coordinates.lat) / 2, lon: (home.lon + dest.coordinates.lon) / 2 } };
          if (!target.from_location) cleaned.from_coordinates = { lat: home.lat, lon: home.lon };
        }
      }
      if (dest?.ok) {
        cleaned.destination_coordinates = dest.coordinates;
        cleaned.target_point = dest.matchedName || destName;
        onResolved?.({ ...target, location_name: destName, region }, dest);
      } else {
        onUnresolved?.({ ...target, location_name: destName, region }, dest || { reason: 'not-found' });
      }
    }
    const waypoints = [];
    for (const name of Array.isArray(target.route) ? target.route.filter(Boolean) : []) {
      const hit = await resolveName(name, { ...target, region }, dest?.coordinates || anchor, { trusted: Boolean(dest?.coordinates) || trusted });
      if (hit?.ok) waypoints.push({ ...hit.coordinates, name: hit.matchedName });
    }
    if (waypoints.length) cleaned.waypoints_coordinates = waypoints.slice(0, 8);

    // Звідки заходить: край («з Брянщини») — напрямок; населений пункт — позиція.
    if (target.from_location) {
      const dir = directionPoint(target.from_location);
      const card = dir ? null : cardinalCourse(target.from_location);
      if (dir) cleaned.from_coordinates = { lat: dir.lat, lon: dir.lon };
      else if (card != null) {
        // «із заходу», «з пн-сх» → курс заходу, якщо явного курсу ще немає
        if (cleaned.course_deg == null) cleaned.course_deg = card;
      } else if (mode === 'course' && !mapPos) {
        // «звідки» шукаємо біля «куди»: ціль летить з Перегонівки (Кіровоградщина) на Умань, а не з київської тезки за 140 км
        const destPoint = cleaned.destination_coordinates || null;
        let from = await resolveName(target.from_location, { ...target, region }, destPoint || anchor);
        if (from?.ok && destPoint && distanceKm(from.coordinates, destPoint) > 150) {
          // в області рядка (часто це область «куди») — далека тезка; шукаємо по країні біля «куди»
          const anywhere = await resolveName(target.from_location, { ...target, region: null }, destPoint);
          from = anywhere?.ok && distanceKm(anywhere.coordinates, destPoint) <= 150 ? anywhere : null;
        }
        if (from?.ok) cleaned.coordinates = from.coordinates;
      }
    }

    // Відповідь у гілці («Далі на Лихачів»), а ціль гілки нам невідома (батьківський пост не розібрано): ціль уже біля пункту
    // батьківського поста («Прямує на Стодоли») — стартує звідти, а не від кордону за 100 км (користувач 12.12)
    // лише відповідь про одну ціль і не на перелік («1 на Кічкас 1 на Біленьке 1 на Оріхів» — це не місце кожного рядка відповіді)
    const liveRows = (analysis?.targets || []).filter((t) => t && !isCancelledTarget(t) && modeOf(t) !== 'clear').length;
    const parentRoster = (String(payload?.parentText || '').match(/(^|[\s.,;])\d+\s*(?:х\s*)?(?:реактив|реакив|шахед|бпла|ударн|молні)/giu) || []).length >= 2;
    if (mode === 'course' && !mapPos && !cleaned.coordinates && !previous && !target.target_id && payload?.replyTo != null
      && payload?.parentText && cleaned.destination_coordinates && liveRows === 1 && !parentRoster) {
      const PLACE_RE = /(?:^|[\s(])(?:на|до|повз|над|біля|в районі|через|від)\s+((?:[А-ЯІЇЄҐ][\p{L}'’ʼ-]+)(?:[\s-][А-ЯІЇЄҐ][\p{L}'’ʼ-]+)?)/gu;
      const names = [...String(payload.parentText).matchAll(PLACE_RE)].map((m) => m[1]).filter((n) => !/щин|ччин|област/iu.test(n));
      for (const name of names.reverse().slice(0, 2)) {
        const hit = await resolveName(name, { ...target, region }, cleaned.destination_coordinates);
        const km = hit?.ok ? distanceKm(hit.coordinates, cleaned.destination_coordinates) : Infinity;
        if (km > 3 && km <= 80) { cleaned.coordinates = hit.coordinates; cleaned.position_source = 'parent'; cleaned.parent_place = hit.matchedName || name; break; }
      }
    }

    if (mode === 'course') {
      if (mapPos && !cleaned.coordinates) { cleaned.coordinates = mapPos; cleaned.position_source = 'map'; }
      if (!cleaned.destination_coordinates && !cleaned.coordinates) continue;
      if (mapPos && mapHead && distanceKm(mapPos, mapHead) > 0.5 && cleaned.course_deg == null) setMapCourse(cleaned, Math.round(bearingDeg(mapPos, mapHead)) % 360, iconOnly);
      out.push(cleaned);
      continue;
    }

    // over: назва з довідника, інакше точка з карти.
    const name = target.location_name || target.location || (!mapPos ? target.from_location : null);
    let placed = null;
    if (name) {
      // «в районі Лозуватки на Солонцюватку»: з тезок береться та, що ближче до «куди» (ціль летить туди — вона поруч),
      // а не перша-ліпша в області (три Лозуватки на Кіровоградщині — 48 км і 110 км від Солонцюватки)
      const near = !mapPos && !previous && cleaned.destination_coordinates ? cleaned.destination_coordinates : anchor;
      const resolved = await resolveName(name, { ...target, region }, near, { trusted });
      if (resolved?.ok) {
        // Підпис з карти може належати сусідньому селу — довіряємо назві, лише якщо вона біля іконки.
        const agrees = !mapPos || distanceKm(resolved.coordinates, mapPos) <= Math.max(30, 2.5 * (mapError || 0));
        if (agrees) {
          placed = resolved.coordinates;
          cleaned.location_name = resolved.matchedName || name;
          onResolved?.({ ...target, location_name: name, region }, resolved);
        }
      } else {
        onUnresolved?.(target, resolved || { reason: 'not-found' });
      }
    }
    if (!placed && mapPos) {
      placed = mapPos;
      cleaned.position_source = 'map';
      cleaned.position_error_km = Math.round(mapError || 0);
    }
    if (!placed) {
      // «Повз <невідоме село> на Вільнянськ» — місце не знайшли, але курс відомий: ціль не губимо.
      if (cleaned.destination_coordinates) { cleaned.mode = 'course'; cleaned.mentioned = name; delete cleaned.location_name; out.push(cleaned); }
      continue;
    }
    // «Новий реактивний північніше Городні»: ціль не над самим містом, а за ~10 км у той бік
    if (!mapPos && name) placed = sideOf(placed, payload?.text, name);
    // КАБ «з-під Новомихайлівки»: місце пуску — за ЛБЗ. Якщо «звідки» знайшлось на нашому боці (тезка біля Запоріжжя) —
    // це не воно: старт не ставимо, трекер візьме його з-за лінії фронту
    const MID = { lat: 49.0, lon: 31.5 };
    if (kindOfTarget(target) === 'kab' && !target.location_name && !target.location && target.from_location && cleaned.destination_coordinates
      && distanceKm(placed, MID) < distanceKm(cleaned.destination_coordinates, MID) - 3) {
      cleaned.mode = 'course'; delete cleaned.location_name; out.push(cleaned); continue;
    }
    cleaned.coordinates = placed;
    if (mapHead && distanceKm(mapPos || placed, mapHead) > 0.5 && cleaned.course_deg == null) {
      setMapCourse(cleaned, Math.round(bearingDeg(mapPos || placed, mapHead)) % 360, iconOnly);
    }
    out.push(cleaned);
  }
  // Відповідь у гілці, де місце не знайшли («На Малий»): ціль та сама — лише позначаємо, що гілка триває,
  // щоб наступне «Вибух» у відповідь на це повідомлення знайшло її.
  for (const row of replyRows) {
    if (row.target_id && !out.some((t) => t.target_id === row.target_id)) {
      // «Завертає на Північ» — курс без пункту: ціль повертає з того місця, де вона є
      const course = Number(row.course_deg ?? row.courseDeg);
      out.push({ type: row.type, mode: 'touch', target_id: row.target_id, via_reply: true, region: row.region, count: row.count,
        mentioned: row.target_point || row.location_name || null, ...(Number.isFinite(course) && row.course_deg != null ? { course_deg: ((course % 360) + 360) % 360 } : {}) });
    }
  }
  return mergeSiblingCourses(mergeCourseIntoMap(out), payload?.text);
}

const SIDES = [['північно-східніше', 45], ['північно-західніше', 315], ['південно-східніше', 135], ['південно-західніше', 225],
  ['північніше', 0], ['південніше', 180], ['західніше', 270], ['східніше', 90],
  // «Північ Городні», «на півдні Ріпок» (12.12)
  ['північ', 0], ['півден', 180], ['півдні', 180], ['захід', 270], ['заході', 270], ['схід', 90], ['сході', 90]];
/** «північніше Городні» → точка за 10 км на північ від Городні; без такого слова — сама точка. */
export function sideOf(point, text, name) {
  const t = String(text || '').toLowerCase(), stem = String(name || '').toLowerCase().slice(0, 4);
  if (!stem || !point) return point;
  for (const [word, deg] of SIDES) {
    const i = t.indexOf(word);
    if (i < 0 || !t.slice(i + word.length, i + word.length + 4 + stem.length + 2).includes(stem)) continue;
    // коротке «північ/схід…» — лише просто перед назвою («Північ Городні»), не «Схід на Городню»
    if (!word.endsWith('ніше') && !t.slice(i + word.length).replace(/^[\p{L}]*\s+/u, '').startsWith(stem)) continue;
    const r = 10 / 6371, b = deg * Math.PI / 180, la = point.lat * Math.PI / 180, lo = point.lon * Math.PI / 180;
    const la2 = Math.asin(Math.sin(la) * Math.cos(r) + Math.cos(la) * Math.sin(r) * Math.cos(b));
    const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(r) * Math.cos(la), Math.cos(r) - Math.sin(la) * Math.sin(la2));
    return { lat: +(la2 * 180 / Math.PI).toFixed(5), lon: +(lo2 * 180 / Math.PI).toFixed(5) };
  }
  return point;
}

const typeOf = (t) => String(t?.type || '').toLowerCase();

/**
 * Один пост, кілька рядків-курсів того ж типу без позиції на сусідні міста:
 * «→Городня/Ріпки/Чернігів», «КАБи курс Гирине, Свеса» — це одна ціль (група) з варіантами
 * маршруту, а не три. Той самий пункт двічі («у всіх на Славгород») — одна ціль, кількість сумуємо.
 */
const stem5 = (v) => String(v || '').toLowerCase().replace(/[^а-яіїєґa-z]/gu, '').slice(0, 5);
/** «→Городня/Ріпки/Чернігів» — назви з одного переліку через «/» чи кому. */
function listedTogether(text, a, b) {
  const x = stem5(a), y = stem5(b);
  if (x.length < 4 || y.length < 4) return false;
  return String(text || '').split(/[\n.;→!]+/u)
    .filter((seg) => /[/,]/.test(seg))
    .some((seg) => { const low = seg.toLowerCase().replace(/[^а-яіїєґa-z\s/,]/gu, ''); return low.includes(x) && low.includes(y); });
}

export function mergeSiblingCourses(rows, text = '') {
  const kept = [];
  // «1х на Корюківку, 1х на Охрамієвичі», «1 на Козелець 2 в сектор…» — кожна ціль з окремою кількістю: не зливаємо.
  // «🔻1 Ударний БПЛА на Кочеток 🔻1 Ударний БПЛА на Шестакове» — цифра після емодзі теж рахується
  const counted = (String(text || '').match(/(^|[^\p{L}\p{N}])\d+\s?[хx](?=[\s).,]|$)|(^|[^\p{L}\p{N}])\d+\s(?=на\s|в\s|над\s|біля\s|реактив|шахед|ударн|бпла|дрон|молні)/giu) || []).length;
  if (counted >= 2) return rows;
  // «Реактив на Долинське Реактив на Нове Запоріжжя» — тип названо двічі: дві цілі, навіть якщо міста поруч
  // «Реактивний БпЛА» — одна згадка типу, не дві; «**Реактивний» (жирний шрифт) — теж
  const typed = (String(text || '').match(/(^|[\s.!,;:•▪*-])(реактивн\S*\s+бпла|ударн\S*\s+бпла|реактив|шахед|мопед|молні|герань|рбпла|бпла|дрон)/giu) || []).length;
  if (typed >= 2 && rows.length === typed) return rows;
  // «✈️Одещина: →Березівка/р-н; →Подільськ/Вінниччина; →Кодима/Вінниччина» — кожна стрілка окрема ціль («→А/Б» — одна, з наступною точкою)
  const arrows = (String(text || '').match(/→/gu) || []).length;
  if (arrows >= 2 && rows.length === arrows) return rows;
  for (const row of rows) {
    const free = row.mode === 'course' && !row.coordinates && row.destination_coordinates;
    const host = free && kept.find((k) => k.mode === 'course' && !k.coordinates && k.destination_coordinates
      && typeOf(k) === typeOf(row) && (!k.target_id || !row.target_id || k.target_id === row.target_id)
      && (!k.region || !row.region || k.region === row.region)
      && ([k.destination_coordinates, ...(k.waypoints_coordinates || [])].some((p) => distanceKm(p, row.destination_coordinates) <= 35)
        || (distanceKm(k.destination_coordinates, row.destination_coordinates) <= 120 && listedTogether(text, k.target_point, row.target_point))));
    if (!host) { kept.push(row); continue; }
    if (distanceKm(host.destination_coordinates, row.destination_coordinates) < 1) {
      host.count = (Number(host.count) || 1) + (Number(row.count) || 1);
    } else {
      host.waypoints_coordinates = [...(host.waypoints_coordinates || []), { ...row.destination_coordinates, name: row.target_point }].slice(0, 8);
      host.count = Math.max(Number(host.count) || 1, Number(row.count) || 1);
    }
  }
  return kept;
}
/**
 * Пост «Реактивний → Павлоград» + карта з іконкою: ШІ дає рядок-курс без позиції і рядок-іконку
 * без курсу — це одна ціль. Курс переносимо на іконку (той самий id, або єдина іконка того типу).
 */
export function mergeCourseIntoMap(rows) {
  const icons = rows.filter((r) => r.position_source === 'map' && !r.destination_coordinates && r.mode !== 'clear');
  if (!icons.length) return rows;
  const drop = new Set();
  for (const row of rows) {
    if (row.mode !== 'course' || row.coordinates || !row.destination_coordinates) continue;
    const free = icons.filter((i) => !i.destination_coordinates);
    const sameId = row.target_id ? free.filter((i) => i.target_id === row.target_id) : [];
    const sameType = free.filter((i) => typeOf(i) === typeOf(row));
    const icon = sameId[0] || (sameType.length >= 1 ? sameType[0] : null);
    if (!icon) continue;
    icon.destination_coordinates = row.destination_coordinates;
    icon.target_point = row.target_point;
    if (row.waypoints_coordinates) icon.waypoints_coordinates = row.waypoints_coordinates;
    if (icon.course_deg == null && row.course_deg != null) icon.course_deg = row.course_deg;
    icon.target_id = icon.target_id || row.target_id;
    if ((Number(row.count) || 1) > (Number(icon.count) || 1)) icon.count = row.count;
    drop.add(row);
  }
  return drop.size ? rows.filter((r) => !drop.has(r)) : rows;
}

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
import { findLocation } from './gazetteer.mjs';
import { georeference, imageSize, bearingDeg, validXY } from './map-georef.mjs';
import { directionPoint } from './directions.mjs';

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

function pickPrevious(context, target) {
  const id = target?.target_id ?? target?.targetId;
  if (id) {
    const exact = context.find((marker) => marker.id === id);
    if (exact) return exact;
  }
  const name = String(target?.location_name || '').toLowerCase();
  if (name) {
    const byName = context.find((marker) => String(marker.location || marker.targetPoint || '').toLowerCase() === name);
    if (byName) return byName;
  }
  return null;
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
    const refs = (map.refs || []).map((ref) => {
      const found = locate(ref?.name, region);
      return found?.ok ? { ...ref, lat: found.coordinates.lat, lon: found.coordinates.lon } : null;
    }).filter(Boolean);
    out.set(index, georeference(refs, size));
  }
  return out;
}

/**
 * analysis — відповідь ШІ; context — активні цілі з Worker; resolveName(name, target, near) — async.
 * Повертає масив цілей для POST /ingest.
 */
export async function resolveTargets(analysis, payload, context, { resolveName, georefs = null, onResolved = null, onUnresolved = null } = {}) {
  const near = context[0]?.position || null;
  const maps = georefs || buildGeorefs(analysis, { region: payload.region });
  const out = [];

  for (const target of analysis?.targets || []) {
    const previous = pickPrevious(context, target);
    const mode = modeOf(target);
    const region = target.region || payload.region || previous?.region || null;
    const cleaned = { ...target, mode, region, target_id: target.target_id || previous?.id || null };
    delete cleaned.coordinates;
    delete cleaned.destination_coordinates;
    delete cleaned.route_coordinates;
    delete cleaned.waypoints_coordinates;
    delete cleaned.map;

    if (mode === 'clear') { out.push(cleaned); continue; }

    // Карта: якщо ціль узята з картинки, а картинка — не карта цілей, ігноруємо.
    let mapPos = null, mapHead = null, mapError = null;
    if (target.map && validXY(target.map)) {
      const ref = maps.get(Number(target.map.image ?? 0));
      if (ref && !ref.ok && String(ref.reason || '').startsWith('kind:')) continue;
      if (ref?.ok) {
        mapPos = ref.toLatLon(target.map);
        const head = { x: target.map.head_x, y: target.map.head_y };
        if (validXY(head)) mapHead = ref.toLatLon(head);
        mapError = ref.errorKm;
      }
    }

    const anchor = previous?.position || mapPos || near;

    // Точка призначення і подальші точки маршруту.
    const destName = target.target_point || target.targetPoint || (mode === 'course' ? target.location_name : null);
    let dest = null;
    if (destName) {
      dest = await resolveName(destName, { ...target, region }, anchor);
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
      const hit = await resolveName(name, { ...target, region }, dest?.coordinates || anchor);
      if (hit?.ok) waypoints.push({ ...hit.coordinates, name: hit.matchedName });
    }
    if (waypoints.length) cleaned.waypoints_coordinates = waypoints.slice(0, 8);

    // Звідки заходить: край («з Брянщини») — напрямок; населений пункт — позиція.
    if (target.from_location) {
      const dir = directionPoint(target.from_location);
      if (dir) cleaned.from_coordinates = { lat: dir.lat, lon: dir.lon };
      else if (mode === 'course' && !mapPos) {
        const from = await resolveName(target.from_location, { ...target, region }, anchor);
        if (from?.ok) cleaned.coordinates = from.coordinates;
      }
    }

    if (mode === 'course') {
      if (mapPos && !cleaned.coordinates) { cleaned.coordinates = mapPos; cleaned.position_source = 'map'; }
      if (!cleaned.destination_coordinates && !cleaned.coordinates) continue;
      if (mapPos && mapHead && distanceKm(mapPos, mapHead) > 2 && cleaned.course_deg == null) cleaned.course_deg = Math.round(bearingDeg(mapPos, mapHead));
      out.push(cleaned);
      continue;
    }

    // over: назва з довідника, інакше точка з карти.
    const name = target.location_name || target.location || (!mapPos ? target.from_location : null);
    let placed = null;
    if (name) {
      const resolved = await resolveName(name, { ...target, region }, anchor);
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
    if (!placed) continue;
    cleaned.coordinates = placed;
    if (mapHead && distanceKm(mapPos || placed, mapHead) > 2 && cleaned.course_deg == null) {
      cleaned.course_deg = Math.round(bearingDeg(mapPos || placed, mapHead));
    }
    out.push(cleaned);
  }
  return out;
}

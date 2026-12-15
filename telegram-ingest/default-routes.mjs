// Типові маршрути реактивних БпЛА (бірюзові лінії на карті маршрутів StrategicaviationT, користувач 12.12).
// Канал часто пише лише початок («Ріпки–Довжик–Славутич»), а далі ціль іде звичним коридором.
// Використовуємо лише для напрямку перельоту ПІСЛЯ останнього названого пункту (≤25 км), а не як пункти призначення.

const CORRIDORS = [
  {
    name: 'Брянщина → захід Чернігівщини → ЧЗВ → вздовж кордону з Білоруссю → Волинь',
    points: [
      { lat: 52.00, lon: 33.26 }, // Новгород-Сіверський
      { lat: 51.82, lon: 31.95 }, // Сновськ
      { lat: 51.80, lon: 31.08 }, // Ріпки
      { lat: 51.52, lon: 30.75 }, // Славутич
      { lat: 51.40, lon: 30.06 }, // Прип'ять / ЧЗВ
      { lat: 51.55, lon: 29.00 }, // північ Житомирщини, вздовж кордону
      { lat: 51.57, lon: 26.57 }, // Дубровиця
      { lat: 51.62, lon: 24.96 }, // Камінь-Каширський
      { lat: 51.23, lon: 24.04 }, // Любомль
    ],
  },
  {
    name: 'Брянщина → Борзна → Прилуки → Драбів → Черкаси',
    points: [
      { lat: 52.00, lon: 33.26 }, // Новгород-Сіверський
      { lat: 51.25, lon: 32.42 }, // Борзна
      { lat: 50.59, lon: 32.39 }, // Прилуки
      { lat: 49.97, lon: 32.15 }, // Драбів
      { lat: 49.44, lon: 32.06 }, // Черкаси
    ],
  },
];

const R = 6371;
const rad = (d) => (d * Math.PI) / 180;
function km(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
const diff = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

/**
 * Ціль прилетіла в точку p курсом inBearing. Якщо p на типовому коридорі (≤ maxKm від його відрізка) і ціль летить
 * уздовж нього (≤ 70°), — курс далі по коридору (на наступну його точку). Інакше null.
 */
export function corridorBearing(p, inBearing, { maxKm = 15 } = {}) {
  if (!p || !Number.isFinite(inBearing)) return null;
  let best = null;
  for (const c of CORRIDORS) {
    for (let i = 0; i + 1 < c.points.length; i += 1) {
      const a = c.points[i], b = c.points[i + 1];
      // найближча точка відрізка (по 20 кроках — коридори грубі, точності досить)
      let near = Infinity, t0 = 0;
      for (let k = 0; k <= 20; k += 1) {
        const q = { lat: a.lat + (b.lat - a.lat) * k / 20, lon: a.lon + (b.lon - a.lon) * k / 20 };
        const d = km(q, p);
        if (d < near) { near = d; t0 = k / 20; }
      }
      if (near > maxKm) continue;
      // далі по коридору: на кінець цього відрізка, а коли ціль майже там — на кінець наступного
      const next = t0 > 0.9 && c.points[i + 2] ? c.points[i + 2] : b;
      const brg = bearing(p, next);
      if (diff(brg, inBearing) > 70) continue;
      if (!best || near < best.near) best = { near, brg };
    }
  }
  return best ? best.brg : null;
}

/**
 * Те саме, що corridorBearing, але повертає точки коридору наперед (до aheadKm сумарно): ціль, про яку канал більше не пише,
 * летить звичним коридором далі (користувач 13.12: «ці 2 з Чернігівщини далі полетять в ЧЗВ»), а не по прямій.
 */
export function corridorAhead(p, inBearing, { maxKm = 15, aheadKm = 70 } = {}) {
  if (!p || !Number.isFinite(inBearing)) return [];
  let best = null;
  for (const c of CORRIDORS) {
    for (let i = 0; i + 1 < c.points.length; i += 1) {
      const a = c.points[i], b = c.points[i + 1];
      let near = Infinity, t0 = 0;
      for (let k = 0; k <= 20; k += 1) {
        const q = { lat: a.lat + (b.lat - a.lat) * k / 20, lon: a.lon + (b.lon - a.lon) * k / 20 };
        const dd = km(q, p);
        if (dd < near) { near = dd; t0 = k / 20; }
      }
      if (near > maxKm) continue;
      const nextIdx = t0 > 0.9 && c.points[i + 2] ? i + 2 : i + 1;
      if (diff(bearing(p, c.points[nextIdx]), inBearing) > 70) continue;
      if (!best || near < best.near) best = { near, c, nextIdx };
    }
  }
  if (!best) return [];
  const out = [];
  let from = p, left = aheadKm;
  for (let j = best.nextIdx; j < best.c.points.length && left > 0; j += 1) {
    const q = best.c.points[j], dd = km(from, q);
    if (dd >= left) {
      const t = left / dd;
      out.push({ lat: from.lat + (q.lat - from.lat) * t, lon: from.lon + (q.lon - from.lon) * t });
      break;
    }
    out.push({ lat: q.lat, lon: q.lon });
    left -= dd; from = q;
  }
  return out;
}

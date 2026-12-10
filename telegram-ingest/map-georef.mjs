/**
 * Прив'язка картинки-карти до координат.
 *
 * DeepSeek повертає положення (частки 0..1 ширини/висоти) кількох підписаних
 * міст і іконок цілей. Координати міст відомі з довідника, тож підбираємо
 * перетворення «картинка → місцевість» (подібність: масштаб, поворот, зсув) і
 * переводимо ним іконки та вістря стрілок у широту/довготу.
 *
 * Похибки окремих підписів відсіюються: найгірша точка викидається, поки
 * залишок не стане правдоподібним. Без щонайменше двох надійних міст карту не
 * прив'язуємо.
 */

const KM_PER_DEG_LAT = 110.57;
const kmPerDegLon = (lat) => 111.32 * Math.cos(lat * Math.PI / 180);

export const GEOREF_LIMITS = Object.freeze({
  maxRotationDeg: 25,   // карти каналів орієнтовані на північ; великий поворот = хибна прив'язка
  maxRmsKm: 18,          // середній залишок після підгонки
  outlierKm: 22,         // точка з таким залишком вважається хибним підписом
  minScaleKm: 30,        // ширина картинки, км: від району до всієї України
  maxScaleKm: 2_000,
});

/** Розмір JPEG/PNG/WebP з заголовка файлу (без сторонніх бібліотек). */
export function imageSize(buffer) {
  const b = buffer;
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = b.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') { const bits = b.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i += 1; continue; }
      const marker = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
  }
  return null;
}

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const unit = (v) => v != null && v !== '' && finite(Number(v)) && Number(v) >= -0.05 && Number(v) <= 1.05;
export function validXY(p) { return Boolean(p) && unit(p.x) && unit(p.y); }

/** Комплексна підгонка подібності z = a·w + b за найменшими квадратами. */
function fitSimilarity(pairs) {
  const n = pairs.length;
  let wr = 0, wi = 0, zr = 0, zi = 0;
  for (const p of pairs) { wr += p.w[0]; wi += p.w[1]; zr += p.z[0]; zi += p.z[1]; }
  wr /= n; wi /= n; zr /= n; zi /= n;
  let num_r = 0, num_i = 0, den = 0;
  for (const p of pairs) {
    const dw = [p.w[0] - wr, p.w[1] - wi], dz = [p.z[0] - zr, p.z[1] - zi];
    // (dz) · conj(dw)
    num_r += dz[0] * dw[0] + dz[1] * dw[1];
    num_i += dz[1] * dw[0] - dz[0] * dw[1];
    den += dw[0] * dw[0] + dw[1] * dw[1];
  }
  if (!(den > 1e-12)) return null;
  const a = [num_r / den, num_i / den];
  const b = [zr - (a[0] * wr - a[1] * wi), zi - (a[0] * wi + a[1] * wr)];
  const apply = (w) => [a[0] * w[0] - a[1] * w[1] + b[0], a[0] * w[1] + a[1] * w[0] + b[1]];
  const residuals = pairs.map((p) => { const q = apply(p.w); return Math.hypot(q[0] - p.z[0], q[1] - p.z[1]); });
  return { a, b, apply, residuals };
}

/**
 * refs: [{ name, x, y, lat, lon }] — підписи, вже розв'язані довідником.
 * size: { width, height } картинки (для правильного співвідношення сторін).
 */
export function georeference(refs, size, limits = GEOREF_LIMITS) {
  const usable = (refs || []).filter((r) => validXY(r) && finite(r.lat) && finite(r.lon));
  if (usable.length < 2) return { ok: false, reason: 'too-few-refs', used: usable.length };
  const aspect = size?.width && size?.height ? size.width / size.height : 1;
  const lat0 = usable.reduce((s, r) => s + r.lat, 0) / usable.length;
  const lon0 = usable.reduce((s, r) => s + r.lon, 0) / usable.length;
  const toKm = (lat, lon) => [(lon - lon0) * kmPerDegLon(lat0), (lat - lat0) * KM_PER_DEG_LAT];
  const fromKm = ([e, n]) => ({ lat: lat0 + n / KM_PER_DEG_LAT, lon: lon0 + e / kmPerDegLon(lat0) });
  // У картинки y росте вниз, у мапи північ — вгору.
  const toW = (p) => [Number(p.x) * aspect, -Number(p.y)];

  let pairs = usable.map((r) => ({ name: r.name, w: toW(r), z: toKm(r.lat, r.lon) }));
  let fit = fitSimilarity(pairs);
  const dropped = [];
  while (fit && pairs.length > 2) {
    const worst = fit.residuals.reduce((best, r, i) => (r > fit.residuals[best] ? i : best), 0);
    const sorted = [...fit.residuals].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (fit.residuals[worst] <= Math.max(limits.outlierKm, median * 2.5)) break;
    dropped.push(pairs[worst].name);
    pairs = pairs.filter((_, i) => i !== worst);
    fit = fitSimilarity(pairs);
  }
  if (!fit) return { ok: false, reason: 'degenerate', used: pairs.length };

  const rotationDeg = Math.atan2(fit.a[1], fit.a[0]) * 180 / Math.PI;
  const widthKm = Math.hypot(fit.a[0], fit.a[1]) * aspect;
  const rmsKm = Math.sqrt(fit.residuals.reduce((s, r) => s + r * r, 0) / fit.residuals.length);
  const base = { used: pairs.length, dropped, rotationDeg, widthKm, rmsKm };
  if (Math.abs(rotationDeg) > limits.maxRotationDeg) return { ok: false, reason: 'rotated', ...base };
  if (widthKm < limits.minScaleKm || widthKm > limits.maxScaleKm) return { ok: false, reason: 'scale', ...base };
  // Карта всієї країни має іншу проєкцію — допуск росте з масштабом.
  if (pairs.length >= 3 && rmsKm > Math.max(limits.maxRmsKm, widthKm * 0.03)) return { ok: false, reason: 'inconsistent', ...base };

  return {
    ok: true,
    ...base,
    /** Точка картинки (0..1) → { lat, lon } */
    // Карта всієї України — не пласка (конічна проєкція): одна підгонка зсуває північ і південь на десятки км.
    // Поправка — залишки найближчих підписів, зважені 1/d²: біля підпису точка збігається з ним.
    toLatLon: (p) => {
      if (!validXY(p)) return null;
      const w = toW(p);
      const z = fit.apply(w);
      if (pairs.length >= 3) {
        let sw = 0, de = 0, dn = 0;
        for (const q of pairs) {
          const g = fit.apply(q.w);
          const d2 = (q.w[0] - w[0]) ** 2 + (q.w[1] - w[1]) ** 2;
          if (d2 < 1e-10) { sw = 1; de = q.z[0] - g[0]; dn = q.z[1] - g[1]; break; }
          const k = 1 / d2;
          sw += k; de += k * (q.z[0] - g[0]); dn += k * (q.z[1] - g[1]);
        }
        z[0] += de / sw; z[1] += dn / sw;
      }
      return fromKm(z);
    },
    /** Приблизна похибка однієї точки, км (залишок підгонки + похибка ШІ в пікселях). */
    errorKm: Math.max(rmsKm, widthKm * 0.03),
  };
}

export function bearingDeg(a, b) {
  const rad = (n) => n * Math.PI / 180;
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

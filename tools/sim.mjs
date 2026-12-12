/**
 * Офлайн-симулятор мапи: збережені відповіді DeepSeek (deepseek-results.log) →
 * геокодер → трекер, у реальному часі повідомлень. Без Telegram, без DeepSeek, без мережі.
 *
 *   node tools/sim.mjs [--from 2026-12-09T09:00] [--to 2026-12-09T12:00] [--log файл] [--json out.json]
 *
 * Друкує кожну ціль, що з'явилась на мапі: тип, кількість, хто її створив, скільки
 * повідомлень її оновили, скільки вона прожила — і графік «цілей на мапі» по 10 хв.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NOMINATIM_URL = 'http://127.0.0.1:9';     // офлайн: зовнішній геопошук відразу падає
process.env.WIKIPEDIA_API_URL = 'http://127.0.0.1:9/w/api.php';
process.env.GEO_MIN_INTERVAL_MS = '300';
process.env.GEO_TIMEOUT_MS = '2000';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const liveCache = path.join(root, 'telegram-ingest', 'logs', 'geo-cache.json');
const simCache = path.join(process.env.TEMP || process.env.TMP || root, 'flightwatch-sim-geo-cache.json');
if (fs.existsSync(liveCache)) fs.copyFileSync(liveCache, simCache);
process.env.GEO_CACHE_FILE = simCache;
const args = process.argv.slice(2);
const flag = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const logFile = flag('--log', path.join(root, 'telegram-ingest', 'deepseek-results.log'));
const from = flag('--from') ? Date.parse(flag('--from') + (flag('--from').endsWith('Z') ? '' : 'Z')) : 0;
const to = flag('--to') ? Date.parse(flag('--to') + (flag('--to').endsWith('Z') ? '' : 'Z')) : Infinity;
const jsonOut = flag('--json');
const quiet = args.includes('--quiet');
const keepIds = args.includes('--keep-ids');
const trace = args.includes('--trace');

const { resolveTargets } = await import('../telegram-ingest/resolve-targets.mjs');
const { resolveTargetSmart } = await import('../telegram-ingest/geo-search.mjs');
const { regionCentroid } = await import('../telegram-ingest/gazetteer.mjs');
const { createState, processIngest, processAlarm, serializeContext, serializeMarkers, NEW_TARGET_RE, positionAt } = await import('../telegram-ingest/marker-tracker.mjs');

async function resolveName(name, target, near) {
  if (!name) return { ok: false, reason: 'empty-name', name };
  const variants = String(name).split(/\s*\/\s*|\s+або\s+|\s*\|\s*/u).map((v) => v.trim()).filter(Boolean);
  let last = null;
  for (const variant of variants.length ? variants : [name]) {
    last = await resolveTargetSmart({ ...target, location_name: variant, near }, { near });
    if (last.ok) return last;
  }
  return last;
}

// Повідомлення: перша обробка кожної (канал, id, текст) — повтори після перезапусків відкидаємо.
const seen = new Set();
const items = [];
for (const line of fs.readFileSync(logFile, 'utf8').split(/\r?\n/)) {
  if (!line.trim()) continue;
  let p; try { p = JSON.parse(line); } catch { continue; }
  if (!p.ai) continue;
  const key = `${p.channelId}:${p.id}:${p.text}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const at = (Number(p.date) || 0) * 1000;
  if (at < from || at > to) continue;
  items.push({ p, at });
}
items.sort((a, b) => a.at - b.at);
// предки в гілці (як listener: threadIds) — для старих логів відновлюємо з replyTo всіх повідомлень
{
  const parentOf = new Map();
  for (const { p } of items) if (p.replyTo != null) parentOf.set(`${p.channelId}:${p.id}`, p.replyTo);
  for (const it of items) {
    if (Array.isArray(it.p.threadIds) && it.p.threadIds.length) continue;
    const ids = [];
    let cur = it.p.replyTo != null ? parentOf.get(`${it.p.channelId}:${it.p.replyTo}`) : null;
    while (cur != null && ids.length < 6) { ids.push(cur); cur = parentOf.get(`${it.p.channelId}:${cur}`); }
    it.p = { ...it.p, threadIds: ids };
  }
}
// Регіон каналу — як у слухача (config.json chats[].region); інші поля конфіга не читаємо.
try {
  const chats = JSON.parse(fs.readFileSync(path.join(root, 'telegram-ingest', 'config.json'), 'utf8')).chats || [];
  const regionOf = new Map(chats.map((c) => [String(c.name).replace(/\s+/g, '_').toLowerCase(), c.region || null]));
  for (const it of items) {
    const r = regionOf.get(String(it.p.chatRef).toLowerCase());
    if (r !== undefined) it.p = { ...it.p, region: r };
    it.p.coveredRegions = [...new Set([...regionOf.values()].filter(Boolean))];
  }
} catch {}

let state = createState();
const fixes = new Map();   // --speeds: текстові точки кожної цілі
const born = new Map();       // id → інформація про ціль
const timeline = [];
const far = [];
const fmt = (ms) => new Date(ms).toISOString().slice(11, 16);
const short = (s, n = 70) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

for (const { p, at } of items) {
  const alarm = processAlarm(state, at);
  state = alarm.state;
  for (const ev of alarm.events) if (ev.type === 'marker:delete' && born.has(ev.id) && !born.get(ev.id).end) { born.get(ev.id).end = at; born.get(ev.id).endReason = ev.reason; }
  const hasImages = (p.media || []).some((m) => m.path);
  const context = serializeContext(state, { channelId: hasImages ? '' : String(p.channelId), now: at, limit: hasImages ? 20 : 12 });
  const ai = keepIds ? p.ai : { ...p.ai, targets: (p.ai.targets || []).map((t) => ({ ...t, target_id: null })) };
  // карти: розмітка з картою (refs + m) потребує саме зображення для привʼязки — беремо файли з media повідомлення
  const files = (p.media || []).filter((m) => m?.path).map((m) => path.join(root, 'telegram-ingest', m.path));
  if (files.length) Object.defineProperty(ai, 'imageFiles', { value: files, enumerable: false });
  const liveContext = serializeContext(state, { channelId: '', now: at, limit: 20 });
  const resolved = await resolveTargets(ai, p, context, { resolveName, liveContext });
  const center = p.region ? regionCentroid(p.region) : null;
  for (const t of resolved) for (const [what, c, label] of [['pos', t.coordinates, t.location_name], ['dest', t.destination_coordinates, t.target_point]]) {
    if (!c || !center) continue;
    const km = Math.round(111 * Math.hypot(c.lat - center.lat, (c.lon - center.lon) * Math.cos(c.lat * Math.PI / 180)));
    if (km > 170) far.push(`${fmt(at)} [${p.chatRef}/${p.id}] ${what} «${label}» ${c.lat.toFixed(2)},${c.lon.toFixed(2)} — ${km} км від центру «${p.region}» | «${short(p.text, 60)}»`);
  }
  if (!resolved.length) continue;
  const result = processIngest(state, { ...p, ai: { ...p.ai, targets: resolved } }, at);
  state = result.state;
  if (trace) {
    console.log(`${fmt(at)} ${p.chatRef}/${p.id}${p.replyTo ? ' ↩' + p.replyTo : ''} «${short(p.text, 80)}»`);
    for (const l of result.logs || []) console.log(`     · ${l}`);
    // --track: де маркер буде через 0/2/4/6 хв (перевірка руху без стрибків і самовільних розворотів)
    if (args.includes('--track')) for (const ev of result.events) { const m = ev.marker; if (!m?.position) continue; const pts = [0, 2, 4, 6].map((d) => positionAt(m, at + d * 60_000)).filter(Boolean); console.log(`     ↳ ${m.id} курс ${Math.round(m.bearing ?? -1)} ${m.speedKmh} км/год: ${pts.map((q) => q.lat.toFixed(3) + ',' + q.lon.toFixed(3)).join(' → ')}`); }
    for (const ev of result.events) { const m = ev.marker; console.log(`     ${ev.type} ${m?.id || ev.id}${m ? ` ${m.type}×${m.count || 1} @${m.position ? m.position.lat.toFixed(2) + ',' + m.position.lon.toFixed(2) : '—'} ${m.location || ''}→${m.targetPoint || ''}` : ' ' + (ev.reason || '')}`); }
  }
  if (args.includes('--speeds')) for (const ev of result.events) {
    const m = ev.marker; const h = m?.history?.at(-1);
    if (!h || h.err || h.at !== at || m.approx) continue;
    const list = fixes.get(m.id) || []; if (!list.length || list.at(-1).at !== h.at) list.push({ lat: h.lat, lon: h.lon, at: h.at, type: m.type, chat: p.chatRef, place: m.location || '' }); fixes.set(m.id, list);
  }
  for (const ev of result.events) {
    const id = ev.marker?.id || ev.id;
    if (ev.type === 'marker:create') {
      born.set(id, { id, type: ev.marker.type, count: ev.marker.count || 1, at, chat: p.chatRef, msg: p.id, text: short(p.text), updates: 0, sources: new Set([p.chatRef]), place: ev.marker.location || ev.marker.targetPoint || ev.marker.destination?.label || '', pos: ev.marker.position, end: null, endReason: null, approx: !!ev.marker.approx, maxCount: ev.marker.count || 1 });
    } else if (ev.type === 'marker:update' && born.has(id)) {
      const b = born.get(id); b.updates += 1; b.sources.add(p.chatRef); b.maxCount = Math.max(b.maxCount, ev.marker.count || 1);
    } else if (ev.type === 'marker:delete' && born.has(id)) {
      const b = born.get(id); if (!b.end) { b.end = at; b.endReason = ev.reason; }
    }
  }
  const live = serializeMarkers(state, at);
  if (args.includes('--count-check') && /наразі в області|станом на \d|загальна по (реактив|шахед|бпла|ціл)/iu.test(String(p.text || '')) && p.region) {
    // «Наразі в області: 1 … 2 …» — канал рахує всі цілі області; порівнюємо з нашими
    const body = String(p.text).replace(/\*\*/g, '').replace(/загальна по \S+\s*/iu, '');
    const nums = [...body.matchAll(/(?:^|[\s▪️•:])(\d+)\s*(?:х\s*)?(?:реактивн|ударн|шахед|бпла|молні)/giu)].map((x) => Number(x[1]));
    const said = body.split(/‼️|⚠️|❗️|▪️|\n|\s-\s|(?=\s1\s(?:від|на|реактив))/u).filter((seg) => !/брянщ|курщ|бєлгород|росі/iu.test(seg)).map((seg) => { const n = seg.match(/(\d+)\s*(?:х\s*)?(?:реактивн|ударн|шахед|бпла|молні)/iu); if (n) return Number(n[1]); const lead = /наразі в області/iu.test(body) ? null : seg.match(/^\s*(\d+)\s+(?:від|на|курс)/iu); return lead ? Number(lead[1]) : (/реактивн|ударн|шахед|молні/iu.test(seg) ? 1 : 0); }).reduce((a2, b2) => a2 + b2, 0);
    const ours = live.filter((m) => String(m.region || '') === p.region && ['jet', 'uav', 'other'].includes(m.kind)
      && !(/област/i.test(String(m.targetPoint || '')) && !String(m.targetPoint).includes(p.region))).reduce((a2, m) => a2 + (m.count || 1), 0);
    console.log(`CHK ${fmt(at)} said=${said} ours=${ours} «${short(body, 110)}»`);
  }
  timeline.push({ at, live: live.length });
  // для щойно створених: найближча інша жива ціль того ж виду (можливий дубль)
  const km = (p1, p2) => 111 * Math.hypot(p1.lat - p2.lat, (p1.lon - p2.lon) * Math.cos(p1.lat * Math.PI / 180));
  for (const ev of result.events) {
    if (ev.type !== 'marker:create') continue;
    const me = live.find((m) => m.id === ev.marker.id);
    const b = born.get(ev.marker.id);
    if (!me || !b) continue;
    const pt = me.position || me.destination;
    if (!pt) continue;
    let best = null;
    for (const o of live) {
      if (o.id === me.id || o.kind !== me.kind) continue;
      const q = o.position || o.destination;
      if (!q) continue;
      const d = km(pt, q);
      if (!best || d < best.d) best = { id: o.id, d: Math.round(d), chat: born.get(o.id)?.chat };
    }
    b.nearest = best;
    // Імовірний дубль: та сама ціль двічі — інше повідомлення, той самий вид, курс/місце збігаються, і канал не казав «+1/новий/інший».
    // «Пуск КАБ …» — щоразу нова бомба (інший літак/пуск), а не повтор попередньої
    const explicitNew = NEW_TARGET_RE.test(String(p.text || '')) || (me.kind === 'kab' && /(^|[^\p{L}])пуск/iu.test(String(p.text || ''))) || (result.logs || []).some((l) => l.startsWith('split ') && l.endsWith(` ${me.id}`));
    const dest = me.destination;
    for (const o of live) {
      if (o.id === me.id || o.kind !== me.kind || explicitNew) continue;
      const ob = born.get(o.id);
      if (ob && ob.chat === p.chatRef && ob.msg === p.id) continue;
      // той самий пост оновив і її: канал перелічив обидві окремо
      if ((o.messages || []).includes(`${p.channelId}:${p.id}`)) continue;
      const q = o.position, od = o.destination;
      const pairs = [[pt, q], [dest, od], [dest, q], [pt, od]].filter(([x, y]) => x && y).map(([x, y]) => km(x, y));
      const sameDest = dest && od ? km(dest, od) <= 20 : false;
      const close = q && pt ? km(pt, q) <= 25 : false;
      if ((sameDest && (!q || !pt || km(pt, q) <= 80)) || (close && (!dest || !od || km(dest, od) <= 40))) { b.dup = { id: o.id, d: Math.round(Math.min(...pairs)), chat: ob?.chat }; break; }
    }
  }
}

const markers = [...born.values()];
if (!quiet) {
  console.log(`Повідомлень із ціллю/без: ${items.length}; створено цілей: ${markers.length}`);
  for (const m of markers) {
    const life = m.end ? Math.round((m.end - m.at) / 60000) + 'хв' : 'жива';
    console.log(`${m.id.padEnd(6)} ${fmt(m.at)} ${short(m.type, 26).padEnd(26)} ×${m.maxCount} upd=${String(m.updates).padEnd(2)} ${life.padEnd(5)} ${m.approx ? 'APPROX ' : ''}[${m.chat}/${m.msg}] «${m.text}» → ${m.place}${m.sources.size > 1 ? '  джерела: ' + [...m.sources].join(',') : ''}${m.nearest && m.nearest.d < 40 ? `  ⚠ поруч ${m.nearest.id} ${m.nearest.d}км (${m.nearest.chat})` : ''}${m.dup ? `  ‼ ДУБЛЬ ${m.dup.id} (${m.dup.chat})` : ''}`);
  }
  // по 10 хв: скільки цілей на мапі (максимум)
  const buckets = new Map();
  for (const t of timeline) { const k = Math.floor(t.at / 600000) * 600000; buckets.set(k, Math.max(buckets.get(k) || 0, t.live)); }
  console.log('\nЦілей на мапі (макс за 10 хв):');
  console.log([...buckets].map(([k, v]) => `${fmt(k)}:${v}`).join('  '));
  console.log(`
Точки далеко від області каналу (${far.length}):`);
  for (const x of far) console.log('  ' + x);
  const single = markers.filter((m) => m.updates === 0).length;
  console.log(`\nЦілей без жодного оновлення: ${single} з ${markers.length}`);
}
if (args.includes('--speeds')) {
  // швидкість між сусідніми текстовими точками однієї цілі: 3–20 хв і 20+ км (менше — шум назв)
  const km = (a, b) => 6371 * 2 * Math.asin(Math.sqrt(Math.sin((b.lat - a.lat) * Math.PI / 360) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin((b.lon - a.lon) * Math.PI / 360) ** 2));
  const by = new Map();
  for (const [id, list] of fixes) for (let i = 1; i < list.length; i++) {
    const dt = (list[i].at - list[i - 1].at) / 3_600_000, d = km(list[i - 1], list[i]);
    if (dt < 3 / 60 || dt > 20 / 60 || d < 20) continue;
    const v = d / dt; const k = list[i].type; (by.get(k) || by.set(k, []).get(k)).push(Math.round(v));
    console.log('SPD', k, Math.round(v), 'км/год', Math.round(d) + 'км', Math.round(dt * 60) + 'хв', list[i].chat, list[i - 1].place, '→', list[i].place);
  }
  for (const [k, v] of by) { v.sort((a, b) => a - b); console.log('SPEED', k, 'n=' + v.length, 'медіана', v[v.length >> 1], 'p25', v[Math.floor(v.length / 4)], 'p75', v[Math.floor(v.length * 3 / 4)]); }
}
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(markers.map((m) => ({ ...m, sources: [...m.sources] })), null, 1));

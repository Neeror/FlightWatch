/**
 * Ручний «DeepSeek»: людина/асистент сам розбирає повідомлення каналів і шле цілі в локальний Worker
 * тим самим шляхом, що й ШІ (expandResponse → геокодер → /ingest). Токени DeepSeek не витрачаються.
 *
 *   node tools/teach.mjs new [--all]        нові повідомлення з shahed-messages.log (з минулого виклику)
 *   node tools/teach.mjs post labels.json   [{ "ref": "chat/id", "t": [[...рядок як у DeepSeek...]] }, ...]
 *   node tools/teach.mjs map                цілі на мапі зараз
 *
 * Розмітка дописується в telegram-ingest/logs/teacher-results.log у форматі deepseek-results.log —
 * її можна проганяти tools/sim.mjs (--log) як еталон.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = (process.env.FLIGHTWATCH_INGEST_URL || 'http://127.0.0.1:8799').replace(/\/+$/, '');
if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) { console.error('Лише локальний Worker.'); process.exit(1); }
process.env.FLIGHTWATCH_INGEST_URL = url;
process.env.DEEPSEEK_ENABLED = 'false';
if (!process.env.INGEST_SECRET) {
  const dev = fs.readFileSync(path.join(root, '.dev.vars'), 'utf8').match(/^INGEST_SECRET=(.*)$/m);
  process.env.INGEST_SECRET = dev ? dev[1].trim().replace(/^['"]|['"]$/g, '') : '';
}

const { expandResponse } = await import('../telegram-ingest/ai-processor.mjs');
const { resolveTargets } = await import('../telegram-ingest/resolve-targets.mjs');
const { resolveTargetSmart } = await import('../telegram-ingest/geo-search.mjs');
const { postToWorker } = await import('../telegram-ingest/pipeline.mjs');

const msgLog = path.join(root, 'telegram-ingest', 'shahed-messages.log');
const teacherLog = path.join(root, 'telegram-ingest', 'logs', 'teacher-results.log');
const cursorFile = path.join(os.tmpdir(), 'flightwatch-teach-cursor');
const secret = process.env.INGEST_SECRET;
const regions = (() => {
  try { return new Map(JSON.parse(fs.readFileSync(path.join(root, 'telegram-ingest', 'config.json'), 'utf8')).chats.map((c) => [String(c.name).replace(/\s+/g, '_').toLowerCase(), c.region || null])); } catch { return new Map(); }
})();

function readMessages() {
  const out = new Map();
  for (const line of fs.readFileSync(msgLog, 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    let p; try { p = JSON.parse(line); } catch { continue; }
    p.region = p.region || regions.get(String(p.chatRef).toLowerCase()) || null;
    p.coveredRegions = [...new Set([...regions.values()].filter(Boolean))];
    out.set(`${p.chatRef}/${p.id}`, p);   // правка перезаписує оригінал
  }
  return out;
}

async function context(channelId = '') {
  const r = await fetch(`${url}/ingest/context?channel=${encodeURIComponent(channelId)}&limit=20`, { headers: { Authorization: `Bearer ${secret}` } });
  return r.ok ? (await r.json()).markers || [] : [];
}

async function resolveName(name, target, near) {
  if (!name) return { ok: false, reason: 'empty-name', name };
  const variants = String(name).split(/\s*\/\s*|\s+або\s+|\s*\|\s*/u).map((v) => v.trim()).filter(Boolean);
  let last = null;
  for (const v of variants.length ? variants : [name]) {
    last = await resolveTargetSmart({ ...target, location_name: v, near }, { near });
    if (last.ok) return last;
  }
  return last;
}

const fmt = (ms) => new Date(ms).toISOString().slice(11, 19);
const cmd = process.argv[2];

if (cmd === 'new') {
  const saved = Number(fs.existsSync(cursorFile) ? fs.readFileSync(cursorFile, 'utf8') : 0);
  const since = process.argv.includes('--all') ? 0 : Number.isFinite(saved) ? saved : Date.now() - 20 * 60_000;
  const all = [...readMessages().values()].filter((p) => Date.parse(p.ts || 0) > since).sort((a, b) => (a.date - b.date));
  for (const p of all) {
    const media = (p.media || []).length ? ` [📷${p.media.length}]` : '';
    const parent = p.parentText ? `  ↩«${String(p.parentText).replace(/\s+/g, ' ').slice(0, 70)}»` : (p.replyTo ? `  ↩${p.replyTo}` : '');
    console.log(`${fmt(p.date * 1000)} ${p.chatRef}/${p.id} {${p.region || 'УКРАЇНА'}}${media}${parent}\n    ${String(p.text || '').replace(/\s+/g, ' ').slice(0, 400)}`);
  }
  const last = Math.max(since, ...all.map((p) => Date.parse(p.ts || 0) || 0).filter(Number.isFinite));
  fs.writeFileSync(cursorFile, String(last));
  console.log(`— ${all.length} повідомлень`);
} else if (cmd === 'post') {
  const labels = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
  { const dates = readMessages(); labels.sort((a, b) => (Number(dates.get(a.ref)?.date) || 0) - (Number(dates.get(b.ref)?.date) || 0)); }
  const msgs = readMessages();
  // --shift: уся порція зсувається в часі так, щоб останнє повідомлення було «щойно» — проміжки між ними зберігаються
  const lastDate = Math.max(0, ...labels.map((l) => Number(msgs.get(l.ref)?.date) || 0));
  // (останнє повідомлення свіже, <30 с — зсуву немає, але й притискати до «хвилина тому» не можна: це стискало 5 хв руху в секунди)
  const shifting = process.argv.includes('--shift') && lastDate > 0;
  const shift = shifting ? Math.max(0, Math.floor(Date.now() / 1000) - 30 - lastDate) : 0;
  for (const label of labels) {
    const p = msgs.get(label.ref);
    if (!p) { console.log(`✗ ${label.ref}: немає в логу`); continue; }
    const analysis = expandResponse({ info: !label.t?.length && !label.maps?.length, s: label.s || '', t: label.t || [], maps: label.maps || [] });
    // Карта: розмітка в тому ж форматі, що в DeepSeek (refs + m), картинки з логу каналу.
    const files = (p.media || []).filter((m) => m?.path).map((m) => path.resolve(root, 'telegram-ingest', m.path));
    Object.defineProperty(analysis, 'imageFiles', { value: files, enumerable: false });
    // свіжий час: щоб ціль була жива на мапі, навіть якщо розбір трохи запізнився
    // свій справжній час, якщо повідомленню ≤15 хв: запізніла карта (знімок 7 хв тому) з часом «зараз» не зійдеться з цілями,
    // які текстові канали вже повели далі, — і стане дублями. Старіші — як раніше, «щойно» (інакше одразу зникнуть).
    const nowSec = Math.floor(Date.now() / 1000), own = Number(p.date) || 0;
    const payload = { ...p, date: shifting ? own + shift : (nowSec - own <= 15 * 60 ? own : nowSec - 60), media: [] };
    // "edit": true — виправлення вже розміченого повідомлення (сервер приймає його як правку, а не відкидає як повтор)
    // "alias": true — виправлення як окреме повідомлення (службовий id), без прив'язки до цілей, за якими записаний оригінал
    if (label.alias) Object.assign(payload, { id: Number(p.id) * 100 + 1, replyTo: null, parentId: null, parentText: null, threadIds: [] });
    // "new": true (лише з alias) — я певен, що це окрема ціль: службовий допис каже трекеру «новий»
    if (label.alias && label.new) payload.text = 'Новий ' + String(p.text || '');
    if (label.alias) Object.assign(payload, { id: Number(p.id) * 100 + 10 + (nowSec % 89), date: nowSec - 5 });
    if (label.edit) Object.assign(payload, { isEdit: true, editedMessageId: p.id, originalMessageId: p.id, text: String(p.text || '') + ' ' });
    const ctx = await context(String(p.channelId));
    const resolved = await resolveTargets(analysis, payload, ctx, {
      resolveName,
      // як у pipeline: тезки звіряємо з живими цілями всіх каналів (карта — лише свого)
      liveContext: files.length ? ctx : await context(''),
      onUnresolved: (t, r) => console.log(`   ⚠ не знайдено «${t.location_name || t.target_point}»: ${r.reason}`),
    });
    fs.mkdirSync(path.dirname(teacherLog), { recursive: true });
    fs.appendFileSync(teacherLog, JSON.stringify({ ...p, ai: analysis, aiProcessedAt: new Date().toISOString(), teacher: true }) + '\n');
    if (resolved.length || payload.replyTo != null || (payload.region && /брянщ|курщ|бєлгородщ|білгородщ/iu.test(String(payload.text || '')))) await postToWorker({ ...payload, ai: { ...analysis, targets: resolved } });
    console.log(`✓ ${label.ref}: ${resolved.map((t) => `${t.mode} ${t.type}×${t.count || 1} ${t.location_name || ''}${t.target_point ? '→' + t.target_point : ''}${t.coordinates ? ` @${t.coordinates.lat.toFixed(2)},${t.coordinates.lon.toFixed(2)}` : ''}`).join(' | ') || 'без цілей'}`);
  }
}

if (cmd === 'map' || cmd === 'post') {
  const markers = await context('');
  console.log(`\nНа мапі ${markers.length}:`);
  for (const m of markers) {
    const p = m.position ? `${m.position.lat.toFixed(2)},${m.position.lon.toFixed(2)}` : '—';
    console.log(`  ${m.id} ${m.type} ×${m.count || 1} @${p} ${m.place || m.location || ''}${m.targetPoint ? ' → ' + m.targetPoint : ''}${Number.isFinite(m.course) ? ' ' + m.course + '°' : ''} ${m.region || ''} ${Math.round((m.ageSec || 0) / 60)}хв${m.approx ? ' ~' : ''}`);
  }
  // підозра на дубль: той самий вид, ≤25 км одна від одної і курси не розходяться (≤60°) або той самий пункт
  const km = (a, b) => { const r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const kindOf = (t) => /fpv|фпв/i.test(t) ? 'fpv' : /молні/i.test(t) ? 'molnia' : /каб/i.test(t) ? 'kab' : /ракет|х-|калібр|бандерол|іскандер/i.test(t) ? 'msl' : 'uav';
  const dupes = [];
  for (let i = 0; i < markers.length; i += 1) for (let j = i + 1; j < markers.length; j += 1) {
    const a = markers[i], b = markers[j];
    if (!a.position || !b.position || kindOf(a.type) !== kindOf(b.type)) continue;
    const d = km(a.position, b.position);
    const turn = Number.isFinite(a.course) && Number.isFinite(b.course) ? Math.abs(((a.course - b.course) % 360 + 540) % 360 - 180) : 0;
    const sameDest = a.destination && b.destination && km(a.destination, b.destination) <= 15;
    if ((d <= 25 && turn <= 60) || (sameDest && d <= 60 && turn <= 45)) dupes.push(`${a.id}~${b.id} ${Math.round(d)}км ${Math.round(turn)}°`);
  }
  console.log(dupes.length ? `‼ ПІДОЗРА НА ДУБЛЬ: ${dupes.join(', ')}` : '✓ дублів не видно');
}

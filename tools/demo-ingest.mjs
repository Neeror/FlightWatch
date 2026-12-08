/**
 * Локальна перевірка мапи: шле в /ingest кілька типових сценаріїв.
 *   node tools/demo-ingest.mjs [http://127.0.0.1:8787]
 * Секрет береться з .dev.vars (INGEST_SECRET). На прод не запускати.
 */
import fs from 'node:fs';

const base = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const host = new URL(base).hostname;
if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
  console.error('Тільки для локального запуску.');
  process.exit(1);
}
const vars = fs.readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8');
const secret = (vars.match(/^INGEST_SECRET\s*=\s*(.*)$/m)?.[1] || '').replace(/^['"]|['"]$/g, '').trim();

let seq = Date.now() % 1e6;
async function send(targets, extra = {}) {
  const payload = { channelId: extra.channelId || 'demo', chat: 'demo', id: seq++, date: Math.floor(Date.now() / 1000), ai: { targets }, ...extra };
  const r = await fetch(`${base}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
    body: JSON.stringify(payload),
  });
  console.log(r.status, await r.text());
}

// 1) «Курс на Полтаву» — без поточного місця (найчастіший випадок)
await send([{ type: 'Ударний БпЛА', mode: 'course', count: 3, target_point: 'Полтава', destination_coordinates: { lat: 49.589, lon: 34.551 }, region: 'Полтавська область' }]);
// 2) Той самий курс з іншого каналу — має оновити, а не продублювати
await send([{ type: 'Ударний БпЛА', mode: 'course', target_point: 'Полтава', destination_coordinates: { lat: 49.59, lon: 34.55 } }], { channelId: 'demo2' });
// 3) Точне місце + курс: над Ніжином, курс на Київ
await send([{ type: 'Ударний БпЛА', mode: 'over', location_name: 'Ніжин', coordinates: { lat: 51.048, lon: 31.886 }, target_point: 'Київ', destination_coordinates: { lat: 50.45, lon: 30.523 }, region: 'Чернігівська область' }]);
// 4) Крилата ракета з курсом на захід
await send([{ type: 'Крилата ракета', mode: 'course', course_deg: 280, target_point: 'Кропивницький', destination_coordinates: { lat: 48.508, lon: 32.262 } }]);
// 5) Реактивний БпЛА на Дніпро
await send([{ type: 'Реактивний БпЛА', mode: 'course', target_point: 'Дніпро', destination_coordinates: { lat: 48.465, lon: 35.046 } }]);

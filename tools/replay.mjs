/**
 * Прогін збережених повідомлень каналів через увесь конвеєр без Telegram:
 * DeepSeek (текст + картинки) → довідник/геопошук → POST у локальний Worker.
 *
 *   node tools/replay.mjs [файл.log] [--url http://127.0.0.1:8799] [--limit 30] [--dry]
 *
 * Час повідомлень підміняється на «зараз», щоб цілі були живі на мапі.
 * Працює тільки з локальним Worker. Викликає DeepSeek (платно, по запиту на повідомлення).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const file = args.find((a, i) => !a.startsWith('--') && !String(args[i - 1] || '').startsWith('--'))
  || path.join(root, 'telegram-ingest', 'shahed-messages.log');
const url = flag('--url', 'http://127.0.0.1:8799').replace(/\/+$/, '');
const limit = Number(flag('--limit', 40));
const dry = args.includes('--dry');

if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) {
  console.error('Прогін дозволено лише в локальний Worker.');
  process.exit(1);
}

// Налаштування треба виставити ДО імпорту конвеєра.
process.env.FLIGHTWATCH_INGEST_URL = `${url}/ingest`;
process.env.DEEPSEEK_MAX_CONCURRENCY = '1';
process.env.DRY_RUN = dry ? '1' : '0';
const { configurePipeline, queueAi, rememberMessage } = await import('../telegram-ingest/pipeline.mjs');
const { isAiEnabled } = await import('../telegram-ingest/ai-processor.mjs');
if (!isAiEnabled()) {
  console.error('DeepSeek вимкнено: потрібні DEEPSEEK_ENABLED=true і DEEPSEEK_API_KEY у .env');
  process.exit(1);
}

const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
const seen = new Map();
const payloads = [];
for (const line of lines) {
  let p; try { p = JSON.parse(line); } catch { continue; }
  const key = `${p.channelId}:${p.id}`;
  if (seen.get(key) === p.text && !(p.media || []).length) continue; // правка без змін
  seen.set(key, p.text);
  payloads.push(p);
}
const batch = payloads.slice(-limit);
console.log(`Прогін ${batch.length} повідомлень з ${path.basename(file)} → ${dry ? 'dry-run' : url}`);

configurePipeline({ aiLogFile: path.join(root, 'telegram-ingest', 'logs', 'replay-results.log') });

let ok = 0, empty = 0, failed = 0;
// Зберігаємо реальні проміжки між повідомленнями (стиснуті у 14 хв), щоб сервер міг виміряти швидкість.
const lastDate = Math.max(...batch.map((p) => Number(p.date) || 0));
const startedAt = Math.floor(Date.now() / 1000);
for (const original of batch) {
  const lag = lastDate && Number(original.date) ? Math.min(14 * 60, Math.max(0, lastDate - Number(original.date))) : 0;
  const payload = {
    ...original,
    date: Math.floor(Date.now() / 1000) - Math.max(0, lag - (Math.floor(Date.now() / 1000) - startedAt)),
    media: (original.media || []).filter((m) => m.status !== 'queued'),
  };
  rememberMessage(payload.channelId, { date: payload.date, text: payload.text });
  const done = new Promise((resolve) => configurePipeline({ onResult: (_p, targets, analysis, error) => resolve({ targets, analysis, error }) }));
  queueAi(payload);
  const { targets, analysis, error } = await done;
  const text = String(payload.text || '').replace(/\s+/g, ' ').slice(0, 90);
  if (error || !analysis) { failed += 1; console.log(`✗ ${payload.chatRef}/${payload.id} «${text}» — ${error?.message || 'немає відповіді ШІ'}`); continue; }
  if (!targets.length) { empty += 1; console.log(`· ${payload.chatRef}/${payload.id} «${text}» — цілей немає (${analysis.summary || ''})`); continue; }
  ok += 1;
  console.log(`✓ ${payload.chatRef}/${payload.id} «${text}»`);
  for (const t of targets) {
    const at = t.coordinates ? `${t.coordinates.lat.toFixed(3)},${t.coordinates.lon.toFixed(3)}` : '—';
    const to = t.destination_coordinates ? ` → ${t.target_point} (${t.destination_coordinates.lat.toFixed(3)},${t.destination_coordinates.lon.toFixed(3)})` : '';
    console.log(`    ${t.mode} ${t.type} ×${t.count || 1} ${t.location_name || ''} [${at}]${to}${t.course_deg != null ? ` курс ${t.course_deg}°` : ''}`);
  }
  // невелика пауза, щоб Worker встиг оновити контекст каналу
  await new Promise((r) => setTimeout(r, 300));
}
console.log(`\nГотово: з цілями ${ok}, без цілей ${empty}, помилок ${failed}.`);
process.exit(0);

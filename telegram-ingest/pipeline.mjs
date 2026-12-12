/**
 * Конвеєр ШІ: повідомлення → DeepSeek (текст і карти-картинки) → координати
 * з довідника → POST у Worker. Окремо від Telegram, щоб його можна було
 * прогнати на збережених повідомленнях (tools/replay.mjs).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeMessage, isAiEnabled } from "./ai-processor.mjs";
import { looksLikeInfoPost } from "./info-filter.mjs";
import { resolveTargetSmart, regionHints } from "./geo-search.mjs";
import { resolveTargets } from "./resolve-targets.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let aiLogFile = path.join(__dirname, "deepseek-results.log");
/** Опційний колбек для тестів/прогону: (payload, resolvedTargets, analysis) */
let onResult = null;
export function configurePipeline(options = {}) {
  if (options.aiLogFile) aiLogFile = options.aiLogFile;
  if ("onResult" in options) onResult = options.onResult;
}

// Адреса може бути задана як корінь сайту — тоді дописуємо /ingest.
const ingestUrl = (() => {
  const raw = String(process.env.FLIGHTWATCH_INGEST_URL || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.pathname === '/' || u.pathname === '') u.pathname = '/ingest';
    return u.toString();
  } catch { return raw; }
})();
const ingestSecret = String(process.env.INGEST_SECRET || '').trim();
const ingestTimeoutMs = Math.min(10_000, Math.max(5_000, Number(process.env.INGEST_TIMEOUT_MS || 8_000)));
const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const logsDir = path.join(__dirname, 'logs');
const unresolvedLogFile = path.join(logsDir, 'unresolved-locations.jsonl');
const resolvedLogFile = path.join(logsDir, 'resolved-locations.jsonl');
const dryRunLogFile = path.join(logsDir, 'dry-run.jsonl');
const unresolvedCounts = new Map();
fs.mkdirSync(logsDir, { recursive: true });

function logJsonLine(file, value) {
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`, 'utf8');
}
function unresolvedKey(target) {
  return `${String(target.location_name || '').trim().toLocaleLowerCase('uk-UA')}|${String(target.region || '').trim().toLocaleLowerCase('uk-UA')}`;
}
function recordUnresolved(target, resolved, payload) {
  const key = unresolvedKey(target);
  const lines = fs.existsSync(unresolvedLogFile) ? fs.readFileSync(unresolvedLogFile, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  const index = lines.findIndex((line) => { try { return JSON.parse(line).key === key; } catch { return false; } });
  let previousCount = unresolvedCounts.get(key) || 0;
  if (!previousCount && index >= 0) { try { previousCount = Number(JSON.parse(lines[index]).count) || 0; } catch {} }
  const count = previousCount + 1;
  unresolvedCounts.set(key, count);
  const record = { key, name: target.location_name || null, region: target.region || null, reason: resolved.reason, candidates: (resolved.variants || []).map((item) => item.name), count, channel: payload.chatRef, messageId: payload.id, updatedAt: new Date().toISOString() };
  if (index >= 0) lines[index] = JSON.stringify(record); else lines.push(JSON.stringify(record));
  fs.writeFileSync(unresolvedLogFile, `${lines.join('\n')}\n`, 'utf8');
}
function recordResolved(target, resolved, payload) {
  if (!['stem', 'fuzzy', 'initials', 'initials-nearest', 'nominatim', 'wikipedia'].includes(resolved.method)) return;
  logJsonLine(resolvedLogFile, { searched: target.location_name, region: target.region || null, matched: resolved.matchedName, method: resolved.method, score: resolved.score ?? null, coordinates: resolved.coordinates, channel: payload.chatRef, messageId: payload.id, at: new Date().toISOString() });
}
function writeDryRun(payload, target, resolved) {
  logJsonLine(dryRunLogFile, { channel: payload.chatRef, messageId: payload.id, text: String(payload.text || '').slice(0, 200), location_name: target.location_name || null, target_point: target.target_point || null, region: target.region || null, method: resolved.ok ? resolved.method : (resolved.reason === 'not-found' ? 'not found' : resolved.reason), coordinates: resolved.ok ? resolved.coordinates : null, at: new Date().toISOString() });
}

async function postToWorker(payload) {
  if (!ingestUrl || !ingestSecret) {
    console.error('Ingest is not configured: FLIGHTWATCH_INGEST_URL/INGEST_SECRET');
    return false;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ingestTimeoutMs);
    try {
      const response = await fetch(ingestUrl, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ingestSecret}` },
        body: JSON.stringify(payload),
      });
      if (response.ok) return true;
      if (response.status < 500 && response.status !== 429) {
        console.error(`Worker ingest rejected ${response.status}: ${payload.chatRef}/${payload.id}`);
        return false;
      }
    } catch (error) {
      console.error(`Worker ingest attempt ${attempt + 1}/3:`, error.message);
    } finally {
      clearTimeout(timer);
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
  }
  console.error('Worker ingest failed after 3 attempts; payload retained in local AI log', JSON.stringify(payload));
  return false;
}

/* ── контекст цілей із Worker (попередні точки для швидкості/курсу) ── */
const CONTEXT_TTL_MS = 10_000;
const contextCache = new Map();
let contextOrigin = '';
try { contextOrigin = new URL(ingestUrl).origin; } catch {}

async function loadContext(channelId) {
  if (!contextOrigin || !ingestSecret || !channelId) return [];
  const cached = contextCache.get(channelId);
  if (cached && Date.now() - cached.at < CONTEXT_TTL_MS) return cached.markers;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(5_000, ingestTimeoutMs));
  try {
    // '*' — усі активні цілі (для карт, що показують ситуацію з усіх джерел)
    const channel = channelId === '*' ? '' : channelId;
    const response = await fetch(`${contextOrigin}/ingest/context?channel=${encodeURIComponent(channel)}&limit=${channel ? 12 : 20}`, {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${ingestSecret}` },
    });
    if (!response.ok) return cached?.markers || [];
    const body = await response.json();
    const markers = Array.isArray(body.markers) ? body.markers : [];
    contextCache.set(channelId, { at: Date.now(), markers });
    return markers;
  } catch {
    return cached?.markers || [];
  } finally {
    clearTimeout(timer);
  }
}

/* ── коротка історія каналу для розуміння контексту ── */
const recentByChannel = new Map();
function rememberMessage(channelId, message) {
  if (!channelId) return;
  const list = recentByChannel.get(channelId) || [];
  list.push({ at: Number(message.date) * 1000 || Date.now(), text: message.text || '' });
  recentByChannel.set(channelId, list.slice(-10));
}


const aiQueue = [];
const aiConcurrency = Math.max(1, Number(process.env.DEEPSEEK_MAX_CONCURRENCY || 4));
const AI_QUEUE_MAX = Math.max(50, Number(process.env.DEEPSEEK_QUEUE_MAX || 200));
let aiActive = 0;

function queueAi(payload) {
  if (!isAiEnabled()) return;
  if (looksLikeInfoPost(payload)) {
    console.log(`[ai] інфо-пост, пропущено: ${payload.chatRef}/${payload.id}`);
    onResult?.(payload, [], { info: true, summary: 'prefilter', targets: [], maps: [] });
    return;
  }
  aiQueue.push(payload);
  if (aiQueue.length > AI_QUEUE_MAX) {
    const dropped = aiQueue.splice(0, aiQueue.length - AI_QUEUE_MAX);
    // найстаріші вже неактуальні, але мовчки їх не губимо
    console.warn(`[ai] черга переповнена: пропущено ${dropped.length} старих повідомлень (${dropped.map((p) => `${p.chatRef}/${p.id}`).join(', ')})`);
  }
  pumpAiQueue();
}

async function resolveName(name, target, near) {
  if (!name) return { ok: false, reason: 'empty-name', name };
  // «Барвінкове/Лозова», «Суми або Охтирка» — беремо перший варіант, що знайшовся.
  const variants = String(name).split(/\s*\/\s*|\s+або\s+|\s*\|\s*/u).map((v) => v.trim()).filter(Boolean);
  let last = null;
  for (const variant of variants.length ? variants : [name]) {
    last = await resolveTargetSmart({ ...target, location_name: variant, near }, { near });
    if (last.ok) return last;
  }
  return last;
}

function targetLabel(target) {
  return target.location_name || target.location || target.target_point || target.from_location || '[без назви]';
}

function pumpAiQueue() {
  while (aiActive < aiConcurrency && aiQueue.length) {
    const payload = aiQueue.shift();
    aiActive += 1;
    (async () => {
      // Карта показує цілі всіх джерел — зіставляємо з усіма активними цілями.
      const hasImages = (payload.media || []).some((m) => m.path && m.status !== 'queued');
      const context = await loadContext(hasImages ? '*' : payload.channelId);
      const near = context[0]?.position || null;
      const hints = regionHints(payload.region, near);
      const analysis = await analyzeMessage({
        ...payload,
        previousMarkers: context,
        recentMessages: recentByChannel.get(payload.channelId) || [],
        regionHints: hints,
      });
      if (!analysis) { onResult?.(payload, [], null); return; }
      if (analysis.info && !analysis.targets.length) {
        console.log(`[ai] інфо-пост: ${payload.chatRef}/${payload.id}`);
        onResult?.(payload, [], analysis);
        return;
      }

      const aiLine = JSON.stringify({ ...payload, ai: analysis, aiProcessedAt: new Date().toISOString() });
      fs.appendFileSync(aiLogFile, aiLine + "\n", "utf8");

      // усі живі цілі — щоб серед однойменних сіл вибрати те, куди вже летить ціль (і іншого каналу)
      const liveContext = hasImages ? context : await loadContext('*');
      const resolvedTargets = await resolveTargets(analysis, payload, context, {
        resolveName,
        liveContext,
        onResolved: (target, resolved) => {
          recordResolved(target, resolved, payload);
          if (dryRun) writeDryRun(payload, target, resolved);
        },
        onUnresolved: (target, resolved) => {
          recordUnresolved(target, resolved, payload);
          if (dryRun) writeDryRun(payload, target, resolved);
          console.warn(`[gazetteer] ${resolved.reason}: ${targetLabel(target)}`, resolved.variants?.map((item) => item.name));
        },
      });

      if (dryRun) {
        console.log(`[dry-run] ${payload.chatRef}/${payload.id}: ${resolvedTargets.length} resolved targets; Worker POST skipped`);
      // «Новий реактивний на Брянщині» — цілі на мапі ще немає, але трекер має знати, що з-за кордону зайде нова
      // відповідь без цілі теж шлемо: трекер чіпляє її до гілки цілі, щоб наступна відповідь на неї знайшла ціль
      } else if (resolvedTargets.length || payload.replyTo != null || (payload.region && ABROAD_ENTRY_RE.test(String(payload.text || ''))) ) {
        const posted = await postToWorker({ ...payload, ai: { ...analysis, targets: resolvedTargets } });
        if (posted) contextCache.delete(payload.channelId);
      }
      onResult?.(payload, resolvedTargets, analysis);
    })()
      .catch((error) => {
        console.error(`DeepSeek ${payload.chatRef}/${payload.id}:`, error.message);
        onResult?.(payload, [], null, error);
      })
      .finally(() => {
        aiActive -= 1;
        pumpAiQueue();
      });
  }
}


const ABROAD_ENTRY_RE = /брянщ|курщ|бєлгородщ|білгородщ/iu;
export { queueAi, rememberMessage, postToWorker, loadContext, pumpAiQueue };
export function queueSize() { return aiQueue.length + aiActive; }

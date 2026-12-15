import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import telegram from "telegram";
import sessions from "telegram/sessions/index.js";
import events from "telegram/events/index.js";
import editedMod from "telegram/events/EditedMessage.js";
import connections from "telegram/network/connection/index.js";
import input from "input";
import { matchMessage } from "./matcher.mjs";
import { customEmojiOf, withEmojiTypes } from "./custom-emoji.mjs";
import { validateAiConfig } from "./ai-processor.mjs";
import { configurePipeline, queueAi, rememberMessage } from "./pipeline.mjs";
import { refreshOccupied } from "./occupied.mjs";

const { TelegramClient } = telegram;
const { StringSession } = sessions;
const { NewMessage } = events;
const { EditedMessage } = editedMod;
const { ConnectionTCPObfuscated } = connections;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envPath)) for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
  const line = rawLine.trim();
  const match = line.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
}
const configPath = path.join(__dirname, "config.json");

if (!fs.existsSync(configPath)) {
  console.error("Немає config.json. Скопіюй config.sample.json → config.json.");
  process.exit(1);
}

const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
const apiId = Number(cfg.apiId);
const apiHash = String(cfg.apiHash || "").trim();
const phone = String(cfg.phone || "").trim();
if (!apiId || !apiHash || !phone) {
  console.error("В config.json потрібні apiId, apiHash і phone.");
  process.exit(1);
}

validateAiConfig();

const chats = Array.isArray(cfg.chats) ? cfg.chats : [];
// Області, які мають свій обласний канал: там загальноукраїнські канали лише уточнюють.
const coveredRegions = [...new Set(chats.map((c) => c.region).filter(Boolean))];
if (!chats.length) {
  console.error("Порожній chats у config.json.");
  process.exit(1);
}

const sessionFile = path.join(__dirname, String(cfg.sessionFile || "session.string"));
const logFile = path.join(__dirname, String(cfg.logFile || "shahed-messages.log"));
const aiLogFile = path.join(__dirname, String(cfg.aiLogFile || "deepseek-results.log"));
// У production усі канали проходять через один realtime ingest без вибіркового testMode.
const activeChats = chats;

const TRACK_TTL_MS = Number(cfg.trackTtlMinutes || 240) * 60_000;
configurePipeline({ aiLogFile });
const mediaDir = path.join(__dirname, String(cfg.mediaDir || "media"));
fs.mkdirSync(mediaDir, { recursive: true });

const sessionString = fs.existsSync(sessionFile) ? fs.readFileSync(sessionFile, "utf8").trim() : "";
const session = new StringSession(sessionString);

const client = new TelegramClient(session, apiId, apiHash, {
  connection: ConnectionTCPObfuscated,
  connectionRetries: 5,
});

await client.start({
  phoneNumber: async () => phone,
  password: async () => await input.text("Пароль 2FA (якщо є, інакше Enter): "),
  phoneCode: async () => await input.text("Код з Telegram: "),
  onError: (err) => console.error(err),
});

const saved = client.session.save();
if (saved !== sessionString) fs.writeFileSync(sessionFile, saved, "utf8");

// ── резолв каналів ────────────────────────────────────────────────
const registry = new Map();
const entities = [];

for (const chat of activeChats) {
  const ref = String(chat.id ?? chat.username ?? "").trim();
  if (!ref) continue;
  try {
    const target = /^-?\d+$/.test(ref) ? Number(ref) : ref;
    const entity = await client.getEntity(target);
    const raw = entity.id.toString();
    const meta = {
      ...chat,
      ref,
      label: chat.name || entity.title || entity.username || ref,
      entityId: raw,
    };
    for (const key of [raw, `-${raw}`, `-100${raw}`]) registry.set(key, meta);
    entities.push(entity);
    const flags = [
      chat.takeEdits === false ? "без правок" : "+правки",
      chat.takeReplies === false ? "без відповідей" : "+відповіді",
      chat.takeStatusOnly ? "+відбої/чисто" : null,
      chat.debug ? "debug" : null,
    ].filter(Boolean);
    console.log(
      `OK ${meta.label} → ${chat.mode || "filter"} [${(chat.categories || ["всі"]).join(", ")}] (${flags.join(", ")})`
    );
  } catch (e) {
    console.error(`FAIL ${ref}: ${e.message}`);
  }
}

if (!entities.length) {
  console.error("Жоден канал не зарезолвився.");
  await client.disconnect();
  process.exit(1);
}

// ── трекінг залогованих алертів (для reply/edit) ──────────────────
const tracked = new Map(); // "chatId:msgId" -> { ts, text, categories }
const key = (chatId, msgId) => `${chatId}:${msgId}`;

// Текст без підписів каналу («Підписатись», «Звʼязок з нами»…), пробілів і емодзі:
// канали часто правлять пост лише щоб додати футер — це не нові дані.
const FOOTER_RE = /(підпис|підпиш|звʼязок|зв'язок|звязок|наш додаток|наш чат|предложк|донат|підтрима)/i;
function coreText(text) {
  return String(text || "")
    .split(/\r?\n/)
    .filter((line) => !FOOTER_RE.test(line))
    .join(" ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}

function mediaId(message) {
  const media = message?.media;
  return String(media?.photo?.id ?? media?.document?.id ?? "");
}

const delivered = new Map(); // ключ доставки -> ts, щоб не обробляти дублікати

function prune() {
  const cutoff = Date.now() - TRACK_TTL_MS;
  for (const [k, v] of tracked) if (v.ts < cutoff) tracked.delete(k);
  const deliveredCutoff = Date.now() - 30 * 60_000;
  for (const [k, ts] of delivered) if (ts < deliveredCutoff) delivered.delete(k);
}
setInterval(prune, 10 * 60_000).unref?.();

// Межі окупації для відсіву авіації з загальних карт: свіжі з DeepState на старті й кожні 6 год.
async function refreshFront() {
  const r = await refreshOccupied().catch((error) => ({ error }));
  if (r?.updated) console.log(`[occupied] межі DeepState ${r.date} (${r.rings} полігонів)`);
  else if (!r?.error) console.log(`[occupied] межі DeepState: ${r?.date || "файл із public/data"}`);
}
refreshFront();
setInterval(refreshFront, 6 * 3600_000).unref?.();

function emit(payload) {
  const line = JSON.stringify(payload);
  console.log(line);
  fs.appendFileSync(logFile, line + "\n", "utf8");
}

function replyId(message) {
  return message.replyTo?.replyToMsgId ?? message.replyToMsgId ?? null;
}

function safeSegment(value) {
  return String(value ?? "unknown").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120) || "unknown";
}

function imageExtension(mime) {
  switch (String(mime || "").toLowerCase()) {
    case "image/png": return "png";
    case "image/webp": return "webp";
    case "image/gif": return "gif";
    default: return "jpg";
  }
}

async function saveMedia(message, meta) {
  if (!message.media) return [];
  const messageDir = path.join(mediaDir, safeSegment(meta.ref), safeSegment(message.id));
  fs.mkdirSync(messageDir, { recursive: true });
  const saved = [];
  const mediaItems = message.media?.className === "MessageMediaPhoto"
    ? [message.media]
    : message.media?.className === "MessageMediaDocument" && message.media.document?.mimeType?.startsWith("image/")
      ? [message.media]
      : [];
  for (let index = 0; index < mediaItems.length; index += 1) {
    try {
      const mime = mediaItems[index]?.photo?.mimeType || mediaItems[index]?.document?.mimeType;
      const filePath = path.join(messageDir, `photo-${index + 1}.${imageExtension(mime)}`);
      const downloaded = await message.downloadMedia({ outputFile: filePath });
      if (downloaded) {
        const resolved = typeof downloaded === "string" ? downloaded : filePath;
        saved.push({ type: "photo", path: path.relative(__dirname, resolved).replaceAll(path.sep, "/"), original: true });
      }
    } catch (error) {
      console.error(`media ${meta.ref}/${message.id}/${index + 1}:`, error.message);
    }
  }
  return saved;
}

function ancestors(entityId, parent) {
  const ids = [];
  let cur = parent;
  while (cur && cur.replyTo && ids.length < 6) { ids.push(cur.replyTo); cur = tracked.get(key(entityId, cur.replyTo)); }
  return ids;
}
function buildPayload(message, meta, result, extra = {}) {
  return {
    ts: new Date().toISOString(),
    date: message.date,
    id: message.id,
    channelId: meta.entityId,
    chat: meta.label,
    chatRef: meta.ref,
    region: meta.region || null,
    coveredRegions,
    matched: result.matched !== false,
    kind: result.kind,                 // alert | followup | edit | status | all | skip
    reason: result.reason || null,     // category | reply-to-tracked | status-only | edits-disabled | no-match
    categories: result.categories,
    hits: result.hits,
    status: result.status || null,
    isStatusUpdate: Boolean(result.status),
    replyTo: replyId(message) || null,
    parentId: extra.parentId || null,
    parentText: extra.parentText || null,
    parentCategories: extra.parentCategories || null,
    // предки в гілці (батько батька…): службове повідомлення без цілі посеред гілки не рве ланцюжок
    threadIds: extra.threadIds || [],
    isEdit: result.kind === "edit",
    editedMessageId: result.kind === "edit" ? message.id : null,
    originalMessageId: result.kind === "edit" ? message.id : null,
    editOf: result.kind === "edit" ? `${meta.entityId}:${message.id}` : null,
    hasMedia: Boolean(message.media),
    media: extra.media || [],
    link: /^[a-zA-Z]/.test(meta.ref) ? `https://t.me/${meta.ref}/${message.id}` : null,
    // кастомні емодзі (тип цілі значком, Kropuvainfo): id — у лог, відомі — словом у текст
    customEmoji: customEmojiOf(message),
    text: withEmojiTypes(message.text || "", customEmojiOf(message), meta.ref),
  };
}

async function handle(evt, { isEdit }) {
  try {
    const chatId = evt.chatId;
    if (chatId == null) return;
    const meta = registry.get(chatId.toString());
    if (!meta) return;

    const message = evt.message;
    if (!message) return;

    const selfKey = key(meta.entityId, message.id);
    // Telegram інколи доставляє той самий пост 2–3 рази (кілька update-потоків) —
    // без цього кожна копія йде в DeepSeek окремо.
    const deliveryKey = `${isEdit ? "e" : "n"}:${selfKey}:${coreText(message.text)}:${message.media ? 1 : 0}`;
    if (delivered.has(deliveryKey)) return;
    delivered.set(deliveryKey, Date.now());
    const rid = replyId(message);
    const parentKey = rid ? key(meta.entityId, rid) : null;
    const parent = parentKey ? tracked.get(parentKey) : null;

    const result = matchMessage(message.text, meta, {
      isReplyToTracked: Boolean(parent),
      isEdit,
      wasTracked: tracked.has(selfKey),
    });
    const media = message.media
      ? [{ type: "photo", path: `media/${safeSegment(meta.ref)}/${safeSegment(message.id)}/photo-1.jpg`, original: true, status: "queued" }]
      : [];

    // Telegram шле «правку» і без зміни тексту (реакції, форматування) — це не нові дані.
    // Для карт — так само, якщо картинка та сама (той самий id фото): інакше кожна правка = новий аналіз карти.
    // Карта з тим самим фото, де в підписі лише поправили час («02:5.» → «02:51»), — не нова.
    const prev = isEdit ? tracked.get(selfKey) : null;
    if (prev && mediaId(message) && prev.mediaId === mediaId(message)) return;
    if (prev && coreText(prev.text) === coreText(message.text) && (prev.mediaId || "") === mediaId(message)) return;

    rememberMessage(meta.entityId, message);
    if (!result.matched) return;

    emit(
      buildPayload(message, meta, result, {
        parentId: parent ? rid : null,
        parentText: parent ? parent.text : null,
        parentCategories: parent ? parent.categories : null,
        threadIds: ancestors(meta.entityId, parent),
        media,
      })
    );

    if (message.media) {
      saveMedia(message, meta).then((saved) => {
        if (!saved.length) console.error(`media ${meta.ref}/${message.id}: завантаження не повернуло файл`);
        else {
          console.log(`media saved ${meta.ref}/${message.id}: ${saved.map((item) => item.path).join(", ")}`);
          queueAi(buildPayload(message, meta, result, {
            parentId: parent ? rid : null,
            parentText: parent ? parent.text : null,
            parentCategories: parent ? parent.categories : null,
        threadIds: ancestors(meta.entityId, parent),
            media: saved,
          }));
        }
      }).catch((error) => console.error(`media ${meta.ref}/${message.id}:`, error.message));
    } else {
      queueAi(buildPayload(message, meta, result, {
        parentId: parent ? rid : null,
        parentText: parent ? parent.text : null,
        parentCategories: parent ? parent.categories : null,
        threadIds: ancestors(meta.entityId, parent),
        media: [],
      }));
    }

    // трекаємо і сам алерт, і його апдейти — щоб ланцюжок не рвався
    tracked.set(selfKey, {
      ts: Date.now(),
      text: message.text || "",
      mediaId: mediaId(message),
      categories: result.categories?.length ? result.categories : parent?.categories || [],
      replyTo: rid || null,
    });
    if (parent) parent.ts = Date.now();
  } catch (e) {
    console.error(e);
  }
}

// фільтр по каналах робиться в handle() через registry,
// у білдер entity не передаємо — gramJS на них падає
client.addEventHandler((evt) => handle(evt, { isEdit: false }), new NewMessage({}));
client.addEventHandler((evt) => handle(evt, { isEdit: true }), new EditedMessage({}));

// ── резервне опитування: Telegram інколи на години перестає пушити оновлення великих каналів ──
// Кожні POLL_MS забираємо останні пости кожного каналу самі. Нові id → як нове повідомлення,
// змінений editDate → як правка. Дублікати з пушем відсікає deliveryKey у handle().
const POLL_MS = Math.max(10_000, Number(process.env.POLL_MS) || 30_000);
const POLL_LIMIT = 10;
const pollState = new Map(); // entityId -> { lastId, edits: Map(msgId -> editDate) }
let pollBackoffUntil = 0;

async function pollChannel(entity, init = false) {
  const id = entity.id.toString();
  let messages = await client.getMessages(entity, { limit: POLL_LIMIT });
  const st = pollState.get(id) || { lastId: 0, edits: new Map() };
  // за 30 с канал (Запоріжжя під час атаки) може написати більше за POLL_LIMIT — добираємо все після lastId, нічого не губимо
  const oldest = Math.min(...[...messages].filter(Boolean).map((m) => m.id));
  if (!init && st.lastId && messages.length >= POLL_LIMIT && oldest > st.lastId + 1) {
    const more = await client.getMessages(entity, { limit: 60, minId: st.lastId });
    const have = new Set([...messages].filter(Boolean).map((m) => m.id));
    messages = [...messages, ...[...more].filter((m) => m && !have.has(m.id))];
  }
  const ordered = [...messages].filter(Boolean).sort((a, b) => a.id - b.id);
  let fresh = 0;
  for (const message of ordered) {
    const editDate = message.editDate || 0;
    if (!init) {
      if (message.id > st.lastId) { fresh += 1; await handle({ chatId: entity.id, message }, { isEdit: false }); }
      else if (editDate && editDate !== st.edits.get(message.id)) await handle({ chatId: entity.id, message }, { isEdit: true });
    }
    st.edits.set(message.id, editDate);
  }
  st.lastId = Math.max(st.lastId, ...ordered.map((m) => m.id), 0);
  for (const msgId of st.edits.keys()) if (msgId < st.lastId - 50) st.edits.delete(msgId);
  pollState.set(id, st);
  return fresh;
}

async function pollAll(init = false) {
  if (Date.now() < pollBackoffUntil) return;
  for (const entity of entities) {
    try {
      await pollChannel(entity, init);
    } catch (e) {
      const wait = Number(e.seconds) || 0;   // FloodWaitError
      if (wait) { pollBackoffUntil = Date.now() + (wait + 5) * 1000; console.error(`poll: flood wait ${wait}s`); return; }
      console.error(`poll ${entity.username || entity.id}:`, e.message);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

let polling = false;
await pollAll(true);
setInterval(async () => {
  if (polling) return;
  polling = true;
  try { await pollAll(false); } finally { polling = false; }
}, POLL_MS);

// ── keepalive: не даємо процесу тихо здохнути після обриву ─────────
setInterval(async () => {
  try {
    if (!client.connected) {
      console.log("reconnect...");
      await client.connect();
    } else {
      await client.getMe();
    }
  } catch (e) {
    console.error("keepalive:", e.message);
  }
}, 30_000);

console.log(`Слухаю ${entities.length} каналів (new + edited, опитування кожні ${POLL_MS / 1000} с). Лог: ${logFile}`);

process.once("SIGINT", async () => {
  try { await client.disconnect(); } finally { process.exit(0); }
});
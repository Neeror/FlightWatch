import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, "..", ".env");

function loadEnv() {
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!match || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
}

loadEnv();

const enabled = process.env.DEEPSEEK_ENABLED === "true";
const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
const baseUrl = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
const model = process.env.DEEPSEEK_MODEL || "deepseek-flash";
const timeoutMs = Number(process.env.DEEPSEEK_TIMEOUT_MS || 45_000);

export function isAiEnabled() {
  return enabled;
}

export function validateAiConfig() {
  if (enabled && !apiKey) throw new Error("DEEPSEEK_ENABLED=true, але в telegram-ingest/.env немає DEEPSEEK_API_KEY");
}

function mimeType(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".png": return "image/png";
    case ".webp": return "image/webp";
    case ".gif": return "image/gif";
    default: return null;
  }
}

const SYSTEM_PROMPT = [
  "Ти — диспетчер оперативної мапи повітряних цілей України.",
  "Твоє завдання — читати повідомлення моніторингових Telegram-каналів і перетворювати їх у рух цілей.",
  "Ти знаєш місцеву географію, скорочення та звички каналів. Не вигадуй фактів, яких немає в тексті.",
  "Поверни тільки валідний JSON без пояснень поза ним.",
].join(" ");

function compactMarkers(markers) {
  return (markers || []).slice(0, 12).map((m) => ({
    id: m.id,
    type: m.type,
    count: m.count || 1,
    age_min: Math.round((m.ageSec || 0) / 60),
    last_position: m.position ? [m.position.lat, m.position.lon] : null,
    route: (m.route || []).slice(-4).map((p) => [p.lat, p.lon, new Date(p.at).toISOString()]),
    location: m.location,
    region: m.region,
    target_point: m.targetPoint,
    speed_kmh: m.speedKmh,
    bearing: m.bearing,
    status: m.status,
  }));
}

function compactMessages(messages) {
  return (messages || []).slice(-8).map((m) => ({
    at: m.at ? new Date(m.at).toISOString() : null,
    text: String(m.text || "").slice(0, 400),
  }));
}

const MAP_RULES = [
  "КАРТИНКИ",
  "До повідомлення додано зображення. Якщо це карта або схема з цілями:",
  "• кожна іконка (або група іконок) цілі — окремий target; count = кількість іконок у групі;",
  "• location_name — найближчий ПІДПИСАНИЙ на карті населений пункт біля іконки (беремо підпис з карти, не вигадуємо);",
  "• стрілка/пунктир від цілі — курс: course_deg = напрямок стрілки (0=північ, 90=схід); target_point — населений пункт, у який упирається стрілка, якщо він підписаний;",
  "• mode=\"over\", якщо видно місце цілі; mode=\"course\", якщо видно лише напрямок на місто;",
  "• тип — за формою іконки або легендою (дрон-трикутник = «Ударний БпЛА», ракета = «Крилата ракета» тощо);",
  "• не дублюй ціль, якщо вона вже є в тексті повідомлення або серед активних цілей — тоді поверни її target_id.",
  "Якщо зображення — не карта з цілями (фото, реклама, скріншот тривог), не бери з нього targets.",
].join("\n");

function buildPrompt(payload, hasImages = false) {
  const now = new Date(payload.date ? Number(payload.date) * 1000 : Date.now());
  const hints = payload.regionHints || {};
  const previous = compactMarkers(payload.previousMarkers);
  return [
    "КОНТЕКСТ КАНАЛУ",
    `Канал: ${payload.chatRef}; область каналу: ${payload.region || "не задана"}; зараз: ${now.toISOString()} (${now.getTime()} ms).`,
    hints.nearby?.length
      ? `Орієнтири регіону (для розшифрування скорочень): ${hints.nearby.join(", ")}.`
      : "",
    previous.length
      ? `Активні цілі цього каналу зараз:\n${JSON.stringify(previous)}`
      : "Активних цілей цього каналу немає.",
    payload.recentMessages?.length
      ? `Останні повідомлення каналу:\n${JSON.stringify(compactMessages(payload.recentMessages))}`
      : "",
    payload.parentText ? `Це відповідь на повідомлення: ${String(payload.parentText).slice(0, 600)}` : "",

    "ПРАВИЛА РОЗБОРУ",
    "1. «над X», «у X», «в X», «в районі X», «біля X», «повз X» — ціль ЗАРАЗ там: mode=\"over\", location_name=X.",
    "2. «на X», «курсом на X», «летить на X», «у напрямку X», «рухається до X», «прямує на X», «далі на X» — X це точка призначення: mode=\"course\", target_point=X. Моніторингові канали «на X» майже завжди пишуть саме про курс. location_name — останнє відоме місце цілі з previous_markers, якщо воно є; НЕ підставляй X у location_name.",
    "2а. «з X на Y», «від X курсом на Y» — mode=\"over\", location_name=X, target_point=Y.",
    "2б. «на А/Б» — ОДНА ціль (група) з target_point=А; Б додай у route. Не розбивай на кілька targets.",
    "3. Кілька рядків/областей з різними цілями — окремий target для кожного рядка. Кількість («2 БпЛА», «група з 3») — це count, а не кілька targets.",
    "3а. «+1», «ще 1», «плюс» — нова ціль поруч із попередньою того ж каналу (target_id=null), той самий курс, якщо інший не вказано.",
    "4. Знайди, до якої активної цілі належить оновлення, і поверни її id у target_id. Якщо це нова ціль — target_id=null. Не прив'язуй повідомлення до цілі іншого типу або далекої області.",
    "5. Скорочення розшифровуй за орієнтирами регіону: «М. Л» = Михайло-Лукашеве, «В. Л.» = Великий Луг тощо. Якщо назва неоднозначна — постав найімовірнішу й познач у uncertainties.",
    "6. course_deg — азимут у градусах (0=північ, 90=схід), якщо напрямок задано сторонами світу або його можна порахувати від останньої позиції до target_point. Інакше null.",
    "7. speed_kmh — оцінка швидкості: якщо є остання позиція з часом і нова точка/час, порахуй відстань / час і постав число; інакше null. Сервер перевірить і обмежить.",
    "8. «чисто», «відбій», «збито», «знищено», «впав», «вибух», «чули» — mode=\"clear\", is_cancelled=true. Для clear обов'язково заповни target_id, якщо відомо, інакше location_name/region.",
    "9. count — кількість цілей у групі («2 групи», «3 БпЛА»), інакше 1.",
    "10. Для стратегічної авіації/флоту без конкретної поточної цілі targets=[].",
    "11. Тип пиши по-українськи: «Ударний БпЛА», «Реактивний БпЛА», «Розвідувальний БпЛА», «Крилата ракета», «Балістика», «КАБ», «FPV дрон», «БпЛА «Молнія»». Якщо невідомо — «unknown».",

    "ФОРМАТ ВІДПОВІДІ",
    `{"summary":"коротко","targets":[{"target_id":null,"type":"Ударний БпЛА","count":1,"mode":"over|course|clear|unknown","location_name":"поточне місце або null","from_location":"звідки, якщо сказано, або null","target_point":"куди летить, або null","route":["проміжна 1"],"region":"область/район або null","direction":"текстом або null","course_deg":null,"speed_kmh":null,"is_cancelled":false,"status":"moving|clear|hit|down|explosion|unknown","confidence":0.0,"evidence":"уривок"}],"assessment":true,"uncertainties":["..."]}`,
    "Не повертай coordinates. Назви — лише назва населеного пункту в називному відмінку (без прийменників, району, громади, скісних рисок і дужок): «Запоріжжя», а не «Запоріжжя(…)».",

    hasImages ? MAP_RULES : "",

    "ПОВІДОМЛЕННЯ",
    String(payload.text || "[тексту немає]"),
  ].filter(Boolean).join("\n\n");
}

export async function analyzeMessage(payload) {
  if (!enabled || !apiKey) return null;

  const images = [];
  for (const item of payload.media || []) {
    if (!item.path || item.status === "queued") continue;
    const absolutePath = path.resolve(__dirname, item.path);
    if (!fs.existsSync(absolutePath)) continue;
    const mime = mimeType(absolutePath);
    if (!mime) continue;
    if (fs.statSync(absolutePath).size > 8 * 1024 * 1024) continue;
    const base64 = fs.readFileSync(absolutePath).toString("base64");
    images.push({ type: "image_url", image_url: { url: `data:${mime};base64,${base64}`, detail: "high" } });
    if (images.length >= 4) break;
  }
  const content = [{ type: "text", text: buildPrompt(payload, images.length > 0) }, ...images];

  const call = async (extraInstruction = null) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          stream: false,
          temperature: 0.1,
          response_format: { type: "json_object" },
          max_tokens: 4_096,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: extraInstruction ? [...content, { type: "text", text: extraInstruction }] : content },
          ],
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`DeepSeek HTTP ${response.status}: ${body.error?.message || JSON.stringify(body)}`);
      const text = body.choices?.[0]?.message?.content;
      if (!text) throw new Error("DeepSeek повернув порожню відповідь");
      return text;
    } finally {
      clearTimeout(timer);
    }
  };

  let text = await call();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    console.error("DeepSeek JSON parse failed, retrying", JSON.stringify({ id: payload.id, error: error.message }));
    text = await call("Попередня відповідь була невалідним JSON. Поверни ЛИШЕ валідний JSON за схемою.");
    try {
      parsed = JSON.parse(text);
    } catch (second) {
      console.error("DeepSeek JSON parse failed twice", JSON.stringify({ id: payload.id, raw: text.slice(0, 1_000) }));
      return null;
    }
  }
  if (!Array.isArray(parsed.targets)) parsed.targets = [];
  return parsed;
}

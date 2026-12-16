/**
 * DeepSeek: текст і карти моніторингових каналів → цілі.
 *
 * Швидкість:
 *  • незмінні правила йдуть першим (system) повідомленням — DeepSeek кешує цей префікс;
 *  • відповідь у компактних рядках-масивах, а не об'єктах: 300 цілей ≈ 9 тис. токенів;
 *  • для тексту міркування вимкнено (≈3× швидше), для карт — увімкнено (точніші координати);
 *  • довгий текст ділиться на блоки за порожніми рядками й обробляється паралельно.
 * Швидкість і курс ШІ не рахує: це робить сервер з часу й місць повідомлень.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mapProfileFor, textProfileFor } from "./channel-profiles.mjs";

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
const timeoutMs = Math.max(30_000, Number(process.env.DEEPSEEK_TIMEOUT_MS || 120_000));
const mapThinking = process.env.DEEPSEEK_MAP_THINKING !== "false";
const textThinking = process.env.DEEPSEEK_TEXT_THINKING === "true";
const CHUNK_CHARS = 1_800;
const MAX_PARALLEL_CHUNKS = 6;

export function isAiEnabled() { return enabled; }

export function validateAiConfig() {
  if (enabled && !apiKey) throw new Error("DEEPSEEK_ENABLED=true, але в .env немає DEEPSEEK_API_KEY");
}

function mimeType(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case ".jpg": case ".jpeg": return "image/jpeg";
    case ".png": return "image/png";
    case ".webp": return "image/webp";
    default: return null;
  }
}

export const TYPE_LABELS = Object.freeze({
  SH: "Ударний БпЛА", JT: "Реактивний БпЛА", G5: "Реактивний БпЛА «Герань-5»", GK: "Реактивний БпЛА «Герань-5К5»",
  RC: "Розвідувальний БпЛА", ML: "БпЛА «Молнія»",
  FP: "FPV дрон", LN: "Ланцет", CR: "Крилата ракета", KL: "Крилата ракета «Калібр»", IK: "Крилата ракета «Іскандер-К»", FL: "Крилата ракета «Філін»", BN: "Ракета «Бандероль»", BL: "Балістика",
  KB: "КАБ", AV: "Авіація", UN: "unknown",
});

/* Незмінна частина — кешується DeepSeek. Не вставляти сюди нічого змінного (час, канал). */
export const SYSTEM_PROMPT = `Ти — диспетчер мапи повітряних цілей України. Читаєш повідомлення й карти моніторингових Telegram-каналів і повертаєш лише цілі, що ЗАРАЗ у повітрі. Не вигадуй. Відповідь — тільки JSON.

ТИПИ (код): SH ударний БпЛА / шахед / герань-2 / мопед / гербера; JT реактивний БпЛА (Герань-3/4, «реактив», «реактивний шахед», «РБпЛА» без уточнення моделі); G5 Герань-5; GK Герань-5К5 («5К5»); RC розвідувальний (Орлан, Zala, Supercam, Мерлін); ML Молнія; FP FPV; LN Ланцет; CR крилата ракета (Х-101, Х-55, Х-59/69, «швидкісна ціль», «ракета» без уточнення); KL Калібр (крилата ракета з моря, «калібри»); IK Іскандер-К (крилата ракета з суші); FL Філін (крилата ракета, окремий тип — не Герань-5К5); BN бандероль; BL балістика (Іскандер-М, Кинджал, КН-23, С-300/400 по землі); KB КАБ / УМПК / авіабомба; AV авіація (Су, МіГ, Ту, А-50, «тактична/стратегічна авіація»); UN невідомо.

ІНФОРМАЦІЙНІ ПОСТИ → {"info":true,"t":[],"maps":[]}: збори коштів, новини, наслідки ударів, пожежі, заклики, реклама, донати, подяки, опитування, статистика («за ніч збито 50»), «дорозвідка» без конкретної цілі, «стоп, багато повідомлень», загрози без конкретної цілі («загроза КАБ для району», «можливі пуски», «активність авіації»), карти тривог, оголошення/відбій ТРИВОГИ по району. Але «збито / впав / чисто» про конкретну ціль — це не інфо, а статус цілі.

ТЕКСТ → масив t, кожна ціль — рядок:
[тип, кількість, режим, де_зараз, куди, звідки, область, курс_град, статус, [далі], id]
• id (останній) — id активної цілі з контексту, якщо повідомлення оновлює ту саму ціль; інакше null.
• режим: "over" — ціль зараз над місцем; "course" — летить на місто; "clear" — знищена / впала / зникла / відбій по ній.
• «над X», «в районі X», «біля X», «повз X», «у X» → over, де_зараз=X.
• «на X», «курсом на X», «в бік / в сторону / у напрямку X», «летить / прямує / рухається на X», «далі на X» → course, куди=X.
• «з X на Y», «від X на Y», «повз X на Y», «через X на Y», «X на Y»: X — населений пункт → over, де_зараз=X, куди=Y. X — край («з Брянщини», «з Харківщини», «з моря», «з Криму», «з Білорусі») → course, звідки=X, куди=Y.
• «західніше / східніше / північніше / південніше X», «акустика <тип> X», «X» (сама назва у відповіді) → over, де_зараз=X. «Курс X», «вектор X», «до X» → course, куди=X.
• «без фіксації», «зник», «не фіксується», «втратили», «дорозвідка» у відповідь на ціль чи по її області → clear, статус "lost", id цієї цілі (її загубили, а не збили). «Падають», «впали», «знижуються» (КАБ) → clear, "hit".
• «X зник», «X не фіксується» у відповідь на пост з кількома цілями → clear з де_зараз=X (саме ту, що біля X), інші цілі поста лишаються.
• Пост про кілька цілей («1 реактив A курс B 1 реактив C») — окремий рядок на кожну, де_зараз пиши навіть невідомий район/вулицю (Малий, Мокрянка, Бородок) — за ним шукається ціль гілки.
• «+ реактив», «+1», «новий», «додатково» → нова ціль (окремий рядок, без id).
• «Наразі в області: 1 на A, 1 на B», «Станом на 17:58: …» — повний перелік цілей області: окремий рядок на КОЖНУ ціль з її кількістю; цілей області, яких тут немає, уже немає.
• «Далі…», «Потім…» — продовження тієї ж цілі (не нова), навіть якщо далі в пості є «новий» про іншу.
• Група «3х на X», про яку інший канал пише по одній («1 на Y», «1 на Z») — це ті самі цілі, кожен рядок зі своєю кількістю.
• «Загальна по реактивним: 1 від A на B, 1 від C на D» — теж повний перелік: рядок на кожну ціль (over, де_зараз=A, куди=B).
• «Від X повз Y на Z» → over, де_зараз=Y, куди=Z, звідки=X (X — місто/район, пиши як є: за ним шукається ціль гілки).
• «Другий реактивний також тут, 2 на X», «обидва біля Y» — дві цілі злились у групу: ОДИН рядок з кількістю 2 (не «новий»).
• «1 без фіксації 1 курс X» у відповідь на групу — два рядки: clear lost з кількістю 1 і course на X з кількістю 1.
• «<Область> - дорозвідка по БпЛА», «більше не спостерігається» → clear lost, область = ця область.
• «Вибух» / «Мінус» у відповідь на ціль → clear hit/down саме цієї цілі (дай id).
• Тип не названо і батьківської цілі немає («1 на Гребені») — UN, не SH: тип дасть інший канал.
• Скорочення розкривай: «на БЦ» → "Біла Церква". «Запоріжжя чисто! Область чисто» → clear "clear" з областю, без місця.
• «Заходить з Полтавщини на X», «з Кіровоградщини на X» → звідки = область як є: ціль іде з сусідньої області.
• Область рядка — та, де зараз місце цілі: «Рівненщина: курсом на Клевань з Волині» → область Рівненська, звідки "Волинська область". Ціль перелетіла межу — це та сама ціль, просто в новій області.
• «+ новий з Брянщини» у відповідь на список області — одна НОВА ціль: звідки "Брянська область", куди — область списку ("Чернігівська область"). Якщо обласний канал тим часом пише «1х на Брянщині» — ціль ще за кордоном, рядка не треба.
• «1 на Черняхів», «на Брусилів» у київському каналі — відомі містечка сусідньої Житомирщини; область рядка все одно канальна, місце шукає геокодер.
• Відповідь на загальну карту чи зведення не означає ту саму ціль: дай id лише якщо ясно, про яку з них.
• Зведення області, де всі цілі лише за кордоном («Станом на 19:13: 1х реактивний на Брянщині») — над областю цілей немає: рядок clear зі статусом "clear" і областю каналу, без місця.
• Ціль ще в Росії («новий на Брянщині», «2 реактивні на Брянщині», «над Курщиною») — рядка немає, доки не назвуть курс на місто України. Тоді звідки="Брянщина".
• Зведення лише з кількістю по областях без міст («Реактивний 2 грп.») — без рядків у t (місця беруться з карти).
• «на А/Б», «на А/Б/В», «на А або Б», «через А на Б», «курс А, Б, В» → ОДНА ціль, куди=А, далі=["Б","В"]. Не розбивай перелік міст на кілька цілей.
• кількість: «2 БпЛА», «дві», «пара», «група 3», «×4», «(2х)», «3 грп.» → число; одна група = один рядок з кількістю, НЕ кілька однакових рядків. «+1», «ще один», «новий», «інший» → новий рядок (id=null), тип і курс як у попередньої цілі.
• відповідь на повідомлення («Це відповідь на: …») або коротке продовження («Далі на X», «Тополя», «Повз Y») без «+1/ще/новий» — та сама ціль: тип і кількість з батьківської, id тієї активної цілі.
• відповідь у гілці («Далі на X»), а в «Активних цілях» цілі цієї гілки немає — звідки = останнє місце з батьківського повідомлення («Прямує на Стодоли» → звідки="Стодоли»): ціль уже там, а не біля кордону.
• тип не названо, але це продовження — тип цілі, яку продовжуєш; UN лише коли тип справді невідомий.
• «+3, загалом 9», «вже 4 од.», «6х (включно з новими)» у гілці групи — це та сама група з новою кількістю: ОДИН рядок, кількість = загальна (9, 4, 6), id групи. Не новий рядок «+3».
• «в зону» / «в ЧЗВ» (київські канали) = Чорнобильська зона: куди "Чорнобиль" (Київська область), це не нова ціль, а ті, що йдуть з Чернігівщини коридором Славутич → ЧЗВ.
• Типові маршрути реактивних (бірюзові лінії): з Брянщини захід Чернігівщини (Ріпки / Довжик / Славутич) → ЧЗВ → вздовж кордону з Білоруссю (північ Житомирщини → Дубровиця) → Волинь (Камінь-Каширський, Ковель, Любомль), відгалуження на Луцьк, Рівне, Кременець; другий — Борзна → Прилуки → Драбів → Черкаси. «Ріпки–Довжик–Славутич» — це початок типового маршруту: куди=останній названий пункт, далі не вигадуй (трекер сам поведе коридором).
• «кружляє біля X», «баражує над X», «робить кола» → over, де_зараз=X, куди=null (ціль тримається району X).
• «на X зі сходу / із заходу / з півночі / з півдня» → course, куди=X, звідки="схід"/"захід"/"північ"/"південь" — це підказка напрямку, не місто.
• Кілька цілей одним постом без гілок («Реактивний на A. Реактивний на B. Реактивний над C курс D») — кожна окремим рядком; id давай лише тій, що справді продовжує активну ціль (те саме місце чи курс поруч), решта id=null.
• район / мікрорайон / міст / завод великого міста («Тополя», «Шевчик», «Салтівка», «Вантовий», «ТЕЦ») — пиши назву як є, область = область каналу.
• «на Полтавщину» / «в бік Харківщини» — куди = назва області як є («Полтавщина»).
• заголовок блоку («Житомирщина:», «Рівне:») — область для рядків під ним.
• курс_град лише зі сторін світу: північ 0, пн-схід 45, схід 90, пд-схід 135, південь 180, пд-захід 225, захід 270, пн-захід 315; інакше null.
• статус: null; «збито / знищено / мінус» → "down"; «впав / вибух / приліт / X почули» → "hit"; «чисто / зник / відбій по цілі» → "clear". Для clear дай id або місце.
• назви — лише населений пункт у називному відмінку, без «с.», «м.», району, дужок: «на Гощу» → "Гоща", «в сторону Народыч» → "Народичі".
• канал часто веде ОДНУ ціль серією повідомлень («курсом на Забороль», потім «курсом на Шпанів» у тій самій області) — це оновлення: дай id активної цілі того ж типу.
• канали часто РЕДАГУЮТЬ свій пост: дописують «оновлено» з новим місцем — це та сама ціль, оновлений рядок; «оновлено ❎» / «неактуально» — ціль закрита: рядок зі статусом "clear".
• російський текст розбирай так само.
ПРИКЛАДИ (вхід → рядок):
«2 шахеди над Малином» → ["SH",2,"over","Малин",null,null,null,null,null,[],null]
«БпЛА курсом на Коростень» → ["SH",1,"course",null,"Коростень",null,null,null,null,[],null]
«Рівне: курсом на Забороль» → ["UN",1,"course",null,"Забороль",null,"Рівненщина",null,null,[],null]
«БпЛА з Овруча на Коростень» → ["SH",1,"over","Овруч","Коростень",null,null,null,null,[],null]
«3 БпЛА з Брянщини на Шостку» → ["SH",3,"course",null,"Шостка","Брянщина",null,null,null,[],null]
«реактивний на Чуднів/Попільню» → ["JT",1,"course",null,"Чуднів",null,null,null,null,["Попільня"],null]
«шахед над Ніжином, курс північ» → ["SH",1,"over","Ніжин",null,null,null,0,null,[],null]
«мінус шахед над Бердичевом» → ["SH",1,"clear","Бердичів",null,null,null,null,"down",[],null]
При "course" місто, НА яке летить, — завжди 5-та позиція (куди), а 4-та (де_зараз) = null. Кожен рядок рівно з 11 елементів.

КАРТИ (картинки) → масив maps, на кожну картинку:
{"i":номер_з_0,"k":"targets|alerts|other","refs":[[назва,x,y],...],"m":[[тип,x,y,hx,hy,курс_img,кількість,підпис,id],...]}
• x,y — частка ширини / висоти від лівого верхнього кута (0..1, 3 знаки).
• спершу прочитай ЛЕГЕНДУ на карті та опис каналу: колір / форма → тип.
• Реактивні на легенді (StrategicaviationT): Герань-4 — стрілка-«літак» → JT; Герань-5 — тонкий хрестик зі скошеними крилами → G5; Герань-5К5 — товстіший корпус, прямі широкі крила і хвостовий хрестик → GK. Порівняй іконку з легендою, а не вгадуй; ніс — кінець без хвостового хрестика (курс_img туди).
• refs — 5–10 ЧІТКИХ підписів міст: по краях і в центрі карти ТА обовʼязково найближчий підпис до КОЖНОЇ іконки цілі (карта не пласка, прив'язка точна лише біля підписів); точка = крапка / центр міста, не середина тексту. Лише реально видимі підписи.
• m — кожна іконка / стрілка цілі: x,y — центр іконки або хвіст стрілки; hx,hy — вістря стрілки чи кінець пунктиру, якщо є, інакше null; курс_img — куди дивиться ніс іконки на картинці (0 = вгору, 90 = вправо, 180 = вниз, 270 = вліво), якщо стрілки немає, інакше null; підпис — текст біля іконки або null.
• стрілка-ДУГА пройденого шляху (Radar_Dnipra, Черкаське небо — ціль намальована лінією зі стрілкою на кінці): hx,hy — вістря наконечника (там ціль зараз); x,y — точка на ОСТАННЬОМУ відрізку лінії безпосередньо перед наконечником (не початок дуги!) — курс визначає напрям наконечника.
• курс_img іконки — куди дивиться НІС: у трикутника-шахеда (помаранчевий дельта-трикутник) ніс — гострий кут НАВПРОТИ вирізу-хвоста; у стрілки-літака — вістря. Перевір кожну іконку окремо, не став однаковий кут усім.
• Іконка з КРУГОВОЮ стрілкою / колом-стрілкою навколо (Герань-4 «кружляє над Запоріжжям») — ціль кружляє на місці: підпис="кружляє", курс_img=null, hx,hy=null.
• НЕ цілі: іконки легенди, логотипи, водяні знаки, аеродроми / трикутники пуску, зафарбовані області, кола міст.
• AV на карті не повертай. k="alerts" і "other" → m=[].
• id іконки (9-та позиція) — ОБОВʼЯЗКОВО звір кожну іконку з «Активними цілями»: та сама ціль = того ж виду, «де зараз» / lat,lon до ~50 км від іконки і курс не протилежний (різниця < 90°) → дай її id. Одна активна ціль — щонайбільше одній іконці; група ×N — одній іконці. Нема такої → null (нова ціль). Карта — лише уточнення місця й курсу вже відомих цілей; нову ціль з карти став, лише коли поруч справді жодної.
• Ціль з картинки — ТІЛЬКИ в m, не дублюй її в t. У t — лише цілі з тексту повідомлення.
• Якщо цілей 300 — перелічи всі, без пропусків.

ФОРМАТ: {"info":false,"s":"до 12 слів","t":[...],"maps":[...]}`;

function compactMarkers(markers) {
  const r2 = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);
  return (markers || []).slice(0, 25).map((m) => [
    m.id, m.type, m.count || 1, m.region || null, m.place || m.location || null, m.targetPoint || m.destination?.label || null,
    Number.isFinite(m.course) ? m.course : null, r2(m.position?.lat), r2(m.position?.lon),
    Math.round((m.ageSec || 0) / 60),
  ]);
}

function contextBlock(payload, { imagesCount = 0, chunkNote = null } = {}) {
  const now = new Date(payload.date ? Number(payload.date) * 1000 : Date.now());
  const hints = payload.regionHints || {};
  const recent = (payload.recentMessages || []).slice(-6).map((m) => String(m.text || "").replace(/\s+/g, " ").slice(0, 200));
  const profile = imagesCount ? mapProfileFor(payload.chatRef, payload.mapProfile) : null;
  const textProfile = textProfileFor(payload.chatRef, payload.textProfile);
  return [
    `Канал: ${payload.chatRef || "?"}; область каналу: ${payload.region || "не задана"}; час: ${now.toISOString()}.`,
    payload.region
      ? `Це ОБЛАСНИЙ канал — головне джерело для своєї області (акустика, точні місця).`
      : `Це ЗАГАЛЬНОУКРАЇНСЬКИЙ канал — лише уточнення.${payload.coveredRegions?.length ? ` Обласні канали є для: ${payload.coveredRegions.join(", ")}. Для цих областей: якщо в активних цілях є ціль того ж типу в тій самій області — дай її id (не створюй нову).` : ""}`,
    textProfile ? `Як читати цей канал: ${textProfile}` : "",
    hints.nearby?.length ? `Орієнтири області: ${hints.nearby.join(", ")}.` : "",
    payload.previousMarkers?.length
      ? `Активні цілі [id, тип, к-сть, область, де зараз, куди, курс°, lat, lon, хв тому]:\n${JSON.stringify(compactMarkers(payload.previousMarkers))}`
      : "Активних цілей немає.",
    recent.length ? `Попередні повідомлення каналу:\n${recent.map((t) => `- ${t}`).join("\n")}` : "",
    payload.parentText ? `Це відповідь на: ${String(payload.parentText).slice(0, 500)}` : "",
    imagesCount ? `Картинок: ${imagesCount}.${profile ? ` Як читати карти цього каналу: ${profile}` : ""}` : "",
    chunkNote || "",
    `ПОВІДОМЛЕННЯ:\n${String(payload.text || "[тексту немає]")}`,
  ].filter(Boolean).join("\n\n");
}

/** Довгий текст → блоки за порожніми рядками, кожен ≤ CHUNK_CHARS. */
export function splitText(text, limit = CHUNK_CHARS) {
  const value = String(text || "");
  if (value.length <= limit) return [value];
  const blocks = value.split(/\n\s*\n/);
  const chunks = [];
  let current = "";
  for (const block of blocks) {
    if (block.length > limit) {
      for (const line of block.split("\n")) {
        if ((current + "\n" + line).length > limit && current) { chunks.push(current); current = ""; }
        current = current ? `${current}\n${line}` : line;
      }
      continue;
    }
    if ((current + "\n\n" + block).length > limit && current) { chunks.push(current); current = ""; }
    current = current ? `${current}\n\n${block}` : block;
  }
  if (current) chunks.push(current);
  return chunks;
}

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v) => (v == null || v === "" || v === "null" ? null : String(v).trim() || null);
function typeLabel(code) {
  const key = String(code || "").toUpperCase();
  return TYPE_LABELS[key] || str(code) || "unknown";
}

/** Рядок тексту t → об'єкт цілі для решти конвеєра. Підтримує й об'єкти (якщо ШІ так відповів). */
export function expandTextRow(row) {
  if (row && !Array.isArray(row) && typeof row === "object") return row;
  if (!Array.isArray(row)) return null;
  // Якір — код типу: якщо модель додала щось перед ним (старий формат з id першим), зсуваємо.
  const isCode = (v) => typeof v === "string" && Object.hasOwn(TYPE_LABELS, v.toUpperCase());
  let cells = row;
  if (!isCode(cells[0]) && isCode(cells[1])) cells = [...cells.slice(1), cells[0]];
  const [type, count, mode, where, to, from, region, course, status, next, id] = cells;
  const st = str(status);
  const m = str(mode)?.toLowerCase() || null;
  let placeNow = str(where), dest = str(to);
  // Модель інколи кладе місто «курсом на X» у колонку де_зараз: course без курсу в градусах
  // і без куди — це місто призначення.
  if (m === "course" && placeNow && !dest && num(course) == null) { dest = placeNow; placeNow = null; }
  // «Біляївка/Буялик», «Ржищів/Обухів» — ОДНА ціль: зараз курс на першу, далі на наступні. «Суми/р-н» — просто Суми.
  const parts = (v) => String(v || "").split(/s*[/|]s*/u).map((x) => x.trim()).filter((x) => x && !/^(р-н|район|область|обл.?)$/iu.test(x));
  let extra = [];
  if (dest && /[/|]/u.test(dest)) { const [first, ...rest] = parts(dest); dest = first || null; extra = rest; }
  if (placeNow && /[/|]/u.test(placeNow)) placeNow = parts(placeNow)[0] || null;
  const cancelled = m === "clear" || ["down", "hit", "clear", "lost"].includes(String(st || "").toLowerCase());
  return {
    target_id: str(id), type: typeLabel(type), count: Math.max(1, num(count) || 1),
    mode: cancelled ? "clear" : (m || (dest ? "course" : placeNow ? "over" : "unknown")),
    location_name: placeNow, target_point: dest, from_location: str(from), region: str(region),
    course_deg: num(course), status: st, is_cancelled: cancelled,
    route: [...extra, ...(Array.isArray(next) ? next.map(str).filter(Boolean) : [])].filter((v, i, a) => a.indexOf(v) === i),
  };
}

/** Рядок карти m → об'єкт цілі з полем map (координати на картинці). */
export function expandMapRow(row, imageIndex) {
  if (!Array.isArray(row)) return null;
  const [type, x, y, hx, hy, headingImg, count, label, id] = row;
  if (num(x) == null || num(y) == null) return null;
  const code = String(type || "").toUpperCase();
  return {
    target_id: str(id), type: typeLabel(code), count: Math.max(1, num(count) || 1), mode: "over",
    location_name: null, target_point: null, label: str(label),
    // кругова стрілка навколо іконки (підпис «кружляє») — ціль кружляє на місці
    status: /кружл/iu.test(String(label || "")) ? "кружляє" : null, is_cancelled: false,
    map: { image: imageIndex, x: num(x), y: num(y), head_x: num(hx), head_y: num(hy), heading_img: num(headingImg) },
  };
}

/** Відповідь ШІ (компактна) → { info, summary, targets, maps:[{image, kind, refs:[{name,x,y}]}] }. */
export function expandResponse(parsed) {
  const out = { info: Boolean(parsed?.info), summary: str(parsed?.s ?? parsed?.summary) || "", targets: [], maps: [] };
  for (const row of parsed?.t || parsed?.targets || []) {
    const target = expandTextRow(row);
    if (target) out.targets.push(target);
  }
  for (const map of parsed?.maps || []) {
    const image = Number(map?.i ?? map?.image ?? 0);
    const kind = String(map?.k ?? map?.kind ?? "targets");
    const refs = (map?.refs || []).map((r) => (Array.isArray(r) ? { name: str(r[0]), x: num(r[1]), y: num(r[2]) } : r))
      .filter((r) => r?.name && r.x != null && r.y != null);
    out.maps.push({ image, kind, refs });
    if (kind !== "targets") continue;
    for (const row of map?.m || []) {
      const target = expandMapRow(row, image);
      if (target) out.targets.push(target);
    }
  }
  if (out.info) out.targets = out.targets.filter((t) => t.mode === "clear");
  return out;
}

async function callDeepSeek(userContent, { thinking, maxTokens }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = {
      model,
      stream: false,
      temperature: 0,
      response_format: { type: "json_object" },
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
    };
    if (!thinking) body.thinking = { type: "disabled" };
    const started = Date.now();
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`DeepSeek HTTP ${response.status}: ${json.error?.message || JSON.stringify(json).slice(0, 300)}`);
    const text = json.choices?.[0]?.message?.content;
    if (!text) throw new Error("DeepSeek повернув порожню відповідь");
    return { text, ms: Date.now() - started, usage: json.usage || null, finish: json.choices?.[0]?.finish_reason };
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text) {
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start >= 0 && end > start) { try { return JSON.parse(text.slice(start, end + 1)); } catch {} }
  return null;
}

async function analyzeOnce(userContent, opts, label) {
  let result = await callDeepSeek(userContent, opts);
  if (process.env.DEEPSEEK_DEBUG === "1") console.log(`[ai raw ${label}]`, result.text);
  let parsed = parseJson(result.text);
  if (!parsed) {
    console.error("DeepSeek JSON parse failed, retrying", label, result.finish);
    const retryContent = Array.isArray(userContent)
      ? [...userContent, { type: "text", text: "Попередня відповідь була невалідним JSON. Поверни ЛИШЕ валідний JSON за форматом." }]
      : `${userContent}\n\nПоверни ЛИШЕ валідний JSON за форматом.`;
    result = await callDeepSeek(retryContent, opts);
    parsed = parseJson(result.text);
  }
  if (!parsed) throw new Error(`DeepSeek: невалідний JSON (${label})`);
  return { parsed, meta: { ms: result.ms, usage: result.usage, finish: result.finish } };
}

export async function analyzeMessage(payload) {
  if (!enabled || !apiKey) return null;

  const images = [], imageFiles = [];
  for (const item of payload.media || []) {
    if (!item.path || item.status === "queued") continue;
    const absolutePath = path.resolve(__dirname, item.path);
    if (!fs.existsSync(absolutePath)) continue;
    const mime = mimeType(absolutePath);
    if (!mime || fs.statSync(absolutePath).size > 8 * 1024 * 1024) continue;
    images.push({ type: "image_url", image_url: { url: `data:${mime};base64,${fs.readFileSync(absolutePath).toString("base64")}`, detail: "high" } });
    imageFiles.push(absolutePath);
    if (images.length >= 4) break;
  }

  let merged;
  const metas = [];
  if (images.length) {
    const content = [{ type: "text", text: contextBlock(payload, { imagesCount: images.length }) }, ...images];
    const { parsed, meta } = await analyzeOnce(content, { thinking: mapThinking, maxTokens: 32_000 }, `${payload.chatRef}/${payload.id}`);
    metas.push(meta);
    merged = expandResponse(parsed);
    // Цілі з картинки — лише в maps.m; рядки t без тексту повідомлення — це дублікати іконок.
    if (!String(payload.text || "").trim()) merged.targets = merged.targets.filter((t) => t.map || t.mode === "clear");
  } else {
    const chunks = splitText(payload.text);
    const results = [];
    for (let i = 0; i < chunks.length; i += MAX_PARALLEL_CHUNKS) {
      const slice = chunks.slice(i, i + MAX_PARALLEL_CHUNKS);
      results.push(...await Promise.all(slice.map((chunk, j) => {
        const note = chunks.length > 1 ? `Це частина ${i + j + 1}/${chunks.length} довгого повідомлення; розбери лише її.` : null;
        const text = contextBlock({ ...payload, text: chunk }, { chunkNote: note });
        return analyzeOnce(text, { thinking: textThinking, maxTokens: 16_000 }, `${payload.chatRef}/${payload.id}#${i + j}`);
      })));
    }
    metas.push(...results.map((r) => r.meta));
    const parts = results.map((r) => expandResponse(r.parsed));
    merged = {
      info: parts.every((p) => p.info),
      summary: parts.map((p) => p.summary).filter(Boolean).join(" | "),
      targets: parts.flatMap((p) => p.targets),
      maps: [],
    };
  }

  Object.defineProperty(merged, "imageFiles", { value: imageFiles, enumerable: false });
  Object.defineProperty(merged, "meta", { value: metas, enumerable: false });
  return merged;
}

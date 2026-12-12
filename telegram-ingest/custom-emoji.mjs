/**
 * Кастомні емодзі каналів, якими позначають тип цілі (Kropuvainfo: значок-хрестик Герані-5 замість слова).
 * У звичайному тексті такий емодзі приходить як запасний символ (⚠️) — тип губиться.
 * Слухач записує id усіх кастомних емодзі в payload.customEmoji; відомі — дописує словом у текст.
 * Ключ — «канал:documentId» (канал у нижньому регістрі): той самий значок в іншому каналі може значити інше.
 * id видно на t.me/s/<канал> — атрибут emoji-id у <tg-emoji>.
 */
export const CUSTOM_EMOJI_TYPES = Object.freeze({
  // Кропивницьке небо: ставить біля кожного реактивного («В область йде реактивний з Миколаївщини курс на Побузьке»)
  'kropuvainfo:5262620928117876657': 'Герань-5',
});

// інший тип прямо в тексті — значок його не перебиває
const OTHER_TYPE_RE = /шахед|ударн|мопед|герань-?2|каб|ракет|балістик|молні|ланцет|розвід|fpv|фпв/iu;

/** [{ id, offset, length }] з entities повідомлення gramjs. */
export function customEmojiOf(message) {
  return (message?.entities || [])
    .filter((e) => e?.className === 'MessageEntityCustomEmoji' && e.documentId != null)
    .map((e) => ({ id: String(e.documentId), offset: e.offset, length: e.length }));
}

/** Текст із назвою типу за відомим значком: «… курс на Побузьке [Герань-5]». */
export function withEmojiTypes(text, emoji, chatRef = '') {
  const channel = String(chatRef || '').toLowerCase();
  const known = [...new Set((emoji || []).map((e) => CUSTOM_EMOJI_TYPES[`${channel}:${e.id}`]).filter(Boolean))];
  if (!known.length || OTHER_TYPE_RE.test(String(text || ''))) return text || '';
  return `${text || ''} [${known.join(', ')}]`.trim();
}

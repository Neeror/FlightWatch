import test from 'node:test';
import assert from 'node:assert/strict';
import { withEmojiTypes, customEmojiOf } from '../custom-emoji.mjs';

test('значок Герані-5 у Kropuvainfo дописує тип у текст; інший канал і явний інший тип — ні', () => {
  const emoji = customEmojiOf({ entities: [{ className: 'MessageEntityCustomEmoji', documentId: 5262620928117876657n, offset: 57, length: 2 }] });
  assert.equal(emoji[0].id, '5262620928117876657');
  assert.match(withEmojiTypes('В область йде реактивний з Миколаївщини курс на Побузьке ⚠️', emoji, 'Kropuvainfo'), /\[Герань-5\]$/);
  assert.equal(withEmojiTypes('Шахед на Аджамку ⚠️', emoji, 'Kropuvainfo'), 'Шахед на Аджамку ⚠️');
  assert.equal(withEmojiTypes('Реактивний ⚠️', emoji, 'cherkasy_nebbo'), 'Реактивний ⚠️');
});

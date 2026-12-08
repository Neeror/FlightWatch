import test from 'node:test';
import assert from 'node:assert/strict';
import { expandResponse, expandTextRow, splitText } from '../ai-processor.mjs';
import { looksLikeInfoPost } from '../info-filter.mjs';

test('рядок тексту: новий формат і зсунутий старий (id першим)', () => {
  const a = expandTextRow(['SH', 2, 'course', null, 'Коростень', 'Брянщина', null, null, null, ['Малин'], null]);
  assert.equal(a.type, 'Ударний БпЛА');
  assert.equal(a.count, 2);
  assert.equal(a.target_point, 'Коростень');
  assert.equal(a.from_location, 'Брянщина');
  assert.deepEqual(a.route, ['Малин']);
  const b = expandTextRow(['m-5', 'JT', 1, 'over', 'Ніжин', null, null, null, 0, null, []]);
  assert.equal(b.target_id, 'm-5');
  assert.equal(b.type, 'Реактивний БпЛА');
  assert.equal(b.location_name, 'Ніжин');
  assert.equal(b.course_deg, 0);
});

test('course з містом у колонці де_зараз — це місто призначення', () => {
  const t = expandTextRow(['SH', 1, 'course', 'Забороль', null, null, null, null, null, [], null]);
  assert.equal(t.target_point, 'Забороль');
  assert.equal(t.location_name, null);
  const withBearing = expandTextRow(['SH', 1, 'course', 'Ніжин', null, null, null, 45, null, [], null]);
  assert.equal(withBearing.location_name, 'Ніжин');
});

test('статус down → clear; info-пост відкидає цілі, крім clear', () => {
  const t = expandTextRow(['SH', 1, 'over', 'Бердичів', null, null, null, null, 'down', [], null]);
  assert.equal(t.mode, 'clear');
  assert.equal(t.is_cancelled, true);
  const r = expandResponse({ info: true, t: [['SH', 1, 'course', null, 'Київ', null, null, null, null, [], null]] });
  assert.equal(r.targets.length, 0);
});

test('карта: refs і m розгортаються, alerts — без цілей', () => {
  const r = expandResponse({ info: false, t: [], maps: [
    { i: 0, k: 'targets', refs: [['Київ', 0.2, 0.4]], m: [['SH', 0.1, 0.3, null, null, 135, 1, null, null]] },
    { i: 1, k: 'alerts', refs: [], m: [['SH', 0.5, 0.5, null, null, null, 1, null, null]] },
  ] });
  assert.equal(r.maps.length, 2);
  assert.deepEqual(r.maps[0].refs[0], { name: 'Київ', x: 0.2, y: 0.4 });
  assert.equal(r.targets.length, 1);
  assert.equal(r.targets[0].map.heading_img, 135);
  assert.equal(r.targets[0].map.head_x, null);
});

test('довгий текст ділиться за порожніми рядками', () => {
  const block = (n) => `Область ${n}:\n` + Array.from({ length: 30 }, (_, i) => `БпЛА курсом на Місто${i}`).join('\n');
  const chunks = splitText([block(1), block(2), block(3), block(4)].join('\n\n'), 1800);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.length <= 1800));
  assert.ok(chunks[0].startsWith('Область 1:'));
});

test('фільтр інфо-постів', () => {
  assert.equal(looksLikeInfoPost({ text: 'Друзі, збираємо на старлінк, банка в біо' }), true);
  assert.equal(looksLikeInfoPost({ text: 'Наслідки атаки: пошкоджено будинки' }), true);
  assert.equal(looksLikeInfoPost({ text: 'Житомирщина: 2 на Коростень' }), false);
  assert.equal(looksLikeInfoPost({ text: 'шахед над Ніжином' }), false);
  assert.equal(looksLikeInfoPost({ text: 'Впав', parentText: 'шахед на Київ' }), false);
  assert.equal(looksLikeInfoPost({ text: '', media: [{ path: 'x.jpg' }] }), false);
});

test('заголовки каналу → офіційна область', async () => {
  const { canonicalRegion } = await import('../directions.mjs');
  assert.equal(canonicalRegion('Тернопільщина'), 'Тернопільська область');
  assert.equal(canonicalRegion('Рівне:'), 'Рівненська область');
  assert.equal(canonicalRegion('Харківська обл.'), 'Харківська область');
  assert.equal(canonicalRegion('Запорізька область'), 'Запорізька область');
});

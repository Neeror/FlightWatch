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

test('області: «Чернівщина», «Слобожанщина», російські назви; напрямок «з моря» не плутає Чорнобиль', async () => {
  const { canonicalRegion, directionPoint } = await import('../directions.mjs');
  assert.equal(canonicalRegion('Чернівщина'), 'Чернівецька область');
  assert.equal(canonicalRegion('Буковина'), 'Чернівецька область');
  assert.equal(canonicalRegion('Слобожанщина'), 'Харківська область');
  assert.equal(canonicalRegion('Черниговщина'), 'Чернігівська область');
  assert.equal(directionPoint('Чорнобиль'), null);
  assert.equal(directionPoint('Чорноморськ'), null);
  assert.equal(directionPoint('Кримка'), null);
  assert.ok(directionPoint('Чорного моря'));
  assert.ok(directionPoint('Криму'));
});

test('загальна карта: іконки глибоко в окупованій зоні / в РФ відкидаємо, фронт і море лишаємо', async () => {
  const { isDeepEnemyArea } = await import('../occupied.mjs');
  assert.equal(isDeepEnemyArea({ lat: 48.0, lon: 37.8 }), true);     // Донецьк — авіація
  assert.equal(isDeepEnemyArea({ lat: 52.2, lon: 29.5 }), true);     // Білорусь
  assert.equal(isDeepEnemyArea({ lat: 49.99, lon: 36.23 }), false);  // Харків
  assert.equal(isDeepEnemyArea({ lat: 46.3, lon: 31.9 }), false);    // море біля Кінбурна
  assert.equal(isDeepEnemyArea({ lat: 49.71, lon: 37.62 }), false);  // фронт біля Куп'янська
  assert.equal(isDeepEnemyArea({ lat: 46.75, lon: 33.5 }), false);   // лівобережжя біля Дніпра
});

test('межі окупації оновлюються свіжим файлом DeepState; битий файл їх не затирає', async () => {
  const { refreshOccupied, isOccupied, occupiedDataDate } = await import('../occupied.mjs');
  const square = (lon, lat) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[lon, lat], [lon + 0.5, lat], [lon + 0.5, lat + 0.5], [lon, lat + 0.5], [lon, lat]]] } });
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.endsWith('20261209.geojson')) return { ok: false };                       // сьогоднішнього ще нема
    if (url.endsWith('20261208.geojson')) return { ok: true, json: async () => ({ features: [square(30, 50), square(31, 50), square(32, 50)] }) };
    return { ok: false };
  };
  const r = await refreshOccupied({ fetchImpl, now: new Date('2026-12-09T08:00:00Z') });
  assert.equal(r.updated, true);
  assert.equal(r.date, '20261208');
  assert.equal(occupiedDataDate(), '20261208');
  assert.equal(isOccupied({ lat: 50.25, lon: 30.25 }), true);
  assert.equal(isOccupied({ lat: 48.0, lon: 37.8 }), false);
  // наступна перевірка того ж дня: вчорашній уже є — не тягнемо вдруге
  const again = await refreshOccupied({ fetchImpl, now: new Date('2026-12-09T14:00:00Z') });
  assert.equal(again.updated, false);
  const broken = await refreshOccupied({ fetchImpl: async () => ({ ok: true, json: async () => ({ features: [] }) }), now: new Date('2026-12-10T08:00:00Z') });
  assert.equal(broken.updated, false);
  assert.equal(isOccupied({ lat: 50.25, lon: 30.25 }), true);
});

test('«Покровське» (село на Дніпропетровщині) — не відмінок «Покровська» (Донеччина)', async () => {
  const { findLocation } = await import('../gazetteer.mjs');
  const village = findLocation('Покровське', 'Дніпропетровська область');
  assert.ok(village.ok);
  assert.ok(village.coordinates.lon < 36.6, 'не Покровськ на Донеччині');
  assert.equal(findLocation('Покровська', null).matchedName, 'Покровськ');
  assert.equal(findLocation('Запоріжжю', null).matchedName, 'Запоріжжя');
});

test('кардинальний напрямок у полі «звідки» → курс заходу, не плутаємо з містом', async () => {
  const { cardinalCourse } = await import('../directions.mjs');
  assert.equal(cardinalCourse('захід'), 90);       // із заходу → летить на схід
  assert.equal(cardinalCourse('з заходу'), 90);
  assert.equal(cardinalCourse('зі сходу'), 270);
  assert.equal(cardinalCourse('з півночі'), 180);
  assert.equal(cardinalCourse('з півдня'), 0);
  assert.equal(cardinalCourse('північний схід'), 225);
  assert.equal(cardinalCourse('з північного сходу'), 225);
  assert.equal(cardinalCourse('пд-зх'), 45);
  // назви міст і сторонні слова не чіпаємо
  assert.equal(cardinalCourse('Південне'), null);
  assert.equal(cardinalCourse('Східне'), null);
  assert.equal(cardinalCourse("Куп'янськ"), null);
  assert.equal(cardinalCourse("захід Куп'янська"), null);
  assert.equal(cardinalCourse('море'), null);
});

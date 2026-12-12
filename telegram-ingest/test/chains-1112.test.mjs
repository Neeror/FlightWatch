// Ланцюжки «карта → текст → карта» на справжніх випадках вечора 11.12 (живий прогін без DeepSeek).
// Схема (користувач 11.12): карта ставить цілі; далі текст («курсом на X») прив'язується до цілі з карти,
// яка біля X або летить носом у бік X; наступні карти лише підправляють курс/місце, не плодять цілі.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, processIngest, processAlarm, positionAt, haversineKm, serializeMarkers } from '../marker-tracker.mjs';
import { mergeSiblingCourses } from '../resolve-targets.mjs';

const T = Date.parse('2026-12-11T21:04:00Z');
const D = 'Дніпропетровська область', K = 'Харківська область', Z = 'Запорізька область';
const live = (state) => Object.values(state.markers).filter((m) => m.status !== 'deleted');
const mapJet = (lat, lon, course, region = D) => ({ type: 'Реактивний БпЛА', mode: 'over', count: 1, region, coordinates: { lat, lon },
  position_source: 'map', position_error_km: 9, course_deg: course });
const course = (type, region, name, lat, lon, extra = {}) => ({ type, mode: 'course', count: 1, region, target_point: name,
  destination_coordinates: { lat, lon }, ...extra });
const JT = 'Реактивний БпЛА', SH = 'Ударний БпЛА';

/** Радар Дніпра 21:04: два реактивні — біля Шахтарського на північ, біля Межової на захід. */
function twoJets() {
  return processIngest(createState(), { channelId: 'radar', id: 112636, region: D, text: '',
    ai: { targets: [mapJet(48.389, 36.489, 1), mapJet(48.298, 36.657, 289)] } }, T).state;
}

test('карта поставила 2 реактивні; «Харківщина: →Лозова» — це той, що летить носом на північ, а не новий', () => {
  let state = twoJets();
  ({ state } = processIngest(state, { channelId: 'nat', id: 1, region: null, text: '✈️Харківщина: →Лозова/р-н.',
    ai: { targets: [course(JT, K, 'Лозова', 48.89, 36.32)] } }, T + 8 * 60_000));
  assert.equal(live(state).length, 2);
  const lozova = live(state).find((m) => m.destination?.label === 'Лозова' || m.targetPoint === 'Лозова');
  assert.ok(lozova, 'курс на Лозову взяла ціль з карти');
  assert.ok(haversineKm(lozova.position, { lat: 48.389, lon: 36.489 }) < 30, 'та, що йшла з-під Шахтарського на північ');
});

test('наступна карта (1 реактивний біля Петропавлівки) підправляє ту ціль, що поруч зараз, а не ту, що вже відлетіла на Лозову', () => {
  let state = twoJets();
  ({ state } = processIngest(state, { channelId: 'nat', id: 1, region: null, text: '✈️Харківщина: →Лозова/р-н.',
    ai: { targets: [course(JT, K, 'Лозова', 48.89, 36.32)] } }, T + 8 * 60_000));
  const westId = live(state).find((m) => !m.destination)?.id;
  assert.ok(westId);
  ({ state } = processIngest(state, { channelId: 'radar', id: 112637, region: D, text: '',
    ai: { targets: [mapJet(48.41, 36.48, 315)] } }, T + 10 * 60_000));
  const west = state.markers[westId];
  assert.notEqual(west.status, 'deleted');
  assert.ok((west.messages || []).some((r) => r.endsWith(':112637')), 'точка з карти пішла цілі, що поруч');
  const lozova = live(state).find((m) => m.destination);
  assert.ok(!(lozova.messages || []).some((r) => r.endsWith(':112637')), 'ціль на Лозову карта не тягне назад');
});

test('«+ Реактивний на Златопіль» від харківського каналу — продовження реактивного, що пройшов Лозову (не новий від кордону)', () => {
  let state = twoJets();
  ({ state } = processIngest(state, { channelId: 'nat', id: 1, region: null, text: '✈️Харківщина: →Лозова/р-н.',
    ai: { targets: [course(JT, K, 'Лозова', 48.89, 36.32)] } }, T + 8 * 60_000));
  const before = live(state).length;
  ({ state } = processIngest(state, { channelId: 'monitor', id: 180418, region: K, text: '+ Реактивний БПЛА на Златопіль❗️',
    ai: { targets: [course(JT, K, 'Златопіль', 49.395, 36.215, { status: '+' })] } }, T + 14 * 60_000));
  assert.equal(live(state).length, before, 'кількість цілей не зросла');
  const z = live(state).find((m) => m.targetPoint === 'Златопіль');
  assert.ok(z);
  assert.ok(positionAt(z, T + 14 * 60_000).lat < 49.3, 'летить з-під Лозової, а не з кордону на півночі');
});

test('«+ Ударний на Циркуни» — нова ціль, навіть якщо той самий канал уже веде шахед поруч', () => {
  let { state } = processIngest(createState(), { channelId: 'monitor', id: 1, region: K, text: '+ Ударний БПЛА на Дергачі⚠️',
    ai: { targets: [course(SH, K, 'Дергачі', 50.11, 36.12)] } }, T);
  ({ state } = processIngest(state, { channelId: 'monitor', id: 2, region: K, text: '+ Ударний БПЛА на Циркуни❗️',
    ai: { targets: [course(SH, K, 'Циркуни', 50.088, 36.365)] } }, T + 13 * 60_000));
  assert.equal(live(state).length, 2);
});

test('«2 Ударних на Кочеток/Чугуїв» окремим постом — інша група, не наступна ланка шахеда на Дергачі', () => {
  let { state } = processIngest(createState(), { channelId: 'monitor', id: 1, region: K, text: '+ Ударний БПЛА на Дергачі⚠️',
    ai: { targets: [course(SH, K, 'Дергачі', 50.11, 36.12)] } }, T);
  ({ state } = processIngest(state, { channelId: 'monitor', id: 2, region: K, text: '2 Ударних БПЛА на Кочеток/Чугуїв❗️',
    ai: { targets: [course(SH, K, 'Кочеток', 49.865, 36.714, { count: 2 })] } }, T + 9 * 60_000));
  assert.equal(live(state).length, 2);
  assert.equal(live(state).reduce((a, m) => a + (m.count || 1), 0), 3);
});

test('зведення «🔻1 … 🔻1 … 🔻1 …» — три окремі цілі, рядки не зливаються в одну', () => {
  const rows = [course(JT, K, 'Златопіль', 49.395, 36.215), course(SH, K, 'Кочеток', 49.865, 36.714), course(SH, K, 'Шестакове', 50.07, 36.62)];
  const text = '**Наразі в області** 🔻1 Реактивний БПЛА на Златопіль❗️ 🔻1 Ударний БПЛА на Кочеток/Чугуїв❗️ 🔻1 Ударний БПЛА на Шестакове❗️';
  assert.equal(mergeSiblingCourses(rows, text).length, 3);
});

test('реактивний без пункту (лише з карти) сам далі 8 км не летить — не відлітає від місця на карті', () => {
  const state = twoJets();
  const m = live(state).find((x) => Math.abs(x.position.lon - 36.657) < 0.01);
  assert.ok(haversineKm(positionAt(m, T + 10 * 60_000), { lat: 48.298, lon: 36.657 }) <= 9);
});

test('після пункту реактивний летить далі, але не більше 25 км — не проскакує наступну ланку', () => {
  const { state } = processIngest(createState(), { channelId: 'kh', id: 1, region: K, text: 'Реактивний на Лозову',
    ai: { targets: [{ ...course(JT, K, 'Лозова', 48.89, 36.32), mode: 'over', coordinates: { lat: 48.6, lon: 36.4 } }] } }, T);
  const m = live(state)[0];
  assert.ok(haversineKm(positionAt(m, T + 30 * 60_000), { lat: 48.89, lon: 36.32 }) <= 26);
});

test('КАБ на Ізюм стартує від ЛБЗ, а ціль за ДКУ прибирається', () => {
  let { state } = processIngest(createState(), { channelId: 'k', id: 1, region: K, text: 'КАБ на Ізюм',
    ai: { targets: [{ type: 'КАБ', mode: 'course', count: 1, region: K, target_point: 'Ізюм', destination_coordinates: { lat: 49.21, lon: 37.26 } }] } }, T);
  assert.ok(live(state)[0].position.lon > 37.4);
  ({ state } = processIngest(createState(), { channelId: 's', id: 2, region: 'Сумська область', text: 'x',
    ai: { targets: [{ type: SH, mode: 'over', count: 1, region: 'Сумська область', coordinates: { lat: 51.3, lon: 34.6 }, course_deg: 20 }] } }, T));
  ({ state } = processAlarm(state, T + 8 * 60_000));
  assert.equal(live(state).length, 0);
});

test('загальний «→Ніжин» не ланка ланцюжка обласного каналу: маркер не тягне за Осьмаки й не розвертає на Кладьківку', () => {
  const C = 'Чернігівська область';
  let { state } = processIngest(createState(), { channelId: 'RadarChernihiv', id: 1, region: C, text: 'Прямує на Осьмаки.',
    ai: { targets: [{ ...course(JT, C, 'Осьмаки', 51.45, 32.07), mode: 'over', coordinates: { lat: 51.64, lon: 32.06 } }] } }, T);
  const id = live(state)[0].id;
  const cruise = state.markers[id].cruiseKmh;
  ({ state } = processIngest(state, { channelId: 'povitryanatrivogaaa', id: 2, region: null, text: '✈️Чернігівщина: →Ніжин/р-н.',
    ai: { targets: [course(JT, C, 'Ніжин', 51.05, 31.88)] } }, T + 2 * 60_000));
  const m = state.markers[id];
  assert.equal(m.destination.label ?? m.targetPoint, 'Осьмаки');
  assert.equal(m.cruiseKmh, cruise, 'швидкість не перерахована з «ланки» загального каналу');
  assert.ok(!(m.waypoints || []).length, 'Ніжин не додано в шлях');
  assert.equal(live(state).length, 1, 'не нова ціль');
  assert.ok(positionAt(m, T + 10 * 60_000).lat > 51.2, 'за Осьмаки далі 25 км не відлітає');
});

test('карта всієї України поставила реактивний без курсу; «Житомирщина: курсом на Андрушівку» (50 км) — це він, не новий', () => {
  const Z = 'Житомирська область';
  let { state } = processIngest(createState(), { channelId: 'StrategicaviationT', id: 1, region: null, text: '⚠️ Приблизна ситуація',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, coordinates: { lat: 50.37, lon: 29.52 }, position_source: 'map', position_error_km: 15, map_snapshot: true }] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null, text: '**Житомирщина: **Реактивний БпЛА курсом на Андрушівку',
    ai: { targets: [course(JT, Z, 'Андрушівка', 50.02, 29.02)] } }, T + 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].destination?.label, 'Андрушівка');
});

test('текст на місто далеко від цілі з карти (>90 км) — окрема ціль', () => {
  let { state } = processIngest(createState(), { channelId: 'StrategicaviationT', id: 1, region: null, text: '⚠️ Приблизна ситуація',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, coordinates: { lat: 50.37, lon: 29.52 }, position_source: 'map', position_error_km: 15, map_snapshot: true }] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null, text: '**Чернігівщина: **Реактивний БпЛА курсом на Городню',
    ai: { targets: [course(JT, 'Чернігівська область', 'Городня', 51.89, 31.6)] } }, T + 60_000));
  assert.equal(live(state).length, 2);
});

test('«Харківщина: →Слобожанське» (загальний канал узяв однойменне село на Лозівщині) — це реактивний обласного каналу на Слобожанське', () => {
  let { state } = processIngest(createState(), { channelId: 'monitor1654', id: 1, region: K, text: 'Далі на Слобожанське/Андріївку❗️',
    ai: { targets: [course(JT, K, 'Слобожанське', 49.55, 36.6)] } }, T);
  ({ state } = processIngest(state, { channelId: 'povitryanatrivogaaa', id: 2, region: null, text: '✈️Харківщина: →Слобожанське/Андріївка.',
    ai: { targets: [course('БпЛА', K, 'Слобожанське', 49.597, 35.686)] } }, T + 60_000));
  assert.equal(live(state).length, 1);
  assert.ok(haversineKm(live(state)[0].destination, { lat: 49.55, lon: 36.6 }) < 1, 'пункт обласного каналу не перебитий');
});

test('обласний закрив ціль біля Охтирки (вибух) — загальний «→Охтирка» за хвилину її не воскрешає', () => {
  const S = 'Сумська область';
  let { state } = processIngest(createState(), { channelId: 'sumygo', id: 1, region: S, text: 'біля Охтирки ймовірно Шахед',
    ai: { targets: [{ type: SH, mode: 'over', count: 1, region: S, location_name: 'Охтирка', coordinates: { lat: 50.31, lon: 34.9 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'sumyregion', id: 2, region: S, text: 'Охтирка повідомляє, що чути вибух',
    ai: { targets: [{ type: SH, mode: 'clear', count: 1, region: S, location_name: 'Охтирка', status: 'вибух' }] } }, T + 60_000));
  assert.equal(live(state).length, 0);
  ({ state } = processIngest(state, { channelId: 'povitryanatrivogaaa', id: 3, region: null, text: '✈️Сумщина: →Охтирка/р-н.',
    ai: { targets: [course('БпЛА', S, 'Охтирка', 50.31, 34.9)] } }, T + 2 * 60_000));
  assert.equal(live(state).length, 0);
});

test('«Суми, Хімпром» — місце в місті з довідника (назва міста попереду не заважає)', async () => {
  const { findLandmark } = await import('../city-landmarks.mjs');
  const hit = findLandmark('Суми, Хімпром', 'Сумська область');
  assert.ok(hit?.ok);
  assert.ok(haversineKm(hit.coordinates, { lat: 50.8775, lon: 34.8852 }) < 1);
});

test('гілка «Завертає вздовж перетину на Північ» — ціль повертає на північ з того місця, де вона є, і летить далі (не 8 км)', () => {
  const Zp = 'Запорізька область';
  let { state } = processIngest(createState(), { channelId: 'eyes_everywhere_ua', id: 1, region: Zp, text: 'Через Василівку на Енергодар',
    ai: { targets: [{ ...course(JT, Zp, 'Енергодар', 47.5, 34.66), mode: 'over', coordinates: { lat: 47.44, lon: 35.27 } }] } }, T);
  const id = live(state)[0].id;
  const before = positionAt(state.markers[id], T + 4 * 60_000);
  ({ state } = processIngest(state, { channelId: 'eyes_everywhere_ua', id: 2, replyTo: 1, region: Zp, text: 'Завертає вздовж перетину на Північ',
    ai: { targets: [{ type: JT, mode: 'touch', count: 1, region: Zp, target_id: id, course_deg: 0 }] } }, T + 4 * 60_000));
  const m = state.markers[id];
  assert.equal(live(state).length, 1);
  assert.ok(haversineKm(m.position, before) < 1, 'без стрибка');
  const later = positionAt(m, T + 7 * 60_000);
  assert.ok(later.lat - before.lat > 0.12, 'летить на північ далі ніж 8 км');
  assert.ok(Math.abs(later.lon - before.lon) < 0.03);
});

test('«**Одещина: **Реактивний БпЛА курсом на Березівку Реактивний БпЛА курсом на Подільськ …» — кожен рядок окрема ціль', () => {
  const O = 'Одеська область';
  const text = '**Одещина: **Реактивний БпЛА курсом на Березівку Реактивний БпЛА курсом на Подільськ Реактивний БпЛА курсом на Кодиму ** Запорізька область: **Реактивний БпЛА курсом на Запоріжжя ** Харківщина: **Реактивний БпЛА курсом на Барвінкове';
  const rows = [course(JT, O, 'Березівка', 47.99, 29.36), course(JT, O, 'Подільськ', 47.74, 29.53), course(JT, O, 'Кодима', 48.09, 29.12),
    course(JT, 'Запорізька область', 'Запоріжжя', 47.84, 35.14), course(JT, K, 'Барвінкове', 48.9, 37.02)];
  assert.equal(mergeSiblingCourses(rows, text).length, 5);
});

test('«✈️Одещина: →Березівка/р-н; →Подільськ/Вінниччина; →Кодима/Вінниччина» — три цілі', () => {
  const O = 'Одеська область';
  const text = '✈️Запорізька обл.: →Запоріжжя/р-н. ✈️Харківщина: →Барвінкове/Близнюки. ✈️Одещина: →Березівка/р-н; →Подільськ/Вінниччина; →Кодима/Вінниччина.';
  const rows = [course('БпЛА', 'Запорізька область', 'Запоріжжя', 47.84, 35.14), course('БпЛА', K, 'Барвінкове', 48.9, 37.02),
    course('БпЛА', O, 'Березівка', 47.99, 29.36), course('БпЛА', O, 'Подільськ', 47.74, 29.53), course('БпЛА', O, 'Кодима', 48.09, 29.12)];
  assert.equal(mergeSiblingCourses(rows, text).length, 5);
});

test('ціль лише з курсом («+ на Савинці», старт — здогад від кордону): карта ставить її туди, де вона справді (під Ізюмом)', () => {
  let { state } = processIngest(createState(), { channelId: 'monitor1654', id: 1, region: K, text: '+ Реактивний БПЛА на Савинці⚠️',
    ai: { targets: [course(JT, K, 'Савинці', 49.4, 37.06, { status: '+' })] } }, T);
  const id = live(state)[0].id;
  assert.ok(state.markers[id].approx);
  ({ state } = processIngest(state, { channelId: 'StrategicaviationT', id: 2, region: null, text: '⚠️ Приблизна ситуація',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, coordinates: { lat: 49.13, lon: 37.25 }, position_source: 'map', position_error_km: 20, map_snapshot: true, course_deg: 0 }] } }, T + 2 * 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(state.markers[id].approx, false, 'місце більше не здогад');
  // без телепорту: маркер плавно доганяє справжню ціль (вона за 3 хв пролетіла ~25 км на північ від іконки)
  assert.ok(haversineKm(positionAt(state.markers[id], T + 5 * 60_000), { lat: 49.35, lon: 37.25 }) < 30);
});

test('зведення «🔻Реактивний на Шевченкове» після гілки «далі на Балаклію» — курс назад на пройдений пункт не повертаємо', () => {
  let { state } = processIngest(createState(), { channelId: 'monitor1654', id: 1, region: K, text: 'Реактивний БПЛА на Шевченкове⚠️',
    ai: { targets: [{ ...course(JT, K, 'Шевченкове', 49.69, 37.17), mode: 'over', coordinates: { lat: 49.47, lon: 37.09 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'monitor1654', id: 2, replyTo: 1, region: K, text: 'Далі на Балаклію⚠️',
    ai: { targets: [course(JT, K, 'Балаклія', 49.46, 36.86)] } }, T + 4 * 60_000));
  const id = live(state)[0].id;
  assert.equal(state.markers[id].destination.label, 'Балаклія');
  ({ state } = processIngest(state, { channelId: 'monitor1654', id: 3, region: K, text: '**Наразі в області** 🔻Реактивний БПЛА на Шевченкове⚠️',
    ai: { targets: [course(JT, K, 'Шевченкове', 49.69, 37.17, { status: 'наразі' })] } }, T + 8 * 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(state.markers[id].destination.label, 'Балаклія');
});

test('загальний канал: «Одещина: →Подільськ», за 10 хв «Вінниччина: →Дзиґівка» — та сама ціль летить далі', () => {
  const O = 'Одеська область', V = 'Вінницька область';
  let { state } = processIngest(createState(), { channelId: 'kudy_letyt', id: 1, region: null, text: '**Одещина: **Реактивний БпЛА курсом на Подільськ',
    ai: { targets: [course(JT, O, 'Подільськ', 47.74, 29.53)] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null, text: '**Вінниччина: ** Реактивний БпЛА курсом на Дзиґівку',
    ai: { targets: [course(JT, V, 'Дзигівка', 48.39, 28.75)] } }, T + 10 * 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].destination.label, 'Дзигівка');
});

test('…але ціль, що летить в інший бік, — не вона', () => {
  const O = 'Одеська область', V = 'Вінницька область';
  let { state } = processIngest(createState(), { channelId: 'kudy_letyt', id: 1, region: null, text: '**Одещина: **Реактивний БпЛА курсом на Березівку',
    ai: { targets: [course(JT, O, 'Березівка', 47.99, 29.36, { course_deg: 160 })] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null, text: '**Вінниччина: ** Реактивний БпЛА курсом на Дзиґівку',
    ai: { targets: [course(JT, V, 'Дзигівка', 48.39, 28.75)] } }, T + 10 * 60_000));
  assert.equal(live(state).length, 2);
});

test('зведення з одним рядком «на Шевченкове» лишає ту ціль, що летить туди зараз, а не ту, що його вже пройшла', () => {
  let { state } = processIngest(createState(), { channelId: 'monitor1654', id: 1, region: K, text: 'Реактивний БПЛА на Шевченкове⚠️',
    ai: { targets: [{ ...course(JT, K, 'Шевченкове', 49.69, 37.17), mode: 'over', coordinates: { lat: 49.6, lon: 37.3 } }] } }, T);
  const a = live(state)[0].id;
  ({ state } = processIngest(state, { channelId: 'monitor1654', id: 2, replyTo: 1, region: K, text: 'Далі на Пролісне⚠️',
    ai: { targets: [course(JT, K, 'Пролісне', 49.75, 36.85)] } }, T + 3 * 60_000));
  ({ state } = processIngest(state, { channelId: 'monitor1654', id: 3, region: K, text: '+ Реактивний БПЛА на Шевченкове⚠️',
    ai: { targets: [{ ...course(JT, K, 'Шевченкове', 49.69, 37.17, { status: '+' }), mode: 'over', coordinates: { lat: 49.45, lon: 37.1 } }] } }, T + 4 * 60_000));
  const b = live(state).find((m) => m.id !== a).id;
  ({ state } = processIngest(state, { channelId: 'monitor1654', id: 4, region: K, text: '**Наразі в області** 🔻Реактивний БПЛА на Шевченкове⚠️',
    ai: { targets: [course(JT, K, 'Шевченкове', 49.69, 37.17, { status: 'наразі' })] } }, T + 6 * 60_000));
  assert.notEqual(state.markers[b].status, 'deleted', 'та, що летить на Шевченкове, лишилась');
});

test('kudy_letyt: «→Кодима», «→Піщанка», «→Могилів-Подільський» — одна ціль летить далі (той самий канал)', () => {
  const O = 'Одеська область', V = 'Вінницька область';
  let { state } = processIngest(createState(), { channelId: 'kudy_letyt', id: 1, region: null, text: '**Одещина: **Реактивний БпЛА курсом на Кодиму',
    ai: { targets: [course(JT, O, 'Кодима', 48.09, 29.12)] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null, text: '**Вінниччина: ** Реактивний БпЛА курсом на Піщанку',
    ai: { targets: [course(JT, V, 'Піщанка', 48.2, 28.89)] } }, T + 12 * 60_000));
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 3, region: null, text: '**Вінниччина: **Реактивний БпЛА курсом на Могилів-Подільський',
    ai: { targets: [course(JT, V, 'Могилів-Подільський', 48.45, 27.79)] } }, T + 18 * 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].destination.label, 'Могилів-Подільський');
});

test('«на Сахновщину» — місто, а не область: ціль створюється', () => {
  const { state } = processIngest(createState(), { channelId: 'monitor1654', id: 1, region: 'Харківська область',
    text: '**Наразі в області** 🔻Реактивний БПЛА на Сахновщину/Зачепилівку⚠️',
    ai: { targets: [course(JT, 'Харківська область', 'Сахновщина', 49.1517, 35.8653)] } }, T);
  assert.equal(live(state).length, 1);
});

test('точка без курсу на Черкащині (Горбані) + «Київщина: →Богуслав» — одна ціль', () => {
  let { state } = processIngest(createState(), { channelId: 'cherkasy_nebbo', id: 1, region: 'Черкаська область',
    text: 'реактивний в районі Горбанів 🛵',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: 'Черкаська область', location_name: 'Горбані', coordinates: { lat: 50.005, lon: 31.884 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null, text: '**Київщина: **Реактивний БпЛА курсом на Богуслав',
    ai: { targets: [course(JT, 'Київська область', 'Богуслав', 49.55, 30.88)] } }, T + 3 * 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].destination.label, 'Богуслав');
});

test('«Полтавщина: →Кременчук з Кіровоградщини» — не ціль, що вже летить Полтавщиною; «Додатково з\'явився … на Кременчук» — та сама нова', () => {
  const P = 'Полтавська область';
  let { state } = processIngest(createState(), { channelId: 'kudy_letyt', id: 1, region: null, text: '**Полтавщина: **Реактивний БпЛА курсом на Кобеляки з Харківщини',
    ai: { targets: [course(JT, P, 'Кобеляки', 49.15, 34.2, { from_location: 'Харківська область' })] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null, text: '**Полтавщина: **Реактивний БпЛА курсом на Білики',
    ai: { targets: [course(JT, P, 'Білики', 49.259, 34.269)] } }, T + 3 * 60_000));
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 3, region: null, text: '**Полтавщина: **Реактивний БпЛА курсом на Кременчук з Кіровоградщини',
    ai: { targets: [course(JT, P, 'Кременчук', 49.07, 33.42, { from_location: 'Кіровоградська область' })] } }, T + 7 * 60_000));
  assert.equal(live(state).length, 2);
  assert.ok(live(state).some((m) => m.destination.label === 'Білики'));
  ({ state } = processIngest(state, { channelId: 'StrategicaviationT', id: 4, region: null, text: '⚠️ Додатково з\'явився реактивний БпЛА курсом на Кременчук!',
    ai: { targets: [course(JT, P, 'Кременчук', 49.07, 33.42)] } }, T + 8 * 60_000));
  assert.equal(live(state).length, 2);
});

test('«Черкащина: →Сміла з Полтавщини» — ціль, яку канал вів Полтавщиною (Білики → Семенівка → Глобине)', () => {
  const P = 'Полтавська область';
  let { state } = processIngest(createState(), { channelId: 'kudy_letyt', id: 1, region: null, text: '**Полтавщина: **Реактивний БпЛА курсом на Білики',
    ai: { targets: [course(JT, P, 'Білики', 49.259, 34.269)] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null, text: '**Полтавщина: **Реактивний БпЛА курсом на Семенівку',
    ai: { targets: [course(JT, P, 'Семенівка', 49.6, 33.17)] } }, T + 4 * 60_000));
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 3, region: null, text: '**Полтавщина: **Реактивний БпЛА курсом на Глобине',
    ai: { targets: [course(JT, P, 'Глобине', 49.39, 33.27)] } }, T + 8 * 60_000));
  const before = live(state).length;
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 4, region: null, text: '**Черкащина: ** Реактивний БпЛА курсом на Смілу з Полтавщини',
    ai: { targets: [course(JT, 'Черкаська область', 'Сміла', 49.22, 31.89, { from_location: 'Полтавська область' })] } }, T + 13 * 60_000));
  assert.equal(live(state).length, before);
  assert.ok(live(state).some((m) => m.destination.label === 'Сміла'));
});

test('«Харківщина: →Сахновщина, →Ізюм, →Барвінкове» — ціль на Барвінкове бере свій рядок, дубля немає', () => {
  const H = 'Харківська область';
  let { state } = processIngest(createState(), { channelId: 'monitor1654', id: 1, region: H, text: 'Реактивний БПЛА на Барвінкове⚠️',
    ai: { targets: [course(JT, H, 'Барвінкове', 48.905, 37.02)] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, region: null,
    text: '**Харківщина: ** Реактивний БпЛА курсом на Сахновщину Реактивний БпЛА курсом на Ізюм Реактивний БпЛА курсом на Барвінкове',
    ai: { targets: [course(JT, H, 'Сахновщина', 49.15, 35.87), course(JT, H, 'Ізюм', 49.21, 37.25), course(JT, H, 'Барвінкове', 48.905, 37.02)] } }, T + 6 * 60_000));
  assert.equal(live(state).filter((m) => m.destination.label === 'Барвінкове').length, 1);
  assert.equal(live(state).length, 3);
});

test('«2х на Солоне» → відповідь «Перший повз Солоне на Новоолександрівку Другий на Запоріжжя» — пара розходиться від групи', () => {
  let { state } = processIngest(createState(), { channelId: 'radar', id: 1, region: D, text: '2х невстановлених з ТОТ на Томаківку',
    ai: { targets: [{ ...course('unknown', D, 'Солоне', 48.2, 34.87), count: 2 }] } }, T);
  const group = live(state)[0];
  const at = T + 4 * 60_000;
  const here = positionAt(group, at);
  ({ state } = processIngest(state, { channelId: 'radar', id: 2, replyTo: 1, region: D, text: 'Перший повз Солоне на Новоолександрівку Другий на Запоріжжя',
    ai: { targets: [{ type: 'unknown', mode: 'over', count: 1, region: D, location_name: 'Солоне', coordinates: { lat: 48.2, lon: 34.87 },
      target_point: 'Новоолександрівка', destination_coordinates: { lat: 48.3, lon: 34.6 } }, course('unknown', D, 'Запоріжжя', 47.84, 35.14)] } }, at));
  assert.equal(live(state).length, 2);
  const second = live(state).find((m) => m.destination.label === 'Запоріжжя');
  assert.ok(haversineKm(second.position, here) < 30, JSON.stringify(second.position));
});

test('«Мінус» про групу ×2 — збито одну, друга лишається', () => {
  let { state } = processIngest(createState(), { channelId: 'kudy_letyt', id: 1, region: null, text: '**Дніпропетровщина: **2х Реактивні БпЛА курсом на Дніпро',
    ai: { targets: [{ ...course(JT, D, 'Дніпро', 48.46, 35.05), count: 2 }] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy_letyt', id: 2, replyTo: 1, region: null, text: 'Мінус',
    ai: { targets: [{ type: JT, mode: 'clear', count: 1, region: D, location_name: 'Дніпро', status: 'мінус' }] } }, T + 5 * 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].count, 1);
});

test('«Від Долинського на Хортицький» у гілці: Долинське — тезка далеко, точку ігноруємо, але курс на Хортицький застосовуємо', () => {
  const Z = 'Запорізька область';
  let { state } = processIngest(createState(), { channelId: 'eyes', id: 1, region: Z, text: 'Реактив повз Василівку на Дніпрорудне',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: Z, location_name: 'Василівка', coordinates: { lat: 47.44, lon: 35.27 },
      target_point: 'Дніпрорудне', destination_coordinates: { lat: 47.38, lon: 34.98 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'eyes', id: 3, replyTo: 1, region: Z, text: 'Повз Біленьке вздовж перетину на північ',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: Z, location_name: 'Біленьке', coordinates: { lat: 47.625, lon: 35.02 }, course_deg: 0 }] } }, T + 4 * 60_000));
  ({ state } = processIngest(state, { channelId: 'eyes', id: 2, replyTo: 3, region: Z, text: 'Від Долинського на Хортицький',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: Z, location_name: 'Долинське', coordinates: { lat: 46.786, lon: 35.208 },
      target_point: 'Запоріжжя, Хортицький', destination_coordinates: { lat: 47.83, lon: 35.05 } }] } }, T + 7 * 60_000));
  const m = live(state);
  assert.equal(m.length, 1);
  assert.ok(m[0].destination && haversineKm(m[0].destination, { lat: 47.83, lon: 35.05 }) < 2, JSON.stringify(m[0].destination));
  assert.ok(positionAt(m[0], T + 7 * 60_000).lat > 47.4);
});

test('«Другий реактив вилетів в глиб Дніпропетровщини» — друга ціль каналу; дніпровський «з південного сходу на Малософіївку» — вона ж', () => {
  const Z = 'Запорізька область';
  let { state } = processIngest(createState(), { channelId: 'eyes', id: 1, region: Z, text: 'Реактив повз Василівку на Дніпрорудне',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: Z, location_name: 'Василівка', coordinates: { lat: 47.44, lon: 35.27 },
      target_point: 'Дніпрорудне', destination_coordinates: { lat: 47.38, lon: 34.98 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'eyes', id: 2, region: Z, text: 'Новий реактив з під Енергодару на Стрюківку',
    ai: { targets: [{ ...course(JT, Z, 'Стрюківка', 47.67, 34.89), from_location: 'Енергодар', status: 'новий' }] } }, T + 60_000));
  const second = live(state).find((m) => m.targetPoint === 'Стрюківка' || m.destination?.label === 'Стрюківка');
  assert.ok(second);
  ({ state } = processIngest(state, { channelId: 'eyes', id: 3, region: Z, text: 'Другий реактив вилетів в глиб Дніпропетровщини',
    ai: { targets: [course(JT, Z, 'Дніпропетровська область', 48.45, 34.98)] } }, T + 6 * 60_000));
  assert.equal(state.markers[second.id].destination?.label, 'Дніпропетровська область');
  ({ state } = processIngest(state, { channelId: 'eyes_dnipro', id: 4, region: D, text: 'Реактив з південного сходу курсом на Малософіївку',
    ai: { targets: [course(JT, D, 'Малософіївка', 48.18, 34.14)] } }, T + 7 * 60_000));
  assert.equal(live(state).length, 2);
  assert.equal(state.markers[second.id].destination?.label, 'Малософіївка');
});

test('зведення «Дніпропетровщина: →Томаківка», за 2 хв обласний «Новий реактивний повз Новопокровку» — та сама ціль', () => {
  let { state } = processIngest(createState(), { channelId: 'kudy_letyt', id: 1, region: null, text: '**Дніпропетровщина: **Реактивний БпЛА курсом на Томаківку',
    ai: { targets: [course(JT, D, 'Томаківка', 47.81, 34.75)] } }, T);
  ({ state } = processIngest(state, { channelId: 'Radar_Dnipra', id: 2, region: D, text: 'Новий реактивний повз Новопокровку на Солоне',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: D, location_name: 'Новопокровка', coordinates: { lat: 48.06, lon: 34.62 },
      target_point: 'Солоне', destination_coordinates: { lat: 48.20, lon: 34.87 }, status: 'новий' }] } }, T + 2 * 60_000));
  assert.equal(live(state).length, 1);
});

test('«Реактив північним перетином на Дніпропетровщину» біля Вільнянська — курс на північ, не назад до середини між областями', () => {
  const Z = 'Запорізька область';
  let { state } = processIngest(createState(), { channelId: 'eyes', id: 1, region: Z, text: 'Реактив повз Вільнянськ',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: Z, location_name: 'Вільнянськ', coordinates: { lat: 47.94, lon: 35.43 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'eyes', id: 2, replyTo: 1, region: Z, text: 'Реактив північним перетином на Дніпропетровщину',
    ai: { targets: [{ ...course(JT, Z, 'Дніпропетровська область', 47.86, 35.30), oblast_coordinates: { lat: 48.45, lon: 34.98 } }] } }, T + 60_000));
  const m = live(state)[0];
  assert.ok(m.destination.lat > 48.2, JSON.stringify(m.destination));
});

test('Radar_Dnipra «Цей на Запоріжжя», за 3 хв запорізький «Новий на Хортицький» — та сама ціль («новий» для іншого каналу)', () => {
  const Z = 'Запорізька область';
  let { state } = processIngest(createState(), { channelId: 'Radar_Dnipra', id: 1, region: D, text: 'Новий реактивний повз Солоне',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: D, location_name: 'Солоне', coordinates: { lat: 48.20, lon: 34.87 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'Radar_Dnipra', id: 2, replyTo: 1, region: D, text: 'Цей на Запоріжжя',
    ai: { targets: [course(JT, D, 'Запоріжжя', 47.84, 35.14)] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'eyes', id: 3, region: Z, text: 'Новий на Долинське/Хортицький',
    ai: { targets: [{ ...course(JT, Z, 'Запоріжжя, Хортицький', 47.83, 35.05), status: 'новий' }] } }, T + 4 * 60_000));
  assert.equal(live(state).length, 1);
});

test('гілка «На Краснопілля», за 20 с окремий пост «Краснопілля/Шевчік/Тополя/ЮМЗ» — та сама ціль, хоч вона ще не долетіла', () => {
  let { state } = processIngest(createState(), { channelId: 'Radar_Dnipra', id: 1, region: D, text: 'Реактивний повз Кринички',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: D, location_name: 'Кринички', coordinates: { lat: 48.38, lon: 34.46 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'Radar_Dnipra', id: 2, replyTo: 1, region: D, text: 'На Краснопілля',
    ai: { targets: [course(JT, D, 'Дніпро, Краснопілля', 48.418, 34.875)] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'Radar_Dnipra', id: 3, region: D, text: 'Реактивний Краснопілля/Шевчік/Тополя/ЮМЗ🔴',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: D, location_name: 'Краснопілля', coordinates: { lat: 48.418, lon: 34.875 } }] } }, T + 80_000));
  assert.equal(live(state).length, 1);
});

test('«Шахед на Марганець з ТОТ + реактивний з ТОТ на Марганець» → «Перший на Новопокровку Другий на Марганець» — дві ті самі цілі, без третьої', () => {
  let { state } = processIngest(createState(), { channelId: 'Radar_Dnipra', id: 1, region: D, text: 'Шахед на Марганець з ТОТ + реактивний з ТОТ на Марганець',
    ai: { targets: [course('Ударний БпЛА', D, 'Марганець', 47.648, 34.616), course(JT, D, 'Марганець', 47.648, 34.616)] } }, T);
  ({ state } = processIngest(state, { channelId: 'Radar_Dnipra', id: 2, replyTo: 1, region: D, text: 'Перший на Новопокровку Другий на Марганець',
    ai: { targets: [course('Ударний БпЛА', D, 'Новопокровка', 48.12, 34.10), course(JT, D, 'Марганець', 47.648, 34.616)] } }, T + 60_000));
  assert.equal(live(state).length, 2);
});

test('«Перший на Софіївку Другий на Марганець Все ж обидва реактивні» — рядки за порядком, шахед стає реактивним, третьої цілі немає', () => {
  let { state } = processIngest(createState(), { channelId: 'Radar_Dnipra', id: 1, region: D, text: 'Шахед на Марганець з ТОТ + реактивний з ТОТ на Марганець',
    ai: { targets: [course('Ударний БпЛА', D, 'Марганець', 47.648, 34.616), course(JT, D, 'Марганець', 47.648, 34.616)] } }, T);
  ({ state } = processIngest(state, { channelId: 'Radar_Dnipra', id: 2, replyTo: 1, region: D, text: 'Перший на Новопокровку Другий на Марганець',
    ai: { targets: [course('Ударний БпЛА', D, 'Новопокровка', 48.12, 34.10), course(JT, D, 'Марганець', 47.648, 34.616)] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'Radar_Dnipra', id: 3, replyTo: 2, region: D, text: 'Перший на Софіївку Другий на Марганець Все ж обидва реактивні',
    ai: { targets: [course(JT, D, 'Софіївка', 48.07, 33.88), course(JT, D, 'Марганець', 47.648, 34.616)] } }, T + 180_000));
  assert.equal(live(state).length, 2);
  assert.equal(live(state).filter((m) => m.kind === 'jet').length, 2);
});

test('зведення «Загалом 1 на Михайлівку 1 руслом на Енергодар 1 від Томаківки» → відповідь «Другий бере на Біленьке» — ціль 2-го рядка, не нова', () => {
  let { state } = processIngest(createState(), { channelId: 'eyes_everywhere_ua', id: 1, region: Z, text: 'Загалом 1 на ТОТ курс Михайлівка 1 Руслом на Енергодар 1 від Томаківки в глиб Дніпропетровщини',
    ai: { targets: [
      { type: JT, mode: 'over', count: 1, region: Z, location_name: 'Василівка', coordinates: { lat: 47.44, lon: 35.27 }, target_point: 'Михайлівка', destination_coordinates: { lat: 47.27, lon: 35.22 } },
      { type: JT, mode: 'over', count: 1, region: Z, location_name: 'Біленьке', coordinates: { lat: 47.60, lon: 35.05 }, target_point: 'Енергодар', destination_coordinates: { lat: 47.50, lon: 34.66 } },
      { type: JT, mode: 'over', count: 1, region: D, location_name: 'Томаківка', coordinates: { lat: 47.81, lon: 34.75 }, target_point: 'Дніпро', destination_coordinates: { lat: 48.46, lon: 35.05 } },
    ] } }, T);
  const before = live(state).length;
  ({ state } = processIngest(state, { channelId: 'eyes_everywhere_ua', id: 2, replyTo: 1, region: Z, text: 'Другий бере на Біленьке/Вищетарасівку',
    ai: { targets: [course(JT, Z, 'Біленьке', 47.60, 35.05)] } }, T + 120_000));
  assert.equal(before, 3);
  assert.equal(live(state).length, 3);
});

test('«Останній на Запоріжжя Ще 2х на Запоріжжі» у відповідь на «Перший … Другий на Марганець» — остання ціль гілки, не нова', () => {
  let { state } = processIngest(createState(), { channelId: 'Radar_Dnipra', id: 1, region: D, text: 'Перший повз Жовті Води на Кіровоградщину Другий на Марганець',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: D, location_name: 'Жовті Води', coordinates: { lat: 48.35, lon: 33.50 } }, course(JT, D, 'Марганець', 47.648, 34.616)] } }, T);
  assert.equal(live(state).length, 2);
  ({ state } = processIngest(state, { channelId: 'Radar_Dnipra', id: 2, replyTo: 1, region: D, text: 'Останній на Запоріжжя Ще 2х на Запоріжжі Слідкую',
    ai: { targets: [course(JT, D, 'Запоріжжя', 47.84, 35.14)] } }, T + 300_000));
  assert.equal(live(state).length, 2);
});

test('«Залишився 1 від МК на ТОТ» — решта цілей, які вів обласний канал, зникає', () => {
  const over = (name, lat, lon) => ({ type: JT, mode: 'over', count: 1, region: Z, location_name: name, coordinates: { lat, lon } });
  let { state } = processIngest(createState(), { channelId: 'eyes_everywhere_ua', id: 1, region: Z, text: '1 Криничне 1 Кушугум',
    ai: { targets: [over('Криничне', 47.95, 35.31), over('Кушугум', 47.716, 35.203)] } }, T);
  assert.equal(live(state).length, 2);
  ({ state } = processIngest(state, { channelId: 'eyes_everywhere_ua', id: 2, replyTo: 1, region: Z, text: 'Залишився 1 від МК на ТОТ',
    ai: { targets: [{ ...over('Малокатеринівка', 47.653, 35.258), course: 180 }] } }, T + 60_000));
  assert.equal(live(state).length, 1);
});

test('Kropuvainfo: «Реактивний залітає через Завадівку» → «Нове» — та сама ціль у смт Нове (Кропивницький), не нова', async () => {
  const { findLandmark } = await import('../city-landmarks.mjs');
  const nove = findLandmark('Нове', 'Кіровоградська область');
  assert.ok(nove && Math.abs(nove.coordinates.lat - 48.53) < 0.02);
  const K = 'Кіровоградська область';
  let { state } = processIngest(createState(), { channelId: 'Kropuvainfo', id: 1, region: K, text: 'Реактивний залітає через Завадівку',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: K, location_name: 'Завадівка', coordinates: { lat: 48.4713, lon: 32.3055 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'Kropuvainfo', id: 2, replyTo: 1, region: K, text: 'Нове',
    ai: { targets: [{ type: JT, mode: 'over', count: 1, region: K, location_name: 'Нове', coordinates: nove.coordinates }] } }, T + 60_000));
  assert.equal(live(state).length, 1);
});

test('Kropuvainfo: карта з підписом «Приблизна ситуація … [Герань-5]» виправляє ціль, яку канал веде гілкою, а не створює нову', () => {
  const K = 'Кіровоградська область', G5 = 'Реактивний БпЛА «Герань-5»';
  let { state } = processIngest(createState(), { channelId: 'Kropuvainfo', id: 1, region: K, text: 'В область йде реактивний з Миколаївщини курс на Побузьке ⚠️ [Герань-5]',
    ai: { targets: [course(G5, K, 'Побузьке', 48.1635, 30.5943)] } }, T);
  ({ state } = processIngest(state, { channelId: 'Kropuvainfo', id: 2, replyTo: 1, region: K, text: 'Курс на Сабатинівку',
    ai: { targets: [course(G5, K, 'Сабатинівка', 48.161, 30.1857)] } }, T + 180_000));
  ({ state } = processIngest(state, { channelId: 'Kropuvainfo', id: 3, region: K, text: '⚠️ Приблизна ситуація по області станом на 12:03. [Герань-5]',
    ai: { targets: [{ type: G5, mode: 'over', count: 1, region: K, coordinates: { lat: 48.14, lon: 30.27 }, position_source: 'map', position_error_km: 8 }] } }, T + 240_000));
  assert.equal(live(state).length, 1);
});

test('орієнтовна ціль (старт — здогад) з першим справжнім місцем стає туди, а не летить зі здогаду повз пункт («курсом на Теплик»)', () => {
  const J = 'Реактивний БпЛА', V = 'Вінницька область';
  let { state } = processIngest(createState(), { channelId: 'kudy', id: 1, text: 'Вінниччина: реактивний курсом на Теплик',
    ai: { targets: [{ type: J, mode: 'course', count: 1, region: V, target_point: 'Теплик', destination_coordinates: { lat: 48.6636, lon: 29.7469 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'cherkasy', id: 2, region: 'Черкаська область', text: 'Реактивний Затишок далі у Вінницьку',
    ai: { targets: [{ type: J, mode: 'over', count: 1, region: 'Черкаська область', location_name: 'Затишок', coordinates: { lat: 48.4921, lon: 30.0096 } }] } }, T + 180_000));
  const m = live(state)[0];
  assert.ok(haversineKm(m.position, { lat: 48.4921, lon: 30.0096 }) < 2, JSON.stringify(m.position));
});

test('«→Вінниця/р-н» — місто Вінниця, а не напрямок на область (раніше рядок відкидався як «закордон»)', async () => {
  const { directionPoint } = await import('../directions.mjs');
  assert.equal(directionPoint('Вінниця'), null);
  assert.ok(directionPoint('Вінниччина'));
});

test('рядок зведення «Дніпропетровщина: →Кринички» не чіпляється до БпЛА, якого щойно вів запорізький канал («над Кушугумом»)', () => {
  let { state } = processIngest(createState(), { channelId: 'eyes', id: 1, region: Z, text: 'БПЛА над Кушугумом.',
    ai: { targets: [{ type: 'Ударний БпЛА', mode: 'over', count: 1, region: Z, location_name: 'Кушугум', coordinates: { lat: 47.72, lon: 35.21 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy', id: 2, text: 'Дніпропетровщина: Реактивний БпЛА курсом на Кринички',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'course', count: 1, region: 'Дніпропетровська область', target_point: 'Кринички', destination_coordinates: { lat: 48.38, lon: 34.46 } }] } }, T + 180_000));
  const m = live(state).find((x) => (x.messages || []).includes('eyes:1'));
  assert.ok(!m.destination, JSON.stringify(m.destination));
});

test('карта, що прийшла пізніше за новіші текстові фікси, не створює дубль, а модель (Герань-5К5) з неї береться', () => {
  const J = 'Реактивний БпЛА';
  const fix = (id, lat, lon, replyTo) => ({ channelId: 'eyes', id, replyTo, region: Z, text: 'x',
    ai: { targets: [{ type: J, mode: 'over', count: 1, region: Z, location_name: 'p' + id, coordinates: { lat, lon } }] } });
  let { state } = processIngest(createState(), fix(1, 47.60, 35.45), T);
  ({ state } = processIngest(state, fix(2, 47.70, 35.43, 1), T + 3 * 60_000));
  ({ state } = processIngest(state, fix(3, 47.81, 35.36, 2), T + 4 * 60_000));
  ({ state } = processIngest(state, fix(4, 47.87, 35.22, 3), T + 6 * 60_000));
  ({ state } = processIngest(state, { channelId: 'strat', id: 9, region: null, text: 'Приблизна ситуація',
    ai: { targets: [{ type: 'Реактивний БпЛА «Герань-5К5»', mode: 'over', count: 1, coordinates: { lat: 47.64, lon: 35.44 }, position_source: 'map', position_error_km: 15, map_snapshot: true }] } }, T + 2 * 60_000));
  assert.equal(live(state).length, 1);
  assert.match(live(state)[0].type, /5К5/);
});

test('«Реактивний на Сеньківку» (пункт на самому кордоні): старт від кордону по той бік не видаляє ціль як «вилетіла за ДКУ»', () => {
  const C = 'Чернігівська область';
  let { state } = processIngest(createState(), { channelId: 'radarch', id: 1, region: C, text: 'Реактивний на Сеньківку.',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'course', count: 1, region: C, target_point: 'Сеньківка', destination_coordinates: { lat: 52.0874, lon: 31.7759 } }] } }, T);
  ({ state } = processAlarm(state, T + 60_000));
  assert.equal(live(state).length, 1);
});

test('та сама пара (2х) від двох загальних каналів з різними пунктами за 33 км — одна ціль, не дві', () => {
  const H = 'Херсонська область', M = 'Миколаївська область', J = 'Реактивний БпЛА';
  let { state } = processIngest(createState(), { channelId: 'povitr', id: 1, text: '✈️Херсонщина: →В.Олександрівка/Миколаївщина (2х).',
    ai: { targets: [{ type: J, mode: 'course', count: 2, region: H, target_point: 'Велика Олександрівка', destination_coordinates: { lat: 47.31, lon: 33.30 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'kudy', id: 2, text: 'Миколаївщина: 2х Реактивні БпЛА курсом на Березнегувате з Херсонщини',
    ai: { targets: [{ type: J, mode: 'course', count: 2, region: M, target_point: 'Березнегувате', destination_coordinates: { lat: 47.31, lon: 32.85 } }] } }, T + 60_000));
  assert.equal(live(state).length, 1);
});

test('«2х реактивні тримають курс на Замглай» у гілці однієї з двох цілей каналу — друга вливається в групу (2 цілі, а не 3)', () => {
  const C = 'Чернігівська область', J = 'Реактивний БпЛА';
  const at = (id, lat, lon, replyTo) => ({ channelId: 'rc', id, replyTo, region: C, text: 'x',
    ai: { targets: [{ type: J, mode: 'over', count: 1, region: C, location_name: 'p' + id, coordinates: { lat, lon } }] } });
  let { state } = processIngest(createState(), at(1, 51.80, 31.20), T);
  ({ state } = processIngest(state, at(2, 51.60, 31.00), T + 30_000));
  ({ state } = processIngest(state, { channelId: 'rc', id: 3, replyTo: 2, region: C, text: '2х реактивні тримають курс на Замглай.',
    ai: { targets: [{ type: J, mode: 'course', count: 2, region: C, target_point: 'Замглай', destination_coordinates: { lat: 51.80, lon: 31.05 } }] } }, T + 3 * 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].count, 2);
});

test('група «2х тримають курс на Замглай» → відповіді «Далі на Замглай» і «Далі на Пакуль»: дві окремі цілі, кожна своєю гілкою', () => {
  const C = 'Чернігівська область', J = 'Реактивний БпЛА';
  const crs = (id, replyTo, name, lat, lon, count = 1, text = 'Далі на ' + name) => ({ channelId: 'rc', id, replyTo, region: C, text,
    parentText: replyTo === 1 ? '2х реактивні тримають курс на Замглай.' : '',
    ai: { targets: [{ type: J, mode: 'course', count, region: C, target_point: name, destination_coordinates: { lat, lon } }] } });
  let { state } = processIngest(createState(), crs(1, null, 'Замглай', 51.80, 31.05, 2, '2х реактивні тримають курс на Замглай.'), T);
  ({ state } = processIngest(state, crs(2, 1, 'Замглай', 51.80, 31.05), T + 60_000));
  ({ state } = processIngest(state, crs(3, 1, 'Пакуль', 51.30, 30.80), T + 61_000));
  assert.equal(live(state).length, 2);
  ({ state } = processIngest(state, crs(4, 3, 'Василева Гута', 51.35, 30.70), T + 120_000));
  assert.equal(live(state).length, 2);
  assert.ok(live(state).some((m) => m.targetPoint === 'Василева Гута') && live(state).some((m) => m.targetPoint === 'Замглай'));
});

test('«Новий Буг» у гілці Кропивницького неба — місце, а не «нова ціль»: та сама ціль, без дубля', () => {
  const K = 'Кіровоградська область', G5 = 'Реактивний БпЛА «Герань-5»';
  let { state } = processIngest(createState(), { channelId: 'Kropuvainfo', id: 1, region: K, text: 'З Миколаївщини в бік області реактивний на Устинівку ⚠️ [Герань-5]',
    ai: { targets: [{ type: G5, mode: 'course', count: 1, region: K, target_point: 'Устинівка', destination_coordinates: { lat: 48.13, lon: 32.66 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'Kropuvainfo', id: 2, replyTo: 1, region: K, text: 'Новий Буг',
    ai: { targets: [{ type: G5, mode: 'over', count: 1, region: 'Миколаївська область', location_name: 'Новий Буг', coordinates: { lat: 47.68, lon: 32.51 } }] } }, T + 120_000));
  assert.equal(live(state).length, 1);
});

test('«Залишив межі Херсонщини. Чисто в області» не знімає ціль, яку загальний канал уже веде над Миколаївщиною', () => {
  const H = 'Херсонська область', M = 'Миколаївська область', J = 'Реактивний БпЛА';
  let { state } = processIngest(createState(), { channelId: 'kh', id: 1, region: H, text: 'реактивний шахед повз Трифонівку на Давидів Брід',
    ai: { targets: [{ type: J, mode: 'over', count: 1, region: H, location_name: 'Трифонівка', coordinates: { lat: 47.26, lon: 33.52 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'nat', id: 5, text: '✈️Миколаївщина: →Баштанка/р-н.',
    ai: { targets: [{ type: J, mode: 'course', count: 1, region: M, target_point: 'Баштанка', destination_coordinates: { lat: 47.41, lon: 32.44 } }] } }, T + 4 * 60_000));
  ({ state } = processIngest(state, { channelId: 'kh', id: 2, replyTo: 1, region: H, text: 'Залишив межі Херсонщини Локаційно чисто в області.',
    ai: { targets: [{ type: J, mode: 'clear', count: 1, region: H, status: 'залишив межі, чисто' }] } }, T + 6 * 60_000));
  assert.equal(live(state).length, 1);
});

test('«Київщина: →ЧЗВ/Житомирщина», потім житомирський «1 на Народичі, за ним ще 2» — це та сама ціль, а не нова група від кордону', () => {
  const C = 'Чернігівська область', J = 'Реактивний БпЛА';
  let { state } = processIngest(createState(), { channelId: 'cn', id: 1, region: C, text: '1 біля Славутича на Водосховище',
    ai: { targets: [{ type: J, mode: 'over', count: 1, region: C, location_name: 'Славутич', coordinates: { lat: 51.52, lon: 30.75 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'nat', id: 2, text: '✈️Київщина: →ЧЗВ/Житомирщина.',
    ai: { targets: [{ type: J, mode: 'course', count: 1, region: 'Київська область', target_point: 'Чорнобиль', destination_coordinates: { lat: 51.27, lon: 30.22 }, route: ['Житомирська область'] }] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'zh', id: 3, region: 'Житомирська область', text: '1×РБпЛА курсом на Народичі/Малин, за ним змейкою ще 2',
    ai: { targets: [{ type: J, mode: 'course', count: 3, region: 'Житомирська область', target_point: 'Народичі', destination_coordinates: { lat: 51.20, lon: 29.08 } }] } }, T + 8 * 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].count, 3);
});

test('ціль, що довго на мапі без нових повідомлень: сервер каже клієнту, що переліт за точкою вичерпано (overLeft=0)', async () => {
  const { serializeMarkers } = await import('../marker-tracker.mjs');
  const Z = 'Запорізька область';
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: Z, text: 'Реактивний над Кушугумом курс північ',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'over', count: 1, region: Z, location_name: 'Кушугум', coordinates: { lat: 47.71, lon: 35.21 }, course_deg: 0 }] } }, T);
  const early = serializeMarkers(state, T + 30_000)[0];
  assert.ok(early.overLeft > 0, 'щойно — ще летить');
  const late = serializeMarkers(state, T + 12 * 60_000)[0];
  assert.equal(late.overLeft, 0, 'за 12 хв переліт вичерпано — клієнт не веде її далі');
  const p1 = positionAt(state.markers[late.id], T + 12 * 60_000), p2 = positionAt(state.markers[late.id], T + 14 * 60_000);
  assert.ok(haversineKm(p1, p2) < 0.1, 'стоїть, а не повзе');
});

test('FPV: окремий пост «Хортицький фпв» після «Балабине фпв … не фіксується» — новий FPV у Хортицькому, а не воскреслий у Балабиному', () => {
  const Z = 'Запорізька область', F = 'FPV дрон';
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: Z, text: 'Балабине фпв',
    ai: { targets: [{ type: F, mode: 'over', count: 1, region: Z, location_name: 'Балабине', coordinates: { lat: 47.74, lon: 35.22 } }] } }, T);
  ({ state } = processIngest(state, { channelId: 'z', id: 2, replyTo: 1, region: Z, text: 'не фіксується',
    ai: { targets: [{ type: F, mode: 'clear', count: 1, region: Z, status: 'не фіксується', is_cancelled: true }] } }, T + 2 * 60_000));
  ({ state } = processIngest(state, { channelId: 'z', id: 3, region: Z, text: 'Хортицький фпв',
    ai: { targets: [{ type: F, mode: 'over', count: 1, region: Z, location_name: 'Хортицький', coordinates: { lat: 47.82, lon: 35.10 } }] } }, T + 11 * 60_000));
  const l = live(state);
  assert.equal(l.length, 1);
  assert.ok(haversineKm(l[0].position, { lat: 47.82, lon: 35.10 }) < 1);
});

test('маркер проскочив пункт раніше за справжню ціль — не розвертається назад до пункту', () => {
  const C = 'Чернігівська область', J = 'Реактивний БпЛА';
  let { state } = processIngest(createState(), { channelId: 'c', id: 1, region: C, text: 'реактивний над Ріпками на Любеч',
    ai: { targets: [{ type: J, mode: 'over', count: 1, region: C, location_name: 'Ріпки', coordinates: { lat: 51.82, lon: 31.08 }, target_point: 'Любеч', destination_coordinates: { lat: 51.70, lon: 30.66 } }] } }, T);
  const m0 = Object.values(state.markers)[0];
  // за 6 хв маркер (550 км/год) уже за Любечем; канал запізнився: «над Глибоким» (ще до Любеча)
  ({ state } = processIngest(state, { channelId: 'c', id: 2, replyTo: 1, region: C, text: 'Глибоке',
    ai: { targets: [{ type: J, mode: 'over', count: 1, region: C, location_name: 'Глибоке', coordinates: { lat: 51.76, lon: 30.86 } }] } }, T + 6 * 60_000));
  const m = state.markers[m0.id];
  const a = positionAt(m, T + 6 * 60_000), b = positionAt(m, T + 8 * 60_000);
  const brg = (p, q) => (Math.atan2((q.lon - p.lon) * Math.cos(p.lat * Math.PI / 180), q.lat - p.lat) * 180 / Math.PI + 360) % 360;
  if (haversineKm(a, b) > 0.3) {
    const back = brg(a, { lat: 51.70, lon: 30.66 });
    const d = Math.abs(((brg(a, b) - back) % 360 + 540) % 360 - 180);
    assert.ok(d > 90 || haversineKm(a, { lat: 51.70, lon: 30.66 }) < 3, 'не летить назад до Любеча');
  }
});

test('відповідь «Далі на Лихачів» без розібраного батька «Прямує на Стодоли» — ціль стартує зі Стодолів, а не від кордону', async () => {
  const { resolveTargets } = await import('../resolve-targets.mjs');
  const places = { 'Лихачів': { lat: 50.90, lon: 31.53 }, 'Стодоли': { lat: 51.05, lon: 31.70 } };
  const resolveName = async (name) => places[name] ? { ok: true, coordinates: places[name], matchedName: name, method: 'stub' } : { ok: false, reason: 'not-found' };
  const analysis = { targets: [{ type: 'Реактивний БпЛА', mode: 'course', count: 1, target_point: 'Лихачів', region: 'Чернігівська область' }] };
  const payload = { channelId: 'rc', chatRef: 'RadarChernihiv', id: 50, replyTo: 49, region: 'Чернігівська область', parentText: 'Прямує на Стодоли.', text: 'Далі на Лихачів.' };
  const out = await resolveTargets(analysis, payload, [], { resolveName });
  assert.equal(out.length, 1);
  assert.ok(out[0].coordinates && haversineKm(out[0].coordinates, places['Стодоли']) < 1, 'старт — Стодоли');
  assert.equal(out[0].position_source, 'parent');
});

test('FPV над Балабиним без курсу летить від ЛБЗ углиб, а не стоїть; ніс іконки карти — курс', async () => {
  const at = Date.parse('2026-12-12T16:11:00Z');
  const r = processIngest(createState(), { channelId: 'eeu', chatRef: 'eyes_everywhere_ua', id: 1, region: 'Запорізька область', text: 'Кушугум Балабине фпв',
    ai: { targets: [{ type: 'FPV', mode: 'over', count: 1, location_name: 'Балабине', coordinates: { lat: 47.74, lon: 35.22 }, region: 'Запорізька область' }] } }, at);
  const m = Object.values(r.state.markers)[0];
  const s = serializeMarkers(r.state, at + 1000)[0];
  assert.ok(Number.isFinite(s.bearing), 'курс є');
  assert.ok(s.bearing < 60 || s.bearing > 300, 'від фронту на південь — на північ: ' + s.bearing);
  const later = positionAt(m, at + 10 * 60_000);
  const km = haversineKm(later, m.position);
  assert.ok(km > 3 && km <= 12.5, 'пролітає кілька км: ' + km);
  const { resolveTargets } = await import('../resolve-targets.mjs');
  assert.ok(resolveTargets);
});

test('кругова стрілка на карті («кружляє») — ціль кружляє на місці', async () => {
  const { expandMapRow } = await import('../ai-processor.mjs');
  const row = expandMapRow(['JT', 0.5, 0.5, null, null, null, 1, 'кружляє', null], 0);
  assert.equal(row.status, 'кружляє');
  const at = Date.parse('2026-12-12T17:40:00Z');
  const r = processIngest(createState(), { channelId: 'sa', chatRef: 'StrategicaviationT', id: 9, text: 'Приблизна ситуація',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'over', count: 1, status: 'кружляє', coordinates: { lat: 47.84, lon: 35.14 }, position_source: 'map' }] } }, at);
  assert.equal(Object.values(r.state.markers)[0].loiter, true);
});

test('типовий маршрут: після Славутича ціль летить далі на ЧЗВ (захід), а не прямо на південь', async () => {
  const { corridorBearing } = await import('../default-routes.mjs');
  const b = corridorBearing({ lat: 51.52, lon: 30.75 }, 215);
  assert.ok(b > 220 && b < 320, 'далі на ЧЗВ: ' + b);
  assert.equal(corridorBearing({ lat: 47.84, lon: 35.14 }, 90), null, 'Запоріжжя — не на коридорі');
  assert.equal(corridorBearing({ lat: 51.52, lon: 30.75 }, 40), null, 'летить проти коридору — не чіпаємо');
});

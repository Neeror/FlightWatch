// Ланцюжки «карта → текст → карта» на справжніх випадках вечора 11.12 (живий прогін без DeepSeek).
// Схема (користувач 11.12): карта ставить цілі; далі текст («курсом на X») прив'язується до цілі з карти,
// яка біля X або летить носом у бік X; наступні карти лише підправляють курс/місце, не плодять цілі.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, processIngest, processAlarm, positionAt, haversineKm } from '../marker-tracker.mjs';
import { mergeSiblingCourses } from '../resolve-targets.mjs';

const T = Date.parse('2026-12-11T21:04:00Z');
const D = 'Дніпропетровська область', K = 'Харківська область';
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

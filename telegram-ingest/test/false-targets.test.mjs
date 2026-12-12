import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, processIngest, processAlarm, positionAt, haversineKm } from '../marker-tracker.mjs';
import { mergeSiblingCourses, mergeCourseIntoMap, channelAwareResolver } from '../resolve-targets.mjs';
import { findLandmark } from '../city-landmarks.mjs';
import { findLocation } from '../gazetteer.mjs';

const T = 1_000_000;
const live = (state) => Object.values(state.markers).filter((m) => m.status !== 'deleted');
const band = (dest, extra = {}) => ({ type: 'Ракета «Бандероль»', mode: 'course', target_point: dest.name, destination_coordinates: { lat: dest.lat, lon: dest.lon }, region: 'Дніпропетровська область', ...extra });
const DNIPRO = { name: 'Дніпро', lat: 48.4647, lon: 35.0462 };
const TOPOLYA = { name: 'Дніпро, Тополя', lat: 48.4115, lon: 34.9846 };
const PAVLOHRAD = { name: 'Павлоград', lat: 48.535, lon: 35.87 };

test('reply without a new-target word continues the parent target', () => {
  let { state } = processIngest(createState(), { channelId: 'd', id: 1, text: 'Бандероль на Дніпро', ai: { targets: [band(DNIPRO)] } }, T);
  ({ state } = processIngest(state, { channelId: 'd', id: 2, replyTo: 1, text: 'Тополя', ai: { targets: [band(TOPOLYA)] } }, T + 60_000));
  assert.equal(live(state).length, 1);
});

test('reply with «+1» is a new target', () => {
  let { state } = processIngest(createState(), { channelId: 'd', id: 1, text: 'Бандероль на Дніпро', ai: { targets: [band(DNIPRO)] } }, T);
  ({ state } = processIngest(state, { channelId: 'd', id: 2, replyTo: 1, text: '+1 на Павлоград', ai: { targets: [band(PAVLOHRAD)] } }, T + 60_000));
  assert.equal(live(state).length, 2);
});

test('another channel naming a nearby city for the same missile does not add a target', () => {
  const CHUHUIV = { name: 'Чугуїв', lat: 49.8353, lon: 36.688 };
  const PECHENIHY = { name: 'Печеніги', lat: 49.8667, lon: 36.9333 };
  let { state } = processIngest(createState(), { channelId: 'kh', id: 1, text: 'Бандероль на Печеніги', ai: { targets: [band(PECHENIHY, { region: 'Харківська область' })] } }, T);
  ({ state } = processIngest(state, { channelId: 'ua', id: 7, text: 'Бандеролі →Чугуїв/р-н', ai: { targets: [band(CHUHUIV, { region: 'Харківська область' })] } }, T + 90_000));
  assert.equal(live(state).length, 1);
});

test('«→Городня/Ріпки/Чернігів» is one target with route, same city twice sums the count', () => {
  const row = (name, lat, lon) => ({ type: 'SH', mode: 'course', count: 1, target_point: name, destination_coordinates: { lat, lon } });
  const merged = mergeSiblingCourses([row('Городня', 51.89, 31.6), row('Ріпки', 51.81, 31.08), row('Чернігів', 51.4982, 31.2893)], '✈️Чернігівщина: →Городня/Ріпки/Чернігів.');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].waypoints_coordinates.length, 2);
  const twice = mergeSiblingCourses([row('Славгород', 48.0, 35.3), row('Славгород', 48.0, 35.3)], 'Курс у всіх на Славгород');
  assert.equal(twice.length, 1);
  assert.equal(twice[0].count, 2);
  const apart = mergeSiblingCourses([row('Магдалинівка', 48.92, 34.9), row('Роздори', 48.25, 35.75)], '1 реакт на Магдалинівку 1 реакт на Роздори');
  assert.equal(apart.length, 2);
});

test('course row and map icon of the same post become one target', () => {
  const rows = mergeCourseIntoMap([
    { type: 'JT', mode: 'course', target_point: 'Павлоград', destination_coordinates: { lat: 48.535, lon: 35.87 } },
    { type: 'JT', mode: 'over', coordinates: { lat: 48.82, lon: 35.35 }, position_source: 'map' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target_point, 'Павлоград');
});

test('city districts resolve inside the channel city, renamed cities resolve', () => {
  assert.equal(findLandmark('Тополя', 'Дніпропетровська область').matchedName, 'Дніпро, Тополя');
  assert.equal(findLandmark('Шевчику', 'Запорізька область').matchedName, 'Запоріжжя, Шевчик');
  assert.equal(findLandmark('Тополя', 'Київська область'), null);
  assert.equal(findLocation('Новомосковськ', 'Дніпропетровська область').matchedName, 'Самар');
  assert.equal(findLocation('Дніпродзержинськ', null).matchedName, "Кам'янське");
});

test('regional channel rejects a far namesake village and foreign regions', async () => {
  const far = async (name) => ({ ok: true, coordinates: { lat: 49.31, lon: 29.67 }, matchedName: name, method: 'exact-national', entry: { region: 'Київська область' } });
  const resolve = channelAwareResolver(far, 'Дніпропетровська область');
  // Київське село-тезка відкидаємо; справжні Росішки Дніпропетровщини (немає в довіднику) — з OpenStreetMap
  const own = await resolve('Росішки', { region: 'Дніпропетровська область' }, null);
  assert.equal(own.method, 'osm');
  assert.equal(own.entry.region, 'Дніпропетровська область');
  assert.equal((await resolve('Немає Такого Села', { region: 'Дніпропетровська область' }, null)).reason, 'far-from-channel');
  assert.equal((await resolve('над брянською', {}, null)).reason, 'abroad');
  const oblast = await resolve('Полтавщина', {}, null, { asDestination: true });
  assert.equal(oblast.matchedName, 'Полтавська область');
  // загальнонаціональний канал — без обмеження
  const national = channelAwareResolver(far, null);
  assert.ok((await national('Росішки', {}, null)).ok);
});

const jet = (extra = {}) => ({ type: 'Реактивний БпЛА', region: 'Запорізька область', ...extra });
const ZP = 'Запорізька область';

test('national channel does not override the course of a target led by the regional channel', () => {
  let { state } = processIngest(createState(), { channelId: 'zp', id: 1, region: ZP, text: 'Реактивний над Кущове на Райське',
    ai: { targets: [jet({ mode: 'over', coordinates: { lat: 47.77, lon: 35.59 }, target_point: 'Райське', destination_coordinates: { lat: 47.9, lon: 35.7 } })] } }, T);
  ({ state } = processIngest(state, { channelId: 'ua', id: 5, region: null, coveredRegions: [ZP], text: 'Реактивний курсом на Запоріжжя',
    ai: { targets: [jet({ mode: 'course', target_point: 'Запоріжжя', destination_coordinates: { lat: 47.8388, lon: 35.1396 } })] } }, T + 60_000));
  const all = live(state);
  assert.equal(all.length, 1);
  assert.equal(all[0].destination.label, 'Райське');
});

test('an exact text fix too far to reach in the elapsed time is another target', () => {
  let { state } = processIngest(createState(), { channelId: 'zp', id: 1, region: ZP, text: 'Реактивний Кущове',
    ai: { targets: [jet({ mode: 'over', coordinates: { lat: 47.77, lon: 35.59 } })] } }, T);
  ({ state } = processIngest(state, { channelId: 'zp', id: 2, region: ZP, text: 'Акустика реактив Центр',
    ai: { targets: [jet({ mode: 'over', coordinates: { lat: 47.8388, lon: 35.1396 } })] } }, T + 10_000));
  assert.equal(live(state).length, 2);
});

test('a reply relocates a target whose only fix was a wrong namesake village', () => {
  let { state } = processIngest(createState(), { channelId: 'zp', id: 1, region: ZP, text: 'Реактивний від Якимівки',
    ai: { targets: [jet({ mode: 'over', coordinates: { lat: 48.92, lon: 36.48 } })] } }, T);
  ({ state } = processIngest(state, { channelId: 'zp', id: 2, replyTo: 1, region: ZP, text: 'Повз Дружне',
    ai: { targets: [jet({ mode: 'over', coordinates: { lat: 47.83, lon: 35.59 } })] } }, T + 60_000));
  const all = live(state);
  assert.equal(all.length, 1);
  assert.ok(Math.abs(all[0].position.lat - 47.83) < 0.05);
});

test('«Дорозвідка» on a target hides it but keeps it recallable', () => {
  let { state } = processIngest(createState(), { channelId: 'v', id: 1, text: 'Реактивний на Бар',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'course', target_point: 'Бар', destination_coordinates: { lat: 49.07, lon: 27.68 } }] } }, T);
  const id = Object.keys(state.markers)[0];
  ({ state } = processIngest(state, { channelId: 'v', id: 2, replyTo: 1, text: 'Дорозвідка',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'clear', status: 'lost', target_id: id }] } }, T + 60_000));
  assert.equal(state.markers[id].deletedReason, 'timeout');
});

const jetAt = (place, lat, lon, extra = {}) => ({ type: 'Реактивний БпЛА', mode: 'course', target_point: place, destination_coordinates: { lat, lon }, region: 'Чернігівська область', ...extra });

test('A place-less "Вибух" replying to an untracked message cancels nothing', () => {
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: 'Запорізька область', text: 'Реактив на Степне',
    ai: { targets: [{ ...jetAt('Степне', 47.79, 35.29), region: 'Запорізька область' }] } }, T);
  ({ state } = processIngest(state, { channelId: 'z', id: 2, region: 'Запорізька область', text: 'Реактив на Космос',
    ai: { targets: [{ ...jetAt('Космічний', 47.87, 35.10), region: 'Запорізька область' }] } }, T + 30_000));
  const r = processIngest(state, { channelId: 'z', id: 3, replyTo: 99, region: 'Запорізька область', text: 'Вибух',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'clear', status: 'hit', region: 'Запорізька область' }] } }, T + 60_000);
  assert.equal(r.events.filter((e) => e.type === 'marker:delete').length, 0);
});

test('A top-level "Реактивний далі на X" is a new target, not the reply-thread one', () => {
  let { state } = processIngest(createState(), { channelId: 'rc', id: 1, region: 'Чернігівська область', text: 'Реактивний на Сахнівку',
    ai: { targets: [jetAt('Сахнівка', 52.0, 32.3)] } }, T);
  ({ state } = processIngest(state, { channelId: 'rc', id: 2, replyTo: 1, region: 'Чернігівська область', text: 'Далі на Заріччя',
    ai: { targets: [jetAt('Заріччя', 52.05, 32.25)] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'rc', id: 3, region: 'Чернігівська область', text: 'Реактивний далі на Тихоновичі',
    ai: { targets: [jetAt('Тихоновичі', 52.02, 32.2)] } }, T + 120_000));
  assert.equal(Object.values(state.markers).filter((m) => !m.deletedAt).length, 2);
});

test('An unresolved reply keeps the thread: the next "Вибух" finds the target', () => {
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: 'Запорізька область', text: 'Реактив на Космос',
    ai: { targets: [{ ...jetAt('Космічний', 47.87, 35.10), region: 'Запорізька область' }] } }, T);
  const id = Object.keys(state.markers)[0];
  ({ state } = processIngest(state, { channelId: 'z', id: 2, replyTo: 1, region: 'Запорізька область', text: 'На Малий',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'touch', target_id: id, via_reply: true }] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'z', id: 3, replyTo: 2, region: 'Запорізька область', text: 'Вибух',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'clear', status: 'hit', region: 'Запорізька область' }] } }, T + 90_000));
  assert.equal(state.markers[id].deletedReason, 'cancelled');
});

test('A reply to a map post that produced several targets does not relocate any of them', () => {
  let { state } = processIngest(createState(), { channelId: 'sa', id: 1, text: 'Приблизна ситуація',
    ai: { targets: [
      { type: 'Реактивний БпЛА', mode: 'over', coordinates: { lat: 52.0, lon: 32.1 }, position_source: 'map', position_error_km: 15 },
      { type: 'Реактивний БпЛА', mode: 'over', coordinates: { lat: 48.4, lon: 36.9 }, position_source: 'map', position_error_km: 15 },
    ] } }, T);
  const before = Object.values(state.markers).map((m) => `${m.id}:${m.position.lat.toFixed(1)}`).sort();
  ({ state } = processIngest(state, { channelId: 'sa', id: 2, replyTo: 1, text: 'Додатково реактивний БпЛА над Запоріжжям!',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'over', coordinates: { lat: 47.84, lon: 35.14 }, location_name: 'Запоріжжя' }] } }, T + 60_000));
  const after = Object.values(state.markers).filter((m) => before.some((b) => b.startsWith(m.id + ':'))).map((m) => `${m.id}:${m.position.lat.toFixed(1)}`).sort();
  assert.deepEqual(after, before);
  assert.equal(Object.values(state.markers).length, 3);
});

test('"X зник" in reply to a two-target post removes only the target with X', () => {
  const Z = 'Запорізька область';
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: Z, text: '1 реактив Богатирівка курс Михайлівка 1 реактив Сонячне',
    ai: { targets: [
      { type: 'Реактивний БпЛА', mode: 'course', region: Z, mentioned: 'Богатирівка', target_point: 'Михайлівка', destination_coordinates: { lat: 47.6, lon: 35.3 } },
      { type: 'Реактивний БпЛА', mode: 'over', region: Z, location_name: 'Сонячне', coordinates: { lat: 47.9, lon: 35.01 } },
    ] } }, T);
  const r = processIngest(state, { channelId: 'z', id: 2, replyTo: 1, region: Z, text: 'Богатирівка зник',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'clear', status: 'lost', region: Z, location_name: 'Богатирівка' }] } }, T + 60_000);
  assert.equal(r.events.filter((e) => e.type === 'marker:delete').length, 1);
});

test('A course-only target near the Russian border starts at the border', async () => {
  const { borderStart } = await import('../marker-tracker.mjs');
  const p = borderStart({ lat: 51.89, lon: 31.59 });
  assert.ok(p && p.lat > 52.0, 'Городня → старт біля кордону');
  assert.equal(borderStart({ lat: 50.45, lon: 30.52 }), null);
});

test('"від Малого на Центр": the unresolved place picks the thread target that went to Малий', () => {
  const Z = 'Запорізька область';
  const jet = (p, lat, lon, extra = {}) => ({ type: 'Реактивний БпЛА', mode: 'course', region: Z, target_point: p, destination_coordinates: { lat, lon }, ...extra });
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: Z, text: 'реактив на Космос', ai: { targets: [jet('Космічний', 47.87, 35.10)] } }, T);
  const a = Object.keys(state.markers)[0];
  ({ state } = processIngest(state, { channelId: 'z', id: 2, replyTo: 1, region: Z, text: 'Малий',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'touch', target_id: a, via_reply: true, mentioned: 'Малий' }] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'z', id: 3, region: Z, text: 'реактив на Степне', ai: { targets: [jet('Степне', 47.79, 35.29)] } }, T + 70_000));
  const r = processIngest(state, { channelId: 'z', id: 4, region: Z, text: '1 реактивний на Комишуваху 1 реактивний від Малого на Центр',
    ai: { targets: [jet('Комишуваха', 47.68, 35.55), jet('Центр', 47.84, 35.14, { mentioned: 'Малого' })] } }, T + 120_000);
  assert.equal(r.state.markers[a].destination.label, 'Центр');
});

test('A fix ahead on the target course, within reach, continues that target', () => {
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: 'Запорізька область', text: 'Реактивний від Покровське на Запорізьку обл',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'over', coordinates: { lat: 47.99, lon: 36.23 }, location_name: 'Покровське',
      target_point: 'Запорізька область', destination_coordinates: { lat: 47.6, lon: 35.8 } }] } }, T);
  const id = Object.keys(state.markers)[0];
  ({ state } = processIngest(state, { channelId: 'z', id: 2, region: 'Запорізька область', text: '1 реактив Комишуваха курс Космос',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'over', coordinates: { lat: 47.72, lon: 36.07 }, location_name: 'Комишуваха',
      target_point: 'Космічний', destination_coordinates: { lat: 47.87, lon: 35.10 } }] } }, T + 8 * 60_000));
  assert.equal(Object.keys(state.markers).length, 1);
  assert.equal(state.markers[id].destination.label, 'Космічний');
});

test('Zaporizhzhia local names resolve to city districts, not same-name villages elsewhere', async () => {
  const { findLandmark } = await import('../city-landmarks.mjs');
  const Z = 'Запорізька область';
  const at = (n) => findLandmark(n, Z)?.coordinates;
  for (const n of ['Мокрянка', 'Тельмана', 'Діагональна', 'Піски', 'Малого', 'Бородок', 'Вирва', 'Обласну', 'Богатирівка']) {
    const c = at(n);
    assert.ok(c && Math.abs(c.lat - 47.84) < 0.12 && Math.abs(c.lon - 35.14) < 0.15, n);
  }
  assert.ok(at('Космос').lat < 47.8, 'Космос — південний схід міста');
});

test('A target lost and later revived by a course starts where it was lost, not extrapolated', async () => {
  const { positionAt } = await import('../marker-tracker.mjs');
  const Z = 'Запорізька область';
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: Z, text: 'Реактив Люцерна курс Мокрянка',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'over', region: Z, location_name: 'Люцерна', coordinates: { lat: 47.925, lon: 35.247 },
      target_point: 'Мокрянка', destination_coordinates: { lat: 47.813, lon: 35.227 } }] } }, T);
  const id = Object.keys(state.markers)[0];
  ({ state } = processIngest(state, { channelId: 'z', id: 2, replyTo: 1, region: Z, text: 'Не фіксується',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'clear', status: 'lost', region: Z }] } }, T + 60_000));
  assert.equal(state.markers[id].status, 'deleted');
  const lostAt = positionAt(state.markers[id], T + 60_000);
  const later = positionAt(state.markers[id], T + 10 * 60_000);
  assert.ok(Math.abs(later.lat - lostAt.lat) < 1e-6 && Math.abs(later.lon - lostAt.lon) < 1e-6, 'зникла ціль не летить далі');
});

test('A regional "Наразі в області" summary removes drones of that oblast it does not list', () => {
  const K = 'Харківська область';
  const jet = (p, lat, lon) => ({ type: 'Реактивний БпЛА', mode: 'course', region: K, target_point: p, destination_coordinates: { lat, lon } });
  let { state } = processIngest(createState(), { channelId: 'k', id: 1, region: K, text: '1 на Ізюм', ai: { targets: [jet('Ізюм', 49.21, 37.26)] } }, T);
  ({ state } = processIngest(state, { channelId: 'k', id: 2, region: K, text: '+1 на Богодухів', ai: { targets: [jet('Богодухів', 50.16, 35.52)] } }, T + 60_000));
  const r = processIngest(state, { channelId: 'k', id: 3, region: K, text: 'Наразі в області: 1 Реактивний БПЛА на Ізюм',
    ai: { targets: [jet('Ізюм', 49.21, 37.26)] } }, T + 5 * 60_000);
  assert.equal(Object.values(r.state.markers).filter((m) => m.status !== 'deleted').length, 1);
});

test('An edited post updates the targets it created instead of adding them again', () => {
  const Z = 'Запорізька область';
  const jet = (p, lat, lon) => ({ type: 'Реактивний БпЛА', mode: 'course', region: Z, target_point: p, destination_coordinates: { lat, lon } });
  let { state } = processIngest(createState(), { channelId: 'z', id: 7, region: Z, text: '1 на Запоріжжя 1 на Тернувате',
    ai: { targets: [jet('Запоріжжя', 47.84, 35.14), jet('Тернувате', 47.83, 36.10)] } }, T);
  const r = processIngest(state, { channelId: 'z', id: 7, region: Z, isEdit: true, editedMessageId: 7, text: '1 на Запоріжжя 1 на Тернувате 1 на Софіївку',
    ai: { targets: [jet('Запоріжжя', 47.84, 35.14), jet('Тернувате', 47.83, 36.10), jet('Софіївка', 47.92, 34.97)] } }, T + 30_000);
  assert.equal(Object.keys(r.state.markers).length, 3);
});

test('"Далі в район X. Новий над брянською." continues the replied target', () => {
  const C = 'Чернігівська область';
  const jet = (p, lat, lon) => ({ type: 'Реактивний БпЛА', mode: 'course', region: C, target_point: p, destination_coordinates: { lat, lon } });
  let { state } = processIngest(createState(), { channelId: 'c', id: 1, region: C, text: 'На Куликівку', ai: { targets: [jet('Куликівка', 51.37, 31.65)] } }, T);
  const id = Object.keys(state.markers)[0];
  ({ state } = processIngest(state, { channelId: 'c', id: 2, replyTo: 1, region: C, text: 'Далі в район Ніжина. Новий над брянською.',
    ai: { targets: [jet('Ніжин', 51.05, 31.89)] } }, T + 120_000));
  assert.equal(Object.keys(state.markers).length, 1);
  assert.equal(state.markers[id].destination.label, 'Ніжин');
});

test('A regional row about one of a national "3х" group splits it off; the rest keep flying', () => {
  const C = 'Чернігівська область';
  let { state } = processIngest(createState(), { channelId: 'n', id: 1, text: 'Чернігівщина: 3х Реактивні БпЛА курсом на Городню', coveredRegions: [C],
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'course', count: 3, region: C, target_point: 'Городня', destination_coordinates: { lat: 51.89, lon: 31.59 } }] } }, T);
  const r = processIngest(state, { channelId: 'c', id: 5, region: C, text: '1 на Березну з півночі',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'course', count: 1, region: C, course_deg: 180, target_point: 'Березна', destination_coordinates: { lat: 51.57, lon: 31.79 } }] } }, T + 5 * 60_000);
  const live = Object.values(r.state.markers).filter((m) => m.status !== 'deleted');
  assert.equal(live.reduce((a, m) => a + (m.count || 1), 0), 3);
  assert.equal(live.length, 2);
});

const ZR = 'Запорізька область';
const zjet = (mode, at, dest, extra = {}) => ({ type: 'Реактивний БпЛА', mode, region: ZR,
  ...(at ? { location_name: at.name, coordinates: { lat: at.lat, lon: at.lon } } : {}),
  ...(dest ? { target_point: dest.name, destination_coordinates: { lat: dest.lat, lon: dest.lon } } : {}), ...extra });
const P = (name, lat, lon) => ({ name, lat, lon });

test('Replies to a multi-target post go to the target the reply names («Від Полуторки…»)', () => {
  const kos = P('Космос', 47.7822, 35.2223), pis = P('Піски', 47.779, 35.1845), kush = P('Кушугум', 47.72, 35.21);
  const pol = P('Полуторка', 47.74, 35.20), hry = P('Григорівка', 47.69, 35.35), bal = P('Балабине', 47.74, 35.22);
  let { state } = processIngest(createState(), { channelId: 'z', id: 10, region: ZR, text: 'Загальна по реактивним 1 від космосу на піски 1 від кушугума на Полуторку 1 від григорівки на балабине',
    ai: { targets: [zjet('over', kos, pis), zjet('over', kush, pol), zjet('over', hry, bal)] } }, T);
  const byDest = (name) => Object.values(state.markers).find((m) => m.mentions?.includes(name)).id;
  const idPol = byDest('Полуторка'), idBal = byDest('Балабине');
  ({ state } = processIngest(state, { channelId: 'z', id: 11, replyTo: 10, region: ZR, text: 'Від Полуторки повз Старе місто на Центр',
    ai: { targets: [zjet('over', P('Старе Місто', 47.8123, 35.1795), P('Центр', 47.8388, 35.1396), { from_location: 'Полуторка' })] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'z', id: 12, replyTo: 10, region: ZR, text: 'Від Балабине на Селище Мокрянка',
    ai: { targets: [zjet('over', bal, P('Мокрянка', 47.8132, 35.2265))] } }, T + 90_000));
  assert.equal(state.markers[idPol].destination.label, 'Центр');
  assert.equal(state.markers[idBal].destination.label, 'Мокрянка');
  assert.equal(live(state).length, 3);
});

test('"📡 Станом на 21:46: 2х на Ковчин" is a full list; a target that already left for another oblast stays', () => {
  const C = 'Чернігівська область';
  const cj = (dest, lat, lon, count = 1) => ({ type: 'Реактивний БпЛА', mode: 'course', count, region: C, target_point: dest, destination_coordinates: { lat, lon } });
  let { state } = processIngest(createState(), { channelId: 'rc', id: 1, region: C, text: '📡 **Станом на 21:35:** - 1х реактивний на Косачівку - 1х на Гірськ',
    ai: { targets: [cj('Косачівка', 51.10, 31.30), cj('Гірськ', 52.05, 32.0)] } }, T);
  const left = Object.values(state.markers).find((m) => m.destination.label === 'Косачівка').id;
  ({ state } = processIngest(state, { channelId: 'rc', id: 2, replyTo: 1, region: C, text: 'Вилетів на Київщину.',
    ai: { targets: [{ ...cj('Київська область', 50.45, 30.9), target_id: left }] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'rc', id: 3, region: C, text: '📡 **Станом на 21:46:** - 2х реактивні на Ковчин',
    ai: { targets: [cj('Ковчин', 51.98, 31.95, 2)] } }, T + 11 * 60_000));
  const alive = live(state);
  assert.equal(alive.length, 2);
  assert.ok(alive.some((m) => m.id === left));
  assert.equal(alive.find((m) => m.id !== left).count, 2);
});

test('A target that flew past its X (Глибочиця → Черняхів → Вільськ) stops heading back to X', () => {
  const ZH = 'Житомирська область';
  const j = (at, dest) => ({ type: 'Реактивний БпЛА', mode: at ? 'over' : 'course', region: ZH,
    ...(at ? { location_name: at.name, coordinates: { lat: at.lat, lon: at.lon } } : {}),
    ...(dest ? { target_point: dest.name, destination_coordinates: { lat: dest.lat, lon: dest.lon } } : {}) });
  let { state } = processIngest(createState(), { channelId: 'zh', id: 1, region: ZH, text: 'Коростишів на Глибочицю',
    ai: { targets: [j(P('Коростишів', 50.317, 29.054), P('Глибочиця', 50.2806, 28.7798))] } }, T);
  ({ state } = processIngest(state, { channelId: 'zh', id: 2, region: ZH, text: 'Вереси', ai: { targets: [j(P('Вереси', 50.338, 28.758))] } }, T + 4 * 60_000));
  ({ state } = processIngest(state, { channelId: 'zh', id: 3, region: ZH, text: 'Черняхів', ai: { targets: [j(P('Черняхів', 50.454, 28.673))] } }, T + 5 * 60_000));
  const [m] = live(state);
  assert.equal(live(state).length, 1);
  assert.equal(m.destination, null);
  assert.equal(m.targetPoint, null);
});

test('"Другий реактивний також тут, 2 на Високогірне" merges the two targets into one group', () => {
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: ZR, text: 'Реактив Півколо', ai: { targets: [zjet('over', P('Півколо', 47.8693, 35.0578))] } }, T);
  ({ state } = processIngest(state, { channelId: 'z', id: 2, region: ZR, text: 'Реактив Скворцова', ai: { targets: [zjet('over', P('Скворцова', 47.8998, 35.2399))] } }, T + 10_000));
  const first = Object.keys(state.markers)[0];
  ({ state } = processIngest(state, { channelId: 'z', id: 3, replyTo: 1, region: ZR, text: 'Другий реактивний також тут 2 на Високогірне',
    ai: { targets: [zjet('over', P('Півколо', 47.8693, 35.0578), P('Високогірне', 47.8517, 34.9571), { count: 2 })] } }, T + 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(state.markers[first].count, 2);
});

test('The update event carries the final state of the target (new course, not the old one)', () => {
  let { state } = processIngest(createState(), { channelId: 'z', id: 1, region: ZR, text: 'Реактив від Осіпка на Широке',
    ai: { targets: [zjet('over', P('Володимирівське', 47.89, 35.05), P('Широке', 47.9104, 34.9012))] } }, T);
  const r = processIngest(state, { channelId: 'z', id: 2, replyTo: 1, region: ZR, text: 'Завертає повз Володимирівське на Кічкас',
    ai: { targets: [zjet('over', P('Володимирівське', 47.89, 35.06), P('Кічкас', 47.8941, 35.1491))] } }, T + 60_000);
  const ev = r.events.find((e) => e.type === 'marker:update');
  assert.equal(ev.marker.destination.label, 'Кічкас');
});

test('"Біляївка/Буялик", "Суми/р-н": one target — course to the first, then the next', async () => {
  const { expandTextRow } = await import('../ai-processor.mjs');
  const a = expandTextRow(['JT', 1, 'course', null, 'Біляївка/Буялик', null, null, null, null, [], null]);
  assert.equal(a.target_point, 'Біляївка');
  assert.deepEqual(a.route, ['Буялик']);
  assert.equal(expandTextRow(['SH', 1, 'course', null, 'Суми/р-н', null, null, null, null, [], null]).target_point, 'Суми');
});

test('"1 на Черняхів", "на Брусилів" in a Kyiv channel: the nearby Zhytomyr town (community centre), not the Kyiv village', async () => {
  const byGazetteer = async (name, t) => findLocation(name, t?.region || null);
  const kyiv = channelAwareResolver(byGazetteer, 'Київська область');
  for (const name of ['Черняхів', 'Брусилів']) {
    const r = await kyiv(name, { region: 'Київська область' }, null);
    assert.equal(r.entry.region, 'Житомирська область', name);
  }
  // а в чернігівському каналі житомирський Брусилів задалеко (217 км) — лишається своє село
  const ch = await channelAwareResolver(byGazetteer, 'Чернігівська область')('Брусилів', { region: 'Чернігівська область' }, null);
  assert.equal(ch.entry.region, 'Чернігівська область');
  // «Чернігівська область» як куди — центр області, а не вулиця в іншому місті
  const oblast = await channelAwareResolver(byGazetteer, null)('Чернігівська область', {}, null, { asDestination: true });
  assert.equal(oblast.method, 'oblast');
});

test('A national post about a target does not shield it from the regional channel summary', () => {
  const C = 'Чернігівська область';
  const cj = (dest, lat, lon) => ({ type: 'Реактивний БпЛА', mode: 'course', count: 1, region: C, target_point: dest, destination_coordinates: { lat, lon } });
  let { state } = processIngest(createState(), { channelId: 'rc', id: 1, region: C, text: '📡 **Станом на 22:14:** - 1х на Дроздівку - 1х на Сядрине',
    ai: { targets: [cj('Дроздівка', 51.9, 31.5), cj('Сядрине', 51.83, 32.44)] } }, T);
  const gone = Object.values(state.markers).find((m) => m.destination.label === 'Сядрине').id;
  ({ state } = processIngest(state, { channelId: 'er', id: 5, region: null, coveredRegions: [C], text: 'Чернігівщина: - Корюківка',
    ai: { targets: [cj('Корюківка', 51.78, 32.27)] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'rc', id: 2, region: C, text: '📡 **Станом на 22:16:** - 1х реактивний на Локнисте',
    ai: { targets: [cj('Локнисте', 51.6, 31.6)] } }, T + 100_000));
  assert.equal(live(state).length, 1);
  assert.ok(!live(state).some((m) => m.id === gone));
});

test('Volyn → Rivne: "на Цумань" (Lutsk), then "Рівненщина: на Клевань", "на Рівне" — one target, course follows into Rivne oblast', () => {
  const V = 'Волинська область', R = 'Рівненська область';
  const j = (region, dest, here, extra = {}) => ({ type: 'Реактивний БпЛА', mode: here ? 'over' : 'course', count: 1, region,
    ...(here ? { location_name: here.name, coordinates: { lat: here.lat, lon: here.lon } } : {}),
    target_point: dest.name, destination_coordinates: { lat: dest.lat, lon: dest.lon }, ...extra });
  const tsuman = P('Цумань', 50.86, 25.88), derazhne = P('Деражне', 50.86, 26.04), klevan = P('Клевань', 50.74, 25.98), rivne = P('Рівне', 50.62, 26.25);
  let { state } = processIngest(createState(), { channelId: 'er', id: 1, region: null, coveredRegions: [V, R], text: 'Волинь: реактивний з Рівненщини повз Деражне / Цумань',
    ai: { targets: [j(V, tsuman, derazhne)] } }, T);
  ({ state } = processIngest(state, { channelId: 'lutsk', id: 7, region: V, text: 'Повертає на Цумань', ai: { targets: [j(V, tsuman)] } }, T + 60_000));
  ({ state } = processIngest(state, { channelId: 'kl', id: 3, region: null, coveredRegions: [V, R], text: 'Рівненщина: Реактивний БпЛА курсом на Клевань з Волині',
    ai: { targets: [j(R, klevan, null, { from_location: 'Волинська область' })] } }, T + 120_000));
  ({ state } = processIngest(state, { channelId: 'er', id: 4, region: null, coveredRegions: [V, R], text: '🛵 Реактивний на Рівне',
    ai: { targets: [j(R, rivne)] } }, T + 150_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].destination.label, 'Рівне');
});

// ── 11.12: правила з нічної та денної перевірки ──
const jt = (region, dest, extra = {}) => ({ type: 'Реактивний БпЛА', mode: 'course', count: 1, region, target_point: dest.name, destination_coordinates: { lat: dest.lat, lon: dest.lon }, ...extra });
const jtOver = (region, here, dest = null, extra = {}) => ({ type: 'Реактивний БпЛА', mode: 'over', count: 1, region, location_name: here.name, coordinates: { lat: here.lat, lon: here.lon },
  ...(dest ? { target_point: dest.name, destination_coordinates: { lat: dest.lat, lon: dest.lon } } : {}), ...extra });

test('«Новий» from another oblast part of a national post does not make the Zhytomyr row a new target', () => {
  const Z = 'Житомирська область', C = 'Чернігівська область';
  const narodychi = P('Народичі', 51.2, 29.08), ovruch = P('Овруч', 51.32, 28.8), horodnia = P('Городня', 51.89, 31.6);
  let { state } = processIngest(createState(), { channelId: 'ad', id: 1, region: Z, text: '+1 РБпЛА курсом на Народичі', ai: { targets: [jt(Z, narodychi)] } }, T);
  ({ state } = processIngest(state, { channelId: 'er', id: 2, region: null, coveredRegions: [Z, C],
    text: 'Житомирщина: - РБпЛА вздовж кордону північніше Овруча\nЧернігівщина: - Новий з Брянщини на Городню',
    ai: { targets: [jtOver(Z, ovruch), jt(C, horodnia, { from_location: 'Брянська область' })] } }, T + 5 * 60_000));
  assert.equal(live(state).filter((m) => m.region === Z).length, 1);
});

test('Two replies to one unknown parent 115 km apart in 2 minutes are two targets', () => {
  const C = 'Чернігівська область';
  let { state } = processIngest(createState(), { channelId: 'rc', id: 36, replyTo: 35, region: C, text: 'Реактивний пролітає на Дорогинку.', ai: { targets: [jt(C, P('Дорогинка', 50.97, 32.26))] } }, T);
  ({ state } = processIngest(state, { channelId: 'rc', id: 37, replyTo: 35, region: C, text: 'Пролітає на Тихоновичі.', ai: { targets: [jt(C, P('Тихоновичі', 52.01, 32.14))] } }, T + 2 * 60_000));
  assert.equal(live(state).length, 2);
});

test('A national row does not raise the count or retarget a jet the regional channel just created', () => {
  const D = 'Дніпропетровська область';
  let { state } = processIngest(createState(), { channelId: 'zp', id: 1, region: 'Запорізька область', text: 'Реактивний зі сходу на Покровське (Дніпропетровщина)',
    ai: { targets: [jt(D, P('Покровське', 47.98, 36.23))] } }, T);
  ({ state } = processIngest(state, { channelId: 'pv', id: 9, region: null, coveredRegions: [D], text: '✈️Дніпропетровщина: →Васильківка/Синельникове (2х).',
    ai: { targets: [{ ...jt(D, P('Васильківка', 48.21, 36.03)), type: 'unknown', count: 2 }] } }, T + 5 * 60_000));
  const m = live(state)[0];
  assert.equal(m.count, 1);
  assert.equal(m.destination.label, 'Покровське');
});

test('Regional thread: «Вже 4 од.» after 6 sets 4; «+3, загалом 9» is the same group, count 9', () => {
  const K = 'Херсонська область', vys = P('Високопілля', 47.48, 33.53);
  const sh = (n, extra = {}) => ({ type: 'Ударний БпЛА', mode: 'course', count: n, region: K, target_point: vys.name, destination_coordinates: { lat: vys.lat, lon: vys.lon }, ...extra });
  let { state } = processIngest(createState(), { channelId: 'ks', id: 1, region: K, text: '6х шахедів на Високопілля', ai: { targets: [sh(6)] } }, T);
  ({ state } = processIngest(state, { channelId: 'ks', id: 2, replyTo: 1, region: K, text: '⚠️ +3, загалом 9.', ai: { targets: [sh(9)] } }, T + 60_000));
  assert.equal(live(state).length, 1);
  assert.equal(live(state)[0].count, 9);
  ({ state } = processIngest(state, { channelId: 'ks', id: 3, replyTo: 2, region: K, text: '⚠️ Вже 4 од.', ai: { targets: [sh(4)] } }, T + 2 * 60_000));
  assert.equal(live(state)[0].count, 4);
});

test('A drone keeps flying past its named point (slower); a circling one stays there', () => {
  const D = 'Дніпропетровська область', shakh = P('Шахтарське', 48.35, 36.44);
  let { state } = processIngest(createState(), { channelId: 'dn', id: 1, region: D, text: 'Реактивний на Шахтарське', ai: { targets: [jtOver(D, P('Межова', 48.25, 36.73), shakh)] } }, T);
  const m = live(state)[0];
  const later = positionAt(m, T + 30 * 60_000);
  assert.ok(haversineKm(later, shakh) > 15, 'летить далі тим самим курсом (але не далі 25 км — потім замирає)');
  ({ state } = processIngest(state, { channelId: 'dn', id: 2, region: D, text: '2 реактиви продовжують кружляти біля Шахтарського', ai: { targets: [jtOver(D, shakh, null, { count: 2 })] } }, T + 60_000));
  const c = live(state)[0];
  assert.ok(c.loiter);
  assert.ok(haversineKm(positionAt(c, T + 20 * 60_000), shakh) < 5, 'кружляє — лишається біля Шахтарського');
});

test('Jet speeds: Герань-5К5 defaults faster than a plain jet', () => {
  const D = 'Дніпропетровська область';
  let { state } = processIngest(createState(), { channelId: 'a', id: 1, region: D, text: 'Реактивний на Павлоград', ai: { targets: [jt(D, PAVLOHRAD)] } }, T);
  let { state: s2 } = processIngest(createState(), { channelId: 'a', id: 1, region: D, text: 'Герань-5К5 на Павлоград', ai: { targets: [{ ...jt(D, PAVLOHRAD), type: 'Реактивний БпЛА «Герань-5К5»' }] } }, T);
  assert.equal(live(state)[0].speedKmh, 550);
  assert.equal(live(s2)[0].speedKmh, 700);
});

test('«зі сходу» course does not attach to a jet that would fly there from the west', () => {
  const Zp = 'Запорізька область', kichkas = P('Запоріжжя, Кічкас', 47.84, 35.09), maks = P('Максимівка', 48.05, 35.66);
  let { state } = processIngest(createState(), { channelId: 'zp', id: 1, region: Zp, text: 'На Кічкас', ai: { targets: [jtOver(Zp, P('Запоріжжя, Хортицький', 47.8, 35.03), kichkas)] } }, T);
  ({ state } = processIngest(state, { channelId: 'zp', id: 2, region: Zp, text: 'Реактивний на Максимівку зі сходу', ai: { targets: [jt(Zp, maks, { course_deg: 270 })] } }, T + 3 * 60_000));
  assert.equal(live(state).length, 2);
});

test('карта обласного каналу без шахеда, якого дав лише загальний канал, — його прибирає', () => {
  const D = 'Дніпропетровська область';
  const sh = (extra) => ({ type: 'Ударний БпЛА', count: 1, region: D, ...extra });
  let { state } = processIngest(createState(), { channelId: 'kudy', id: 1, region: null, text: 'Дніпропетровщина: БпЛА курсом на Томаківку',
    ai: { targets: [sh({ mode: 'course', target_point: 'Томаківка', destination_coordinates: { lat: 47.81, lon: 34.75 } })] } }, T);
  assert.equal(live(state).length, 1);
  ({ state } = processIngest(state, { channelId: 'radar', id: 2, region: D, text: '',
    ai: { targets: [sh({ mode: 'over', coordinates: { lat: 48.33, lon: 34.43 }, position_source: 'map', position_error_km: 10 })] } }, T + 8 * 60_000));
  const alive = live(state);
  assert.equal(alive.length, 1);
  assert.ok(haversineKm(alive[0].position, { lat: 48.33, lon: 34.43 }) < 15, 'лишилась ціль з карти');
});

test('відповідь без цілі («Дорозвідка») не рве гілку: наступна відповідь на неї — та сама ціль', () => {
  const D = 'Дніпропетровська область';
  const sh = (extra) => ({ type: 'Ударний БпЛА', count: 1, region: D, ...extra });
  let { state } = processIngest(createState(), { channelId: 'r', id: 1, region: D, text: 'Шахед на Затишне',
    ai: { targets: [sh({ mode: 'course', target_point: 'Затишне', destination_coordinates: { lat: 48.06, lon: 34.27 } })] } }, T);
  ({ state } = processIngest(state, { channelId: 'r', id: 2, replyTo: 1, region: D, text: 'Дорозвідка', ai: { targets: [] } }, T + 60_000));
  const m = live(state)[0];
  assert.ok(m.messages.includes('r:2'));
});

test('КАБ на Ізюм стартує від ЛБЗ (схід), а не від кордону з РФ', () => {
  const K = 'Харківська область';
  const { state } = processIngest(createState(), { channelId: 'k', id: 1, region: K, text: 'КАБ на Ізюм',
    ai: { targets: [{ type: 'КАБ', mode: 'course', count: 1, region: K, target_point: 'Ізюм', destination_coordinates: { lat: 49.21, lon: 37.26 } }] } }, T);
  const m = live(state)[0];
  assert.ok(m.position.lon > 37.4 && m.position.lat < 49.6, `старт ${m.position.lat},${m.position.lon}`);
});

test('ціль вилетіла за ДКУ (у бік Росії) — прибираємо', () => {
  const S = 'Сумська область';
  let { state } = processIngest(createState(), { channelId: 's', id: 1, region: S, text: 'Шахед над Сумами курсом на північ',
    ai: { targets: [{ type: 'Ударний БпЛА', mode: 'over', count: 1, region: S, coordinates: { lat: 51.3, lon: 34.6 }, course_deg: 20 }] } }, T);
  assert.equal(live(state).length, 1);
  ({ state } = processAlarm(state, T + 8 * 60_000)); // ще не тайм-аут — прибрано саме за кордон
  assert.equal(live(state).length, 0);
});

test('реактивний з карти летів на північ, загальний канал дав «→Лозова» — та сама ціль, не дубль', () => {
  const D = 'Дніпропетровська область', K = 'Харківська область';
  let { state } = processIngest(createState(), { channelId: 'radar', id: 1, region: D, text: '',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'over', count: 1, region: D, coordinates: { lat: 48.39, lon: 36.49 }, position_source: 'map', position_error_km: 8, course_deg: 5 }] } }, T);
  ({ state } = processIngest(state, { channelId: 'nat', id: 2, region: null, text: '✈️Харківщина: →Лозова/р-н.',
    ai: { targets: [{ type: 'Реактивний БпЛА', mode: 'course', count: 1, region: K, target_point: 'Лозова', destination_coordinates: { lat: 48.89, lon: 36.32 } }] } }, T + 9 * 60_000));
  assert.equal(live(state).length, 1);
});

test('карта всієї України: іконки на окупованій, за кордоном і далеко в морі не ставимо; біля Одеси в морі й на фронті — ставимо', async () => {
  const { nationalMapReject } = await import('../occupied.mjs');
  assert.equal(nationalMapReject({ lat: 46.75, lon: 36.8 }), 'occupied');   // Бердянськ
  assert.equal(nationalMapReject({ lat: 45.0, lon: 34.1 }), 'occupied');    // Крим
  assert.equal(nationalMapReject({ lat: 51.7, lon: 36.2 }), 'abroad');      // Курськ
  assert.equal(nationalMapReject({ lat: 45.3, lon: 31.8 }), 'sea');         // далеко в морі
  assert.equal(nationalMapReject({ lat: 46.30, lon: 31.0 }), null);         // море біля Одеси
  assert.equal(nationalMapReject({ lat: 47.57, lon: 35.78 }), null);        // Оріхів, фронт
  assert.equal(nationalMapReject({ lat: 46.64, lon: 32.61 }), null);        // Херсон
});

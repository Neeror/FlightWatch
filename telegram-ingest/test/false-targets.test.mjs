import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, processIngest } from '../marker-tracker.mjs';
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
  const far = async () => ({ ok: true, coordinates: { lat: 49.31, lon: 29.67 }, matchedName: 'Росішки', method: 'exact-national', entry: { region: 'Київська область' } });
  const resolve = channelAwareResolver(far, 'Дніпропетровська область');
  assert.equal((await resolve('Росішки', { region: 'Дніпропетровська область' }, null)).reason, 'far-from-channel');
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

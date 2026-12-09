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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createState, haversineKm, initialBearing, positionAt, processAlarm, processIngest, serializeMarkers,
} from '../marker-tracker.mjs';

const T = 1_000_000;
const uav = (extra = {}) => ({ type: 'БпЛА', mode: 'over', coordinates: { lat: 50, lon: 30 }, location_name: 'Київ', region: 'Київська область', ...extra });
const post = (id, targets, extra = {}) => ({ channelId: 'a', id, kind: 'alert', ai: { targets }, ...extra });

test('calculates distance and bearing', () => {
  assert.ok(haversineKm({ lat: 50, lon: 30 }, { lat: 50, lon: 31 }) > 70);
  assert.ok(Math.abs(initialBearing({ lat: 50, lon: 30 }, { lat: 50, lon: 31 }) - 89) < 3);
});

test('creates a marker from an over fix and keeps the reported position', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  assert.equal(result.events[0].type, 'marker:create');
  assert.equal(result.events[0].marker.location, 'Київ');
  assert.deepEqual(result.events[0].marker.position, { lat: 50, lon: 30 });
});

test('does not create a marker without coordinates', () => {
  const result = processIngest(createState(), post(1, [{ type: 'БпЛА', mode: 'unknown', location_name: 'Бориспіль' }]), T);
  assert.equal(Object.keys(result.state.markers).length, 0);
  assert.match(result.logs[0], /without explicit coordinates/);
});

test('course without a fix creates an approaching marker that flies to the destination', () => {
  const dest = { lat: 48.4647, lon: 35.0462 };
  const result = processIngest(createState(), post(1, [{
    type: 'Реактивний БпЛА', mode: 'course', target_point: 'Дніпро',
    destination_coordinates: dest, region: 'Дніпропетровська область',
  }]), T);
  const marker = result.events[0].marker;
  assert.equal(result.events[0].type, 'marker:create');
  assert.equal(marker.approx, true);
  assert.equal(marker.targetPoint, 'Дніпро');
  const startKm = haversineKm(marker.position, dest);
  assert.ok(startKm > 10 && startKm <= 36, `start ${startKm}`);
  // заходить зі сходу (Запорізький/Донецький фронт), а не з заходу
  assert.ok(marker.position.lon > dest.lon);
  const later = positionAt(marker, T + 2 * 60_000);
  assert.ok(haversineKm(later, dest) < startKm);
});

test('course with course_deg approaches from the opposite side', () => {
  const dest = { lat: 50.45, lon: 30.52 };
  const result = processIngest(createState(), post(1, [{ type: 'БпЛА', mode: 'course', course_deg: 270, destination_coordinates: dest, target_point: 'Київ' }]), T);
  const marker = result.events[0].marker;
  assert.ok(marker.position.lon > dest.lon, 'летить на захід — має бути східніше');
  assert.ok(Math.abs(marker.bearing - 270) < 3);
});

test('same course from another channel updates the existing marker', () => {
  const dest = { lat: 49.59, lon: 34.55 };
  let result = processIngest(createState(), post(1, [{ type: 'БпЛА', mode: 'course', destination_coordinates: dest, target_point: 'Полтава' }]), T);
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', mode: 'course', destination_coordinates: { lat: 49.6, lon: 34.56 }, target_point: 'Полтава' }], { channelId: 'b' }), T + 60_000);
  assert.equal(Object.keys(result.state.markers).length, 1);
  assert.equal(result.events[0].type, 'marker:update');
});

test('first real fix replaces the approximate position without fake speed', () => {
  const dest = { lat: 49.59, lon: 34.55 };
  let result = processIngest(createState(), post(1, [{ type: 'БпЛА', mode: 'course', destination_coordinates: dest, target_point: 'Полтава' }]), T);
  const id = Object.keys(result.state.markers)[0];
  const near = result.state.markers[id].position;
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', mode: 'over', target_id: id, coordinates: { lat: near.lat + 0.1, lon: near.lon } }]), T + 30_000);
  const marker = result.state.markers[id];
  assert.equal(marker.approx, false);
  assert.equal(marker.history.length, 1);
  assert.ok(marker.speedKmh <= 220);
  assert.equal(marker.destination?.label, 'Полтава');
});

test('course update moves an existing marker towards the destination and measures speed', () => {
  let result = processIngest(createState(), post(1, [uav()]), T);
  const id = result.events[0].marker.id;
  // 4 хвилини потому ціль уже не над Києвом, але курс на Бровари
  result = processIngest(result.state, post(2, [{
    type: 'БпЛА', mode: 'course', target_id: id,
    target_point: 'Бровари', destination_coordinates: { lat: 50.51, lon: 30.79 },
  }]), T + 4 * 60_000);
  const marker = result.state.markers[id];
  assert.deepEqual(marker.position, { lat: 50, lon: 30 });
  assert.ok(marker.bearing > 35 && marker.bearing < 55);
  assert.ok(marker.speedKmh > 90 && marker.speedKmh < 250);
  assert.equal(marker.destination.label, 'Бровари');
});

test('two fixes produce a measured speed and bearing', () => {
  let result = processIngest(createState(), post(1, [{ type: 'БпЛА', mode: 'over', coordinates: { lat: 50, lon: 30 } }]), T);
  const id = result.events[0].marker.id;
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', mode: 'over', coordinates: { lat: 50.2, lon: 30.2 } }]), T + 10 * 60_000);
  const marker = result.state.markers[id];
  assert.ok(marker.speedKmh > 100 && marker.speedKmh < 250);
  assert.ok(marker.bearing > 30 && marker.bearing < 60);
  assert.equal(marker.history.length, 2);
});

test('positionAt dead-reckons along the measured bearing', () => {
  let result = processIngest(createState(), post(1, [{ type: 'БпЛА', mode: 'over', coordinates: { lat: 50, lon: 30 } }]), T);
  const id = result.events[0].marker.id;
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', mode: 'over', coordinates: { lat: 50.2, lon: 30.2 } }]), T + 10 * 60_000);
  const marker = result.state.markers[id];
  const before = positionAt(marker, T + 10 * 60_000);
  const after = positionAt(marker, T + 20 * 60_000);
  assert.ok(haversineKm(before, after) > 10);
});

test('repeated edit with the same source id is applied', () => {
  const target = { type: 'БпЛА', mode: 'over', coordinates: { lat: 50, lon: 30 } };
  let result = processIngest(createState(), post(1, [target]), T);
  const id = result.events[0].marker.id;
  result = processIngest(result.state, post(1, [{ ...target, coordinates: { lat: 50.01, lon: 30.01 } }], { isEdit: true }), T + 60_000);
  assert.equal(result.events[0].type, 'marker:update');
  assert.deepEqual(result.state.markers[id].position, { lat: 50.01, lon: 30.01 });
});

test('plain duplicate source is ignored', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  const again = processIngest(result.state, post(1, [uav()]), T + 1_000);
  assert.equal(again.events.length, 0);
  assert.deepEqual(again.logs, ['duplicate source ignored']);
});

test('marks stale UAV lost then deletes', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  let alarm = processAlarm(result.state, T + 12 * 60_000);
  assert.equal(alarm.events[0].marker.status, 'lost');
  alarm = processAlarm(alarm.state, T + 25 * 60_000);
  assert.equal(alarm.events[0].type, 'marker:delete');
});

test('clean report by target id deletes only that target', () => {
  let result = processIngest(createState(), post(1, [
    uav(),
    { type: 'БпЛА', mode: 'over', coordinates: { lat: 49, lon: 31 } },
  ]), T);
  const [first, second] = result.events.map((e) => e.marker.id);
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', status: 'чисто', target_id: first }]), T + 1_000);
  assert.equal(result.state.markers[first], undefined);
  assert.ok(result.state.markers[second]);
});

test('clean report by area removes matching targets only', () => {
  let result = processIngest(createState(), post(1, [
    { type: 'БпЛА', mode: 'over', coordinates: { lat: 50, lon: 30 }, region: 'Київська область', location_name: 'Київ' },
    { type: 'БпЛА', mode: 'over', coordinates: { lat: 49, lon: 31 }, region: 'Черкаська область', location_name: 'Черкаси' },
  ]), T);
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', status: 'чисто', region: 'Київська область', location_name: 'Київ' }]), T + 1_000);
  assert.equal(Object.keys(result.state.markers).length, 1);
  assert.equal(Object.values(result.state.markers)[0].region, 'Черкаська область');
});

test('cancellation without matching area removes nothing', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  const again = processIngest(result.state, post(2, [{ type: 'БпЛА', status: 'чисто' }]), T + 1_000);
  assert.equal(Object.keys(again.state.markers).length, 1);
  assert.match(again.logs[0], /matched nothing/);
});

test('serialized marker carries a position, bearing and server time for the client', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  const [marker] = serializeMarkers(result.state, T + 1_000);
  assert.ok(marker.pos);
  assert.equal(marker.serverTime, T + 1_000);
  assert.equal(marker.t0, T + 1_000);
  assert.ok(Number.isFinite(marker.bearing));
});

test('відбій для одного міста не гасить інші цілі області', () => {
  let result = processIngest(createState(), post(1, [uav({ location_name: 'Бровари', coordinates: { lat: 50.51, lon: 30.79 } })]), T);
  result = processIngest(result.state, post(2, [uav({ location_name: 'Біла Церква', coordinates: { lat: 49.8, lon: 30.1 } })]), T + 1_000);
  assert.equal(Object.keys(result.state.markers).length, 2);
  result = processIngest(result.state, post(3, [{ type: 'БпЛА', mode: 'clear', is_cancelled: true, location_name: 'Бровари', region: 'Київська область' }]), T + 2_000);
  const left = Object.values(result.state.markers).map((m) => m.location);
  assert.deepEqual(left, ['Біла Церква']);
});

test('відбій по області без міста гасить лише цілі цієї області', () => {
  let result = processIngest(createState(), post(1, [uav()]), T);
  result = processIngest(result.state, post(2, [uav({ location_name: 'Суми', region: 'Сумська область', coordinates: { lat: 50.9, lon: 34.8 } })]), T + 1_000);
  result = processIngest(result.state, post(3, [{ type: 'БпЛА', mode: 'clear', is_cancelled: true, region: 'Київська область' }]), T + 2_000);
  assert.deepEqual(Object.values(result.state.markers).map((m) => m.location), ['Суми']);
});

test('час фіксу береться з повідомлення, а не з моменту обробки', () => {
  const sent = T + 60_000;
  const result = processIngest(createState(), post(1, [uav()], { date: sent / 1000 }), T + 90_000);
  const marker = Object.values(result.state.markers)[0];
  assert.equal(marker.t0, sent);
  assert.equal(marker.history[0].at, sent);
});

test('старе повідомлення з черги не відкочує позицію', () => {
  let result = processIngest(createState(), post(1, [{ type: 'БпЛА', mode: 'over', coordinates: { lat: 50.2, lon: 30.2 } }], { date: (T + 120_000) / 1000 }), T + 130_000);
  const id = Object.keys(result.state.markers)[0];
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', mode: 'over', target_id: id, coordinates: { lat: 50, lon: 30 } }], { date: T / 1000 }), T + 140_000);
  assert.deepEqual(result.state.markers[id].position, { lat: 50.2, lon: 30.2 });
  assert.match(result.logs.join(' '), /stale fix ignored/);
});

test('ціль без курсу й без точки призначення не дрейфує', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  const marker = Object.values(result.state.markers)[0];
  assert.deepEqual(positionAt(marker, T + 30 * 60_000), { lat: 50, lon: 30 });
});

test('новий курс стартує з розрахункової позиції, а не з давнього фіксу', () => {
  let result = processIngest(createState(), post(1, [{ type: 'БпЛА', mode: 'over', coordinates: { lat: 50, lon: 30 } }]), T);
  const id = Object.keys(result.state.markers)[0];
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', mode: 'over', target_id: id, coordinates: { lat: 50.2, lon: 30.2 } }]), T + 10 * 60_000);
  const expected = positionAt(result.state.markers[id], T + 20 * 60_000);
  result = processIngest(result.state, post(3, [{ type: 'БпЛА', mode: 'course', target_id: id, destination_coordinates: { lat: 51, lon: 30.2 } }]), T + 20 * 60_000);
  assert.ok(haversineKm(result.state.markers[id].position, expected) < 0.01);
});

test('«Впав» у відповідь на повідомлення гасить ціль з того повідомлення', () => {
  let result = processIngest(createState(), post(10, [{ type: 'КАБ', mode: 'course', destination_coordinates: { lat: 49.21, lon: 37.26 }, target_point: 'Ізюм' }]), T);
  result = processIngest(result.state, post(11, [{ type: 'БпЛА', mode: 'course', destination_coordinates: { lat: 49.59, lon: 34.55 }, target_point: 'Полтава' }]), T + 1_000);
  result = processIngest(result.state, post(12, [{ type: 'unknown', mode: 'clear', is_cancelled: true }], { replyTo: 10 }), T + 2_000);
  assert.deepEqual(Object.values(result.state.markers).map((m) => m.targetPoint), ['Полтава']);
});

test('«Впав» без місця гасить єдину свіжу ціль каналу, а якщо їх кілька — нічого', () => {
  let result = processIngest(createState(), post(1, [{ type: 'КАБ', mode: 'course', destination_coordinates: { lat: 49.21, lon: 37.26 }, target_point: 'Ізюм' }]), T);
  const one = processIngest(result.state, post(2, [{ type: 'unknown', mode: 'clear', is_cancelled: true, status: 'down' }]), T + 1_000);
  assert.equal(Object.keys(one.state.markers).length, 0);
  result = processIngest(result.state, post(3, [{ type: 'БпЛА', mode: 'course', destination_coordinates: { lat: 49.59, lon: 34.55 }, target_point: 'Полтава' }]), T + 1_000);
  const two = processIngest(result.state, post(4, [{ type: 'unknown', mode: 'clear', is_cancelled: true, status: 'down' }]), T + 2_000);
  assert.equal(Object.keys(two.state.markers).length, 2);
});

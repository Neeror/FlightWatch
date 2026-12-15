import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createState, haversineKm, initialBearing, positionAt, processAlarm, processIngest, serializeMarkers,
} from '../marker-tracker.mjs';

const T = 1_000_000;
/** Видимі цілі: видалені ще 10 хв лежать у стані зі status 'deleted'. */
const alive = (state) => Object.fromEntries(Object.entries(state.markers).filter(([, m]) => m.status !== 'deleted'));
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
  assert.equal(Object.keys(alive(result.state)).length, 0);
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
  assert.equal(Object.keys(alive(result.state)).length, 1);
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
  assert.ok(marker.cruiseKmh > 100 && marker.cruiseKmh < 250, 'крейсерська з двох фіксів');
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
  // справжня точка — у fix; маркер на мапі доводиться до неї без стрибка
  assert.equal(result.state.markers[id].fix.lat, 50.01);
  assert.equal(result.state.markers[id].fix.lon, 30.01);
});

test('plain duplicate source is ignored', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  const again = processIngest(result.state, post(1, [uav()]), T + 1_000);
  assert.equal(again.events.length, 0);
  assert.deepEqual(again.logs, ['duplicate source ignored']);
});

test('UAV silent 15 min leaves the map, stays in memory 10 min more, then is purged', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  assert.equal(processAlarm(result.state, T + 14 * 60_000).events.length, 0);
  let alarm = processAlarm(result.state, T + 15 * 60_000);
  assert.equal(alarm.events[0].type, 'marker:delete');
  assert.equal(serializeMarkers(alarm.state, T + 15 * 60_000).length, 0);
  assert.equal(Object.keys(alarm.state.markers).length, 1);
  assert.equal(Object.keys(processAlarm(alarm.state, T + 24 * 60_000).state.markers).length, 1);
  alarm = processAlarm(alarm.state, T + 25 * 60_000);
  assert.equal(Object.keys(alarm.state.markers).length, 0);
});

test('a vanished target comes back with the same id when reported again within 10 min', () => {
  const first = processIngest(createState(), post(1, [uav()]), T);
  const id = first.events[0].marker.id;
  const alarm = processAlarm(first.state, T + 15 * 60_000);
  const again = processIngest(alarm.state, post(2, [uav({ coordinates: { lat: 50.05, lon: 30.05 } })]), T + 18 * 60_000);
  assert.equal(again.events[0].marker.id, id);
  assert.equal(again.events[0].marker.status, 'active');
  assert.equal(serializeMarkers(again.state, T + 15 * 60_000).length, 1);
});

test('clean report by target id deletes only that target', () => {
  let result = processIngest(createState(), post(1, [
    uav(),
    { type: 'БпЛА', mode: 'over', coordinates: { lat: 49, lon: 31 } },
  ]), T);
  const [first, second] = result.events.map((e) => e.marker.id);
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', status: 'чисто', target_id: first }]), T + 1_000);
  assert.equal(alive(result.state)[first], undefined);
  assert.ok(alive(result.state)[second]);
});

test('clean report by area removes matching targets only', () => {
  let result = processIngest(createState(), post(1, [
    { type: 'БпЛА', mode: 'over', coordinates: { lat: 50, lon: 30 }, region: 'Київська область', location_name: 'Київ' },
    { type: 'БпЛА', mode: 'over', coordinates: { lat: 49, lon: 31 }, region: 'Черкаська область', location_name: 'Черкаси' },
  ]), T);
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', status: 'чисто', region: 'Київська область', location_name: 'Київ' }]), T + 1_000);
  assert.equal(Object.keys(alive(result.state)).length, 1);
  assert.equal(Object.values(alive(result.state))[0].region, 'Черкаська область');
});

test('cancellation without matching area removes nothing', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  const again = processIngest(result.state, post(2, [{ type: 'БпЛА', status: 'чисто' }]), T + 1_000);
  assert.equal(Object.keys(alive(again.state)).length, 1);
  assert.match(again.logs[0], /matched nothing/);
});

test('serialized marker carries a position, bearing and server time for the client', () => {
  const result = processIngest(createState(), post(1, [uav()]), T);
  const [marker] = serializeMarkers(result.state, T + 1_000);
  assert.ok(marker.pos);
  assert.equal(marker.serverTime, T + 1_000);
  assert.equal(marker.t0, T + 1_000);
  // одна точка без курсу: курс невідомий — клієнт не жене ціль на північ
  assert.equal(marker.bearing, null);
  assert.deepEqual(marker.pos, positionAt(result.state.markers[marker.id], T + 600_000));
  const withCourse = processIngest(createState(), post(1, [uav({ course_deg: 120 })]), T);
  assert.equal(serializeMarkers(withCourse.state, T + 1_000)[0].bearing, 120);
});

test('карта без поворота іконки й без курсу — ціль стоїть (курс не вигадуємо)', () => {
  const result = processIngest(createState(), post(1, [uav({ position_source: 'map', position_error_km: 20 })]), T);
  const marker = Object.values(result.state.markers)[0];
  assert.ok(!Number.isFinite(marker.bearing));
  assert.deepEqual(positionAt(marker, T + 30 * 60_000), marker.position);
});

test('відбій для одного міста не гасить інші цілі області', () => {
  let result = processIngest(createState(), post(1, [uav({ location_name: 'Бровари', coordinates: { lat: 50.51, lon: 30.79 } })]), T);
  result = processIngest(result.state, post(2, [uav({ location_name: 'Біла Церква', coordinates: { lat: 49.8, lon: 30.1 } })]), T + 1_000);
  assert.equal(Object.keys(alive(result.state)).length, 2);
  result = processIngest(result.state, post(3, [{ type: 'БпЛА', mode: 'clear', is_cancelled: true, location_name: 'Бровари', region: 'Київська область' }]), T + 2_000);
  const left = Object.values(alive(result.state)).map((m) => m.location);
  assert.deepEqual(left, ['Біла Церква']);
});

test('відбій по області без міста гасить лише цілі цієї області', () => {
  let result = processIngest(createState(), post(1, [uav()]), T);
  result = processIngest(result.state, post(2, [uav({ location_name: 'Суми', region: 'Сумська область', coordinates: { lat: 50.9, lon: 34.8 } })]), T + 1_000);
  result = processIngest(result.state, post(3, [{ type: 'БпЛА', mode: 'clear', is_cancelled: true, region: 'Київська область' }]), T + 2_000);
  assert.deepEqual(Object.values(alive(result.state)).map((m) => m.location), ['Суми']);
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
  assert.deepEqual(Object.values(alive(result.state)).map((m) => m.targetPoint), ['Полтава']);
});

test('«Впав» без місця гасить єдину свіжу ціль каналу, а якщо їх кілька — нічого', () => {
  let result = processIngest(createState(), post(1, [{ type: 'КАБ', mode: 'course', destination_coordinates: { lat: 49.21, lon: 37.26 }, target_point: 'Ізюм' }]), T);
  const one = processIngest(result.state, post(2, [{ type: 'unknown', mode: 'clear', is_cancelled: true, status: 'down' }]), T + 1_000);
  assert.equal(Object.keys(alive(one.state)).length, 0);
  result = processIngest(result.state, post(3, [{ type: 'БпЛА', mode: 'course', destination_coordinates: { lat: 49.59, lon: 34.55 }, target_point: 'Полтава' }]), T + 1_000);
  const two = processIngest(result.state, post(4, [{ type: 'unknown', mode: 'clear', is_cancelled: true, status: 'down' }]), T + 2_000);
  assert.equal(Object.keys(alive(two.state)).length, 2);
});

test('видалена ціль 10 хв лежить у стані невидимою, потім зникає остаточно', () => {
  let result = processIngest(createState(), post(1, [uav()]), T);
  const id = Object.keys(result.state.markers)[0];
  result = processIngest(result.state, post(2, [{ type: 'БпЛА', mode: 'clear', status: 'down', target_id: id }]), T + 1_000);
  assert.equal(result.state.markers[id].status, 'deleted');
  assert.equal(result.state.markers[id].deletedReason, 'cancelled');
  assert.equal(serializeMarkers(result.state, T + 2_000).length, 0);
  assert.ok(result.events.some((e) => e.type === 'marker:delete' && e.id === id));
  assert.equal(result.nextAlarmAt, T + 1_000 + 10 * 60_000);
  let alarm = processAlarm(result.state, T + 5 * 60_000);
  assert.ok(alarm.state.markers[id]);
  alarm = processAlarm(alarm.state, T + 1_000 + 10 * 60_000);
  assert.equal(alarm.state.markers[id], undefined);
});

test('збита ціль не воскресає за id, зникла за часом — відроджується', () => {
  let result = processIngest(createState(), post(1, [uav()]), T);
  const id = Object.keys(result.state.markers)[0];
  // зникла за часом
  const timedOut = processAlarm(result.state, T + 26 * 60_000);
  assert.equal(timedOut.state.markers[id].deletedReason, 'timeout');
  const back = processIngest(timedOut.state, post(2, [uav({ target_id: id, coordinates: { lat: 50.05, lon: 30.05 } })]), T + 27 * 60_000);
  assert.equal(back.state.markers[id].status, 'active');
  assert.equal(serializeMarkers(back.state, T + 27 * 60_000).length, 1);
  // збита
  result = processIngest(result.state, post(3, [{ type: 'БпЛА', mode: 'clear', status: 'down', target_id: id }]), T + 1_000);
  const again = processIngest(result.state, post(4, [uav({ target_id: id, coordinates: { lat: 50.05, lon: 30.05 } })]), T + 60_000);
  assert.equal(again.state.markers[id].status, 'deleted');
  assert.equal(serializeMarkers(again.state, T + 60_000).length, 1); // нова ціль замість старої
});

test('серія «курсом на X» → «курсом на Y» одного каналу — одна ціль, що повертає', () => {
  const course = (id, name, lat, lon) => post(id, [{ type: 'БпЛА', mode: 'course', region: 'Рівненська область', target_point: name, destination_coordinates: { lat, lon } }]);
  let result = processIngest(createState(), course(1, 'Забороль', 50.66, 26.17), T);
  assert.equal(Object.keys(alive(result.state)).length, 1);
  const id = Object.keys(result.state.markers)[0];
  result = processIngest(result.state, course(2, 'Великий Житин', 50.68, 26.28), T + 4 * 60_000);
  result = processIngest(result.state, course(3, 'Шпанів', 50.65, 26.33), T + 8 * 60_000);
  assert.equal(Object.keys(alive(result.state)).length, 1);
  const m = result.state.markers[id];
  assert.equal(m.destination.label, 'Шпанів');
  // ланцюжок (користувач 12.12): місце, де маркер зараз, і є попередній пункт — звідти без стрибка повертає на новий
  // звичайною крейсерською (без підганяння швидкості) і долітає до нього
  assert.deepEqual(m.chain.map((c) => c.name), ['Забороль', 'Великий Житин', 'Шпанів']);
  assert.ok(m.cruiseKmh >= 110 && m.cruiseKmh <= 200, 'крейсерська з ланок');
  assert.equal(m.speedKmh, Math.round(m.cruiseKmh), 'летить крейсерською');
  const here = positionAt(m, T + 8 * 60_000);
  const arrive = (haversineKm(here, { lat: 50.65, lon: 26.33 }) / m.speedKmh) * 3_600_000;
  assert.ok(haversineKm(positionAt(m, T + 8 * 60_000 + arrive), { lat: 50.65, lon: 26.33 }) < 3, 'долітає до нового пункту');
});

test('два рядки одного поста з близькими курсами — дві цілі; інший канал — не ланцюг', () => {
  const t = (name, lat, lon) => ({ type: 'БпЛА', mode: 'course', region: 'Рівненська область', target_point: name, destination_coordinates: { lat, lon } });
  let result = processIngest(createState(), post(1, [t('Забороль', 50.66, 26.17), t('Шпанів', 50.65, 26.33)]), T);
  assert.equal(Object.keys(alive(result.state)).length, 2);
  result = processIngest(createState(), post(1, [t('Забороль', 50.66, 26.17)]), T);
  result = processIngest(result.state, { ...post(2, [t('Дубно', 50.417, 25.734)]), channelId: 'b' }, T + 60_000);
  assert.equal(Object.keys(alive(result.state)).length, 2);
});

test('шлях «на А, далі Б»: після А ціль повертає на Б', () => {
  const result = processIngest(createState(), post(1, [uav({
    coordinates: { lat: 50, lon: 30 }, target_point: 'А', destination_coordinates: { lat: 50, lon: 30.5 },
    waypoints_coordinates: [{ lat: 50.5, lon: 30.5 }], speed_kmh: 180,
  })]), T);
  const m = Object.values(result.state.markers)[0];
  const legA = haversineKm({ lat: 50, lon: 30 }, { lat: 50, lon: 30.5 });
  const later = positionAt(m, T + ((legA + 20) / 180) * 3_600_000);
  assert.ok(later.lat > 50.1, 'ціль пішла на північ до Б');
  assert.ok(Math.abs(later.lon - 30.5) < 0.02);
  const [s] = serializeMarkers(result.state, T + ((legA + 20) / 180) * 3_600_000);
  assert.equal(s.path.length, 1);
  assert.ok(Math.abs(s.bearing) < 5 || Math.abs(s.bearing - 360) < 5);
});

test('неможливий стрибок за id — окрема ціль', () => {
  let result = processIngest(createState(), post(1, [uav()]), T);
  const id = Object.keys(result.state.markers)[0];
  result = processIngest(result.state, post(2, [uav({ target_id: id, location_name: 'Харків', coordinates: { lat: 49.99, lon: 36.23 } })]), T + 5 * 60_000);
  assert.equal(Object.keys(alive(result.state)).length, 2);
  assert.deepEqual(result.state.markers[id].position, { lat: 50, lon: 30 });
});

test('карта з 12 близькими шахедами — 12 цілей; наступна карта оновлює кожну', () => {
  const icons = (shift) => Array.from({ length: 12 }, (_, i) => uav({ location_name: null, coordinates: { lat: 47.2 + (i % 4) * 0.04 + shift, lon: 33.4 + Math.floor(i / 4) * 0.1 }, position_source: 'map' }));
  let result = processIngest(createState(), post(1, icons(0)), T);
  assert.equal(Object.keys(alive(result.state)).length, 12);
  result = processIngest(result.state, post(2, icons(0.02)), T + 5 * 60_000);
  assert.equal(Object.keys(alive(result.state)).length, 12);
});

test('шум позиції з карти не дає швидкості й курсу', () => {
  const icon = (lat, lon) => uav({ location_name: null, coordinates: { lat, lon }, position_source: 'map', position_error_km: 12 });
  let result = processIngest(createState(), post(1, [icon(47.2, 33.4)]), T);
  const id = Object.keys(result.state.markers)[0];
  const before = result.state.markers[id].speedKmh;
  result = processIngest(result.state, post(2, [icon(47.25, 33.45)]), T + 60_000); // ~7 км за хвилину — шум
  assert.equal(result.state.markers[id].speedKmh, before);
  assert.equal(result.state.markers[id].bearing, null);
});

test('загальна карта-знімок: та сама ціль зливається попри зсув, зникла з карти — прибирається', () => {
  const jet = (lat, lon) => ({ type: 'Реактивний БпЛА', mode: 'over', coordinates: { lat, lon }, position_source: 'map', position_error_km: 30, map_snapshot: true });
  const map1 = post(1, [jet(49.88, 28.75), jet(47.5, 31.7), jet(51.9, 31.3)], { channelId: 'strat' });
  let result = processIngest(createState(), map1, T);
  assert.equal(Object.keys(alive(result.state)).length, 3);
  // текстовий канал підтвердив ціль біля Чернігова
  result = processIngest(result.state, post(2, [{ type: 'Реактивний БпЛА', mode: 'over', coordinates: { lat: 51.85, lon: 31.35 }, location_name: 'Чернігів' }], { channelId: 'text' }), T + 60_000);
  // новий знімок через 5 хв: Бердичів зсунувся на ~55 км, Вознесенська й Чернігова немає
  result = processIngest(result.state, post(3, [jet(49.80, 27.99)], { channelId: 'strat' }), T + 300_000);
  // один пропуск — ще не видаляємо: ШІ міг не помітити іконку
  assert.equal(Object.keys(alive(result.state)).length, 3);
  assert.ok(!result.events.some((e) => e.type === 'marker:delete'));
  result = processIngest(result.state, post(4, [jet(49.82, 28.1)], { channelId: 'strat' }), T + 600_000);
  const left = Object.values(alive(result.state));
  assert.equal(left.length, 2, 'Бердичів злився, Вознесенськ прибраний після двох карт, Чернігів підтверджений текстом лишився');
  assert.ok(left.some((m) => Math.abs((m.fix || m.position).lon - 28.1) < 0.05));
  assert.ok(left.some((m) => m.location === 'Чернігів'));
  assert.ok(result.events.some((e) => e.type === 'marker:delete' && e.reason === 'snapshot'));
});

test('ціль, пропущена на одній карті, лишається, якщо наступна карта її знову показує', () => {
  const jet = (lat, lon) => ({ type: 'Ударний БпЛА', mode: 'over', coordinates: { lat, lon }, position_source: 'map', position_error_km: 25, map_snapshot: true });
  let result = processIngest(createState(), post(1, [jet(48.0, 32.0), jet(50.0, 30.0)], { channelId: 'strat' }), T);
  result = processIngest(result.state, post(2, [jet(48.05, 32.0)], { channelId: 'strat' }), T + 300_000);
  result = processIngest(result.state, post(3, [jet(48.1, 32.0), jet(50.05, 30.0)], { channelId: 'strat' }), T + 600_000);
  assert.equal(Object.keys(alive(result.state)).length, 2);
  assert.ok(!result.events.some((e) => e.type === 'marker:delete'));
});

test('груба точка з загальної карти не зсуває ціль, щойно уточнену текстом', () => {
  let result = processIngest(createState(), post(1, [{ type: 'Ударний БпЛА', mode: 'over', coordinates: { lat: 50.25, lon: 28.66 }, location_name: 'Житомир' }], { channelId: 'text' }), T);
  const id = Object.keys(result.state.markers)[0];
  result = processIngest(result.state, post(2, [{ type: 'Ударний БпЛА', mode: 'over', coordinates: { lat: 50.05, lon: 28.9 }, position_source: 'map', position_error_km: 30, map_snapshot: true }], { channelId: 'strat' }), T + 120_000);
  assert.equal(Object.keys(alive(result.state)).length, 1);
  assert.equal(result.state.markers[id].position.lat, 50.25);
});

test('невідома ціль зливається з відомою і бере її тип', () => {
  let result = processIngest(createState(), post(1, [{ type: 'unknown', mode: 'over', coordinates: { lat: 47.6, lon: 32.8 }, location_name: 'Баштанка' }], { channelId: 'a' }), T);
  const id = Object.keys(result.state.markers)[0];
  assert.equal(result.state.markers[id].kind, 'other');
  result = processIngest(result.state, post(2, [{ type: 'Ударний БпЛА', mode: 'over', coordinates: { lat: 47.62, lon: 32.75 } }], { channelId: 'b' }), T + 120_000);
  assert.equal(Object.keys(alive(result.state)).length, 1);
  assert.equal(result.state.markers[id].kind, 'uav');
  assert.equal(result.state.markers[id].type, 'Ударний БпЛА');
});

test('«Реактивний» уточнений як Герань-5К5 (карта, Філін) — тип моделі, швидкість з повідомлень', () => {
  let result = processIngest(createState(), post(1, [{ type: 'Реактивний БпЛА', mode: 'course', destination_coordinates: { lat: 49.21, lon: 37.26 }, target_point: 'Ізюм' }]), T);
  const id = Object.keys(result.state.markers)[0];
  assert.equal(result.state.markers[id].speedKmh, 350);
  result = processIngest(result.state, post(2, [{ type: 'Реактивний БпЛА «Герань-5К5»', mode: 'course', destination_coordinates: { lat: 49.21, lon: 37.26 }, target_point: 'Ізюм', target_id: id }]), T + 60_000);
  assert.match(result.state.markers[id].type, /5К5/);
  assert.equal(result.state.markers[id].speedKmh, 350, 'модель з карти швидкість не задає');
  result = processIngest(result.state, post(3, [{ type: 'Реактивний БпЛА', mode: 'course', destination_coordinates: { lat: 49.21, lon: 37.26 }, target_point: 'Ізюм', target_id: id }]), T + 120_000);
  assert.match(result.state.markers[id].type, /5К5/, 'загальна назва не стирає модель');
});

test('пост відредаговано на «оновлено ❎» — його ціль закрита', () => {
  const row = { type: 'БпЛА «Молнія»', mode: 'course', region: 'Херсонська область', target_point: 'Білозерка', destination_coordinates: { lat: 46.63, lon: 32.37 } };
  let result = processIngest(createState(), post(1, [row]), T);
  assert.equal(Object.keys(alive(result.state)).length, 1);
  result = processIngest(result.state, { ...post(1, [row], { isEdit: true }), text: '⚡️ «молнія» ➡️ Білозерка оновлено ❎' }, T + 60_000);
  assert.equal(Object.keys(alive(result.state)).length, 0);
});

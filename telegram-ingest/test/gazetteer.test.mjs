import test from 'node:test';
import assert from 'node:assert/strict';
import { cities } from '../../public/data/locations.js';
import { GAZETTEER, REGION_BY_GROUP_INDEX, findLocation, resolveTarget } from '../gazetteer.mjs';

const entries = [
  { name: "Кам'янка(Київський район)", coords: [50, 30], region: 'Київська область' },
  { name: 'Кам’янка(Черкаський район)', coords: [49, 32], region: 'Черкаська область' },
  { name: 'Бориспіль(Бориспільський район)', coords: [50.35, 30.95], region: 'Київська область' },
  { name: 'Цимбалів яр(Житомирський район)', coords: [50.1, 28], region: 'Житомирська область' },
  { name: 'Цимбалів яр(Житомирський район)', coords: [50.11, 28.01], region: 'Житомирська область' },
  { name: 'Цимбалів яр(Інший район)', coords: [51, 29], region: 'Житомирська область' },
  { name: 'Київ', coords: [50.45, 30.52], region: 'Київська область' },
  { name: 'Михайло-Лукашеве(Запорізький район)', coords: [47.9356, 35.6517], region: 'Запорізька область' },
  { name: 'Мала Лепетиха(Каховський район)', coords: [47.2, 33.9], region: 'Херсонська область' },
];

test('region mapping is explicit and covers every cities group', () => assert.equal(cities.length, REGION_BY_GROUP_INDEX.length));
test('exact match', () => assert.equal(findLocation('Київ', null, entries).entry.name, 'Київ'));
test('apostrophe and parentheses', () => assert.equal(findLocation("Кам'янка", 'Київська область', entries).entry.name, "Кам'янка(Київський район)"));
test('case inflection fallback', () => assert.equal(resolveTarget({ location_name: 'Борисполя', region: 'Київська область' }, entries).coordinates.lon, 30.95));
test('duplicate within two kilometres is one record', () => assert.equal(findLocation('Цимбалів яр', 'Житомирська область', entries).ok, false));
test('ambiguous name resolved by region', () => assert.equal(resolveTarget({ location_name: 'Кам’янка', region: 'Черкаська область' }, entries).coordinates.lon, 32));
test('ambiguous name without region rejected', () => assert.equal(resolveTarget({ location_name: 'Кам’янка' }, entries).ok, false));
test('unknown name rejected', () => assert.equal(resolveTarget({ location_name: 'Невідоме місце' }, entries).reason, 'not-found'));
test('empty name rejected', () => assert.equal(resolveTarget({ location_name: '' }, entries).reason, 'empty-name'));
test('production catalog is loaded from exported locations data', () => assert.ok(GAZETTEER.length > 1000));
test('initials resolve to a settlement in the region', () => {
  assert.equal(findLocation('М. Л', 'Запорізька область', entries).entry.name, 'Михайло-Лукашеве(Запорізький район)');
});
test('initials tie is resolved by the nearest known point', () => {
  const found = findLocation('М. Л', null, entries, { near: { lat: 47.9, lon: 35.6 } });
  assert.equal(found.entry.name, 'Михайло-Лукашеве(Запорізький район)');
});
test('a wrong region still falls back to the national catalog', () => {
  assert.equal(findLocation('Київ', 'Сумська область', entries).ok, true);
});

test('великі міста мають пріоритет над однойменними селами', async () => {
  const { findLocation } = await import('../gazetteer.mjs');
  const z = findLocation('Запоріжжя', 'Запорізька область');
  assert.equal(z.matchedName, 'Запоріжжя');
  assert.ok(Math.abs(z.coordinates.lat - 47.84) < 0.05 && Math.abs(z.coordinates.lon - 35.14) < 0.05);
  assert.equal(findLocation('Красноград', null).matchedName, 'Берестин');
  assert.equal(findLocation('Лозову', 'Харківська область').matchedName, 'Лозова');
  // назва для мапи без «(район, громада)»
  assert.ok(!/[()]/.test(findLocation('Михайло-Лукашеве', 'Запорізька область').matchedName));
});

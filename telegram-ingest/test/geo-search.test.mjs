import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GEO_SEARCH_ENABLED = 'false'; // офлайн: без Nominatim/Wikipedia
const { resolvePlace, regionHints } = await import('../geo-search.mjs');

test('local gazetteer resolves a settlement', async () => {
  const found = await resolvePlace('Михайло-Лукашеве', { region: 'Запорізька область' });
  assert.equal(found.ok, true);
  assert.ok(Array.isArray(found.entry.coords));
});

test('initials are resolved inside the region', async () => {
  const found = await resolvePlace('М. Л', { region: 'Запорізька область' });
  assert.equal(found.ok, true);
  assert.match(found.entry.name, /Михайло-Лукашеве/);
});

test('a wrong region falls back to the national catalog', async () => {
  const found = await resolvePlace('Київ', { region: 'Сумська область' });
  assert.equal(found.ok, true);
  assert.match(found.entry.name, /Київ/);
});

test('an unknown name fails cleanly when online search is off', async () => {
  const found = await resolvePlace('Невідоме-Село-Тест', { region: 'Запорізька область' });
  assert.equal(found.ok, false);
  assert.equal(found.reason, 'not-found');
});

test('region hints provide a center and nearby familiar names', () => {
  const hints = regionHints('Запорізька область');
  assert.ok(hints.center);
  assert.ok(hints.nearby.length > 0);
  assert.ok(hints.nearby.length <= 14);
});

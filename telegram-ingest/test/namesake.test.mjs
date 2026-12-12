import test from 'node:test';
import assert from 'node:assert/strict';
import { channelAwareResolver } from '../resolve-targets.mjs';
import { findLocation } from '../gazetteer.mjs';

const offline = async (name, target) => findLocation(name, target?.region || null);

test('«→Білики» без якоря: селище біля Кобеляк, куди вже летить ціль, а не село під Лубнами', async () => {
  const ctx = [{ position: { lat: 49.15, lon: 34.19 }, destination: { lat: 49.15, lon: 34.2 } }];
  const hit = await channelAwareResolver(offline, null, ctx)('Білики', { region: 'Полтавська область' }, null, { asDestination: true, trusted: false });
  assert.ok(Math.abs(hit.coordinates.lat - 49.26) < 0.05, JSON.stringify(hit.coordinates));
});

test('без живих цілей поруч — довідник як був', async () => {
  const hit = await channelAwareResolver(offline, null, [])('Білики', { region: 'Полтавська область' }, null, { asDestination: true, trusted: false });
  assert.ok(hit.ok);
});

test('«на Кринички» від Томаківки — селище, центр громади (48.38), а не хутір-тезка поруч', async () => {
  const hit = await channelAwareResolver(offline, 'Дніпропетровська область')('Кринички', { region: 'Дніпропетровська область' },
    { lat: 47.97, lon: 34.74 }, { asDestination: true, trusted: true });
  assert.ok(Math.abs(hit.coordinates.lat - 48.38) < 0.05, JSON.stringify(hit.coordinates));
});

test('«Полтавщина: →Семенівка» — полтавська, а не житомирська Семенівка (центр громади за 400 км)', async () => {
  const hit = await channelAwareResolver(offline, null, [])('Семенівка', { region: 'Полтавська область' }, null, { asDestination: true, trusted: false });
  assert.ok(hit.coordinates.lon > 32 && hit.coordinates.lon < 35, JSON.stringify(hit.coordinates));
});

test('«Юрківка» в черкаському каналі, ціль біля Текучі — Юрківка поруч (≤20 км), а не під Звенигородкою за 85 км', async () => {
  const ctx = [{ id: 'm-68', kind: 'jet', position: { lat: 48.49, lon: 30.21 }, region: 'Черкаська область' }];
  const hit = await channelAwareResolver(offline, 'Черкаська область', ctx)('Юрківка', { region: 'Черкаська область' }, null, { asDestination: false, trusted: true });
  assert.ok(hit.coordinates.lon < 30.5, JSON.stringify(hit.coordinates));
});

test('довідник: «Тростянець (Гайсинський район)» з хибними координатами під Вінницею — смт біля Гайсина; «Дубляни» під Львовом лишаються', () => {
  const t = findLocation('Тростянець', 'Вінницька область');
  assert.ok(t.coordinates.lat < 48.7, JSON.stringify(t.coordinates));
  const d = findLocation('Дубляни', 'Львівська область');
  assert.ok(Math.abs(d.coordinates.lat - 49.90) < 0.05, JSON.stringify(d.coordinates));
});

test('«1 Михайлівка» за ціллю біля Підпорожнянки — Михайлівка під Запоріжжям, а не перевірена на ТОТ за 70 км', async () => {
  const ctx = [{ position: { lat: 47.92, lon: 35.14 }, region: 'Запорізька область' }];
  const hit = await channelAwareResolver(offline, 'Запорізька область', ctx)('Михайлівка', { region: 'Запорізька область' }, null, { asDestination: false, trusted: false });
  assert.ok(hit.coordinates.lat > 47.9, JSON.stringify(hit.coordinates));
  const plain = await channelAwareResolver(offline, 'Запорізька область', [])('Михайлівка', { region: 'Запорізька область' }, null, { asDestination: false, trusted: false });
  assert.ok(plain.coordinates.lat < 47.4, JSON.stringify(plain.coordinates));
});

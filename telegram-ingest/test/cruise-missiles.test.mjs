import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, processIngest, typeKey } from '../marker-tracker.mjs';

const T = 1_000_000;
const post = (id, targets, extra = {}) => ({ channelId: 'a', id, kind: 'alert', ai: { targets }, ...extra });
const course = (type, extra = {}) => ({ type, mode: 'course', target_point: 'Київ', destination_coordinates: { lat: 50.45, lon: 30.52 }, region: 'Київська область', coordinates: { lat: 51.2, lon: 31.3 }, location_name: 'Чернігів', ...extra });
const one = (state) => Object.values(state.markers).filter((m) => m.status !== 'deleted');

test('крилаті: Х-101, Калібр, Іскандер-К, Філін — ракети (не балістика, не БпЛА)', () => {
  for (const type of ['Крилата ракета', 'Крилата ракета «Калібр»', 'Крилата ракета «Іскандер-К»', 'Крилата ракета «Філін»', 'Х-101']) {
    assert.equal(typeKey({ type }), 'x101', type);
    const m = one(processIngest(createState(), post(1, [course(type)]), T).state);
    assert.equal(m.length, 1, type);
    assert.equal(m[0].kind, 'missile', type);
  }
  assert.equal(typeKey({ type: 'Ракета «Бандероль»' }), 'band');
  assert.equal(typeKey({ type: 'Іскандер-М' }), 'ball', 'Іскандер-М лишається балістикою');
});

test('крилаті: стартова швидкість за типом (Х-101 700, Калібр 750, Іскандер-К 880)', () => {
  const speed = (type) => one(processIngest(createState(), post(1, [course(type)]), T).state)[0].speedKmh;
  assert.equal(speed('Крилата ракета'), 700);
  assert.equal(speed('Крилата ракета «Калібр»'), 750);
  assert.equal(speed('Крилата ракета «Іскандер-К»'), 880);
  assert.equal(speed('Крилата ракета «Філін»'), 560, 'Філін — як Бандероль');
});

test('Філін не зливається з реактивним БпЛА поруч', () => {
  let r = processIngest(createState(), post(1, [course('Реактивний БпЛА')]), T);
  r = processIngest(r.state, post(2, [course('Крилата ракета «Філін»')], { channelId: 'b' }), T + 30_000);
  assert.equal(one(r.state).length, 2);
});
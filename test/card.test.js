import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discover, normaliseConfig, summarise, bandOf } from '../dist/ha-battery-status-card.js';

const cfg = (c) => normaliseConfig(c);
const pct = (state, extra = {}) => ({ state: String(state), last_changed: '2026-12-01T00:00:00Z', attributes: { device_class: 'battery', unit_of_measurement: '%', ...extra } });
const st = (state, attributes = {}) => ({ state, last_changed: '2026-12-01T00:00:00Z', attributes });

/** devices: { id: { ...device, e: { entity_id: [state, registry extras] } } } */
function hassWith(devices, loose = {}) {
  const h = { states: { ...loose }, entities: {}, devices: {}, areas: { hall: { name: 'Hallway', floor_id: 'g' } }, floors: { g: { name: 'Ground' } } };
  for (const [id, { e, ...d }] of Object.entries(devices)) {
    h.devices[id] = { id, name: id, ...d };
    for (const [eid, [state, reg = {}]] of Object.entries(e)) {
      if (state) h.states[eid] = state;
      h.entities[eid] = { entity_id: eid, device_id: id, platform: 'zha', ...reg };
    }
  }
  return h;
}
const find = (h, c) => discover(h, cfg(c)).batteries;

test('finds a battery with its name, area, floor, type and connection', () => {
  const [b, ...rest] = find(hassWith({ dev: { name: 'x', name_by_user: 'Hall sensor', area_id: 'hall', e: {
    'sensor.x_battery': [pct('12.4')], 'binary_sensor.x_motion': [st('off', { device_class: 'motion' })], 'sensor.x_temp': [st('20', { device_class: 'temperature' })],
  } } }));
  assert.equal(rest.length, 0);
  assert.deepEqual([b.name, b.area, b.floor, b.type, b.connection, b.level], ['Hall sensor', 'Hallway', 'Ground', 'motion', 'Zigbee', 12]);
});

test('unavailable and unknown count as not reporting, never as 0%', () => {
  const list = find(hassWith({ a: { e: { 'sensor.a': [pct('unavailable')] } }, b: { e: { 'sensor.b': [pct('unknown')] } } }));
  assert.deepEqual(list.map((b) => b.level), [null, null]);
  assert.equal(bandOf(list[0], cfg()), 'Not reporting');
});

test('0% is a real level', () => {
  assert.equal(find(hassWith({ a: { e: { 'sensor.a': [pct(0)] } } }))[0].level, 0);
});

const notes = { platform: 'battery_notes' };
const withNotes = (sourceReg) => hassWith({ lock: { e: {
  'sensor.lock_battery': [pct(8), sourceReg],
  'binary_sensor.lock_battery_low': [st('on', { device_class: 'battery' }), notes],
  'sensor.lock_battery_plus': [pct(8, { source_entity_id: 'sensor.lock_battery', battery_type: 'AA', battery_quantity: 4, battery_last_reported: '2026-12-02T00:00:00Z' }), notes],
  'sensor.lock_battery_type': [st('4× AA', { battery_type: 'AA', battery_quantity: 4 }), notes],
  'sensor.lock_battery_last_replaced': [st('2026-01-01T00:00:00Z', { device_class: 'timestamp' }), notes],
  'button.lock_battery_replaced': [st('unknown'), notes],
  'lock.lock': [st('locked')],
} } });

test('Battery Notes copies are merged into one tile with size, date and button', () => {
  const list = find(withNotes());
  assert.equal(list.length, 1);
  const [b] = list;
  assert.deepEqual([b.id, b.size, b.quantity, b.replaced, b.reported, b.button], ['sensor.lock_battery', 'AA', 4, '2026-01-01T00:00:00Z', '2026-12-02T00:00:00Z', 'button.lock_battery_replaced']);
});

test('when Battery Notes hides the original, its copy is used and the connection is kept', () => {
  const list = find(withNotes({ hidden: true }));
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'sensor.lock_battery_plus');
  assert.equal(list[0].connection, 'Zigbee');
});

test('a device with several batteries gets a tile for each', () => {
  const list = find(hassWith({ buds: { e: {
    'sensor.l': [pct(50, { friendly_name: 'Buds left battery' })], 'sensor.r': [pct(60, { friendly_name: 'Buds right Battery Level' })],
  } } }));
  assert.deepEqual(list.map((b) => b.name), ['Buds left', 'Buds right']);
});

test('on/off battery sensors are used only when there is no percentage', () => {
  const low = st('on', { device_class: 'battery' });
  assert.deepEqual(find(hassWith({ a: { e: { 'binary_sensor.a': [low] } } })).map((b) => [b.binary, b.level]), [[true, 0]]);
  assert.deepEqual(find(hassWith({ a: { e: { 'binary_sensor.a': [low], 'sensor.a': [pct(70)] } } })).map((b) => b.id), ['sensor.a']);
});

test('sensors without a device, group helpers and exclusions', () => {
  const h = hassWith({ a: { area_id: 'hall', e: { 'sensor.a_battery': [pct(50)] } }, b: { labels: ['skip'], e: { 'sensor.b_battery': [pct(50)] } } }, {
    'sensor.loose_battery': pct(33, { friendly_name: 'Loose Battery' }),
    'sensor.lowest': pct(33, { entity_id: ['sensor.a_battery'] }),
    'sensor.voltage': st('3', { device_class: 'voltage' }),
  });
  assert.deepEqual(find(h).map((b) => b.name).sort(), ['Loose', 'a', 'b']);
  assert.deepEqual(find(h, { exclude_entities: ['sensor.lo*'], exclude_areas: ['hall'] }).map((b) => b.name), ['b']);
  assert.equal(find(h, { exclude_labels: ['skip'] }).length, 2);
});

test('Zigbee2MQTT is Zigbee, phones are rechargeable and show charging', () => {
  const [z, p] = find(hassWith({
    z: { identifiers: [['mqtt', 'zigbee2mqtt_0x01']], e: { 'sensor.z': [pct(50), { platform: 'mqtt' }] } },
    p: { e: { 'sensor.p_battery_level': [pct(50), { platform: 'mobile_app' }], 'sensor.p_battery_state': [st('Charging'), { platform: 'mobile_app' }] } },
  }));
  assert.equal(z.connection, 'Zigbee');
  assert.deepEqual([p.type, p.rechargeable, p.charging], ['phone', true, true]);
});

test('a switch that reports its own temperature is still a button', () => {
  const temp = st('24', { device_class: 'temperature' });
  const list = find(hassWith({ 'Mini Switch - Main': { e: { 'sensor.m': [pct(17)], 'sensor.mt': [temp] } }, 'Humidity Sensor': { e: { 'sensor.h': [pct(17)], 'sensor.ht': [temp] } } }));
  assert.deepEqual(list.map((b) => b.type), ['button', 'climate']);
});

test('summary separates replacing from charging and adds up sizes', () => {
  const b = (o) => ({ level: 5, quantity: 1, sizeKnown: true, size: 'AA', ...o });
  const c = cfg();
  assert.deepEqual(summarise([b({ quantity: 4 }), b({ size: 'CR2032' }), b({ sizeKnown: false }), b({ rechargeable: true }), b({ level: null })], c), {
    title: '3 batteries need replacing',
    text: 'You need 4 × AA, 1 × CR2032 and 1 of unknown size. 1 device needs charging. 1 device has stopped reporting.',
  });
  assert.equal(summarise([b({ level: 90 })], c).title, 'All batteries are fine');
  assert.equal(summarise([], c).title, 'No batteries found');
});

test('bad settings are refused, empty ones fall back', () => {
  assert.throws(() => cfg({ group_by: 'colour' }), /Unknown group/);
  assert.throws(() => cfg({ low: 50 }), /below/);
  assert.equal(cfg({ low: null }).low, 15);
});

test('the card and package.json have the same version', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.equal(read('dist/ha-battery-status-card.js').match(/^const VERSION = '(.*)';/m)?.[1], JSON.parse(read('package.json')).version);
});

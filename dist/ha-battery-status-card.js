/* Battery Status Card for Home Assistant. No dependencies, no build step. */
const VERSION = '1.1.0';

// ---------------------------------------------------------------- settings

export const GROUPS = {
  level: 'Battery level',
  area: 'Area',
  type: 'Device type',
  size: 'Battery size',
  connection: 'Connection',
  floor: 'Floor',
  manufacturer: 'Manufacturer',
  all: 'All',
};

export const DEFAULTS = {
  group_by: 'level',
  groups: ['level', 'area', 'type', 'size', 'connection', 'all'],
  low: 15,
  medium: 40,
  tiles: 'auto',
  large_home: 40,
  group_limit: 12,
  exclude_entities: [],
  exclude_areas: [],
  exclude_labels: [],
};

export function normaliseConfig(config) {
  const set = Object.fromEntries(Object.entries(config || {}).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const c = { ...DEFAULTS, ...set };
  for (const k of ['groups', 'exclude_entities', 'exclude_areas', 'exclude_labels']) {
    if (!Array.isArray(c[k])) c[k] = [c[k]];
  }
  if (!c.groups.length) c.groups = DEFAULTS.groups;
  for (const g of [...c.groups, c.group_by]) {
    if (!Object.hasOwn(GROUPS, g)) throw new Error(`Unknown group "${g}". Use one of: ${Object.keys(GROUPS).join(', ')}.`);
  }
  for (const k of ['low', 'medium', 'large_home', 'group_limit']) {
    c[k] = Number(c[k]);
    if (!Number.isFinite(c[k]) || c[k] < 0) throw new Error(`"${k}" must be a number.`);
  }
  if (c.low >= c.medium || c.medium >= 80) throw new Error('"low" must be below "medium", and "medium" below 80.');
  if (!['auto', 'large', 'compact'].includes(c.tiles)) throw new Error('"tiles" must be auto, large or compact.');
  c.group_limit = Math.max(1, c.group_limit);
  return c;
}

// --------------------------------------------------------------- discovery

const TYPES = {
  phone: 'Phones and computers',
  lock: 'Locks',
  vacuum: 'Vacuums',
  mower: 'Lawn mowers',
  smoke: 'Smoke and gas alarms',
  leak: 'Water leak',
  camera: 'Cameras and doorbells',
  siren: 'Sirens',
  blind: 'Blinds and covers',
  thermostat: 'Thermostats',
  door: 'Doors and windows',
  motion: 'Motion',
  plant: 'Plants',
  climate: 'Temperature',
  light: 'Lights',
  media: 'Speakers and media',
  button: 'Buttons and remotes',
  other: 'Other',
};

// What a device's other entities say about it. The first match in TYPES order wins.
const BY_DOMAIN = {
  lock: 'lock', vacuum: 'vacuum', lawn_mower: 'mower', camera: 'camera', siren: 'siren',
  cover: 'blind', climate: 'thermostat', light: 'light', media_player: 'media', remote: 'button', event: 'button',
};
const BY_CLASS = {
  binary_sensor: {
    smoke: 'smoke', gas: 'smoke', carbon_monoxide: 'smoke', moisture: 'leak',
    motion: 'motion', occupancy: 'motion', presence: 'motion',
    door: 'door', window: 'door', garage_door: 'door', opening: 'door',
  },
  sensor: { moisture: 'plant', temperature: 'climate', humidity: 'climate' },
};
const BUTTON_WORDS = /\b(remote|button|switch|dimmer|knob|dial|rodret|styrbar|tradfri remote)\b/i;

const CONNECTIONS = {
  zha: 'Zigbee', deconz: 'Zigbee', hue: 'Hue', zwave_js: 'Z-Wave', matter: 'Matter', mqtt: 'MQTT', esphome: 'ESPHome',
  mobile_app: 'Mobile app', homekit_controller: 'HomeKit', thread: 'Thread',
  bthome: 'Bluetooth', xiaomi_ble: 'Bluetooth', switchbot: 'Bluetooth', govee_ble: 'Bluetooth', inkbird: 'Bluetooth',
  qingping: 'Bluetooth', thermobeacon: 'Bluetooth', thermopro: 'Bluetooth', oralb: 'Bluetooth', ruuvitag_ble: 'Bluetooth',
};

const NO_DATA = new Set(['unavailable', 'unknown', '', undefined, null]);
const RECHARGEABLE = /recharg|built.?in|li-?ion|li-?po|lithium.?(ion|poly)|integrated/i;
const NOTES = 'battery_notes';

const isNumber = (v) => !NO_DATA.has(v) && Number.isFinite(Number(v));
const domainOf = (id) => id.split('.', 1)[0];
const trimName = (name) => name.replace(/[\s:_-]*\bbattery(\s*(level|state|percentage|low|%|\+))*\s*$/i, '').trim() || name;

function matcher(patterns) {
  const tests = patterns.map((p) => new RegExp(`^${String(p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`));
  return (id) => tests.some((t) => t.test(id));
}

function connectionOf(hass, platform, device) {
  const links = (device?.connections || []).map((c) => c[0]);
  const ids = (device?.identifiers || []).flat().map(String);
  if (links.includes('zigbee') || ids.some((i) => i.startsWith('zigbee2mqtt'))) return 'Zigbee';
  if (CONNECTIONS[platform]) return CONNECTIONS[platform];
  if (links.includes('bluetooth')) return 'Bluetooth';
  if (!platform) return 'Other';
  const title = hass.localize?.(`component.${platform}.title`);
  return title || platform.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

function typeOf(hass, siblings, device, entityId) {
  const found = new Set();
  for (const id of siblings) {
    const domain = domainOf(id);
    const cls = hass.states[id]?.attributes?.device_class;
    if (hass.entities?.[id]?.platform === 'mobile_app') found.add('phone');
    if (BY_DOMAIN[domain]) found.add(BY_DOMAIN[domain]);
    if (BY_CLASS[domain]?.[cls]) found.add(BY_CLASS[domain][cls]);
  }
  if (domainOf(entityId) === 'device_tracker') found.add('phone');
  const hit = Object.keys(TYPES).find((t) => found.has(t));
  if (hit && hit !== 'climate') return hit;
  const text = [device?.name_by_user, device?.name, device?.model].filter(Boolean).join(' ');
  return BUTTON_WORDS.test(text) ? 'button' : hit || 'other';
}

/**
 * Find every battery in Home Assistant.
 * Returns { batteries, watch, hasSizes }: watch holds the entity ids whose changes matter.
 */
export function discover(hass, config) {
  const { states, entities = {}, devices = {}, areas = {}, floors = {} } = hass;
  const excluded = matcher(config.exclude_entities);
  const byDevice = {};
  for (const id in entities) {
    const dev = entities[id].device_id;
    if (dev) (byDevice[dev] ||= []).push(id);
  }

  // 1. Candidates, grouped by device. An entity without a device stands alone.
  const homes = new Map();
  for (const id in states) {
    const st = states[id];
    const at = st.attributes || {};
    const reg = entities[id];
    const domain = domainOf(id);
    let kind;
    if (at.device_class === 'battery') {
      if (domain === 'sensor' && (at.unit_of_measurement === '%' || isNumber(st.state))) kind = 'percent';
      else if (domain === 'binary_sensor') kind = 'binary';
    } else if (isNumber(at.battery_level) && (domain === 'device_tracker' || domain === 'vacuum')) kind = 'attribute';
    if (!kind || reg?.hidden || excluded(id)) continue;
    if (Array.isArray(at.entity_id)) continue; // helper that summarises other batteries
    const key = reg?.device_id || id;
    if (!homes.has(key)) homes.set(key, []);
    homes.get(key).push({ id, kind, notes: reg?.platform === NOTES });
  }

  const batteries = [];
  const watch = new Set();
  let hasSizes = false;

  for (const [key, all] of homes) {
    // 2. One tile per real battery: percentages beat on/off sensors, originals beat Battery Notes copies.
    const own = all.filter((c) => !c.notes);
    const ownPercent = own.filter((c) => c.kind === 'percent');
    const copies = all.filter((c) => c.notes && c.kind === 'percent').filter((c) => {
      const source = states[c.id].attributes.source_entity_id;
      return source ? !ownPercent.some((o) => o.id === source) : !ownPercent.length;
    });
    let picked = [...ownPercent, ...copies];
    if (!picked.length) picked = own.filter((c) => c.kind === 'attribute').slice(0, 1);
    if (!picked.length) picked = own.filter((c) => c.kind === 'binary').slice(0, 1);
    if (!picked.length) picked = all.slice(0, 1);

    const siblings = byDevice[key] || [key];
    const device = devices[key];

    // 3. Extra facts from the same device.
    const notes = siblings.filter((id) => entities[id]?.platform === NOTES && states[id]);
    const typeSensors = notes.filter((id) => domainOf(id) === 'sensor' && 'battery_type' in states[id].attributes && states[id].attributes.device_class !== 'battery');
    const plus = notes.filter((id) => domainOf(id) === 'sensor' && states[id].attributes.device_class === 'battery');
    const dates = notes.filter((id) => domainOf(id) === 'sensor' && states[id].attributes.device_class === 'timestamp');
    const buttons = notes.filter((id) => domainOf(id) === 'button');
    const chargers = siblings.filter((id) => {
      const cls = states[id]?.attributes?.device_class;
      return (domainOf(id) === 'binary_sensor' && cls === 'battery_charging') || (domainOf(id) === 'sensor' && /_battery_state$/.test(id) && states[id]);
    });
    const only = (list) => (list.length === 1 ? list[0] : undefined);

    for (const { id, kind } of picked) {
      const st = states[id];
      const reg = entities[id];
      const areaId = reg?.area_id || device?.area_id;
      if (areaId && config.exclude_areas.includes(areaId)) continue;
      const labels = [...(reg?.labels || []), ...(device?.labels || [])];
      if (labels.some((l) => config.exclude_labels.includes(l))) continue;

      const plusId = plus.find((p) => p === id || states[p].attributes.source_entity_id === id) || only(plus);
      const plusAt = states[plusId]?.attributes;
      const typeAt = plusAt?.battery_type ? plusAt : states[only(typeSensors)]?.attributes;
      const dateId = only(dates);
      const buttonId = only(buttons);

      let size = typeAt?.battery_type;
      if (!size || /^manual$/i.test(size)) size = undefined;
      const type = typeOf(hass, siblings, device, id);
      const rechargeable = size ? RECHARGEABLE.test(size) : chargers.length > 0 || ['phone', 'vacuum', 'mower'].includes(type);
      if (size) hasSizes = true;

      const raw = kind === 'attribute' ? st.attributes.battery_level : st.state;
      let level = null;
      if (kind === 'binary') level = raw === 'on' ? 0 : raw === 'off' ? 100 : null;
      else if (isNumber(raw) && !NO_DATA.has(st.state)) level = Math.min(100, Math.max(0, Math.round(Number(raw))));

      const area = areas[areaId];
      const deviceName = device?.name_by_user || device?.name;
      const entityName = trimName(st.attributes.friendly_name || id);
      const replaced = [states[dateId]?.state, plusAt?.battery_last_replaced].find((v) => !NO_DATA.has(v));

      batteries.push({
        id,
        name: deviceName && picked.length === 1 ? deviceName : entityName,
        area: area?.name || 'No area',
        floor: floors[area?.floor_id]?.name || 'No floor',
        type,
        level,
        binary: kind === 'binary',
        size: rechargeable ? 'Rechargeable' : size || 'Size not set',
        sizeKnown: Boolean(size) && !rechargeable,
        rechargeable,
        quantity: Number(typeAt?.battery_quantity) || 1,
        connection: connectionOf(hass, reg?.platform === NOTES ? entities[plusAt?.source_entity_id]?.platform : reg?.platform, device),
        manufacturer: device?.manufacturer || 'Unknown',
        charging: chargers.some((c) => ['on', 'charging'].includes(String(states[c].state).toLowerCase())),
        replaced,
        reported: plusAt?.battery_last_reported || null,
        changed: st.last_changed,
        button: buttonId,
      });
      for (const w of [id, plusId, only(typeSensors), dateId, ...chargers]) if (w) watch.add(w);
    }
  }
  return { batteries, watch: [...watch], hasSizes };
}

// ------------------------------------------------------------- presentation

const ORDER = ['Replace or charge', 'Getting low', 'Not reporting', 'Good', 'Full'];

export function bandOf(d, c) {
  if (d.level === null) return 'Not reporting';
  if (d.level <= c.low) return 'Replace or charge';
  if (d.level <= c.medium) return 'Getting low';
  return d.level < 80 ? 'Good' : 'Full';
}

const listOf = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The headline and the sentence under it. */
export function summarise(batteries, c) {
  if (!batteries.length) return { title: 'No batteries found', text: 'Devices appear here once they have a battery sensor in Home Assistant.' };
  const low = batteries.filter((d) => d.level !== null && d.level <= c.low);
  const swap = low.filter((d) => !d.rechargeable);
  const charge = low.filter((d) => d.rechargeable && !d.charging).length;
  const off = batteries.filter((d) => d.level === null).length;
  const need = {};
  for (const d of swap) if (d.sizeKnown) need[d.size] = (need[d.size] || 0) + d.quantity;
  const parts = Object.entries(need).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} × ${k}`);
  const unknown = swap.filter((d) => !d.sizeKnown).length;
  if (parts.length && unknown) parts.push(`${unknown} of unknown size`);
  const chargeText = charge ? count(charge, 'device needs charging', 'devices need charging') : '';

  const text = [];
  if (parts.length) text.push(`You need ${listOf(parts)}.`);
  if (swap.length && chargeText) text.push(`${chargeText}.`);
  if (off) text.push(`${count(off, 'device has', 'devices have')} stopped reporting.`);
  if (!text.length) text.push(`${count(batteries.length, 'device', 'devices')}, all reporting.`);
  return {
    title: swap.length ? count(swap.length, 'battery needs replacing', 'batteries need replacing')
      : chargeText || (off ? 'No low batteries' : 'All batteries are fine'),
    text: text.join(' '),
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function ago(value, lang) {
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  const [n, unit] = s < 3600 ? [s / 60, 'minute'] : s < 86400 ? [s / 3600, 'hour'] : s < 86400 * 45 ? [s / 86400, 'day']
    : s < 86400 * 548 ? [s / 2629800, 'month'] : [s / 31557600, 'year'];
  try {
    return new Intl.RelativeTimeFormat(lang, { numeric: 'always' }).format(-Math.round(n), unit);
  } catch {
    return new Intl.RelativeTimeFormat('en', { numeric: 'always' }).format(-Math.round(n), unit);
  }
}

const ICONS = {
  door: '<path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17M3 21h18M14.500 12v1"/>',
  motion: '<circle cx="8" cy="5" r="2"/><path d="M8 10v5l3 6M8 15l-3 6M8 10l4 2.500M16 6a6 6 0 0 1 0 8M19 4a10 10 0 0 1 0 12"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4M12 15v2"/>',
  climate: '<path d="M9 14V5a3 3 0 0 1 6 0v9a4.500 4.500 0 1 1-6 0zM12 9v8"/>',
  thermostat: '<circle cx="12" cy="12" r="9"/><path d="M8 15.500a5 5 0 1 1 8 0M12 12l2-2.500"/>',
  leak: '<path d="M12 3s6.500 7 6.500 11.500a6.500 6.500 0 0 1-13 0C5.500 10 12 3 12 3zM9 15a3 3 0 0 0 3 3"/>',
  button: '<rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="12" cy="12" r="3.500"/>',
  vacuum: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="9" r="2.500"/><path d="M4.500 16.500h15"/>',
  mower: '<path d="M4 15v-3a4 4 0 0 1 4-4h6l6 4v3z"/><circle cx="8" cy="17" r="2.500"/><circle cx="17" cy="17" r="2.500"/>',
  phone: '<rect x="7" y="2.500" width="10" height="19" rx="2.500"/><path d="M11 18.500h2"/>',
  smoke: '<path d="M4 4h16v3a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3zM8 14c0 2 2 2 2 4M14 14c0 2 2 2 2 4"/>',
  blind: '<path d="M3 4h18M5 4v13h14V4M5 8.500h14M5 13h14M12 17v3"/>',
  camera: '<rect x="3" y="7" width="13" height="10" rx="2"/><path d="m16 11 5-3v8l-5-3"/>',
  siren: '<path d="M7 18v-6a5 5 0 0 1 10 0v6M4 21h16v-3H4zM12 3V2M4.500 6l-1-1M19.500 6l1-1"/>',
  plant: '<path d="M12 21v-9M12 14c-5 0-7-3-7-7 5 0 7 3 7 7zM12 11c0-4 2-6 7-6 0 4-2 6-7 6M8 21h8"/>',
  light: '<path d="M9 17a6 6 0 1 1 6 0v1.500H9zM10 21.500h4"/>',
  media: '<rect x="6" y="3" width="12" height="18" rx="2"/><circle cx="12" cy="14.500" r="3"/><path d="M12 7v.1"/>',
  other: '<rect x="3" y="8" width="16" height="9" rx="2"/><path d="M21.500 11v3M7 11v3"/>',
};
const CHEVRON = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BOLT = '<svg class="bolt" viewBox="0 0 24 24" role="img" aria-label="Charging"><path d="M13 2 5 14h6l-1 8 9-13h-6.500z"/></svg>';
const bars = (rows) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${rows}</svg>`;
const LARGE_ICON = bars('<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/>');
const COMPACT_ICON = bars([4, 10, 16].map((y) => `<rect x="3" y="${y}" width="8" height="4" rx="1.300"/><rect x="13" y="${y}" width="8" height="4" rx="1.300"/>`).join(''));

const CSS = `
:host{display:block;
 --text:var(--primary-text-color,#17211f);--muted:var(--secondary-text-color,#5c6a67);--line:color-mix(in srgb,var(--text) 18%,transparent);--panel:color-mix(in srgb,var(--text) 4%,transparent);
 --low:var(--battery-card-low-color,#e0454b);--mid:var(--battery-card-medium-color,#e39a1c);--ok:var(--battery-card-good-color,#1fae83);
 --tint:36%;--link:#0b7d5e;--track:color-mix(in srgb,var(--text) 10%,transparent)}
:host(.dark){--low:var(--battery-card-low-color,#ff6b6b);--mid:var(--battery-card-medium-color,#f2b544);--ok:var(--battery-card-good-color,#3ccb9f);--tint:42%;--link:#3ccb9f}
*{box-sizing:border-box}
ha-card{display:block;color:var(--text);font-size:14px;line-height:1.4;border:1px solid color-mix(in srgb,var(--text) 24%,transparent)}
/* A panel view gives the card no margin, so it would run into the sidebar and toolbar. */
:host(.panel){padding:20px}
:host(.panel) ha-card{border-radius:var(--ha-card-border-radius,12px);box-shadow:0 2px 14px rgba(0,0,0,.22)}
@media (max-width:600px){:host(.panel){padding:8px}}
.card{container-type:inline-size;padding:22px 20px 20px}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0;text-align:left;-webkit-tap-highlight-color:transparent}
button:focus-visible{outline:2px solid var(--link);outline-offset:2px}
.head{display:flex;gap:16px;align-items:flex-start;justify-content:space-between}
h2{font-size:23px;line-height:1.2;font-weight:600;letter-spacing:-.015em;margin:0 0 5px;text-wrap:balance}
.head p{margin:0;color:var(--muted);max-width:76ch}
.density{flex:none;width:36px;height:36px;border-radius:9px;display:grid;place-items:center;color:var(--muted)}
.density:hover{background:var(--track)}
.density svg{width:20px;height:20px}
.tabs{display:flex;gap:20px;margin:18px 0 0;border-bottom:1px solid var(--line);overflow-x:auto;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tabs button{flex:none;padding:8px 0 10px;color:var(--muted);border-bottom:2px solid transparent;white-space:nowrap}
.tabs button:hover{color:var(--text)}
.tabs button:focus-visible{outline-offset:-2px}
.tabs button[aria-pressed=true]{color:var(--text);font-weight:600;border-color:var(--ok)}
.find{display:block;width:100%;height:40px;margin-top:14px;padding:0 14px;border:1px solid color-mix(in srgb,var(--text) 30%,transparent);border-radius:9px;background:var(--panel);color:inherit;font:inherit}
.find::placeholder{color:var(--muted);opacity:1}
.find:focus-visible{outline:2px solid var(--link);outline-offset:-1px}
.none{color:var(--muted);padding:16px 0 4px;margin:0}
.group{--s:var(--text);--st:8%;border:1px solid var(--line);border-radius:12px;background:var(--panel);overflow:hidden}
.groups{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin-top:14px;align-items:start}
@container (min-width:1100px){.groups.pair{grid-template-columns:repeat(2,minmax(0,1fr))}}
.group.s-low{--s:var(--low);--st:24%;border-color:color-mix(in srgb,var(--low) 50%,transparent)}
.group.s-mid{--s:var(--mid);--st:20%;border-color:color-mix(in srgb,var(--mid) 42%,transparent)}
.group.s-ok{--s:var(--ok);--st:16%;border-color:color-mix(in srgb,var(--ok) 38%,transparent)}
.gh{display:flex;align-items:center;gap:8px;width:100%;min-height:44px;padding:0 14px;background:color-mix(in srgb,var(--s) var(--st),transparent)}
.gh:hover{background:color-mix(in srgb,var(--s) calc(var(--st) + 5%),transparent)}
.gh:focus-visible{outline-offset:-3px;border-radius:12px}
.gh b{flex:none;max-width:55%;font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis}
.gh b,.gh span{white-space:nowrap}
.gh span{color:color-mix(in srgb,var(--text) 78%,transparent)}
.gh .lowc{color:var(--text)}
.gh .lowc::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--low);margin-right:6px}
.chev{flex:none;margin-left:auto;width:18px;height:18px;color:var(--muted)}
.gh[aria-expanded=false] .chev{transform:rotate(-90deg)}
.mini{display:flex;flex-wrap:wrap;gap:3px;height:18px;min-width:0;flex:0 1 auto;margin-left:6px;overflow:hidden}
.mini i{flex:none;width:7px;height:18px;border-radius:2px;background:linear-gradient(to top,var(--c) var(--l),var(--track) var(--l))}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(236px,1fr));grid-auto-flow:dense;gap:10px 14px;padding:14px}
.cell{position:relative;display:flex;align-items:center;gap:12px;height:60px;padding:0 14px;border-radius:11px;background:linear-gradient(to right,transparent var(--l),var(--track) var(--l));width:calc(100% - 5px);min-width:0}
.cell::after{content:"";position:absolute;left:100%;top:32%;height:36%;width:5px;border-radius:0 4px 4px 0;background:color-mix(in srgb,var(--text) 20%,transparent)}
.cell.full::after{background:color-mix(in srgb,var(--c) var(--tint),transparent)}
.fill{position:absolute;inset:0;border-radius:inherit;overflow:hidden}
.fill::before{content:"";position:absolute;inset:0 auto 0 0;width:var(--l);background:color-mix(in srgb,var(--c) var(--tint),transparent)}
.cell:hover .fill::before{background:color-mix(in srgb,var(--c) calc(var(--tint) + 9%),transparent)}
.cell>*:not(.fill){position:relative}
.ic{flex:none;width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.nm{min-width:0;flex:1}
.nm strong,.nm small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nm strong{font-weight:500}
.nm small{font-size:12px;color:color-mix(in srgb,var(--text) 72%,transparent)}
.pc{flex:none;font-size:19px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.pc sub{font-size:12px;font-weight:500;vertical-align:baseline;margin-left:1px}
.bolt{width:14px;height:14px;fill:currentColor;margin-right:3px}
.cell.low{--tint:80%}
.cell.off{background:transparent;border:1.5px dashed color-mix(in srgb,var(--muted) 60%,transparent)}
.cell.off .fill{display:none}
.cell.off .pc{font-size:12px;font-weight:500;letter-spacing:0;color:var(--muted)}
.compact .grid{grid-template-columns:repeat(auto-fill,minmax(212px,1fr));gap:8px 12px}
.compact .cell{height:36px;border-radius:8px;padding:0 10px;gap:8px}
.compact .nm small{display:none}
.compact .nm strong{font-size:13px}
.compact .ic{width:18px;height:18px}
.compact .pc{font-size:14px}.compact .pc sub{font-size:11px}
.more{min-height:36px;padding-left:4px;color:var(--link);font-weight:500}
.more:hover{text-decoration:underline}
.detail{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:12px 32px;align-items:center;padding:14px 16px;border:1px solid var(--line);border-radius:11px}
.detail dl{display:flex;flex-wrap:wrap;gap:10px 32px;margin:0;flex:1 1 240px}
.detail dt{font-size:12px;color:var(--muted)}
.detail dd{margin:0;font-weight:500}
.acts{display:flex;flex-wrap:wrap;gap:8px}
.act{border:1px solid var(--line);border-radius:8px;padding:8px 14px;font-weight:500}
.act:hover:not(:disabled){background:var(--track)}
.act:disabled{cursor:default;color:var(--muted)}
@container (max-width:480px){
 h2{font-size:20px}.tabs{gap:18px}
 .grid,.compact .grid{grid-template-columns:minmax(0,1fr)}
 .compact .grid{gap:6px}
}
`;

// --------------------------------------------------------------------- card

const Base = globalThis.HTMLElement || class {};

export class BatteryStatusCard extends Base {
  static getStubConfig() {
    return {};
  }

  static getConfigForm() {
    const options = Object.entries(GROUPS).map(([value, label]) => ({ value, label }));
    const number = (min, max, unit) => ({ number: { min, max, mode: 'box', unit_of_measurement: unit } });
    const labels = {
      title: 'Title',
      group_by: 'Open on',
      groups: 'Tabs to show',
      tiles: 'Tile size',
      low: 'Replace or charge at',
      medium: 'Getting low at',
      large_home: 'Large home from',
      group_limit: 'Tiles per group',
      exclude_entities: 'Entities to hide',
      exclude_areas: 'Areas to hide',
      exclude_labels: 'Labels to hide',
    };
    const helpers = {
      title: 'Leave empty to show what needs doing, such as "3 batteries need replacing".',
      groups: 'Battery size appears only when the Battery Notes integration provides it.',
      large_home: 'Above this many devices, the card shows problems first and adds search.',
      group_limit: 'In a large home, how many tiles a group shows before "Show more".',
    };
    return {
      schema: [
        { name: 'title', selector: { text: {} } },
        {
          type: 'grid', name: '', schema: [
            { name: 'group_by', default: DEFAULTS.group_by, selector: { select: { mode: 'dropdown', options } } },
            {
              name: 'tiles', default: DEFAULTS.tiles, selector: {
                select: {
                  mode: 'dropdown', options: [
                    { value: 'auto', label: 'Automatic' }, { value: 'large', label: 'Large' }, { value: 'compact', label: 'Compact' },
                  ],
                },
              },
            },
          ],
        },
        { name: 'groups', default: DEFAULTS.groups, selector: { select: { multiple: true, mode: 'list', options } } },
        {
          type: 'expandable', name: '', title: 'Levels and large homes', schema: [{
            type: 'grid', name: '', schema: [
              { name: 'low', default: DEFAULTS.low, selector: number(1, 78, '%') },
              { name: 'medium', default: DEFAULTS.medium, selector: number(2, 79, '%') },
              { name: 'large_home', default: DEFAULTS.large_home, selector: number(0, 1000, 'devices') },
              { name: 'group_limit', default: DEFAULTS.group_limit, selector: number(1, 500, 'tiles') },
            ],
          }],
        },
        {
          type: 'expandable', name: '', title: 'Hide batteries', schema: [
            { name: 'exclude_entities', selector: { entity: { multiple: true } } },
            { name: 'exclude_areas', selector: { area: { multiple: true } } },
            { name: 'exclude_labels', selector: { label: { multiple: true } } },
          ],
        },
      ],
      computeLabel: (s) => labels[s.name],
      computeHelper: (s) => helpers[s.name],
    };
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card><div class="card"></div></ha-card>`;
    this._root = this.shadowRoot.querySelector('.card');
    this._root.addEventListener('click', (e) => this._click(e));
    this._root.addEventListener('input', (e) => {
      if (!e.target.matches('.find')) return;
      this._ui.query = e.target.value;
      if (!e.isComposing) this._render();
    });
    this._root.addEventListener('compositionend', () => this._render());
    this._batteries = [];
    this._ui = { by: null, compact: null, open: null, shown: {}, more: new Set(), query: '', marked: {} };
  }

  setConfig(config) {
    const next = normaliseConfig(config);
    if (this._config?.group_by !== next.group_by) this._ui.by = next.group_by;
    if (this._config?.tiles !== next.tiles) this._ui.compact = null;
    this._config = next;
    this._seen = null;
    if (this._hass) this.hass = this._hass;
  }

  connectedCallback() {
    let el = this;
    let panel = this.layout === 'panel';
    while (el && !panel) {
      panel = el.localName === 'hui-panel-view';
      el = el.parentElement || el.getRootNode().host;
    }
    this.classList.toggle('panel', panel);
  }

  getCardSize() {
    return 8;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    this.classList.toggle('dark', Boolean(hass.themes?.darkMode));
    if (!this._needsUpdate(hass)) return;

    const { batteries, watch, hasSizes } = discover(hass, this._config);
    this._seen = {
      at: Date.now(), hass, watch, count: Object.keys(hass.states).length,
    };
    const signature = JSON.stringify(batteries) + hasSizes;
    if (signature === this._signature && this._rendered === this._config) return;
    this._signature = signature;
    this._batteries = batteries;
    this._hasSizes = hasSizes;
    this._render();
  }

  get hass() {
    return this._hass;
  }

  // Home Assistant hands over a new object on every state change in the house, so skip the ones that don't matter.
  _needsUpdate(hass) {
    const seen = this._seen;
    if (!seen) return true;
    const old = seen.hass;
    if (['entities', 'devices', 'areas', 'floors'].some((k) => hass[k] !== old[k])) return true;
    if (hass.states === old.states) return false;
    if (seen.watch.some((id) => hass.states[id] !== old.states[id])) return true;
    return Date.now() - seen.at > 60000 || Object.keys(hass.states).length !== seen.count;
  }

  _groupOf(d, by) {
    switch (by) {
      case 'level': return bandOf(d, this._config);
      case 'type': return TYPES[d.type];
      case 'all': return 'All devices';
      default: return d[by];
    }
  }

  _tabs() {
    const tabs = this._config.groups.filter((g) => g !== 'size' || this._hasSizes);
    return tabs.length ? tabs : ['level'];
  }

  _cell(d, by, compact) {
    const c = this._config;
    const off = d.level === null;
    const open = this._ui.open === d.id;
    const colour = off || d.level > c.medium ? 'ok' : d.level <= c.low ? 'low' : 'mid';
    const state = off ? 'off' : colour === 'low' ? 'low' : d.level >= 99 ? 'full' : '';
    const since = off ? ago(d.changed, this._hass.locale?.language) : '';
    const plain = off ? 'not reporting' : d.binary ? (d.level ? 'OK' : 'low') : `${d.level}%`;
    const value = off ? (compact ? '?' : esc(since))
      : d.binary ? (d.level ? 'OK' : 'Low')
        : `${d.level}<sub>%</sub>`;
    const sub = by === 'area' ? TYPES[d.type] : d.area;
    // An on/off sensor that says "low" has no number, so show a sliver.
    const width = off ? 0 : d.binary && !d.level ? 6 : Math.max(d.level, 3);
    return `<button class="cell ${state}" data-key="cell/${esc(d.id)}" data-open="${esc(d.id)}" aria-expanded="${open}" aria-label="${esc(`${d.name}, ${plain}`)}" title="${esc(d.name)}" style="--l:${width}%;--c:var(--${colour})"><span class="fill"></span><svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[d.type]}</svg><span class="nm"><strong>${esc(d.name)}</strong><small>${esc(sub)}</small></span><span class="pc">${d.charging && !off ? BOLT : ''}${value}</span></button>${open ? this._detail(d) : ''}`;
  }

  _detail(d) {
    const lang = this._hass.locale?.language;
    const facts = [
      ['Battery', d.rechargeable ? 'Rechargeable' : d.sizeKnown ? `${d.quantity} × ${d.size}` : ''],
      ['Area', d.area],
      ['Last replaced', d.replaced && !d.rechargeable ? ago(d.replaced, lang) : ''],
      d.level === null ? ['No data since', ago(d.changed, lang)]
        : d.reported ? ['Last report', ago(d.reported, lang)] : ['Level last changed', ago(d.changed, lang)],
      ['Connection', d.connection],
    ].filter(([, v]) => v);
    const mark = this._ui.marked[d.id];
    const markText = { busy: 'Saving', done: 'Marked as replaced', failed: "Couldn't save, try again" }[mark] || 'Mark as replaced';
    return `<div class="detail"><dl>${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl><div class="acts">${
      d.button && !d.rechargeable ? `<button class="act" data-key="mark" data-mark="${esc(d.id)}" ${mark === 'busy' || mark === 'done' ? 'disabled' : ''}>${markText}</button>` : ''
    }<button class="act" data-key="info" data-info="${esc(d.id)}">History</button></div></div>`;
  }

  _group(name, list, by, large, compact) {
    const c = this._config;
    const ui = this._ui;
    const key = `${by}/${name}`;
    const searching = ui.query.trim() !== '';
    const isLow = (d) => d.level !== null && d.level <= c.low;
    const needsLook = (d) => d.level === null || d.level <= c.medium;
    const byDefault = by === 'all' || (large ? list.some(by === 'level' ? needsLook : isLow) : name !== 'Full' || by !== 'level');
    const open = searching || (ui.shown[key] ?? byDefault);
    const expanded = !large || ui.more.has(key);
    const problems = by === 'level' || by === 'all' || searching ? [] : list.filter(needsLook);
    const visible = expanded ? list : (problems.length ? problems : list).slice(0, c.group_limit);
    const rest = list.length - visible.length;
    const lowCount = list.filter(isLow).length;
    const range = by === 'level' ? {
      'Replace or charge': ` at ${c.low}% or less`,
      'Getting low': ` at ${c.low + 1} to ${c.medium}%`,
      Good: ` at ${c.medium + 1} to 79%`,
      Full: ' at 80% or more',
    }[name] || '' : '';

    const tone = by === 'level'
      ? { 'Replace or charge': ' s-low', 'Getting low': ' s-mid', Good: ' s-ok', Full: ' s-ok' }[name] || '' : '';

    let mini = '';
    if (!open) {
      const step = Math.max(1, list.length / 40);
      const sample = Array.from({ length: Math.min(40, list.length) }, (_, i) => list[Math.floor(i * step)]);
      mini = `<div class="mini" aria-hidden="true">${sample.map((d) => `<i style="--l:${d.level ?? 0}%;--c:var(--${isLow(d) ? 'low' : needsLook(d) ? 'mid' : 'ok'})"></i>`).join('')}</div>`;
    }
    const more = rest || (large && ui.more.has(key))
      ? `<button class="more" data-key="more/${esc(key)}" data-more="${esc(key)}">${rest ? `Show ${rest} more` : 'Show fewer'}</button>` : '';
    return `<div class="group${tone}"><button class="gh" data-key="group/${esc(key)}" data-group="${esc(key)}" aria-expanded="${open}"><b>${esc(name)}</b><span>${list.length}${range}</span>${
      by !== 'level' && lowCount ? `<span class="lowc">${lowCount} low</span>` : ''}${mini}${CHEVRON}</button>${
      open ? `<div class="grid">${visible.map((d) => this._cell(d, by, compact)).join('')}${more}</div>` : ''}</div>`;
  }

  _render() {
    if (!this._hass || !this._config) return;
    const c = this._config;
    const ui = this._ui;
    const all = this._batteries;
    const large = all.length > c.large_home;
    const compact = ui.compact ?? (c.tiles === 'auto' ? large : c.tiles === 'compact');
    const tabs = this._tabs();
    const by = tabs.includes(ui.by) ? ui.by : tabs[0];
    if (!large) ui.query = '';
    const q = ui.query.trim().toLowerCase();
    const hits = q ? all.filter((d) => [d.name, d.area, TYPES[d.type], d.size, d.connection].join(' ').toLowerCase().includes(q)) : all;

    const rank = (d) => d.level ?? 101;
    const groups = new Map();
    for (const d of [...hits].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))) {
      const name = this._groupOf(d, by);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(d);
    }
    // Lowest battery first; the sort above already put each group's lowest at its head.
    const names = [...groups.keys()];
    if (by === 'level') names.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));

    const sum = summarise(all, c);
    const text = c.title && all.length ? `${sum.title}. ${sum.text}` : sum.text;

    // Remember what the person was doing, because the markup is replaced.
    const active = this.shadowRoot.activeElement;
    const focusKey = active?.dataset?.key;
    const caret = active?.matches?.('.find') ? [active.selectionStart, active.selectionEnd] : null;
    const scroll = this._root.querySelector('.tabs')?.scrollLeft || 0;
    const before = large ? null : this._positions();

    this._root.className = `card${compact ? ' compact' : ''}${large ? ' large' : ''}`;
    this._root.innerHTML = `<div class="head"><div><h2>${esc(c.title || sum.title)}</h2><p>${esc(text)}</p></div>${
      all.length ? `<button class="density" data-key="density" data-density="${compact ? 'large' : 'compact'}" aria-label="${compact ? 'Show large tiles' : 'Show compact tiles'}" title="${compact ? 'Large tiles' : 'Compact tiles'}">${compact ? LARGE_ICON : COMPACT_ICON}</button>` : ''}</div>${
      all.length && tabs.length > 1 ? `<div class="tabs" role="group" aria-label="Group by">${tabs.map((t) => `<button data-key="tab/${t}" data-tab="${t}" aria-pressed="${t === by}">${GROUPS[t]}</button>`).join('')}</div>` : ''}${
      large ? `<input class="find" data-key="find" type="search" aria-label="Find a battery" placeholder="Find by name, area, type or battery size" value="${esc(ui.query)}">` : ''}${
      q && !hits.length ? '<p class="none">No batteries match. Try a room or device name.</p>' : ''}${
      names.length ? `<div class="groups${by === 'level' || by === 'all' ? '' : ' pair'}">${names.map((n) => this._group(n, groups.get(n), by, large, compact)).join('')}</div>` : ''}`;
    this._rendered = c;

    const tabRow = this._root.querySelector('.tabs');
    if (tabRow) tabRow.scrollLeft = scroll;
    if (focusKey) {
      const el = [...this._root.querySelectorAll('[data-key]')].find((e) => e.dataset.key === focusKey);
      el?.focus({ preventScroll: true });
      if (caret && el) el.setSelectionRange(...caret);
    }
    if (before) this._glide(before);
  }

  _positions() {
    return new Map([...this._root.querySelectorAll('.cell')].map((e) => [e.dataset.open, e.getBoundingClientRect()]));
  }

  // Tiles travel to their new group, so it's clear what moved.
  _glide(before) {
    if (!before.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const e of this._root.querySelectorAll('.cell')) {
      const a = before.get(e.dataset.open);
      if (!a) continue;
      const b = e.getBoundingClientRect();
      const x = a.left - b.left;
      const y = a.top - b.top;
      if (x || y) e.animate([{ transform: `translate(${x}px,${y}px)` }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }

  _click(e) {
    const b = e.target.closest('button');
    if (!b) return;
    const ui = this._ui;
    const s = b.dataset;
    if (s.tab) {
      ui.by = s.tab;
      ui.open = null;
    } else if (s.group) {
      ui.shown[s.group] = b.getAttribute('aria-expanded') !== 'true';
    } else if (s.more) {
      if (!ui.more.delete(s.more)) ui.more.add(s.more);
    } else if (s.density) {
      ui.compact = s.density === 'compact';
    } else if (s.open) {
      ui.open = ui.open === s.open ? null : s.open;
      ui.marked = {};
    } else if (s.info) {
      this.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId: s.info } }));
      return;
    } else if (s.mark) {
      this._mark(s.mark);
      return;
    }
    this._render();
  }

  async _mark(id) {
    const button = this._batteries.find((d) => d.id === id)?.button;
    if (!button) return;
    this._ui.marked[id] = 'busy';
    this._render();
    try {
      await this._hass.callService('button', 'press', { entity_id: button });
      this._ui.marked[id] = 'done';
    } catch {
      this._ui.marked[id] = 'failed';
    }
    this._render();
  }
}

if (globalThis.customElements && !customElements.get('battery-status-card')) {
  customElements.define('battery-status-card', BatteryStatusCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: 'battery-status-card',
    name: 'Battery Status Card',
    description: 'Every battery in your home, grouped by level, area, device type and more.',
    preview: true,
  });
  console.info(`Battery Status Card ${VERSION}`);
}

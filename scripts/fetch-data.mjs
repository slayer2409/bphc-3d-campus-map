#!/usr/bin/env node
// Regenerates everything in data/ plus data-gaps.md from the public sources.
// Usage: node scripts/fetch-data.mjs [--cache DIR]   (DIR keeps raw responses so reruns skip the network)
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const cacheArg = process.argv.indexOf('--cache');
const CACHE = cacheArg > 0 ? process.argv[cacheArg + 1] : null;
if (CACHE) mkdirSync(CACHE, { recursive: true });

const SITE = 'https://www.bits-pilani.ac.in';
const SWD_URL = 'https://swd.bits-hyderabad.ac.in/app/campus-map';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Returns { text, fetchedAt }. With locationOnly, text is the redirect target and the target is never opened.
async function get(url, { body, locationOnly } = {}) {
  const file = CACHE && join(CACHE, createHash('sha1').update(url + (body ?? '')).digest('hex'));
  if (file && existsSync(file)) return { text: readFileSync(file, 'utf8'), fetchedAt: statSync(file).mtime.toISOString() };
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await sleep(1500 * 2 ** attempt);
    try {
      const res = await fetch(url, {
        method: body ? 'POST' : 'GET', body,
        redirect: locationOnly ? 'manual' : 'follow',
        headers: { 'User-Agent': 'campus-map-fetch/1.0', ...(body && { 'Content-Type': 'application/x-www-form-urlencoded' }) },
        signal: AbortSignal.timeout(100_000),
      });
      const text = locationOnly ? res.headers.get('location') : await res.text();
      if (locationOnly ? !text : !res.ok) {
        last = new Error(`HTTP ${res.status} for ${url}`);
        if (res.status === 404 || res.status === 410) break;
        continue;
      }
      if (file) writeFileSync(file, text);
      return { text, fetchedAt: new Date().toISOString() };
    } catch (err) { last = err; }
  }
  throw last;
}

async function pool(items, fn, size = 5) {
  const out = [], queue = [...items.entries()];
  await Promise.all(Array.from({ length: size }, async () => {
    for (let next; (next = queue.shift());) out[next[0]] = await fn(next[1]);
  }));
  return out;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'" };
const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
const clean = html => decode(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''))
  .replace(/[ \t\r\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
const round = (n, d = 7) => +n.toFixed(d);

// ---------- geometry (metres on a local plane, accurate to centimetres at campus size) ----------
const M_LAT = 110574, M_LON = 111320 * Math.cos(17.544 * Math.PI / 180);
const metres = (a, b) => Math.hypot((a[0] - b[0]) * M_LON, (a[1] - b[1]) * M_LAT);
const inRing = ([x, y], ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};
const edgeDistance = (p, ring) => {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const ax = (ring[i - 1][0] - p[0]) * M_LON, ay = (ring[i - 1][1] - p[1]) * M_LAT;
    const dx = (ring[i][0] - p[0]) * M_LON - ax, dy = (ring[i][1] - p[1]) * M_LAT - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
};
const signedArea = ring => ring.slice(1).reduce((s, p, i) =>
  s + ((ring[i][0] - ring[0][0]) * (p[1] - ring[0][1]) - (p[0] - ring[0][0]) * (ring[i][1] - ring[0][1])) * M_LON * M_LAT, 0) / 2;
const centroid = ring => {
  let a = 0, x = 0, y = 0;
  const [ox, oy] = ring[0];
  for (let i = 1; i < ring.length; i++) {
    const px = ring[i - 1][0] - ox, py = ring[i - 1][1] - oy, qx = ring[i][0] - ox, qy = ring[i][1] - oy;
    const c = px * qy - qx * py;
    a += c; x += (px + qx) * c; y += (py + qy) * c;
  }
  return a ? [round(ox + x / (3 * a)), round(oy + y / (3 * a))] : ring[0];
};

// Joins relation member ways end to end, because one ring can be split over several ways.
function assembleRings(ways) {
  const open = ways.map(w => w.geometry.map(p => [p.lon, p.lat])), rings = [];
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  while (open.length) {
    let ring = open.shift();
    while (!same(ring[0], ring.at(-1))) {
      const i = open.findIndex(w => same(w[0], ring.at(-1)) || same(w.at(-1), ring.at(-1)));
      if (i < 0) break;
      const [next] = open.splice(i, 1);
      ring = ring.concat((same(next[0], ring.at(-1)) ? next : next.reverse()).slice(1));
    }
    if (same(ring[0], ring.at(-1)) && ring.length > 3) rings.push(ring);
    else console.warn('Dropped an unclosed ring');
  }
  return rings;
}
function polygonsOf(el) {
  if (el.type === 'way') return [[el.geometry.map(p => [p.lon, p.lat])]];
  const role = r => assembleRings(el.members.filter(m => m.type === 'way' && m.role === r));
  const polys = role('outer').map(r => [r]);
  for (const hole of role('inner')) polys.find(p => inRing(hole[0], p[0]))?.push(hole);
  return polys;
}

// ---------- what the sources do not say in a machine-readable way ----------
const SWD = 'SWD campus map, BITS Pilani Hyderabad';
const OSM = 'OpenStreetMap (ODbL)';
const FACULTY = 'BITS Pilani official faculty profile';
const PAGE = 'BITS Pilani official page';
const CAMPUS_WAY = 475944944;
const BBOX = '17.535,78.560,17.555,78.585';
const NEAREST_LIMIT_M = 10;
const M_PER_LEVEL = 3.5;
const WALKABLE = new Set(['footway', 'path', 'pedestrian', 'steps', 'service', 'residential', 'living_street', 'unclassified']);

// SWD label -> name (or id) of the same thing in OSM
const SAME_AS = {
  'Auditorium': 'BPHC Auditorium', 'Medical Centre': 'Medical Center', 'Student Activity Centre (SAC)': 'Student Activity Center',
  'Cricket Ground': 'BPHC Criket Ground', 'Hockey Field/ Old Football Ground (OFG)': 'Old Football ground',
  'Chai Coffee Company (C3)': 'Chai Coffee Company', 'Maggi Hotspot': 'Hotspot', 'Vijay Vahini Foods': 'Vijayvahini Fast Foods',
  "Yummpy's": 'Yummpys', 'Mess 1': 'Dining Hall 1', 'Mess 2': 'Dining Hall 2', 'Amphitheatre': 'way/1393072299',
};
const SPORT_OF = { 'Basketball Court': 'basketball', 'Tennis Court': 'tennis', 'Volleyball Court': 'volleyball' };
const OSM_NAME_FIX = { 'Conaught Place': 'Connaught Place' };
const SWD_CATEGORY = {
  'Academic Blocks and Departments': 'academic', 'Administrative': 'admin', 'Connaught Place': 'other', 'Faculty Quarters': 'other',
  'Hostels': 'hostels', 'Mess and Food Outlets': 'dining', 'Miscellaneous': 'other', 'Sports/Activity Centers': 'sports',
};
const CATEGORY_OF = { // where the SWD heading is too broad for the map filters
  'Agra Chat & Parantha Center': 'dining', 'Live Pizza': 'dining', 'Pleasant Restaurant': 'dining', 'Tea Time': 'dining',
  'Placement Unit': 'admin', 'Chess Courtyard': 'sports', 'Nalini Kurra Wind Tunnel Facility': 'academic', 'Library BPHC': 'academic', 'LTC Lobby': 'academic',
};
const OUTDOOR = new Set(['Main Gate', 'Rock Garden', 'Amphitheatre', 'Chess Courtyard']);

// Rooms that an official page states. The pattern must still match the live page or the room is dropped.
const ROOM_PAGES = [
  ['lab', 'Heat Transfer Laboratory', '/hyderabad/mechanical-engineering/heat-transfer-laboratory/', /Location: ?E Block, (E)-(111)\b/],
  ['lab', 'Hydraulic Machines Laboratory', '/hyderabad/mechanical-engineering/hydraulic-machines-laboratory/', /Location: ?(E)- ?(122)\b/],
  ['lab', 'Mechatronics & Automation Laboratory', '/hyderabad/mechanical-engineering/mechatronics-automation-laboratory/', /Location: ?(E)-(210)\b/],
  ['lab', 'Product Design and Realization Lab', '/hyderabad/mechanical-engineering/product-design-and-realization-lab/', /Location: ?(E)-(112)\b/],
  ['lab', 'RACE Lab', '/hyderabad/mechanical-engineering/race-lab/', /Location: ?(E)-(221)\b/],
  ['lab', 'Tribology Lab', '/hyderabad/mechanical-engineering/tribology-lab/', /Location: ?(E) ?-(220)\b/],
  ['lab', 'Analytical Lab-I, Chemical Engineering', '/hyderabad/central-analytical-laboratory/', /Analytical Lab- ?I, (D)(228)\b/],
  ['lab', 'Central Instrumentation Facility', '/hyderabad/central-analytical-laboratory/', /\(CIF, (B)-(108) & D-109\)/],
  ['lab', 'Central Instrumentation Facility', '/hyderabad/central-analytical-laboratory/', /\(CIF, B-108 & (D)-(109)\)/],
  ['office', 'Department of Economics and Finance, departmental office', '/hyderabad/economics-and-finance/', /Departmental Office: Room # (K)-(218)\b/],
  ['office', 'Human Resources office', '/hyderabad/contactus/', /Human Resources Office: (C) (218)\b/],
  ['office', 'Faculty Affairs Division office', '/hyderabad/contactus/', /Faculty Affairs Division Office: (C) (238)\b/],
  ['office', 'Information Processing Centre (server room)', '/hyderabad/student-welfare/', /Information Processing Centre \(Server Room\) in (B)() block/],
];

// ---------- parsers ----------
// Reads the address block only. Course codes such as "CHEM F314" have an upper-case prefix, which the last pattern rejects.
function parseCabin(address) {
  const lines = address.split('\n').map(l => l.trim()).filter(Boolean);
  const found = new Map();
  for (const line of lines) {
    const own = line.replace(/\b(Birla Institute|BITS[ -]Pilani)\b.*$/i, '');
    for (const m of [
      ...own.matchAll(/\b(?<n>\d{3}[A-Z]?)\b[,\s]*Block\s*:?\s*(?<b>[A-K])\b/g),
      ...own.matchAll(/\b(?<b>[A-K])[ -]?Block\W*(?:Room)?\W*(?<n>\d{3}[A-Z]?)\b/g),
      ...own.matchAll(/(?<![A-Za-z0-9])(?<!\b[A-Z]{2,5}[ -]?)(?<b>[A-K])\s*[-/]?\s*(?<n>\d{3}[A-Z]?)\b/g),
    ]) found.set(`${m.groups.b} ${m.groups.n}`, own.replace(/[,\s|-]+$/, '').trim());
  }
  if (found.size !== 1) return { cabin: null, cabinRaw: null, block: null, ambiguous: found.size > 1 };
  const [[cabin, cabinRaw]] = found;
  return { cabin, cabinRaw, block: cabin[0], ambiguous: false };
}

for (const [text, cabin] of [['K-107, BITS Pilani', 'K 107'], ['Room 212, Block D', 'D 212'], ['CHEM F314, BIO G512', null], ['B 101\nD 202', null], ['BITS Pilani, Hyderabad 500078', null]]) {
  if (parseCabin(text).cabin !== cabin) throw new Error(`parseCabin is broken for "${text}"`);
}

function parseProfile(html) {
  const from = html.indexOf('faculty-profile-txt');
  if (from < 0) return null;
  const block = html.slice(from, html.indexOf('faculty-profile-photo', from));
  const role = clean(block.match(/<\/div>\s*<\/div>\s*<p>([\s\S]*?)<\/p>/)?.[1] ?? '');
  const roles = role.split('\n');
  const address = [...block.matchAll(/fa-map-marker-alt"><\/i><\/span>\s*<span>([\s\S]*?)<\/span>/g)].map(m => clean(m[1])).join('\n');
  return {
    name: clean(block.match(/<h2>([\s\S]*?)<\/h2>/)[1]),
    designation: (roles.find(r => /Professor|Faculty|Dean|Head/.test(r)) ?? roles[0]).replace(/,?\s*(Department|Dept)\b.*$/, '').replace(/[,\s]+$/, '') || null,
    departments: [...block.matchAll(/yellow-tag"><a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map(m => ({ name: clean(m[2]), url: m[1] })),
    ...parseCabin(address),
  };
}

// ---------- 1. OpenStreetMap ----------
const query = `[out:json][timeout:90][bbox:${BBOX}];
(way(${CAMPUS_WAY});nwr[building];nwr[amenity];nwr[leisure];nwr[shop];nwr[natural~"^(rock|water)$"];nwr[highway];nwr[name][!boundary];);
out body geom;`;
const osmRes = await get('https://overpass-api.de/api/interpreter', { body: 'data=' + encodeURIComponent(query) });
const osm = JSON.parse(osmRes.text);
if (osm.remark) throw new Error('Overpass: ' + osm.remark);
const osmId = el => `${el.type}/${el.id}`;
const fromOsm = el => ({ source: OSM, sourceUrl: `https://www.openstreetmap.org/${osmId(el)}`, fetchedAt: osmRes.fetchedAt });
const campusWay = osm.elements.find(e => e.type === 'way' && e.id === CAMPUS_WAY);
if (!campusWay) throw new Error('Campus boundary way is missing from the OSM response');
const boundary = campusWay.geometry.map(p => [p.lon, p.lat]);
const onCampus = p => inRing(p, boundary);

const elements = osm.elements.filter(e => e.tags && e !== campusWay).map(el => {
  const polys = el.type === 'node' || el.tags.highway ? null : polygonsOf(el);
  const outer = polys?.length ? polys.map(p => p[0]).sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)))[0] : null;
  return { el, tags: el.tags, polys, center: el.type === 'node' ? [el.lon, el.lat] : outer && centroid(outer) };
}).filter(e => e.tags.highway || (e.center && onCampus(e.center)));

const buildings = elements.filter(e => e.polys && e.tags.building).map(({ el, tags, polys, center }) => ({
  id: osmId(el), name: OSM_NAME_FIX[tags.name] ?? tags.name ?? null, osmName: tags.name ?? null, osmBuilding: tags.building,
  category: tags.building === 'dormitory' ? 'hostels' : tags.building === 'university' && !tags.man_made ? 'academic'
    : tags.amenity === 'fast_food' || /^Dining Hall/.test(tags.name) || tags.cuisine ? 'dining' : tags.leisure === 'sports_centre' ? 'sports' : 'other',
  levels: +tags['building:levels'] || null, heightTag: parseFloat(tags.height) || null,
  areaM2: Math.round(polys.reduce((s, p) => s + p.reduce((t, r, i) => t + (i ? -1 : 1) * Math.abs(signedArea(r)), 0), 0)),
  center, parts: [], use: tags.man_made === 'storage_tank' ? 'Water storage tank' : tags.amenity === 'security_booth' ? 'Security booth' : null,
  geometry: polys.length > 1 ? { type: 'MultiPolygon', coordinates: polys } : { type: 'Polygon', coordinates: polys[0] },
  ...fromOsm(el),
}));
for (const b of buildings) if (CATEGORY_OF[b.name]) b.category = CATEGORY_OF[b.name];
const polysOf = b => b.geometry.type === 'Polygon' ? [b.geometry.coordinates] : b.geometry.coordinates;

// A point in a courtyard still belongs to the building around it, so only outer rings count.
function locate(point, limit = 0) {
  const ranked = buildings.map(b => ({
    b, area: b.areaM2,
    d: polysOf(b).some(p => inRing(point, p[0])) ? 0 : Math.min(...polysOf(b).map(p => edgeDistance(point, p[0]))),
  })).filter(x => x.d <= limit).sort((x, y) => x.d - y.d || x.area - y.area);
  if (!ranked.length) return null;
  const { b, d } = ranked[0];
  const courtyard = d === 0 && polysOf(b).some(p => p.slice(1).some(h => inRing(point, h)));
  return { b, match: d ? 'nearest footprint (inferred)' : courtyard ? 'inside courtyard' : 'inside footprint', distanceM: round(d, 1) };
}

// Blocks A-K and six hostels exist in OSM only as name nodes on shared footprints.
const partNodes = elements.filter(e => e.el.type === 'node' && (/^Block-[A-K]$/.test(e.tags.name) || /Bhavan$/.test(e.tags.name)));
for (const { el, tags, center } of partNodes) {
  const hit = locate(center);
  if (!hit) throw new Error(`${tags.name} is in no footprint`);
  const letter = tags.name.match(/^Block-(.)$/)?.[1] ?? null;
  hit.b.parts.push({ name: letter ? `Block ${letter}` : tags.name, letter, center, levels: +tags['building:levels'] || null, match: hit.match, ...fromOsm(el) });
}
for (const b of buildings) {
  b.parts.sort((x, y) => x.name.localeCompare(y.name));
  if (!b.name && b.parts.length) b.name = b.parts[0].letter
    ? `Blocks ${b.parts.map(p => p.letter).join(', ')}` : b.parts.map(p => p.name).join(', ');
}
const partByLetter = new Map(buildings.flatMap(b => b.parts.filter(p => p.letter).map(p => [p.letter, { b, p }])));

// ---------- 2. SWD campus map ----------
const swdRes = await get(SWD_URL);
const swdRaw = [];
let heading = null;
for (const m of swdRes.text.matchAll(/<h3[^>]*>(.*?)<\/h3>|<a href="(https:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
  if (m[1]) heading = clean(m[1]);
  else if (SWD_CATEGORY[heading]) swdRaw.push({ label: clean(m[3]), link: m[2], heading });
}
if (swdRaw.length < 60) throw new Error(`Only ${swdRaw.length} places parsed from the SWD map; its layout probably changed`);
const redirects = new Map(await pool([...new Set(swdRaw.map(s => s.link))], async link => [link, await get(link, { locationOnly: true })], 3));

const areas = elements.filter(e => e.polys && (/^(pitch|practice_pitch|track|swimming_pool)$/.test(e.tags.leisure) || e.tags.natural === 'water'))
  .map(({ el, tags, polys, center }) => ({
    id: osmId(el), name: tags.name ?? null, kind: tags.natural === 'water' || tags.leisure === 'swimming_pool' ? 'water' : tags.leisure === 'track' ? 'track' : 'pitch',
    sport: tags.sport ?? null, center,
    geometry: polys.length > 1 ? { type: 'MultiPolygon', coordinates: polys } : { type: 'Polygon', coordinates: polys[0] }, ...fromOsm(el),
  }));

const places = [], usedOsm = new Set(), partNames = new Set(partNodes.map(e => osmId(e.el)));
const warnings = [];
for (const { label, link, heading } of swdRaw) {
  const { text: target, fetchedAt } = redirects.get(link);
  const url = decodeURIComponent(target);
  const pinned = url.match(/!3d(-?[\d.]+)!4d(-?[\d.]+)/), searched = url.match(/\/search\/(-?[\d.]+),\s*\+?(-?[\d.]+)/);
  const at = pinned ?? searched;
  const pin = at && [+at[2], +at[1]];
  const place = {
    id: 'swd/' + label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    name: label, category: CATEGORY_OF[label] ?? SWD_CATEGORY[heading], group: heading, room: null, block: null,
    center: pin, officialPin: pin, pinKind: pinned ? 'Google Maps place linked by SWD' : 'coordinate linked by SWD',
    buildingId: null, match: 'marker only', distanceM: null, isBuilding: false, partOf: null,
    source: SWD, sourceUrl: SWD_URL, linkUrl: link, fetchedAt,
  };
  if (!pin) { warnings.push(`${label}: no coordinate in its map link`); continue; }
  if (!onCampus(pin)) warnings.push(`${label}: pin lies outside the campus boundary`);

  const letters = label.match(/^([A-K](?: \+ [A-K])*) Block$/)?.[1].split(' + ');
  const office = label.match(/^(.*?) \(([A-K]) Block - \2 (\d{3})\)$/);
  const key = SAME_AS[label] ?? label;
  const isSame = e => e.tags.name === key || osmId(e.el) === key || (SPORT_OF[label] && e.tags.sport === SPORT_OF[label] && metres(e.center, pin) < 40);
  const twins = letters || office ? [] : elements.filter(e => e.center && isSame(e)).sort((a, b) => metres(a.center, pin) - metres(b.center, pin));
  const twin = twins[0];

  if (letters) {
    const { b, p } = partByLetter.get(letters[0]);
    Object.assign(place, { buildingId: b.id, match: 'block name', isBuilding: true, partOf: letters.map(l => `Block ${l}`), center: p.center,
      distanceM: Math.round(Math.min(...letters.map(l => metres(pin, partByLetter.get(l).p.center)))) });
  } else if (office) {
    const { b, p } = partByLetter.get(office[2]);
    Object.assign(place, { name: office[1], buildingId: b.id, block: office[2], room: `${office[2]} ${office[3]}`, center: p.center, match: 'block in label', distanceM: Math.round(metres(pin, p.center)) });
  } else if (twin) {
    const id = osmId(twin.el);
    twins.forEach(t => (label in SPORT_OF || t === twin) && usedOsm.add(osmId(t.el)));
    Object.assign(place, { center: twin.center, distanceM: Math.round(metres(pin, twin.center)), alsoSource: OSM, alsoSourceUrl: `https://www.openstreetmap.org/${id}` });
    const own = buildings.find(b => b.id === id);
    const part = partNames.has(id) && buildings.find(b => b.parts.some(p => p.name === label));
    if (own) {
      Object.assign(place, { buildingId: id, match: 'same name in OSM', isBuilding: true });
      own.name = label; own.category = place.category;
    } else if (part) Object.assign(place, { buildingId: part.id, match: 'same name in OSM', isBuilding: true, partOf: [label] });
    else Object.assign(place, { buildingId: locate(twin.center)?.b.id ?? null, match: 'same name in OSM' });
  } else {
    // Food stalls stand side by side, so "nearest building" would name the wrong stall.
    const open = OUTDOOR.has(label) || /^(Sports|Mess)/.test(heading);
    const hit = locate(pin, open ? 0 : NEAREST_LIMIT_M);
    if (hit) {
      Object.assign(place, { buildingId: hit.b.id, match: hit.match, distanceM: hit.distanceM });
      if (heading === 'Faculty Quarters' && !hit.b.name) {
        Object.assign(hit.b, { name: label, nameInferred: hit.distanceM > 0 });
        Object.assign(place, { isBuilding: true, center: hit.b.center });
      }
    }
  }
  places.push(place);
}

// OSM features that the SWD map does not list
const TYPE_LABEL = { parking: 'Parking', stage: 'Open-air stage', fountain: 'Fountain' };
for (const { el, tags, center } of elements) {
  const id = osmId(el);
  if (!center && !tags.highway) continue;
  const point = center ?? (tags.highway === 'bus_stop' && [el.lon, el.lat]);
  if (!point || !onCampus(point) || usedOsm.has(id) || partNames.has(id) || (tags.building && el.type !== 'node')) continue;
  const pitch = /^(pitch|practice_pitch)$/.test(tags.leisure) && tags.sport;
  const name = tags.highway === 'bus_stop' ? `Bus stop: ${tags.name}` : tags.name
    ?? TYPE_LABEL[tags.amenity] ?? (pitch ? `${tags.sport.split(';').map(s => s.replace('_', ' ')).join(' / ').replace(/^./, c => c.toUpperCase())} pitch` : null);
  if (!name || places.some(p => p.alsoSourceUrl?.endsWith('/' + id))) continue;
  const hit = locate(point);
  places.push({
    id, name, unnamed: !tags.name, category: CATEGORY_OF[name] ?? (tags.leisure && !/park|seating/.test(tags.leisure) ? 'sports' : tags.amenity === 'fast_food' || tags.shop === 'food' ? 'dining' : 'other'),
    group: 'OpenStreetMap only', room: null, block: null, center: point, officialPin: null, pinKind: null,
    buildingId: hit?.b.id ?? null, match: hit?.match ?? 'marker only', distanceM: null, isBuilding: false, partOf: null, ...fromOsm(el),
  });
}

// ---------- heights ----------
for (const b of buildings) {
  const levels = b.levels ?? (Math.max(0, ...b.parts.map(p => p.levels ?? 0)) || null);
  if (b.heightTag) Object.assign(b, { height: b.heightTag, heightEstimated: false, heightNote: 'OSM height tag' });
  else if (levels) {
    const tagged = b.parts.filter(p => p.levels).map(p => `${p.name}: ${p.levels}`);
    Object.assign(b, { levels, height: levels * M_PER_LEVEL, heightEstimated: false,
      heightNote: `Derived from ${levels} OSM levels x ${M_PER_LEVEL} m` + (tagged.length ? ` (levels by part: ${tagged.join(', ')}; the shared footprint is drawn at the tallest)` : '') });
  } else {
    const height = b.areaM2 < 60 || /kiosk|guardhouse/.test(b.osmBuilding) ? 3.5 : b.use ? 7 : { dormitory: 14, university: 10.5 }[b.osmBuilding] ?? 7;
    Object.assign(b, { height, heightEstimated: true, heightNote: `Height estimated: default for "${b.osmBuilding}", OSM has no height or levels` });
  }
  delete b.heightTag;
}

// ---------- 3. Official pages: rooms and faculty ----------
const rooms = [];
for (const [kind, name, path, pattern] of ROOM_PAGES) {
  const { text, fetchedAt } = await get(SITE + path);
  const m = clean(text.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').match(pattern);
  if (!m) { warnings.push(`${name}: the official page no longer states a room, so it was dropped`); continue; }
  const { b, p } = partByLetter.get(m[1]);
  rooms.push({ id: `room/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${m[1]}${m[2]}`.toLowerCase(), kind, name, room: m[2] ? `${m[1]} ${m[2]}` : null, block: m[1],
    buildingId: b.id, center: p.center, stated: m[0], source: PAGE, sourceUrl: SITE + path, fetchedAt });
}

const index = await get(`${SITE}/sitemap_index.xml`);
const sitemaps = [...index.text.matchAll(/<loc>([^<]*\/post-sitemap\d*\.xml)<\/loc>/g)].map(m => m[1]);
const profileUrls = [...new Set((await pool(sitemaps, u => get(u))).flatMap(r => [...r.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1])))]
  .filter(u => /\/hyderabad\/[^/]+\/?$/i.test(u));
const failed = [], otherPages = [], ambiguous = [], departmentUrl = new Map();
const bareName = p => p.name.replace(/^(Prof|Dr|Mr|Ms|Mrs)\.? /, ''), byName = (a, b) => bareName(a).localeCompare(bareName(b));
const professors = (await pool(profileUrls, async url => {
  let res;
  try { res = await get(url); } catch (err) { failed.push(`${url} (${err.message})`); return null; }
  const p = parseProfile(res.text);
  if (!p) { otherPages.push(url); return null; }
  for (const d of p.departments) departmentUrl.set(d.name, d.url);
  if (p.ambiguous) ambiguous.push(p.name);
  return { id: url.replace(/\/$/, '').split('/').pop(), name: p.name, designation: p.designation, departments: p.departments.map(d => d.name),
    cabin: p.cabin, cabinRaw: p.cabinRaw, block: p.block, buildingId: p.block ? partByLetter.get(p.block).b.id : null,
    source: FACULTY, sourceUrl: url, fetchedAt: res.fetchedAt };
})).filter(Boolean).sort(byName);
const departments = [...departmentUrl].map(([name, url]) => {
  const { sourceUrl, fetchedAt } = professors.find(p => p.departments.includes(name));
  return { name, url, source: PAGE, sourceUrl, fetchedAt };
}).sort((a, b) => a.name.localeCompare(b.name));
if (professors.length < 200) throw new Error(`Only ${professors.length} faculty profiles parsed; the site layout probably changed`);

// ---------- Cabins read by hand from a signed-in page; delete data/findmyprof.json for a public-only map ----------
const LOGIN_FILE = join(ROOT, 'data', 'findmyprof.json'), publicCount = professors.length, publicCabins = professors.filter(p => p.cabin).length;
const squash = cabin => cabin.replace(/\W/g, '');
for (const { id, name, department, cabin, official, ...from } of existsSync(LOGIN_FILE) ? JSON.parse(readFileSync(LOGIN_FILE, 'utf8')) : []) {
  let p = professors.find(x => x.id === id);
  if (!p && official) { console.warn(`${name}: official profile ${id} is gone, cabin skipped`); continue; }
  if (!p) professors.push(p = { id, name, designation: null, departments: [department], cabin: null, cabinRaw: null, block: null, buildingId: null, loginOnly: true, ...from });
  if (p.cabin) { if (squash(p.cabin) !== squash(cabin)) p.otherCabin = { cabin, ...from }; continue; }
  Object.assign(p, { cabin, block: cabin[0], buildingId: partByLetter.get(cabin[0]).b.id, cabinFrom: from });
}
professors.sort(byName);

// ---------- 4. Walkable paths, clipped to the campus ----------
const paths = [];
for (const { el, tags } of elements) {
  if (el.type !== 'way' || !WALKABLE.has(tags.highway) || tags.access === 'no' || tags.foot === 'no') continue;
  const pts = el.geometry.map(p => [p.lon, p.lat]), inside = pts.map(onCampus);
  let run = null;
  const flush = () => { if (run) paths.push({ id: `way/${el.id}${run.from ? '#' + run.from : ''}`, highway: tags.highway, name: tags.name ?? null, access: tags.access ?? null, nodes: run.nodes, coords: run.coords, ...fromOsm(el) }); run = null; };
  for (let i = 1; i < pts.length; i++) {
    if (!inside[i - 1] && !inside[i]) { flush(); continue; } // keep the one segment that crosses the gate line
    run ??= { from: i - 1, nodes: [el.nodes[i - 1]], coords: [pts[i - 1]] };
    run.nodes.push(el.nodes[i]); run.coords.push(pts[i]);
  }
  flush();
}

// ---------- write ----------
const campus = {
  campus: { id: osmId(campusWay), name: campusWay.tags.name, boundary, metresPerLevel: M_PER_LEVEL, nearestLimitM: NEAREST_LIMIT_M, ...fromOsm(campusWay) },
  departments, buildings, places, rooms, areas,
};
const files = { campus: ['CAMPUS_DATA', campus], paths: ['CAMPUS_PATHS', paths], professors: ['CAMPUS_PROFESSORS', professors] };
for (const [file, [global, data]] of Object.entries(files)) {
  writeFileSync(join(ROOT, 'data', `${file}.json`), JSON.stringify(data, null, 1) + '\n');
  writeFileSync(join(ROOT, 'data', `${file}.js`), `window.${global} = ${JSON.stringify(data)};\n`);
}
// ---------- data-gaps.md ----------
const Router = createRequire(import.meta.url)('../js/router.js');
const graph = Router.buildGraph(paths);
const lines = (items, text) => items.length ? items.map(x => `- ${text(x)}`).join('\n') : '- None';
const osmLink = b => `[${b.id}](https://www.openstreetmap.org/${b.id})`;
const title = b => b.name ?? b.use ?? 'Unnamed building';
const estimated = buildings.filter(b => b.heightEstimated), derived = buildings.filter(b => !b.heightEstimated && b.levels), unnamed = buildings.filter(b => !b.name);
const noCabin = professors.filter(p => !p.cabin);
const loginCabins = professors.filter(p => p.cabinFrom), loginOnly = professors.filter(p => p.loginOnly), conflicts = professors.filter(p => p.otherCabin);
const markerOnly = places.filter(p => p.match === 'marker only'), inferred = places.filter(p => p.match.includes('inferred')), far = places.filter(p => p.officialPin && p.distanceM > 40);
const ringOf = b => (b.geometry.type === 'Polygon' ? [b.geometry.coordinates] : b.geometry.coordinates).flatMap(poly => poly[0]);
const gapOf = pts => { const r = Router.route(graph, pts, ringOf(buildings.find(b => b.name === 'Mess 1'))); return r.ok ? r.gapFrom : Infinity; };
const areaOf = p => areas.find(a => a.id === p.id || p.alsoSourceUrl?.endsWith('/' + a.id));
const reach = [...buildings.map(b => [title(b), gapOf(ringOf(b))]), ...places.filter(p => !p.isBuilding).map(p => [p.name, gapOf(areaOf(p) ? ringOf(areaOf(p)) : [p.center])])].filter(x => x[1] > 25).sort((a, b) => b[1] - a[1]);
const byDept = campus.departments.map(d => { const all = professors.filter(p => p.departments.includes(d.name)); return `| ${d.name} | ${all.length} | ${all.filter(p => p.cabin).length} |`; });

writeFileSync(join(ROOT, 'data-gaps.md'), `# Data gaps

Written by \`scripts/fetch-data.mjs\` from the data it fetched. Do not edit this file by hand: the next refresh replaces it.
Last run: ${new Date().toISOString().slice(0, 10)}.

## Not used

- **Facade textures: not available.** None of the sources used here provides photo textures, so the map uses plain material shading.

## Heights

${estimated.length} of ${buildings.length} buildings have neither \`height\` nor \`building:levels\` in OpenStreetMap. Each has \`heightEstimated: true\` in the data and "height estimated" in the app. The defaults are assumptions: dormitory 14 m, university 10.5 m, kiosk, guardhouse or footprint under 60 m² 3.5 m, everything else 7 m.

${lines(estimated.filter(b => b.name || b.use), b => `${title(b)}: ${b.height} m (${osmLink(b)})`)}
- ${estimated.filter(b => !b.name && !b.use).length} unnamed buildings

The other ${derived.length} heights are levels multiplied by ${M_PER_LEVEL} m. They are derived, not measured:

${lines(derived, b => `${title(b)}: ${b.height} m. ${b.heightNote}`)}

## Buildings without a name

${unnamed.length} buildings have no name in OpenStreetMap or on the official map. They are drawn and clickable, but not searchable.

${lines(unnamed, b => `${osmLink(b)}${b.use ? `, ${b.use.toLowerCase()} by its OSM tags` : ''}`)}

## Blocks and hostels that share one footprint

OpenStreetMap draws these as a single outline with a name point for each part. The app highlights the whole outline and says so.

${lines(buildings.filter(b => b.parts.length > 1), b => `${b.parts.map(p => p.name).join(', ')} (${osmLink(b)})`)}

## Places from the official map

${places.filter(p => p.officialPin).length} places come from the SWD campus map and ${places.filter(p => !p.officialPin).length} more only from OpenStreetMap.

Shown as a point, because no mapped footprint contains or matches them (${markerOnly.length}):

${lines(markerOnly, p => `${p.name}${p.officialPin ? '' : ' (OpenStreetMap only)'}`)}

Building inferred, because the official pin is up to ${NEAREST_LIMIT_M} m outside the footprint (${inferred.length}):

${lines(inferred, p => `${p.name}: ${p.distanceM} m from ${title(buildings.find(b => b.id === p.buildingId))}`)}

Official pin more than 40 m from the OpenStreetMap position. The map uses the OpenStreetMap position (${far.length}):

${lines(far, p => `${p.name}: ${p.distanceM} m`)}

Parsing notes:

${lines(warnings, w => w)}

## Labs, offices and departments

- Only labs that an official page places in a building are listed: ${rooms.filter(r => r.kind === 'lab').length} with a stated room, plus the labs on the SWD map. Other lab pages, such as Dynamics and Vibration, IC Engines and Material Testing, give no room, so those labs are missing from the building panels.
- The EEE office is left out because its page can be read as an office or a lab address.
- No source says which building a department occupies. The app shows "Departments with faculty cabins here", which is derived from the listed cabins and is incomplete for the same reason they are.

## Professors

- ${publicCount} public profiles were read. ${publicCabins} of them state a cabin.
- **Cabins from a login-restricted page: ${loginCabins.length}.** They come from https://findmyprofbphc.vercel.app/professors, which is limited to \`@hyderabad.bits-pilani.ac.in\` accounts. An account holder signed in on 2026-12-26 and the list was read from the page; the app's backend was not called. The app names Find My Prof under "Data sources" and in the faculty lists. To build a map only from public pages, delete \`data/findmyprof.json\` and run this script again.
- The refresh does not update those cabins. It reuses \`data/findmyprof.json\` as saved.
- Names were matched between the two sources by spelling and department, and the inexact ones by eye. A wrong match is possible.
- ${loginOnly.length} professors are only on Find My Prof, with no profile found on the public site: ${loginOnly.map(p => p.name).join(', ') || 'none'}.
- The two sources give different cabins for ${conflicts.length} people. The app shows the official one first and the other beside it: ${conflicts.map(p => p.name).join(', ') || 'none'}.
- ${professors.length - noCabin.length} of ${professors.length} professors now have a cabin, linked to a building through the block letter. **${noCabin.length} have none in either source.** They are searchable and show "Cabin not listed". No building is guessed for them.
- The directory page suggests about 330 people, but it loads its list through an endpoint that robots.txt disallows. Profiles were found through the public sitemap instead, so roughly 20 people may be missing.
- Profiles that failed to load: ${failed.length}. Profiles whose cabin text was ambiguous and dropped: ${ambiguous.length ? ambiguous.join(', ') : 'none'}.

| Department | Profiles | With cabin |
| --- | --- | --- |
${byDept.join('\n')}

<details><summary>Professors without a cabin (${noCabin.length})</summary>

${lines(noCabin, p => `${p.name}, ${p.departments.join(', ')}`)}

</details>

## Walking paths

- The network has ${graph.nodes.length} nodes, ${graph.edges.length} edges and ${graph.components} separate components. Small components are paths that OpenStreetMap does not connect to the rest.
- Tracks are left out. Ways tagged \`access=private\` are kept, because the campus itself is private. Whether each one is open to you is not known.
- A place farther than ${Router.SNAP_LIMIT_M} m from a mapped path gets "No path data" and no line.
- The last stretch between a building and the nearest path is not mapped. The app states its length. Places where it is over 25 m (${reach.length}):

${lines(reach, ([name, gap]) => `${name}: ${Number.isFinite(gap) ? `${Math.round(gap)} m` : 'no route'}`)}

## Illustrative, not surveyed

- Street lights: OpenStreetMap has no lamps here. The app places one every 35 m along service roads.
- Window glow: lit panes are generated per storey. They do not show real windows.
- Shadows are projected from the real sun position onto flat ground. Terrain and trees are ignored.
`);

console.log({ buildings: buildings.length, named: buildings.filter(b => b.name).length, places: places.length, rooms: rooms.length,
  professors: professors.length, withCabin: professors.filter(p => p.cabin).length, paths: paths.length, warnings, failed, otherPages: otherPages.length, ambiguous });

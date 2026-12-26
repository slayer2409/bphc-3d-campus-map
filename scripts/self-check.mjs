#!/usr/bin/env node
// Checks the generated data and the router. No dependencies: node scripts/self-check.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const read = file => readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8');
const data = {};
for (const [file, global] of Object.entries({ campus: 'CAMPUS_DATA', paths: 'CAMPUS_PATHS', professors: 'CAMPUS_PROFESSORS' })) {
  data[file] = JSON.parse(read(`${file}.json`));
  const window = {};
  new Function('window', read(`${file}.js`))(window);
  assert.deepEqual(window[global], data[file], `${file}.js differs from ${file}.json`);
}
const { campus, departments, buildings, places, rooms, areas } = data.campus;

const records = [campus, ...departments, ...buildings, ...buildings.flatMap(b => b.parts), ...places, ...rooms, ...areas, ...data.paths, ...data.professors, ...data.professors.flatMap(p => [p.cabinFrom, p.otherCabin].filter(Boolean))];
for (const r of records) {
  assert(r.source && /^https:\/\//.test(r.sourceUrl) && !Number.isNaN(Date.parse(r.fetchedAt)), `No source on ${r.id ?? r.name}`);
}

const ids = new Map(buildings.map(b => [b.id, b]));
for (const list of [buildings, places, rooms, areas, data.paths, data.professors]) assert.equal(new Set(list.map(x => x.id)).size, list.length, 'Duplicate id');
for (const x of [...places, ...rooms, ...data.professors]) assert(!x.buildingId || ids.has(x.buildingId), `Unknown building on ${x.name}`);

for (const b of buildings) {
  assert(b.height > 0 && b.heightNote, `No height on ${b.id}`);
  assert.equal(b.heightEstimated, !b.levels && b.heightNote !== 'OSM height tag', `Wrong estimate flag on ${b.id}`);
  if (b.heightEstimated) assert.match(b.heightNote, /estimated/);
}

for (const p of data.professors) {
  assert.equal(Boolean(p.cabin), Boolean(p.buildingId), `Cabin without building, or the reverse: ${p.name}`);
  if (!p.cabin) continue;
  assert(Boolean(p.cabinRaw) !== Boolean(p.cabinFrom), `Cabin source unclear: ${p.name}`);
  if (p.otherCabin) assert(p.cabinRaw && p.otherCabin.cabin !== p.cabin, `False conflict: ${p.name}`);
  assert.match(p.cabin, /^[A-K] \d{3}[A-Z]?(-?\w+|\/\w+)?( & [A-K] \d{3})?$/, `Odd cabin on ${p.name}: ${p.cabin}`);
  assert(ids.get(p.buildingId).parts.some(q => q.letter === p.block), `Block ${p.block} is not in ${p.buildingId}`);
}
const Router = require('../js/router.js');
const graph = Router.buildGraph(data.paths);
const outline = name => {
  const g = buildings.find(b => b.name === name).geometry;
  return (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flatMap(poly => poly[0]);
};
const from = outline('Valmiki Bhavan'), to = outline('Mess 1');
const there = Router.route(graph, from, to), back = Router.route(graph, to, from);
const straight = Router.metres(there.coords[0], there.coords.at(-1));
assert(there.ok && there.distance >= straight && there.distance < 5 * straight, 'Route length is not plausible');
assert(Math.abs(there.distance - back.distance) < 0.01, 'Route differs by direction');
const drawn = there.coords.slice(1).reduce((sum, p, i) => sum + Router.metres(there.coords[i], p), 0);
assert(Math.abs(drawn - there.distance) < 0.01, 'Drawn line and stated distance differ');

// Small square with a known answer, plus an island that nothing connects to
const at = (x, y) => [78.57 + x * 1e-3, 17.54 + y * 1e-3];
const toy = Router.buildGraph([
  { highway: 'footway', nodes: [1, 2, 3], coords: [at(0, 0), at(1, 0), at(1, 1)] },
  { highway: 'steps', nodes: [1, 4, 3], coords: [at(0, 0), at(0, 5), at(1, 1)] },
  { highway: 'footway', nodes: [8, 9], coords: [at(20, 0), at(21, 0)] },
]);
const short = Router.route(toy, [at(0, 0)], [at(1, 1)]);
assert(short.ok && !short.steps && Math.abs(short.distance - Router.metres(at(0, 0), at(1, 0)) - Router.metres(at(1, 0), at(1, 1))) < 0.01, 'Dijkstra did not take the short side');
assert.equal(Router.route(toy, [at(0, 0)], [at(20, 0)]).reason, 'disconnected');
assert.equal(Router.route(toy, [at(0, -9)], [at(1, 1)]).reason, 'from-too-far');
assert.equal(Router.route(toy, [at(0, 0)], [at(9, 9)]).reason, 'to-too-far');

const { sunPosition } = require('../js/scene.js');
const noon = sunPosition(new Date('2026-06-21T12:16:00+05:30'), 78.57, 17.54), midnight = sunPosition(new Date('2026-06-21T00:16:00+05:30'), 78.57, 17.54);
assert(noon.altitude > 83.5 && noon.altitude < 84.5 && midnight.altitude < -40, 'Sun position is off'); // 90 - (23.44 - 17.54) = 84.1

console.log(`Pass: ${records.length} sourced records, ${buildings.length} buildings (${buildings.filter(b => b.heightEstimated).length} estimated heights), ${places.length} places, ${data.professors.length} professors (${data.professors.filter(p => p.cabin).length} with a cabin, ${data.professors.filter(p => p.cabinFrom).length} of them from Find My Prof), router and sun checks.`);

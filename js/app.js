(function () {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const loading = $('#loading');
  const fail = (title, text) => { loading.classList.remove('done'); loading.innerHTML = `<div class="loading-card" role="alert"><h2>${esc(title)}</h2><p>${esc(text)}</p></div>`; };

  if (!window.CAMPUS_DATA || !window.CAMPUS_PATHS || !window.CAMPUS_PROFESSORS) return fail('Campus data is missing', 'The files in data/ did not load. Keep index.html next to the css, js and data folders.');
  if (!window.maplibregl) return fail('The map library did not load', 'MapLibre comes from cdn.jsdelivr.net. Check your internet connection, then reload this page.');
  const probe = document.createElement('canvas');
  if (!probe.getContext('webgl2') && !probe.getContext('webgl')) return fail('WebGL is unavailable', 'This 3D map needs WebGL. Turn on hardware acceleration in your browser settings, or try another browser.');

  const { campus, buildings, places, rooms, areas, departments } = window.CAMPUS_DATA;
  const paths = window.CAMPUS_PATHS, professors = window.CAMPUS_PROFESSORS;
  const graph = CampusRouter.buildGraph(paths);
  const { polygons } = CampusScene;
  const CATEGORIES = { academic: 'Academic', hostels: 'Hostels', dining: 'Dining', sports: 'Sports', admin: 'Admin', other: 'Other' };
  const COLORS = {
    morning: { academic: '#ffb79c', hostels: '#acd9f7', dining: '#ffd883', sports: '#a9e6bf', admin: '#d9c0f2', other: '#fff6e6' },
    night: { academic: '#6e4a45', hostels: '#3f566c', dining: '#6b5a3b', sports: '#3d6152', admin: '#574a70', other: '#4a4f5e' },
  };
  const DOTS = { academic: '#c4553a', hostels: '#3d7ea6', dining: '#d99a2b', sports: '#4b9a68', admin: '#8a62a8', other: '#a59c8d' };
  // Fixed clock times per mode; the sun itself is computed for today's date.
  const CLOCK = { morning: '08:30', night: '21:00' };
  const mobile = matchMedia('(max-width: 767px)');
  const state = { mode: 'morning', is3d: true, filters: new Set(), selected: null, from: null, to: null };

  // ---------- one flat list of everything a person can search for ----------
  const byId = new Map(buildings.map(b => [b.id, b]));
  const areaById = new Map(areas.map(a => [a.id, a]));
  const outline = g => polygons(g).flatMap(p => p[0]);
  const titleOf = b => b.name ?? b.use ?? 'Unnamed building';
  for (const b of buildings) {
    const inside = [...places.filter(p => p.buildingId === b.id && !p.isBuilding), ...rooms.filter(r => r.buildingId === b.id && r.kind === 'office').map(() => ({ category: 'admin' }))];
    b.cats = `|${[...new Set([b.category, ...inside.map(p => p.category)])].join('|')}|`;
  }
  const entries = [], byKey = new Map();
  const add = e => { e.hay = normal([e.title, e.sub, e.extra].join(' ')); entries.push(e); byKey.set(e.key, e); return e; };
  function normal(s) { return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\b([a-k])[ -]?(\d{3}[a-z]?)\b/g, '$1$2 $1 $2').replace(/[^a-z0-9]+/g, ' ').trim(); }

  for (const b of buildings) add({ key: b.id, kind: 'Building', title: titleOf(b), sub: CATEGORIES[b.category], category: b.category, data: b, building: b, center: b.center, points: outline(b.geometry), extra: b.osmName, hidden: !b.name || b.parts.length > 1 && !b.osmName });
  for (const b of buildings) for (const p of b.parts) add({ key: `${b.id}/${p.name}`, kind: p.letter ? 'Block' : 'Hostel', title: p.name, sub: b.osmName ?? 'Shares one mapped footprint', category: b.category, data: p, building: b, center: p.center, points: [p.center], extra: p.letter ? `${p.letter} block` : '' });
  const partEntry = (b, letter) => byKey.get(`${b.id}/Block ${letter}`);
  for (const p of places) if (!p.isBuilding) {
    const area = areaById.get(p.alsoSourceUrl?.split('.org/')[1] ?? p.id);
    add({ key: p.id, kind: p.group === 'Administrative' ? 'Office' : 'Place', title: p.name, sub: [p.room, p.buildingId && titleOf(byId.get(p.buildingId))].filter(Boolean).join(', ') || CATEGORIES[p.category], category: p.category, data: p, building: byId.get(p.buildingId), center: p.center, points: area ? outline(area.geometry) : [p.center], extra: `${p.group} ${CATEGORIES[p.category]}`, hidden: p.unnamed && p.category === 'other' });
  }
  for (const r of rooms) add({ key: r.id, kind: r.kind === 'lab' ? 'Lab' : 'Office', title: r.name, sub: r.room ? `Room ${r.room}` : `Block ${r.block}`, category: r.kind === 'lab' ? 'academic' : 'admin', data: r, building: byId.get(r.buildingId), center: r.center, points: [r.center] });
  for (const d of departments) add({ key: `dept/${d.name}`, kind: 'Department', title: d.name, sub: `${professors.filter(p => p.departments.includes(d.name)).length} faculty listed`, data: d });
  for (const p of professors) {
    const b = byId.get(p.buildingId), part = b && partEntry(b, p.block);
    add({ key: `prof/${p.id}`, kind: 'Professor', title: p.name, sub: [p.cabin ? `Cabin ${p.cabin}` : 'Cabin not listed', p.departments.join(', ')].join(', '), category: 'academic', data: p, building: b, center: part?.center, points: part?.points });
  }
  const isLab = e => e.kind === 'Lab' || e.kind === 'Place' && /\blab\b/i.test(e.title);

  function find(query, usable = () => true) {
    const words = normal(query).split(' ').filter(Boolean);
    if (!words.length) return [];
    const score = e => {
      const title = normal(e.title);
      if (!words.every(w => ` ${e.hay}`.includes(` ${w}`) || w.length > 2 && e.hay.includes(w))) return 0;
      const hits = test => words.filter(test).length;
      return (title === words.join(' ') ? 20 : 0) + (title.startsWith(words[0]) ? 4 : 0) + hits(w => ` ${title}`.includes(` ${w}`)) * 3
        + hits(w => ` ${e.hay} `.includes(` ${w} `)) * 2 + (e.kind === 'Professor' ? 0 : 1);
    };
    return entries.filter(e => !e.hidden && usable(e)).map(e => [score(e), e]).filter(x => x[0]).sort((a, b) => b[0] - a[0] || a[1].title.localeCompare(b[1].title)).slice(0, 12).map(x => x[1]);
  }

  // ---------- map ----------
  const bounds = buildings.filter(b => b.category !== 'other' || b.name).reduce((bb, b) => outline(b.geometry).reduce((x, p) => x.extend(p), bb), new maplibregl.LngLatBounds());
  const collection = features => ({ type: 'FeatureCollection', features });
  const source = (features, extra) => ({ type: 'geojson', data: collection(features), ...extra });
  const point = (e, properties) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: e.center }, properties: { key: e.key, name: e.title, cats: `|${e.category}|`, category: e.category, ...properties } });
  const metresWide = m => ['interpolate', ['exponential', 2], ['zoom'], 14, m * 2 ** 14 / 74600, 20, m * 2 ** 20 / 74600]; // screen px per metre at 17.5 N with 512 px tiles
  const labelled = entries.filter(e => !e.hidden && (e.kind === 'Block' || e.kind === 'Hostel' || e.kind === 'Building'));
  const font = ['Helvetica Neue', 'Arial', 'sans-serif'];

  let map;
  try {
    map = new maplibregl.Map({
      container: 'map', attributionControl: false, maxPitch: 75, minZoom: 13.5, maxZoom: 20.5, bounds,
      maxBounds: [[78.545, 17.522], [78.602, 17.565]], canvasContextAttributes: { antialias: true },
      style: {
        version: 8,
        sources: {
          imagery: { type: 'raster', tileSize: 256, maxzoom: 19, tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'] },
          mask: source([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[78.4, 17.4], [78.75, 17.4], [78.75, 17.7], [78.4, 17.7], [78.4, 17.4]], campus.boundary] } }]),
          areas: source(areas.map(a => ({ type: 'Feature', properties: { kind: a.kind }, geometry: a.geometry }))),
          paths: source(paths.map(p => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: p.coords } }))),
          shadows: source([], { tolerance: 0 }),
          windows: source(CampusScene.windows(buildings, campus.metresPerLevel), { tolerance: 0, maxzoom: 17 }),
          lamps: source(CampusScene.lamps(paths).map(c => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } }))),
          buildings: source(buildings.map(b => ({ type: 'Feature', properties: { id: b.id, cats: b.cats, category: b.category, height: b.height }, geometry: b.geometry })), { promoteId: 'id', tolerance: 0 }),
          route: source([]),
          labels: source([...labelled.map(e => point(e, { rank: 1, sort: e.kind === 'Building' ? -e.data.areaM2 : -1e6 })), ...entries.filter(e => e.kind === 'Place' && !e.hidden).map(e => point(e, { rank: 2 }))]),
        },
        layers: [
          { id: 'ground', type: 'background', paint: { 'background-color': '#39443a' } },
          { id: 'imagery', type: 'raster', source: 'imagery', paint: { 'raster-fade-duration': 150 } },
          { id: 'mask', type: 'fill', source: 'mask', paint: { 'fill-color': '#10150f', 'fill-opacity': 0.4 } },
          { id: 'boundary', type: 'line', source: 'mask', paint: { 'line-color': '#fff3d6', 'line-width': 1.5, 'line-opacity': 0.7, 'line-dasharray': [3, 2] } },
          { id: 'areas', type: 'fill', source: 'areas', paint: { 'fill-color': ['match', ['get', 'kind'], 'water', '#4d9fbd', 'track', '#b9694a', '#5fa56c'], 'fill-opacity': 0.55 } },
          { id: 'paths', type: 'line', source: 'paths', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#fff6e0', 'line-width': metresWide(1.6), 'line-opacity': 0.5 } },
          { id: 'footprints', type: 'line', source: 'buildings', paint: { 'line-color': '#fff6e0', 'line-width': 1, 'line-opacity': 0.55 } },
          { id: 'lamp-glow', type: 'circle', source: 'lamps', layout: { visibility: 'none' }, paint: { 'circle-radius': metresWide(13), 'circle-color': '#ffb554', 'circle-blur': 1, 'circle-opacity': 0.55, 'circle-pitch-alignment': 'map' } },
          { id: 'buildings-flat', type: 'fill', source: 'buildings', layout: { visibility: 'none' }, paint: { 'fill-opacity': 0.85 } },
          { id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1a1410', 'line-width': 10, 'line-opacity': 0.8 } },
          { id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffd23f', 'line-width': 6 } },
          { id: 'shadows', type: 'fill-extrusion', source: 'shadows', paint: { 'fill-extrusion-color': '#0d1420', 'fill-extrusion-height': 0.15, 'fill-extrusion-opacity': 0.62 } },
          { id: 'buildings', type: 'fill-extrusion', source: 'buildings', paint: { 'fill-extrusion-height': ['get', 'height'] } },
          { id: 'windows', type: 'fill-extrusion', source: 'windows', layout: { visibility: 'none' }, paint: { 'fill-extrusion-color': '#ffc766', 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-vertical-gradient': false } },
          { id: 'lamp-core', type: 'circle', source: 'lamps', layout: { visibility: 'none' }, minzoom: 15.5, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 1.2, 19, 3.5], 'circle-color': '#ffe9bd' } },
          { id: 'place-dots', type: 'circle', source: 'labels', filter: ['==', ['get', 'rank'], 2], minzoom: 15.2, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 3, 18, 6], 'circle-color': ['match', ['get', 'category'], ...Object.entries(DOTS).flat(), DOTS.other], 'circle-stroke-width': 1.5, 'circle-stroke-color': '#fff' } },
          { id: 'place-names', type: 'symbol', source: 'labels', filter: ['==', ['get', 'rank'], 2], minzoom: 16.6, layout: { 'text-field': ['get', 'name'], 'text-font': font, 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, 0.7], 'text-max-width': 9, 'text-optional': true } },
          { id: 'building-names', type: 'symbol', source: 'labels', filter: ['==', ['get', 'rank'], 1], minzoom: 15, layout: { 'symbol-sort-key': ['get', 'sort'], 'text-field': ['get', 'name'], 'text-font': font, 'text-size': ['interpolate', ['linear'], ['zoom'], 15, 11.5, 18, 15], 'text-max-width': 8, 'text-padding': 4 } },
        ],
      },
    });
  } catch (err) { console.error(err); return fail('The map could not start', 'Your browser refused to create a WebGL map. Reload the page or try another browser.'); }

  // ---------- imagery fallback ----------
  const PROVIDERS = [
    { credit: 'Imagery: Esri, Maxar, Earthstar Geographics' },
    { credit: 'Imagery: <a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless 2016</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016 and 2017), CC BY 4.0', tiles: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg', maxzoom: 14 },
    { credit: 'Satellite imagery unavailable' },
  ];
  let provider = 0, tileFailures = 0;
  map.on('error', e => {
    if (e.sourceId !== 'imagery') return console.error(e.error);
    if (++tileFailures < 6 || provider === PROVIDERS.length - 1) return;
    tileFailures = 0;
    const next = PROVIDERS[++provider];
    const paint = map.getStyle().layers.find(l => l.id === 'imagery').paint;
    map.removeLayer('imagery'); map.removeSource('imagery');
    if (next.tiles) {
      map.addSource('imagery', { type: 'raster', tileSize: 256, maxzoom: next.maxzoom, tiles: [next.tiles] });
      map.addLayer({ id: 'imagery', type: 'raster', source: 'imagery', paint }, 'mask');
    }
    $('#imagery-credit').innerHTML = next.credit;
    toast(next.tiles ? 'Esri imagery is not responding. Showing lower-resolution Sentinel-2 imagery instead.' : 'No satellite imagery is responding. The rest of the map still works.');
  });
  map.on('data', e => { if (e.sourceId === 'imagery' && e.tile?.state === 'loaded') tileFailures = 0; });

  // ---------- small UI helpers ----------
  let toastTimer;
  function toast(text) { const t = $('#toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 4500); }

  const panel = $('#panel'), handle = $('#handle'), view = $('#view');
  const PEEK = 142;
  const sheetHeight = s => ({ peek: PEEK, half: Math.round(innerHeight * 0.48), full: innerHeight - 46 - 12 })[s];
  function setSheet(s) {
    panel.dataset.sheet = s;
    document.documentElement.style.setProperty('--sheet', (mobile.matches ? sheetHeight(s) : 0) + 'px');
    handle.setAttribute('aria-expanded', s !== 'peek');
    handle.setAttribute('aria-label', s === 'full' ? 'Collapse panel' : 'Expand panel');
    view.inert = mobile.matches && s === 'peek';
  }
  let drag = null;
  handle.addEventListener('pointerdown', e => { drag = { y: e.clientY, h: panel.offsetHeight, moved: false }; handle.setPointerCapture(e.pointerId); panel.classList.add('dragging'); });
  handle.addEventListener('pointermove', e => {
    if (!drag) return;
    const h = Math.max(PEEK, Math.min(sheetHeight('full'), drag.h + drag.y - e.clientY));
    if (Math.abs(e.clientY - drag.y) > 6) drag.moved = true;
    if (drag.moved) document.documentElement.style.setProperty('--sheet', h + 'px');
  });
  const endDrag = () => {
    panel.classList.remove('dragging');
    if (drag?.moved) { const h = panel.offsetHeight; setSheet(['peek', 'half', 'full'].sort((a, b) => Math.abs(sheetHeight(a) - h) - Math.abs(sheetHeight(b) - h))[0]); handle.dataset.skipClick = '1'; }
    drag = null;
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  handle.addEventListener('click', () => {
    if (handle.dataset.skipClick) return delete handle.dataset.skipClick;
    setSheet({ peek: 'half', half: 'full', full: 'peek' }[panel.dataset.sheet]);
  });
  addEventListener('resize', () => setSheet(panel.dataset.sheet));

  const padding = () => mobile.matches
    ? { top: 130, left: 24, right: 24, bottom: Math.min(sheetHeight(panel.dataset.sheet), innerHeight * 0.5) + 60 }
    : { top: 60, left: panel.offsetWidth + 50, right: 100, bottom: 70 };

  // Accessible combobox, shared by the main search and the two direction pickers.
  function combobox(input, { usable, onPick }) {
    const list = document.createElement('ul');
    Object.assign(list, { id: input.id + '-options', className: 'options', hidden: true });
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Matches');
    input.after(list);
    for (const [k, v] of Object.entries({ role: 'combobox', 'aria-expanded': 'false', 'aria-controls': list.id, 'aria-autocomplete': 'list' })) input.setAttribute(k, v);
    let found = [], active = -1;
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
    const mark = i => {
      active = i;
      [...list.children].forEach((li, n) => li.setAttribute('aria-selected', n === i));
      if (list.children[i] && found.length) { input.setAttribute('aria-activedescendant', list.children[i].id); list.children[i].scrollIntoView({ block: 'nearest' }); }
    };
    const pick = e => { close(); onPick(e); };
    const show = () => {
      found = find(input.value, usable);
      if (!input.value.trim()) return close();
      list.innerHTML = found.map((e, i) => `<li role="option" id="${list.id}-${i}" aria-selected="false"><span>${esc(e.title)}</span><span class="sub">${esc(e.sub)}</span><span class="kind">${esc(e.kind)}</span></li>`).join('')
        || '<li class="none" role="option" aria-disabled="true">No match in the public data</li>';
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      if (found.length) mark(0);
    };
    input.addEventListener('input', show);
    input.addEventListener('focus', () => { if (mobile.matches && panel.dataset.sheet !== 'full') setSheet('full'); if (input.value && !input.dataset.picked) show(); input.select(); });
    input.addEventListener('blur', () => setTimeout(close, 150));
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') { if (list.hidden) input.value = ''; return close(); }
      if (list.hidden || !found.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); mark((active + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length); }
      if (e.key === 'Enter') { e.preventDefault(); pick(found[active]); }
    });
    list.addEventListener('pointerdown', e => e.preventDefault()); // keep focus so blur does not close the list first
    list.addEventListener('click', e => { const li = e.target.closest('li[id]'); if (li) pick(found[[...list.children].indexOf(li)]); });
  }

  // ---------- panel views ----------
  const row = (e, right = '', note = e.sub) => `<li><button type="button" class="row" data-key="${esc(e.key)}"><span>${esc(e.title)}<em>${esc(note)}</em></span>${right && `<b>${esc(right)}</b>`}</button></li>`;
  const list = (title, items, empty) => `<h3>${esc(title)}</h3>` + (items.length ? `<ul>${items.join('')}</ul>` : `<p class="soft small">${esc(empty)}</p>`);
  const typeLine = (category, text) => `<p class="type"><i class="dot" style="--c:${DOTS[category]}"></i>${esc(text)}</p>`;
  const day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const link = (url, text) => /^https:\/\//.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text);
  const sources = records => `<h3>Data sources</h3><ul class="small soft">${[...new Map(records.filter(Boolean).map(r => [r.sourceUrl, r])).values()].map(r => `<li>${link(r.sourceUrl, r.source)}, fetched ${day(r.fetchedAt)}</li>`).join('')}</ul>`;
  const back = '<button type="button" class="back" data-do="home"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg>Overview</button>';
  const directionsButton = e => e.points ? `<button type="button" class="btn primary" data-do="directions" data-to="${esc(e.key)}">Directions</button>` : '';

  function homeView() {
    const { sun } = lighting();
    const time = CLOCK[state.mode];
    return `<p class="small soft" id="sun-line">${sun.altitude > 0 ? `Sun for today at ${time} IST: ${sun.altitude.toFixed(0)}° above the horizon, bearing ${sun.azimuth.toFixed(0)}°.` : `Today at ${time} IST the sun is ${Math.abs(sun.altitude).toFixed(0)}° below the horizon, so there are no sun shadows.`}</p>
      <div class="actions"><button type="button" class="btn primary" data-do="directions">Walking directions</button></div>
      ${list('Departments', departments.map(d => row(byKey.get(`dept/${d.name}`))), '')}
      <h3>About this map</h3>
      <div class="small soft">
        <p>Real facade textures are not available, so buildings use clean material shading in category colours.</p>
        <p>Footprints come from OpenStreetMap. ${buildings.filter(b => b.heightEstimated).length} of ${buildings.length} heights are estimated because OSM has no levels for them.</p>
        <p>Window glow and street lights at night are illustrative, not surveyed. Shadows assume flat ground.</p>
        <p>${professors.filter(p => p.cabin).length} of ${professors.length} professors have a cabin here. ${professors.filter(p => p.cabinFrom).length} of those cabins come from Find My Prof, which needs a BITS login, and are marked. This is an unofficial map.</p>
      </div>`;
  }

  const viaLogin = p => p.cabinFrom ? `${p.designation || p.departments.length ? ', ' : ''}cabin from Find My Prof` : '';

  function buildingView(e) {
    const b = e.building, part = e.data === b ? null : e.data, letter = part?.letter;
    const here = x => x.building === b && (!letter || !x.data.block || x.data.block === letter);
    const people = entries.filter(x => x.kind === 'Professor' && here(x)).sort((x, y) => x.data.cabin.localeCompare(y.data.cabin));
    const depts = {};
    for (const p of people) for (const d of p.data.departments) depts[d] = (depts[d] ?? 0) + 1;
    const labs = entries.filter(x => isLab(x) && here(x)), inside = entries.filter(x => /Place|Office/.test(x.kind) && !isLab(x) && x.building === b && (!letter || x.data.block === letter) && !x.hidden);
    const siblings = b.parts.filter(p => p !== part);
    return `${back}<h2>${esc(e.title)}</h2>${typeLine(b.category, CATEGORIES[b.category] + (b.use ? `, ${b.use.toLowerCase()}` : ''))}
      ${part && siblings.length ? `<p class="notice">Mapped as one footprint with ${esc(siblings.map(p => p.name).join(', '))}. OpenStreetMap has no separate outline for ${esc(e.title)}.</p>` : ''}
      ${b.nameInferred ? '<p class="notice">Name inferred: the official map pin sits just outside this footprint.</p>' : ''}
      ${!b.name && !b.use ? '<p class="notice">Neither OpenStreetMap nor the official campus map names this building.</p>' : ''}
      <div class="actions">${directionsButton(e)}</div>
      <dl class="facts"><dt>Height</dt><dd>${esc(b.height)} m${b.heightEstimated ? ' <strong>(height estimated)</strong>' : ''}<br><span class="soft small">${esc(b.heightNote)}</span></dd>
      ${b.levels ? `<dt>Levels</dt><dd>${esc(b.levels)}</dd>` : ''}<dt>Footprint</dt><dd>${b.areaM2.toLocaleString('en-IN')} m²</dd></dl>
      ${siblings.length && !part ? list('Blocks and hostels in this footprint', b.parts.map(p => row(byKey.get(`${b.id}/${p.name}`), '', p.levels ? `${p.levels} levels in OSM` : 'Levels not in OSM')), '') : ''}
      ${list('Departments with faculty cabins here', Object.entries(depts).sort((x, y) => y[1] - x[1]).map(([d, n]) => row(byKey.get(`dept/${d}`), '', `Derived from ${n} ${n > 1 ? 'cabins' : 'cabin'}`)), 'Not available: no listed faculty cabin points here.')}
      ${list('Labs', labs.map(x => row(x, x.data.room ?? '', x.data.match?.includes('inferred') ? 'Nearest footprint to the official pin (inferred)' : 'Stated by an official page')), 'None listed in the sources for this building.')}
      ${list(`Professors inside (${people.length})`, people.map(x => row(x, x.data.cabin, x.data.departments.join(', ') + viaLogin(x.data))), 'None listed in the sources.')}
      ${inside.length ? list('Places inside', inside.map(x => row(x, x.data.room ?? '', x.data.match?.includes('inferred') ? 'Nearest footprint to the official pin (inferred)' : CATEGORIES[x.category])), '') : ''}
      <p class="small soft" style="margin-top:20px">Real facade textures are not available; this shape uses clean material shading.</p>
      ${sources([b, part, places.find(p => p.isBuilding && p.buildingId === b.id && (!part || p.partOf?.includes(part.name))), ...(people.length ? [people.find(x => !x.data.loginOnly)?.data, people.find(x => x.data.cabinFrom)?.data.cabinFrom] : [])])}`;
  }

  function professorView(e) {
    const p = e.data, b = e.building;
    return `${back}<h2>${esc(p.name)}</h2><p class="soft" style="margin-top:6px">${esc([p.designation, p.departments.join(', ')].filter(Boolean).join(', '))}</p>
      ${p.cabin ? `<div class="plate"><b>${esc(p.cabin)}</b><span>Cabin in Block ${esc(p.block)}${b.osmName ? `<br>${esc(b.osmName)}` : ''}</span></div>` : '<p class="notice">Cabin not listed in the sources, so no building is shown.</p>'}
      ${p.otherCabin ? `<p class="notice"><strong>Sources disagree.</strong> The official profile says ${esc(p.cabin)}. ${esc(p.otherCabin.source)} says ${esc(p.otherCabin.cabin)}. Confirm before you visit.</p>` : ''}
      <div class="actions">${directionsButton(e)}${b ? `<button type="button" class="btn" data-key="${esc(partEntry(b, p.block).key)}">Open Block ${esc(p.block)}</button>` : ''}</div>
      ${p.cabinRaw ? `<dl class="facts"><dt>As published</dt><dd>${esc(p.cabinRaw)}</dd></dl>` : ''}
      ${list('Departments', p.departments.map(d => row(byKey.get(`dept/${d}`))), 'Not available on the profile.')}
      ${sources([p, p.cabinFrom ?? p.otherCabin])}`;
  }

  function placeView(e) {
    const p = e.data, b = e.building, block = b && p.block && partEntry(b, p.block);
    const how = { 'marker only': 'Shown as a point: no mapped building footprint matches it.', 'nearest footprint (inferred)': `Building inferred: the official pin is ${p.distanceM} m outside this footprint.` }[p.match];
    return `${back}<h2>${esc(e.title)}</h2>${typeLine(e.category, `${e.kind}, ${CATEGORIES[e.category].toLowerCase()}`)}
      ${p.room ? `<div class="plate"><b>${esc(p.room)}</b><span>Room in Block ${esc(p.block)}</span></div>` : ''}
      ${p.unnamed ? '<p class="notice">OpenStreetMap maps this feature without a name.</p>' : ''}${how ? `<p class="notice">${esc(how)}</p>` : ''}
      <div class="actions">${directionsButton(e)}</div>
      ${b ? list('Building', [row(block || byKey.get(b.id))], '') : ''}
      ${sources([p, p.alsoSource && { source: p.alsoSource, sourceUrl: p.alsoSourceUrl, fetchedAt: campus.fetchedAt }])}`;
  }

  function departmentView(e) {
    const people = entries.filter(x => x.kind === 'Professor' && x.data.departments.includes(e.title));
    const blocks = {};
    for (const p of people) if (p.data.block) blocks[p.data.block] = (blocks[p.data.block] ?? 0) + 1;
    return `${back}<h2>${esc(e.title)}</h2><p class="soft" style="margin-top:6px">${people.length} faculty listed</p>
      <div class="actions"><a class="btn" href="${esc(e.data.url)}" target="_blank" rel="noopener">Department website</a></div>
      ${list('Blocks with cabins', Object.entries(blocks).sort((x, y) => y[1] - x[1]).map(([l, n]) => row(entries.find(x => x.kind === 'Block' && x.data.letter === l), '', `Derived from ${n} ${n > 1 ? 'cabins' : 'cabin'}`)), 'Not available: no cabin is listed for this department.')}
      ${list('Faculty', people.map(x => row(x, x.data.cabin ?? '', x.data.cabin ? (x.data.designation ?? '') + viaLogin(x.data) : `${x.data.designation ?? ''}${x.data.designation ? ', ' : ''}cabin not listed`)), '')}
      ${sources([e.data, people.find(x => x.data.cabinFrom)?.data.cabinFrom])}`;
  }

  function directionsView() {
    return `${back}<h2>Walking directions</h2>
      <div class="pickers">
        <div class="field"><label class="tag" for="from">From</label><input id="from" type="text" autocomplete="off" spellcheck="false" placeholder="Start" value="${esc(state.from?.title)}"></div>
        <div class="field"><label class="tag" for="to">To</label><input id="to" type="text" autocomplete="off" spellcheck="false" placeholder="Destination" value="${esc(state.to?.title)}"></div>
        <button type="button" class="swap" data-do="swap" aria-label="Swap start and destination" title="Swap"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v16M4.5 16.5 8 20l3.5-3.5M16 20V4M12.5 7.5 16 4l3.5 3.5"/></svg></button>
      </div>
      <div class="actions"><button type="button" class="btn" data-do="clear">Clear</button></div>
      <div class="result" id="result" role="status"></div>`;
  }

  // ---------- selection, camera, directions ----------
  let pin = null, routePins = [];
  const makePin = (center, text) => {
    const el = document.createElement('div'), s = document.createElement('span');
    el.className = 'pin'; s.textContent = text; el.append(s);
    return new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(center).addTo(map);
  };
  function highlight(id) {
    if (highlight.id) map.setFeatureState({ source: 'buildings', id: highlight.id }, { selected: false });
    if (highlight.id = id) map.setFeatureState({ source: 'buildings', id }, { selected: true });
  }
  function setView(html, name = 'details') {
    view.innerHTML = html; view.scrollTop = 0; panel.dataset.view = name;
    for (const id of ['from', 'to']) if ($('#' + id)) combobox($('#' + id), { usable: e => !!e.points, onPick: e => { state[id] = e; $('#' + id).value = e.title; showRoute(); } });
  }
  function clearRoute() { routePins.forEach(p => p.remove()); routePins = []; map.getSource('route').setData(collection([])); }
  function clearSelection() { state.selected = null; pin?.remove(); pin = null; highlight(null); clearRoute(); }

  function goHome() { clearSelection(); $('#search').value = ''; setView(homeView(), 'home'); }
  function select(e, { fly = true } = {}) {
    clearSelection();
    state.selected = e;
    if (e.category && state.filters.size && ![...state.filters].some(c => (e.building?.cats ?? `|${e.category}|`).includes(`|${c}|`))) { state.filters.clear(); applyFilters(); }
    setView(e.kind === 'Professor' ? professorView(e) : e.kind === 'Department' ? departmentView(e) : /Building|Block|Hostel/.test(e.kind) ? buildingView(e) : placeView(e));
    if (mobile.matches) setSheet('half');
    if (e.building) highlight(e.building.id);
    if (!e.center) return;
    pin = makePin(e.center, e.data.cabin ?? e.data.room ?? e.title);
    if (!fly) return;
    const whole = e.kind === 'Building' && outline(e.data.geometry).reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds());
    const camera = whole && map.cameraForBounds(whole, { padding: padding(), maxZoom: 18.2 });
    // An offset, not padding: MapLibre keeps flyTo padding and would add it to every later fit.
    const pad = padding(), offset = [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2];
    map.flyTo(camera ? { ...camera, pitch: state.is3d ? 55 : 0, duration: 1600 } : { center: e.center, zoom: 17.8, offset, pitch: state.is3d ? 55 : 0, duration: 1600 });
  }

  function openDirections(to) {
    clearSelection();
    if (to) state.to = to;
    setView(directionsView(), 'directions');
    if (mobile.matches) setSheet('half');
    showRoute();
    if (!state.from) $('#from').focus();
  }
  function showRoute() {
    clearRoute();
    const { from, to } = state, out = $('#result');
    if (!from || !to) return void (out.innerHTML = `<p class="soft small">Pick two places. Routes follow footways, paths, steps and campus roads mapped in OpenStreetMap.</p>`);
    if (from === to || from.points === to.points) return void (out.innerHTML = '<p class="notice">Both ends are the same place.</p>');
    const r = CampusRouter.route(graph, from.points, to.points);
    if (!r.ok) {
      const why = { 'from-too-far': `No mapped path within ${CampusRouter.SNAP_LIMIT_M} m of ${from.title}.`, 'to-too-far': `No mapped path within ${CampusRouter.SNAP_LIMIT_M} m of ${to.title}.`, disconnected: 'The mapped paths near these two places do not connect to each other.' }[r.reason];
      return void (out.innerHTML = `<p class="notice"><strong>No path data for this route.</strong> ${esc(why)} No line is drawn, because a straight line would not be a real path.</p>`);
    }
    const gap = (g, e) => g < 1 ? '' : `<li>${Math.round(g)} m between ${esc(e.title)} and the nearest mapped path is not drawn or counted.</li>`;
    out.innerHTML = `<strong>${r.minutes < 1 ? 'Under 1' : Math.round(r.minutes)} min</strong><p>${Math.round(r.distance)} m on mapped paths, at ${(CampusRouter.WALK_M_PER_MIN * 0.06).toFixed(1)} km/h</p>
      <ul class="small soft" style="margin-top:10px">${r.steps ? '<li>This route includes steps.</li>' : ''}${gap(r.gapFrom, from)}${gap(r.gapTo, to)}<li>Many campus ways are tagged private in OSM. They are used here because the campus itself is private.</li></ul>`;
    map.getSource('route').setData(collection([{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: r.coords } }]));
    routePins = [makePin(r.coords[0], 'Start'), makePin(r.coords.at(-1), 'End')];
    if (mobile.matches) setSheet('half');
    const camera = map.cameraForBounds(r.coords.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds()), { padding: padding(), maxZoom: 18, bearing: map.getBearing() });
    // MapLibre fits as if looking straight down; stepping back keeps the near end on screen when tilted.
    map.flyTo({ ...camera, zoom: camera.zoom - (state.is3d ? 0.4 : 0), pitch: state.is3d ? 45 : 0, duration: 1200 });
  }

  // ---------- modes and filters ----------
  function lighting() {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return { sun: CampusScene.sunPosition(new Date(`${today}T${CLOCK[state.mode]}:00+05:30`), 78.5718, 17.5449) };
  }
  function applyMode() {
    const night = state.mode === 'night', { sun } = lighting(), show = on => on ? 'visible' : 'none';
    document.documentElement.dataset.mode = state.mode;
    document.querySelectorAll('[data-mode][aria-pressed]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === state.mode));
    const color = ['case', ['boolean', ['feature-state', 'selected'], false], night ? '#ffc46b' : '#ffd447', ['match', ['get', 'category'], ...Object.entries(COLORS[state.mode]).flat(), COLORS[state.mode].other]];
    map.setPaintProperty('buildings', 'fill-extrusion-color', color);
    map.setPaintProperty('buildings-flat', 'fill-color', color);
    // A low sun gives warmer light. At night a dim cool light from overhead stands in for ambient skylight.
    map.setLight(night ? { anchor: 'map', position: [1.5, 200, 25], color: '#e4e8ff', intensity: 0.2 }
      : { anchor: 'map', position: [1.5, sun.azimuth, 90 - sun.altitude], color: sun.altitude < 30 ? '#fff0da' : '#ffffff', intensity: 0.3 });
    map.setSky(night ? { 'sky-color': '#0a1026', 'horizon-color': '#27304f', 'fog-color': '#27304f', 'fog-ground-blend': 1, 'sky-horizon-blend': 0.6 }
      : { 'sky-color': '#7fb4dc', 'horizon-color': '#ffe9cc', 'fog-color': '#ffe9cc', 'fog-ground-blend': 1, 'sky-horizon-blend': 0.7 });
    if (map.getLayer('imagery')) for (const [k, v] of Object.entries(night ? { 'brightness-max': 0.34, saturation: -0.45, contrast: 0.05 } : { 'brightness-max': 1, saturation: 0, contrast: 0 })) map.setPaintProperty('imagery', 'raster-' + k, v);
    map.setPaintProperty('ground', 'background-color', night ? '#0e1320' : '#39443a');
    map.setPaintProperty('mask', 'fill-color', night ? '#04060d' : '#10150f');
    map.setPaintProperty('areas', 'fill-opacity', night ? 0.22 : 0.55);
    map.setPaintProperty('paths', 'line-opacity', night ? 0.22 : 0.5);
    for (const id of ['building-names', 'place-names']) {
      map.setPaintProperty(id, 'text-color', night ? '#fff3dc' : '#201a14');
      map.setPaintProperty(id, 'text-halo-color', night ? '#0b0f1c' : '#fffaf0');
      map.setPaintProperty(id, 'text-halo-width', 1.8);
    }
    map.getSource('shadows').setData(collection(CampusScene.shadows(buildings, sun)));
    for (const id of ['lamp-glow', 'lamp-core']) map.setLayoutProperty(id, 'visibility', show(night));
    map.setLayoutProperty('windows', 'visibility', show(night && state.is3d));
    map.setLayoutProperty('shadows', 'visibility', show(!night && state.is3d));
    map.setLayoutProperty('buildings', 'visibility', show(state.is3d));
    map.setLayoutProperty('buildings-flat', 'visibility', show(!state.is3d));
    if ($('#sun-line')) setView(homeView(), 'home');
  }
  function applyFilters() {
    const on = [...state.filters], match = on.length ? ['any', ...on.map(c => ['in', `|${c}|`, ['get', 'cats']])] : true;
    for (const id of ['buildings', 'buildings-flat', 'windows', 'shadows']) map.setFilter(id, match === true ? null : match);
    for (const [id, rank] of [['building-names', 1], ['place-dots', 2], ['place-names', 2]]) map.setFilter(id, ['all', ['==', ['get', 'rank'], rank], match]);
    document.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', c.dataset.cat ? state.filters.has(c.dataset.cat) : !on.length));
  }
  function set3d(on) {
    state.is3d = on;
    const button = $('#toggle-3d');
    button.setAttribute('aria-pressed', on);
    button.textContent = on ? '3D' : '2D';
    for (const act of ['tiltUp', 'tiltDown']) $(`[data-act=${act}]`).disabled = !on;
    applyMode();
    if (on) map.setMaxPitch(75);
    map.easeTo({ pitch: on ? 55 : 0, duration: 700 });
    if (!on) map.once('moveend', () => { if (!state.is3d) map.setMaxPitch(0); });
  }
  function homeCamera() {
    // The campus is a long strip running north-west to south-east, so portrait screens turn it upright.
    const pad = padding(), upright = innerWidth - pad.left - pad.right < innerHeight - pad.top - pad.bottom;
    const bearing = upright ? -50 : -18, camera = map.cameraForBounds(bounds, { padding: pad, bearing });
    return { ...camera, zoom: camera.zoom + (upright ? 0.5 : 0.15), pitch: state.is3d ? 55 : 0 };
  }

  // ---------- wiring ----------
  $('#filters').innerHTML = `<button type="button" class="chip" aria-pressed="true">All</button>` + Object.entries(CATEGORIES).map(([id, name]) => `<button type="button" class="chip" data-cat="${id}" aria-pressed="false"><i class="dot" style="--c:${DOTS[id]}"></i>${name}</button>`).join('');
  setSheet('peek');
  view.innerHTML = '';

  map.on('load', () => {
    applyMode(); applyFilters(); setView(homeView(), 'home');
    map.jumpTo(homeCamera());
    combobox($('#search'), { onPick: e => { $('#search').value = e.title; $('#search').blur(); select(e); } });

    $('#filters').addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const c = chip.dataset.cat;
      if (!c) state.filters.clear(); else if (!state.filters.delete(c)) state.filters.add(c);
      applyFilters();
    });
    $('#controls').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.mode) { state.mode = b.dataset.mode; return applyMode(); }
      if (b.id === 'toggle-3d') return set3d(!state.is3d);
      const pitch = d => map.easeTo({ pitch: Math.max(0, Math.min(75, map.getPitch() + d)) });
      ({ reset: () => map.flyTo({ ...homeCamera(), duration: 1200 }), zoomIn: () => map.zoomIn(), zoomOut: () => map.zoomOut(),
        rotateLeft: () => map.easeTo({ bearing: map.getBearing() - 30 }), rotateRight: () => map.easeTo({ bearing: map.getBearing() + 30 }),
        tiltUp: () => pitch(15), tiltDown: () => pitch(-15) })[b.dataset.act]();
    });
    view.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.key) return select(byKey.get(b.dataset.key));
      ({ home: goHome, directions: () => openDirections(byKey.get(b.dataset.to)),
        swap: () => { [state.from, state.to] = [state.to, state.from]; setView(directionsView(), 'directions'); showRoute(); },
        clear: () => { state.from = state.to = null; setView(directionsView(), 'directions'); showRoute(); } })[b.dataset.do]?.();
    });

    const clickable = ['place-dots', 'place-names', 'building-names'];
    const hit = p => map.queryRenderedFeatures(p, { layers: clickable })[0] ?? map.queryRenderedFeatures(p, { layers: [state.is3d ? 'buildings' : 'buildings-flat'] })[0];
    map.on('click', e => { const f = hit(e.point); if (f) select(byKey.get(f.properties.key ?? f.properties.id), { fly: false }); });
    map.on('mousemove', e => { map.getCanvas().style.cursor = hit(e.point) ? 'pointer' : ''; });
    map.getCanvas().setAttribute('aria-label', 'Campus map. Use the search box to reach any place by keyboard.');

    const reveal = () => loading.classList.add('done');
    map.once('idle', reveal);
    setTimeout(reveal, 8000); // a slow tile server must not block the map
    window.campusApp = { map, state, graph, entries, byKey, select }; // read by the browser tests
  });
})();

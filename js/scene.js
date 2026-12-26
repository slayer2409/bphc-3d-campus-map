// Sun position, projected shadows, and the illustrative night lights. No map or DOM code here.
(function (root) {
  const RAD = Math.PI / 180;
  const M_LAT = 110574, M_LON = 111320 * Math.cos(17.544 * RAD);
  const shift = ([lon, lat], east, north) => [lon + east / M_LON, lat + north / M_LAT];
  const polygons = g => g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  const feature = (coordinates, properties) => ({ type: 'Feature', properties, geometry: { type: 'MultiPolygon', coordinates } });

  // Low-precision solar position (Astronomical Almanac), good to about 0.01 degrees. Azimuth is clockwise from north.
  function sunPosition(date, lon, lat) {
    const d = date / 86400000 + 2440587.5 - 2451545;
    const g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, tilt = (23.439 - 0.00000036 * d) * RAD;
    const ra = Math.atan2(Math.cos(tilt) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(tilt) * Math.sin(L));
    const hour = (280.46061837 + 360.98564736629 * d + lon) * RAD - ra, phi = lat * RAD;
    const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(hour));
    const azimuth = Math.atan2(-Math.sin(hour), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(hour));
    return { altitude: altitude / RAD, azimuth: (azimuth / RAD + 360) % 360 };
  }

  // Each wall sweeps a quad along the sun vector and the roof lands as a shifted copy of the footprint.
  function shadows(buildings, sun) {
    if (sun.altitude <= 1) return [];
    return buildings.map(b => {
      const reach = b.height / Math.tan(sun.altitude * RAD);
      const east = -Math.sin(sun.azimuth * RAD) * reach, north = -Math.cos(sun.azimuth * RAD) * reach;
      const out = [];
      for (const rings of polygons(b.geometry)) {
        out.push(rings.map(r => r.map(p => shift(p, east, north))));
        for (const ring of rings) for (let i = 1; i < ring.length; i++) {
          const a = ring[i - 1], c = ring[i];
          out.push([[a, c, shift(c, east, north), shift(a, east, north), a]]);
        }
      }
      return feature(out, { cats: b.cats });
    });
  }

  const noise = n => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };

  // Illustrative: evenly spaced panes on every storey, a fixed pseudo-random share of them lit.
  function windows(buildings, storey) {
    const out = [];
    let seed = 1;
    for (const b of buildings) {
      if (b.use) continue;
      const floors = Array.from({ length: Math.max(1, Math.round(b.height / storey)) }, () => []);
      for (const rings of polygons(b.geometry)) for (const ring of rings) for (let i = 1; i < ring.length; i++) {
        const [a, c] = [ring[i - 1], ring[i]];
        const dx = (c[0] - a[0]) * M_LON, dy = (c[1] - a[1]) * M_LAT, len = Math.hypot(dx, dy), count = Math.floor(len / 4.2);
        const ux = dx / len, uy = dy / len;
        for (let k = 0; k < count; k++) for (const floor of floors) {
          if (noise(seed++) > 0.6) continue;
          const mid = (k + 0.5) * len / count;
          const corner = (along, across) => shift(a, ux * (mid + along) - uy * across, uy * (mid + along) + ux * across);
          floor.push([[corner(-1.1, -0.25), corner(1.1, -0.25), corner(1.1, 0.25), corner(-1.1, 0.25), corner(-1.1, -0.25)]]);
        }
      }
      floors.forEach((panes, f) => panes.length && out.push(feature(panes, { cats: b.cats, base: f * storey + 1, top: f * storey + 2.5 })));
    }
    return out;
  }

  // Illustrative: a lamp every 35 m beside real OSM service roads. OSM has no surveyed lamp positions here.
  function lamps(paths) {
    const placed = [];
    for (const way of paths) {
      if (way.highway !== 'service') continue;
      let next = 10, side = 1;
      for (let i = 1; i < way.coords.length; i++) {
        const [a, c] = [way.coords[i - 1], way.coords[i]];
        const dx = (c[0] - a[0]) * M_LON, dy = (c[1] - a[1]) * M_LAT, len = Math.hypot(dx, dy);
        for (; next < len; next += 35, side = -side) {
          const at = shift(a, dx / len * next - dy / len * 3.5 * side, dy / len * next + dx / len * 3.5 * side);
          if (placed.every(p => Math.hypot((p[0] - at[0]) * M_LON, (p[1] - at[1]) * M_LAT) > 20)) placed.push(at);
        }
        next -= len;
      }
    }
    return placed;
  }

  const api = { sunPosition, shadows, windows, lamps, polygons, shift };
  if (typeof module !== 'undefined') module.exports = api; else root.CampusScene = api;
})(this);

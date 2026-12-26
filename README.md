# BITS Pilani Hyderabad Campus, 3D map

An interactive 3D map of the campus: buildings, places, faculty cabins and walking directions, in morning and night light. Plain HTML, CSS and JavaScript with MapLibre GL JS. No build step and no API keys.

This is an unofficial map. Everything except the cabins marked "Find My Prof" comes from public sources. See [data-gaps.md](data-gaps.md) for everything missing, estimated or inferred.

## Open it

Double-click `index.html`. You need an internet connection for the map library and the satellite imagery.

To use a local server instead, run this in the project folder and open http://localhost:8000:

```
python3 -m http.server
```

## What is in the folder

| Path | Content |
| --- | --- |
| `index.html`, `css/style.css` | Page and styles |
| `js/app.js` | Map, search, panels, filters, modes |
| `js/router.js` | Path graph and Dijkstra |
| `js/scene.js` | Sun position, shadows, window glow, street lights |
| `data/*.json` | The data. Every record has `source`, `sourceUrl` and `fetchedAt` |
| `data/*.js` | The same data as scripts, because browsers block `fetch()` of local files |
| `scripts/fetch-data.mjs` | Fetches the sources and writes `data/` and `data-gaps.md` |
| `scripts/self-check.mjs` | Checks the data and the router |

## Refresh the data

You need Node 18 or later. There is nothing to install.

```
node scripts/fetch-data.mjs
node scripts/self-check.mjs
```

The fetch makes about 420 requests, at most five at a time, and took under two minutes when tested. Add `--cache DIR` to keep the raw responses and skip the network on later runs. The script stops with an error if a source changes its layout so much that the result would be mostly empty.

## Data sources

| Data | Source |
| --- | --- |
| Footprints, levels, paths, sports grounds, campus boundary | [OpenStreetMap](https://www.openstreetmap.org/way/475944944) through the Overpass API |
| Building names, hostels, dining, sports, offices, amenities | [SWD campus map](https://swd.bits-hyderabad.ac.in/app/campus-map) |
| Professors: name, designation, department, cabin, profile link | Public faculty pages on [bits-pilani.ac.in](https://www.bits-pilani.ac.in/faculty/?campus=hyderabad), found through the site's sitemap |
| More cabins, marked in the app | [Find My Prof](https://findmyprofbphc.vercel.app/professors), BITS login required |
| Lab and office rooms | Public pages on bits-pilani.ac.in that state a room |
| Imagery | Esri World Imagery. If it fails, Sentinel-2 cloudless 2016 by EOX |

**Find My Prof needs a BITS login.** Its cabins were read once, on 26 December 2026, from the page of a signed-in account holder. They are saved in `data/findmyprof.json` and marked in the app. For a map built only from public pages, delete that file and run the refresh. The refresh does not update these cabins. Phone numbers, email addresses and photos are not collected.

A feature counts as on campus when its centre lies inside the OpenStreetMap campus boundary. The bounding box alone would add about 100 buildings from the villages around it.

## Attribution and licences

- Map data © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/). The files in `data/` that come from OpenStreetMap stay under the ODbL.
- Imagery: Esri, Maxar, Earthstar Geographics, under Esri's terms of use.
- Fallback imagery: [Sentinel-2 cloudless 2016](https://s2maps.eu) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016 and 2017), CC BY 4.0.
- Places: SWD, BITS Pilani Hyderabad Campus. Faculty: BITS Pilani. Marked cabins: Find My Prof by AUGSD.
- [MapLibre GL JS](https://maplibre.org/) 5.24.2, BSD-3-Clause.

## Known limits

- Most building heights are defaults, because OpenStreetMap has no height or level count for them. The panel marks each one "height estimated".
- Blocks A to G are one outline in OpenStreetMap, and so are H to K and two groups of hostels. Selecting one block highlights the whole outline.
- Professors with no cabin in either source are searchable but have no building. Where the two sources disagree, the app shows both cabins.
- Real facade textures are not available. Window glow and street lights are illustrative.
- Morning is 08:30 and Night is 21:00 India time on today's date. The sun position is calculated for those times.
- Shadows assume flat ground.
- Directions use only paths mapped in OpenStreetMap. The app says so when it has none, and it states the unmapped distance to the nearest path.

## Spot check, 26 December 2026

Ten buildings and ten professors were fetched again from the live sources and compared with `data/`. All matched.

| Building | OpenStreetMap | Outline points matching | Live levels | Height in the map | On the SWD map |
| --- | --- | --- | --- | --- | --- |
| New Academic Block (H to K) | relation/20022715 | 281 of 281 | On its parts: 3, 3, 2, 2 | 10.5 m | Yes, as blocks |
| Blocks A to G | relation/5372151 | 207 of 207 | None | 10.5 m, estimated | Yes, as blocks |
| Vyas Bhavan | relation/5372148 | 61 of 61 | 5 | 17.5 m | Yes |
| Valmiki Bhavan | relation/19222558 | 68 of 68 | 4 | 14 m | Yes |
| Student Activity Centre | relation/5372157 | 27 of 27 | 2 | 7 m | Yes |
| Mess 1 | way/360815466 | 13 of 13 | None | 7 m, estimated | Yes |
| Auditorium | relation/19224287 | 12 of 12 | None | 7 m, estimated | Yes |
| Central Workshop | way/360815474 | 19 of 19 | None | 7 m, estimated | Yes |
| Medical Centre | way/360815477 | 21 of 21 | None | 7 m, estimated | Yes |
| Connaught Place | relation/5372150 | 35 of 35 | None | 7 m, estimated | Yes |

| Professor | Department | Cabin on the live profile | Cabin in the map |
| --- | --- | --- | --- |
| Prof. Afkham Mir | Chemical Engineering | D 318 | D 318 |
| Prof. Balaji Gopalan | Chemistry | B-119 | B 119 |
| Dharmveer Agarwal | Mechanical Engineering | Room No.: 119, Block: D | D 119 |
| Prof. K V G Chandra Sekhar | Chemistry | B120 | B 120 |
| Prof. Nivedita Sinha | Economics & Finance | K-205 | K 205 |
| Prof. Satyapaul Singh Amarthaluri | Chemical Engineering | D204 | D 204 |
| Prof. Venkatakrishnan Ramaswamy | Computer Science & Information Systems | H-133 | H 133 |
| Prof. Anakhi Hazarika | Electrical & Electronics Engineering | None | Not listed |
| Prof. Naveen Kumar Shrivastava | Mechanical Engineering | None | Not listed |
| Prof. Sukanya Wadhwa | Economics & Finance | None | Not listed |

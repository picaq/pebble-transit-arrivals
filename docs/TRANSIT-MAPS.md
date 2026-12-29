# Transit maps

Hold Select on an agency in the Agencies screen to open its network. Hold Up
on an arrival to open its route diagram. When the route cursor is visible,
its selected departure is used; otherwise the first visible arrival is used.
The current stop opens on the second row if there is a preceding stop,
with a filled circle in the arrival line color and hollow circles for other
stops. Up and Down scroll one stop at a time, including across page boundaries.
Same-direction taps less than 160 ms apart advance one visible page. Select opens the agency network, and Back returns to the originating
screen. Network maps start north-up. Select zooms in, Up/Down navigate
previous/next quadrants, and Back zooms out. Back on the overview returns
to the route when available, or to the originating screen.

## BART system map

BART uses an adaptation of the [BART developer system map](https://www.bart.gov/schedules/developers/maps)
current as of September 18, 2026. The watch shows the daytime five-line
map until 9 pm and the evening three-line map from 9 pm to 4 am, using the
phone's local clock. The overview labels key destinations. BART opens the regional map containing
the originating stop when known, or San Francisco by default. Up/Down
move through 11 overlapping regional pages, and Back returns to the
network overview. Select on the overview zooms into the default region.
Back on the overview returns to the originating route or screen.
Every active station is labeled in at least one detail page, with short
names where space requires them. Airport labels use the three-letter
airport code followed by a 45° upward-right rotated airplane symbol at
capital-letter height. SFO is labeled on the right of its yellow-line
station dot.
San Francisco labels sit beside the
leftmost station dot for daytime and evening service, raised 3 px except
Embarcadero (5 px) and Daly City (0 px). Montgomery and Embarcadero are
shifted right 1 px, and Powell, 16th/Mission, Glen Park and Balboa Park
left 1 px from their initial label anchors. Other regions use hand-selected
outer station dots from the daytime and evening artwork, with horizontal
labels beside diagonal/vertical tracks and labels above/below horizontal
tracks where needed. The approved San Francisco label anchors are fixed and
have no leader lines. All maps use individually pixel-kerned glyphs,
maintaining one clear pixel between neighboring glyphs and three between
words. San Francisco preserves each original label's top and terminal ink
edge when applying kerning. The overview and other regions maintain at
least two clear pixels between each label glyph and the original
route/station pixels, moving labels the minimum Manhattan-distance needed
(with horizontal movement preferred at equal distance). Only the Dublin region retains a short
gray leader when the nearest glyph is more than seven pixels from its
station anchor, without overwriting route colors or label pixels.
Markers come from the original BART artwork, with no additional center
dots between tracks. Open circles indicate selected interchanges,
including the Pittsburg/Bay Point transfer platform, and blue brackets mark
the originating station.

The adaptation retains the licensed artwork's route alignment and uses
the app's BART line palette. Background texture and small original labels
are removed, and station names are laid out again for the watch.
The generator produces 192×160 indexed-color tiles, with two sets of 12
pages bundled on the phone in `bartMapData.js`. The eight-color raster is split into separate sparse monochrome planes,
encoded as Base64 runs of byte skips and nonwhite mask bytes. Each
AppMessage response delivers one color, at most 1900 encoded characters
plus metadata in the 3072 B inbox. The watch reuses one 3840 B mask,
decodes each layer before drawing it in a separate framebuffer update,
and never retains the complete raster or redraws its contents on a clock
tick. Requests remain serialized through the last color. It releases
the mask when leaving the agency map. Caltrain uses the same color-plane
format; other agencies continue using the existing network overview.

Artwork attribution: San Francisco Bay Area Rapid Transit District (BART),
adapted from Trucy Phan's 2014 work, updated by BART staff and vendors in
September 2026. Transit Minute's cropped, recolored and relabeled adaptation
is licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
Source archive: [BART Open Source System Map, October 2026](https://www.bart.gov/sites/default/files/2026-10/BART_Open_Source_System_Map_API_10132026.zip).
Regenerate with Pillow installed:

```bash
python3 scripts/generate-bart-map.py /path/to/BART_Open_Source_System_Map_API_10132026.zip
```


## Caltrain system schematic

Caltrain's [developer terms](https://www.caltrain.com/developer-resources)
reserve the agency's official system-map artwork for authorized use. Transit
Minute uses an original schematic drawn from Caltrain's published GTFS
geographic coordinates, route shapes, [stations and fare zones](https://www.caltrain.com/stations-zones)
and [rail connections](https://www.caltrain.com/transfers), checked December
28, 2026. The map derives station positions and order from the official
November 13, 2026 feed also used for schedule fallbacks.

The overview is a geographic corridor from San Francisco to Gilroy.
Seven overlapping, north-to-south regions show fare-zone numbers, named
stations spaced for legibility, hollow major-transfer markers, and brief
connection or service notes. The regional line follows station longitude
with vertical spacing adjusted to accommodate names and notes. The
dashed red segment south of Tamien indicates weekday commute-hour service.
Broadway and Stanford retain their weekend-only and football-only notices,
and College Park notes its select weekday stops. Millbrae and Santa Clara
include airport connections to SFO and SJC using the rotated airplane
symbol, as documented on [Caltrain's airport connections page](https://www.caltrain.com/rider-information/bay-area-airports-caltrain).
San Francisco, Mountain View, Santa Clara, Diridon and Tamien show rail
connections; Hillsdale also shows the shared shuttle and route 251
connection already supported by the app.

Caltrain opens on the region containing the originating platform, or
San Francisco by default. Both directional platform codes identify the
same map station. Select zooms in from the overview, Up/Down browse regions,
and Back zooms out. The BART color-plane protocol and the existing Caltrain
brand red are reused; no full map bitmap or GTFS shapes cross to the watch.
The generator shares the offline pixel-kerning, labeling and encoding
helpers with BART.

Regenerate from the official GTFS archive:

```bash
python3 scripts/generate-caltrain-map.py /path/to/caltrain-gtfs.zip
```

## Data sources and limits

The phone bundles compact route patterns and 64×64 one-bit rasters generated
from published GTFS shapes and stop sequences. For Caltrain, the selected
train number resolves to its own stopping pattern when available. Other 511
routes match stop identity, line, live direction and destination where available,
using the most frequently published matching pattern when variants remain.
HCC/FCC route diagrams derive from the checked-in timetable runs and the
agency overview connects their scheduled stop coordinates in run order.
The combined Hillsdale stop resolves 251 to SamTrans stop 341949.

| Agency | Feed snapshot |
|---|---|
| Caltrain | 2026-11-13 |
| SamTrans | 2026-12-16 |
| BART | 2026-12-22 |
| SF Muni | 2026-12-08 |
| AC Transit | 2026-12-15 |
| Golden Gate Transit | 2026-11-24 |
| SF Bay Ferry | 2026-12-19 |

Sources: [511 transit data](https://511.org/open-data/transit) and the
[Caltrain GTFS source](https://www.caltrain.com/developer-resources). Shuttle timetable
sources are listed in [TRANSIT-SCHEDULES.md](TRANSIT-SCHEDULES.md).

The map is a schematic/geographic route view, with no basemap or real-time
vehicle positions. Extra agencies can use the current 511 Patterns API, and
their agency overview shows available stop locations when no raster is bundled.
Bundled maps work without internet when the watch is connected to the phone.
The watch caches the most recently viewed route page for reopening offline.
Agency overviews require the phone connection, including when internet access
is unavailable.
They need refreshed GTFS data following service changes.

Regenerate the phone-side data from downloaded GTFS archives using
`scripts/generate-transit-maps.py AGENCY=/path/to/feed.zip ...`. The generator
keeps shape raster data, deduplicated stop sequences and short route identifiers;
it does not bundle the original feeds or send these large tables to the watch.

The standard wire format contains one 1024-character raster or up to ten stop names,
plus a selected index and page bounds. The watch releases the previous screen's
list before loading the map. Agency overviews expand the selected quadrant into a reusable 128×128
one-bit bitmap (2 KB). A single tinted bitmap draw replaces the per-span
rectangle loop. The bitmap is released when leaving the agency overview.
No extra font or bitmap resource is bundled.

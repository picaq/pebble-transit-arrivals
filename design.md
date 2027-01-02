# design.md — Transit Minute: styles & behaviors catalog

Every user-visible style and behavior in the app, where it lives in the
code, and what to watch out for when changing it. Line numbers are
approximate (as of 2026-07-08); the constant names are the stable anchors.

**Keep this file current:** any change to a value documented here must
update this file in the same commit.

Two hard constraints apply to almost everything below (details in
AGENTS.md §11–12 and `docs/WATCH-DEBUGGING-PLAYBOOK.md`):

1. **`draw()` allocates nothing.** New styles must not add string
   concatenation, object creation, or storage reads to the draw path —
   precompute in `prepareArrivals()` / `setRowsFromResponse()` /
   `fitVisibleRows()` instead.
2. **Every `new render.Font(family, size)` pair must exist in the SDK
   font table.** An invalid pair builds fine and blanks the screen at
   runtime. Check
   https://developer.repebble.com/guides/app-resources/system-fonts.md
   before changing a size.

## 1. Screens

| Screen | What it shows | Entry / exit |
|---|---|---|
| LIST (`MODE_LIST`) | Header “Transit Minute”, then favorites (★, nearest first, hidden entirely beyond the hide-distance setting) followed by nearby stops; any row, including a favorite, is dimmed when no live prediction is due within 70 minutes. Visible rows with live predictions show the earliest live wait after the serving-line codes; the phone sends its absolute ETA and the watch updates the text on the existing clock tick. A newer stop-specific snapshot supersedes an older agency-wide prediction for that ETA; at shared Hillsdale, SamTrans 251 is resolved against its own snapshot before being combined with shuttle predictions, while line codes continue to come from the broader map. Waits of 130 minutes or more use the local 24-hour arrival clock time. After the one-minute “Now” grace, the wait clears without asserting that the stop has no arrivals. On return from ARRIVALS, a retained paginated row adopts the earliest suitable live estimate; it clears an older ETA and dims only when the latest response confirms a complete fresh live scan with no such estimate. Schedule-only, stale, failed, or capped partial responses cannot erase that live evidence. After refresh, the cursor returns to the same agency and stop code even if its row moved; if the stop is no longer in the returned list, the previous index is clamped to a valid row. A retained paginated list survives a direct return from ARRIVALS, while opening a MAP releases those rows and the later return reloads page zero. If a refresh fails, the header shows the phone's error message (for example, “Set API key in app settings”); old rows stay visible and their favorite stars use the existing red stale-data treatment. A successful refresh clears the error | App start; Back from ARRIVALS |
| ARRIVALS (`MODE_ARRIVALS`) | Header = truncated stop name, scrollable arrival rows (~4 visible, `VISIBLE_ARRIVALS`), footer favorite hint. Live and schedule-only minutes use the left column; schedule-only values are gray. Waits of 130 minutes or more use the local 24-hour arrival clock time (Gothic-Bold 18, e.g. 16:05); the same rule applies to the right-side schedule comparison. When an arrival falls on a different local calendar day, its numeric month/day (e.g. 1/11) appears below the primary minute or clock and updates at local midnight. Live and matched scheduled departures share one canonical destination identity so a pinned route survives a live refresh; the original GTFS headsign remains separately available for route-map lookup and locked route matching when display aliases differ. Matching prefers trip IDs, then the same scheduled minute before considering an adjacent minute. When a live estimate differs from its own schedule by more than 2 minutes, the gray scheduled minute follows the route label. A timetable entry that identifies the same trip is folded into that comparison; only unmatched scheduled vehicles receive a separate gray row. Consistent live and scheduled headsigns use the fullest verified terminal label that fits the destination width and byte budget. Shorter aliases are used only after fitting the richer label fails. Caltrain shows the public train number in Gothic-Bold 24 with its service type in Gothic-Bold 14 beside it and the scheduled stop clock time 11 px below the type in black Gothic-Regular 14 (e.g. 8:23, no AM/PM). A right-side scheduled minute has one line-font em after the full label and uses gray Leco-Bold 20. Holding Down reveals a **route cursor**: every departure of the selected route and destination draws normally and every other row dims to 50% (`dim50()`) | Select on a list row; Back returns; **also the boot screen when a stop is pinned** (§13) |
| AGENCIES (`MODE_AGENCIES`) | Header “Agencies”, scrollable 26 px rows with 14 px brand-colored filled circles for enabled agencies, outlined circles for disabled agencies, Gothic-Bold 18 labels using the same `AGENCY_COLORS` palette as the stop list, 4 px blue selection stripe on the left, and a Select hint in the footer. | Hold Up for 0.5 s from LIST; Back refreshes LIST |
| MAP (`MODE_MAP`) | Agency network projected to a 64×64 monochrome pixel grid in the agency color; or an ordered route diagram with 24 px stop rows and circular markers in the selected arrival’s line color. The current stop is filled and starts on the second row when a predecessor exists. Bold origin, destination and penultimate labels use the original selected-stop spacing, with glyph advances tightened by 1 px; the penultimate label is a slightly darker gray (`100,100,100`) than other dimmed stops (`120,120,120`). Route pages contain at most 10 names, with one-stop scroll across page boundaries and a visible-page jump for same-direction taps less than 160 ms apart. The destination picker keeps earlier stops visible as context but only accepts stops at or after current progress. With usable GPS it defaults to the upcoming call at the signed route position, advancing past a station already inside its arrival radius; without a usable fix it uses the upcoming call or the latest confirmed GPS index as a floor, preserving an approaching stop rather than skipping it. Before boarding, the picker starts at the first stop after the boarding stop. | Hold Select in Agencies or hold Up in Arrivals. Back returns to the originating screen. |

A saved active trip takes precedence at boot: the app restores its map request and resumes tracking when the phone reconnects. The initial destination picker is not checkpointed automatically; checkpoints begin after the rider confirms a destination or skips the picker. The Up+Back exit chord keeps its explicit save path. Otherwise a pinned stop opens ARRIVALS from watch storage before anything has been asked of the phone (see §13).

All rendering is Poco (immediate mode, full redraw) in
`src/embeddedjs/main.js`. Switching to Piu is possible but is an
architecture change, not a style tweak (AGENTS.md §4). The watch is a pure
thin client: rows arrive from the phone pre-merged, pre-sorted, and
pre-formatted (including the ★ `f` flag and dim `m` flag); the watch only
fits text to the screen and handles buttons.

## 2. Fonts (`src/embeddedjs/main.js:32-37`)

| Constant | Family, size | Used for |
|---|---|---|
| `fontRow` | Gothic-Bold 18 | Header bar title, list row title (stop name), bold journey stops. Reuse one Font object for the identical style. |
| `fontSub` | Gothic-Regular 14 | Subtitles, destination line, status text, footer hint |
| `fontAgency` | Gothic-Bold 14 | The agency code leading each list subtitle (“**SF** · 320 m · …”), and the Caltrain service type beside its train number in arrivals. Same size as `fontSub`, so it shares the list-subtitle baseline and the rest of the subtitle simply starts after it (`row.agencyW`). The pair is in the SDK’s Alloy font table (`xsHost.c` — Gothic has a bold at 14/18/24/28/36); an absent pair builds fine and blanks the screen at runtime. Costs one more Font object of watch heap |
| `fontBig` | Leco-Bold 26 | Minutes number on arrivals rows |
| `fontLine` | Gothic-Bold 24 | Route/line label on arrivals rows and Caltrain train number |
| `fontNarrow` | Leco-Bold 20 | Minutes-column entries that don’t fit `fontBig`: the “Now” label and any wait of 100+ minutes (the phone never caps `min`). Smallest Leco size, so it matches `fontBig`’s typeface (user preference, 2026-07-12); its extra width over the old Gothic-Bold 24 alias is absorbed by `ARRIVAL_MIN_EDGE` (§4). Costs a second Font object of watch heap — paid for by removing the watch-side favorites-migration sender. Gothic-Bold 24 (fontLine alias, free but mismatched) and Bitham-Black (only size is 30pt; bleeds into route number and destination) were both tried and rejected |

Available families: Gothic (regular/bold), Bitham, Roboto, Leco (best for
numbers), Droid — **only specific sizes exist per family** (constraint 2
above). If you grow a font, re-check the row-height metrics in §4 and the
hardcoded text y-offsets in `draw()` (`y + 2`, `y + 22`, `y + 26`).

## 3. Colors (`src/embeddedjs/main.js:39-72`)

| Constant | RGB | Used for |
|---|---|---|
| `BLACK` | 0,0,0 | Row titles, minutes numbers |
| `WHITE` | 255,255,255 | Screen background; text on accent |
| `ACCENT` | 0,85,255 (blue) | Header bar, selected-row highlight |
| `GRAY` | 120,120,120 | Dimmed rows (title + subtitle), status text, footer hint |
| `PENULTIMATE_GRAY` | 100,100,100 | Bold penultimate stop in journey tracking, slightly darker than ordinary dimmed stops |
| `SUB_GRAY` | 60,60,60 | List subtitles (non-dim rows) and destination text on arrivals — higher contrast than GRAY |
| `LINE_COLORS` | 6 colors: blue, red, green, purple, orange, teal | Route numbers without a color code, assigned by string hash (`colorForLine`) so e.g. “38” vs “38R” read apart |
| `LINE_COLOR_CODES` | g 0,140,60 · y 215,170,0 · r 200,30,30 · o 210,110,0 · b 0,90,200 | Route names whose arrival carries a color code `k` from the phone — today that’s BART’s color-named lines, drawn in their line color (full name on the arrivals screen). Yellow is darkened for readability on white |
| `AGENCY_COLORS` | SF 198,12,48 (Muni red) · BA 0,100,164 (BART blue) · CT 227,24,55 (Caltrain red) · AC 0,131,62 (AC Transit green) · GG 200,70,30 (Golden Gate orange) · SM 0,87,158 (SamTrans blue) · SB 0,150,160 (SF Bay Ferry teal — its livery is a blue, but BART/SamTrans already read as blue and AC as green, so a teal keeps the code distinct and evokes water) · CC 122,20,46 (County Connection burgundy — its livery is burgundy and gold, but gold can’t hold up as 14px text on white, so burgundy alone carries the brand) | The **agency code leading each list subtitle, agency menu labels and circular indicators** share this palette, drawn in that operator’s brand color so “which system is this” reads before the text does. Approximations of each livery/wordmark, darkened where needed to stay legible as 14px text on white. Muni and Caltrain are both genuinely red, BART and SamTrans both genuinely blue — the two-letter **code** identifies the agency and the color only reinforces it. On the stop list, applied **only on an ordinary row**: a selected row is white-on-accent (a dark brand blue on the blue bar would be unreadable) and a dimmed row stays uniformly gray, which is the entire signal that nothing is arriving. Unlisted agencies (any `ExtraAgencies` code) fall back to `SUB_GRAY`. Costs one precomputed row field (`row.agencyW`) so `draw()` still allocates nothing |
| Shuttle colors (`AGENCY_COLORS`) | HCC `#00aaff` · FCC `#00aa00` · GCC `#00aa80` (RGB midpoint) | Shared by stop list labels, agency menu names and circles. HCC and FCC are darkened from the original shuttle colors `#00c0fe` and `#80f773` for legibility on white. GCC appears only for the shared Hillsdale stop when both HCC and FCC are enabled |
| `STAR_COLOR` | 240,165,15 (amber) | The favorite ★ on a list row, drawn as its own piece of the title so it can carry its own color — midway between yellow and orange, dark enough to hold up as a glyph on white. White when the row is selected (readable on the accent bar), and **red (`OFFLINE_MARK_RED`) while the list is stale**: loaded from watch storage or retained after a failed refresh (`state.listText`, the header carries “Saved list Nm ago” or the phone's short refresh error). The list has no footer band to carry the offline mark — five 40 px rows fill the screen — so the signal rides the one thing already colored and already scanned for. Same red as the arrivals mark, so “red means these numbers may have gone by” reads the same on both screens. It does **NOT** gray out on a dimmed row: being a favorite has nothing to do with whether a bus is coming, and the star is what you scan the list for |
| `LINE_COLORS_DIM` / `LINE_COLOR_CODES_DIM` / `BLACK_DIM` / `SUB_GRAY_DIM` | each source color blended halfway to white (`dim50()`) | The arrival rows **not** on the selected route, once holding Down has revealed the cursor (§6). Dimming the rest rather than highlighting one keeps the route you care about rendered exactly as you were already reading it — a selection bar would recolor the very thing you picked. A single flat gray was tried twice and rejected on hardware: it read far dimmer on the panel than in a screenshot, and it threw away the hue that tells the routes apart. Blending each color 50% toward white keeps every route its own color and only backs it off, which is the point — you are picking one route, not hiding the others, and those times are still why you opened the screen. Precomputed index-for-index with the live palettes so `draw()` picks one with a comparison |
| `OFFLINE_MARK_RED` | 220,30,30 | The **X** in front of the offline footer. The wording alone was easy to miss on hardware — stale times look exactly as authoritative as live ones, and the footer line cycles through several other hints. Red is the only channel on that line that says “these may be wrong” before you read it. An ASCII **X**, not ✕ or an emoji: the system bitmap font draws a glyph it lacks as tofu or nothing |
| `TRACKING_MARK` | 255,105,180 (pink) | The tracking-enabled crosshair in the map header; its original 14 px ring and 2 px cross are centered at x=16 over the route line |
| `TOKEN_GRAY` | = `GRAY` (120,120,120) | The trailing direction token and its middot (“ · N”, “ · I”), drawn as its own piece of the title. It identifies the stop but is not part of what the stop is *called*, and at full black it competed with the name. White when selected |

Change the palette freely — colors are `render.makeColor(r,g,b)` calls,
created once at module load (never in `draw()`). Selected rows are always
white-on-ACCENT regardless of dim state, so keep ACCENT dark enough for
white text.

## 4. Layout metrics (`src/embeddedjs/main.js:74-86`)

| Constant | Value | Meaning |
|---|---|---|
| `HEADER_H` | 28 px | Header bar height (fits Gothic-Bold 18 at y=4) |
| `HEADER_PAD` | 6 px | Side margin inside the blue bar, matching the row margin |
| `HEADER_BUSY_W` | derived | Width of the “…” refresh indicator + gap. Reserved out of the title budget because `drawHeader()` draws it *after* the centered title, so a full-width title would otherwise push it off the bar |
| `HEADER_TEXT_W` | derived | `screen.width − 2·HEADER_PAD − HEADER_BUSY_W` — the header title’s ellipsize budget. The title is centered, so this alone decides when a stop name truncates |
| `ROW_H` | 40 px | List row height (title at y+2, subtitle at y+22) |
| `ARRIVAL_ROW_H` | 44 px | Arrivals row height (line at y, dest at y+26) |
| `VISIBLE_ROWS` | derived | `floor((screen.height − HEADER_H) / ROW_H)` |
| `LIST_TEXT_W` | derived | `screen.width − 12` — list text budget before ellipsizing |
| `ARRIVAL_MIN_EDGE` | derived | Shared right-alignment edge for ALL minutes strings (units digits line up to the pixel; user mock, 2026-07-12): `6 + max(width("88", fontBig), width("888", fontNarrow) − 1)` — a 3-digit wait may overhang the 2-digit edge by 1 px. The visible-row draw loop right-aligns each string to it, with +1 px for `fontNarrow` strings (their ink sits 1 px left of fontBig’s at equal advance, user-tuned) and +2 px more for waits whose last digit is 1 (the “1” glyph leaves its right side of the advance empty; realigns on refresh when it ticks down — user-tuned) |
| `ARRIVAL_TEXT_X` | derived | `ARRIVAL_MIN_EDGE + 9` — one fixed column for every route number and destination (no per-row pushing; 9 not 10 is user-tuned) |
| `NOW_X` / `NOW_W_OFFSET` | derived | The “Now” label’s draw positions, derived offsets, hardware-measured/user-tuned 2026-07-12: right-aligned to `ARRIVAL_MIN_EDGE` then +2 px (`fontNarrow`’s +1 plus one more); drawn as a split “No”+“w” with “No” kerned +1 px toward the “w” (tightens the o–w gap); a 1×14 px sliver at `NOW_X+41`, `y+3` completes Leco-20’s lowercase-w final stroke (the glyph bitmap is one column short — 2 px wide vs 3 for every other stroke; uppercase “NOW” was rejected: the “W” has angled strokes). The same split and sliver are used for a scheduled “Now” after a route label, shifted by `scheduleMinX − NOW_X`. Do not replace with a single `drawText("Now")` |
| `ARRIVAL_TEXT_W` | derived | Remaining width for line/destination text |
| `TRAIN_LABEL_GAP` | derived | Space between the large Caltrain train number and its smaller service type. The scheduled-minute gap remains one `fontLine` em after the whole label |
| `NARROW_Y_SHIFT` | `3` px | Vertical drop applied to every `fontNarrow` draw in the arrivals row (“Now”, 100–129 minute waits, longer clock times in `fontRow`, and a right-side scheduled value) so its baseline lines up with the route number/code (`fontLine`) beside it — `fontNarrow` (Leco-Bold 20) sits shorter than `fontLine`/`fontBig` (24/26) at the same `y` (user-tuned, 2026-07-12) |

Everything derives from `screen.width`/`screen.height` — keep it that way
(no absolute pixel positions; AGENTS.md §12 item 7). Footer hint draws at
`screen.height − 18` and can overlap the last arrivals row on busy stops;
the arrivals loop only breaks when a row would overflow the screen, not
when it would hit the footer.

**Clock overlay** (all screens): the current time draws bottom-right on the
same `screen.height − 18` line as the footer hint, right-aligned to
`screen.width − 4`, in `fontSub` over a background box, and is
drawn **last** in `draw()` so it hovers on top of any row or the favorite
hint behind it (the box keeps it legible). On the LIST screen it can cover
the tail of the bottom row; that overlap is intended. Normally the box is
white with `BLACK` text, but when the selected row is the one the clock sits
over (the bottom-most visible row, filled in `ACCENT` blue) the box switches
to `ACCENT` with `WHITE` text so the clock blends into the selection instead
of punching a white hole in it — the overlap is detected geometrically
in-frame (does the selected row’s rect reach the clock band), so it stays
allocation-free. `updateClock()` is driven by a **minute-aligned `Timer`**
(`Timer.set` to the next minute boundary, then `Timer.repeat(…, 60000)`) —
**not** a `secondchange` listener. A per-second wakeup churned ~80 B/s of
heap for a display that only changes once a minute, which pushed the tiny
chunk heap to near-zero free at every GC peak and was the cause of “memory
full” crashes during normal use (playbook §B; measured chunk-free jumped
from ~124 B to ~1.9 KB after the switch). `timeX` is remeasured in-frame
(via the `timeDirty` flag) so steady-state draws still allocate nothing.

## 5. Static strings

| Text | Where |
|---|---|
| Header title “Transit Minute” (+ “…” appended after the title while a refresh is in flight — both screens, the arrivals header gets it too; “…” because its glyph is proven in Gothic-Bold 18; arrow glyphs like ↻ are not in the font and render blank) | `drawHeader()` / `drawHeaderBusy()`, `main.js` |
| “★ hold Up to unfavorite” / “Hold Up to ★ favorite” | `HINT_IS_FAV` / `HINT_NOT_FAV`, `main.js` |
| “X Offline · updated Nm ago” (arrivals footer, replaces the favorite hint while showing last-known arrivals with no network; N = whole minutes since fetch). The leading **X is red** (`OFFLINE_MARK_RED`) and bold; the wording after it stays gray. The mark leads **whichever line the footer is showing** while offline — “Pinned”, “Unpinned”, the route hints, the favorite hint — not only this one: every one of them sits above times that may already have gone by, and they read exactly as confident offline as online. The text shifts right by the mark’s width (`OFFLINE_TEXT_X`) | `OFFLINE_MARK` drawn at x=6 in `fontAgency`, then `OFFLINE_PREFIX` + age at `OFFLINE_TEXT_X`, built in `buildOfflineText()` / `tickArrivals()`, `main.js` (both precomputed, off the draw path) |
| “Sel: pin · next: map” (arrivals footer, while a route cursor is showing — outranks both the offline age and the favorite hint, since the cursor is the choice you most recently made) | `HINT_SELECTED`, `main.js` |
| “Location Nm old” (LIST **header**, replacing “Transit Minute” whenever the rows response carried `fix` — the phone could not get a live position and ranked the stops from a remembered one, N minutes ago). It takes the header rather than a footer because the list has no spare band: five 40 px rows fill the screen under the header, so anything drawn at the bottom lands on the last row’s subtitle | `FIX_PREFIX` + age + `FIX_SUFFIX`, built once per response in `fetchNearby()`, `main.js` (precomputed into `state.fixText`, off the draw path) |
| “No live data” (arrivals body, when the last-known arrivals all age out while offline) | `tickArrivals()`, `main.js` |
| “No phone connection” (arrivals body, when a stop is opened while the phone link is down and there is no prior data to count down) | offline fallback timer in `fetchArrivals()`, `main.js` |
| “Hold Down: destination” (trackable linear route map before tracking) and “Select: set · Back: cancel” (destination picker before GPS starts) | `drawMap()` and the pretracking picker response in `src/pkjs/index.js` |
| “Loading…”, “Finding stops…”, “No stops nearby”, “No arrivals”, “Connecting…”, “Waiting for phone…”, “Error: …” | `state.status` / `state.arrivalsStatus` setters throughout `main.js` |
| “Set API key in app settings”, “No phone location”, “Bad API key”, “Rate limited”, “Network error”, “511 timeout” | phone side: `src/pkjs/index.js`, `src/pkjs/transit511.js` |
| “Now” (arrival due) | `prepareArrivals()`, `main.js:234` |
| Scheduled arrival minutes (schedule-only rows: gray in the left minutes column; live rows: gray after the route label only when the schedule differs by >2 minutes; for Caltrain the comparison follows the train number and service type; one `fontLine` em gap; same Leco-Bold 20 size as “Now”) | `a.s` marks schedule-only minutes; `a.q` carries a differing scheduled time; `prepareArrivals()`, `tickArrivals()`, and `draw()` in `main.js` |
| Caltrain train number and service type (number in `fontLine`, type in `fontAgency` and scheduled clock time in `fontSub`, stacked 11 px apart; any differing schedule minute follows the wider label) | `a.t` from the phone, `prepareArrivals()` and `draw()` in `main.js`; current GTFS trip and stop-time mapping in `transitCaltrainTrains.js` |
| Clock time (bottom-right, all screens; 12-hour, no leading zero, no AM/PM, e.g. “3:45”) | `updateClock()`, `main.js` — see §4 clock overlay |
| BART line names (“Green”, “Yellow”, “Red”, “Orange”, “Blue”) | compressed to G/Y/R/O/B initials on the **phone** (`bartLineLetter()`, `transit511.js:231`) in **list subtitle tokens only** — the arrivals screen keeps the full name, drawn in the matching line color via the `k` code (see §3); “Beige” (Coliseum–OAK) passes through untouched |
| Stop name carries a **single-letter direction token** — `"Bayshore · N"`, `"San Bruno & Wayland · I"` (N/S/E/W, **I** = inbound, **O** = outbound) | built on the **phone**, `stopLabel()` in `src/pkjs/index.js`; separator `TOKEN_SEP` = `" · "`, mirrored as `DIR_SEP` in `main.js` — **keep the two in step**. (An em dash was tried first and rendered fine on hardware, but read heavier than the row wanted; the middot matches the subtitle’s separator.) One letter, not the full IB/OB: on the title the token is not there to be *read*, it is there to tell two otherwise identical rows apart at a glance, and every character it costs is one the stop’s actual name doesn’t get. The subtitle spells the same direction out in full (row below). The token is part of the stop’s *identity*, so it lives in the name and therefore disambiguates **everywhere** the name appears — including the Clay settings page, which shows **no subtitle at all** and where two identical “Bayshore Caltrain St” toggles are simply unusable. It gets its **own reserved width** (name compressed to `LIST_NAME_MAX − 3`), and the watch **re-protects it from the ellipsize**: fitting the whole label would cut from the END of the string, which is exactly the token, so `fitVisibleRows()` fits the *name* to what the token leaves and appends the token after. Sources, folded into one vocabulary: **Caltrain** spells it into the stop *name* (“… Station Northbound”, `BOUND_RE`); everyone else says it only in the live **`DirectionRef`** (`dirToken()`). A code serving **both** directions gets no token — none would distinguish it |
| Subtitle format `"SF · 320 m · I/O · 8,30,45"` (agency · distance · direction(s) · **every** serving line, or `· no arrivals · 8,30,45` when dimmed, including known serving lines, with distance after those codes on dimmed rows) | built on the **phone**, `buildRows()` + `dirLinesSuffix()` in `src/pkjs/index.js`; distance in `formatDistM()` (meters under 1 km, else `x.y km`); direction/lines from the agency-wide stop-info map (`getStopInfo()`, `transit511.js`), lines tokenized by `lineToken()`. Only the compact stop-list subtitle shortens inbound/outbound to I/O and Caltrain Express to Exp; the arrivals screen keeps canonical labels. `noLiveKnown()` and `liveMinuteSuffix()` use the existing agency-wide StopMonitoring map plus unexpired per-stop live arrivals; this adds no per-stop API calls. When returning from a populated arrivals page, `closeArrivals()` updates that stop’s row in place if a paginated list is retained; otherwise it refreshes the list as usual. A normal row appends one value (`Now` or `N min`) for the earliest live vehicle after all serving-line codes; schedules never appear as live minutes. Serving line codes are sorted naturally by numeric route number and suffix or alphabetic prefix, independent of live-feed and timetable ordering. Directions cap at 2. **Lines never truncate and never show a trailing `+`** — “something else also stops here, good luck” is the one thing a rider cannot act on, and the watch already ellipsizes a subtitle that overruns its row. `LINES_CHAR_BUDGET` survives only as a **payload backstop** (60 ch, far above the measured Bay Area worst case of 29): `respond()` sheds whole rows past `ROWS_BUDGET`, so an unbounded subtitle would silently drop stops off the end of the list. Measured 2026-07-14: the densest real page-0 lists (Powell/Market, Embarcadero) come to ~1,170 B of the 1,600 B budget with all 14 rows intact. The title uses its own single-letter identity token to distinguish otherwise identical stops. |
| Caltrain filler stripped from names | Every CT stop is “*place* Caltrain Station *bound*”, and the row already carries “CT ·” in its subtitle — so “ Caltrain Station” is pure width, half a row saying nothing. “Bayshore Caltrain Station Northbound” → “Bayshore N” | `AGENCY_FILLER_RE`, `index.js` |
| BART shows **one row per station and direction** — “Balboa Park · N”, “Balboa Park · S” | 511 gives every BART *platform* its own stop id, and those ids are **neither** a station **nor** a direction: 12th Street has three ids and Balboa Park two, all under one name (so a platform-per-row list showed a station two or three times with nothing to choose between); 12th Street and Daly City each have **two northbound platforms**, so a direction token alone wouldn’t separate them either; and at 12 of the 50 stations (Bay Fair, Coliseum) one platform serves **both** directions. Collapsing every station to a single undirected row was tried on 2026-07-14 and **reverted the same day** — 38 of the 50 stations DO have direction-specific platforms, and direction is the one distinction a rider actually rides on. Direction is the right axis and the **parent station** is the right way to query it: `Extensions.ParentStation` is itself a valid StopMonitoring stopcode (901809 → all 43 upcoming trains, both ways, each tagged `DirectionRef`), whereas a single platform’s feed is only *some* of that direction’s trains. So the stop code is synthetic — `<station>-<N|S>` (`DIR_CODE_SEP`) — and `getArrivals()` splits the direction back off, asks 511 for the station, and filters by `DirectionRef`. A terminus’s unserved direction simply comes back with nothing arriving and dims, which is true. **BART only**: Muni publishes no ParentStation (its two sides of a street are genuinely different places to stand), and Caltrain’s is a slug (`22nd_street`) over children that are already the two directional platforms, which its NAMES say | `SPLIT_BY_DIRECTION` + `parseStops()` / `getArrivals()`, `transit511.js` |
| Settings-page labels & descriptions (incl. “Favorite stops” section, “Hide favorites beyond (km)”) | `src/pkjs/config.js`; dynamic favorites section built in `showConfiguration`, `index.js:118-138` |

Watch-side strings cost heap; keep them short. Subtitle/label formatting
changes belong on the phone, not the watch (thin-client rule).

## 6. Button behavior (`src/embeddedjs/main.js:437-493`)

| Button | LIST screen | ARRIVALS screen |
|---|---|---|
| Up | Hold 0.5 s to open Agencies. Tap on release to move selection up; **at top: pull-to-refresh** — the list **stays on screen AND stays interactive** (scroll/select keep working; blocking input for the round trip was rejected as bad UX) with a “…” indicator after the header title while a `fresh:1` rebuild runs. The rows stay live until the response **arrives**, then are released in `protocol.onBeforeParse` — synchronously before the parse — so the parse still lands beside freed heap (a rows parse needs >1.6 KB of chunk — playbook §B ninth recurrence); the framebuffer shows the old rows for the few ms until the rebuild repaints. Manual refresh resets scroll to the top | Hold 0.5 s to favorite/unfavorite the stop. Tap to scroll up; **at top: manual refresh** — the arrivals **stay on screen, interactive, and ticking** (no freeze) with a “…” header while the request is out, exactly like the list; they are released in `protocol.onBeforeParse` only for a real data response, so a failed (offline) refresh keeps them and counts them down instead of erroring (see §7). With the route cursor showing, Up moves it instead, and at the **first** route it does nothing — a refresh there would fight the cursor rather than serve it |
| Down | Move selection down; **at bottom: load more stops** — append the next page of farther stops (`fetchMore()` → phone `buildMoreRows`), up to `MAX_LIST_ROWS`=14 total, no refresh | Scroll down; **at bottom: load more arrival times** — raise the requested count (`state.arrLimit`, +`ARR_STEP` up to `ARR_MAX`=10), no refresh. **HOLD 0.5 s (`LONGPRESS_MS`): reveal the route cursor** — armed alongside the tap action rather than instead of it (the same hold timing as the favorite gesture), so a hold scrolls a row and then puts the cursor on it. With the cursor showing, Down moves it and scrolls only when it would leave the window. The screen is a readout by default: a cursor nobody asked for implies a choice that is not there |
| Select | Open arrivals for highlighted stop | **Tap opens the route diagram** for the selected or first visible arrival. An unlocked cursor takes precedence. Select pins that route and a separate press opens its diagram. **Hold Up** toggles the stop favorite through the existing phone `fav` request with the desired state (`w:1`/`w:0`) and in-flight guard. |
| Back | **Tap: exit app** (`exitApp()`) — a bare `watch.exit()`. It does NOT unpin — having a second, invisible unpin (quitting from the root) silently threw pins away | **Tap: put the route cursor away, or return to the list** if there is no cursor. Resolves on RELEASE, not on press — that is what leaves room for Up to join it and form the chord |
| **Up + Back together** | **Exit, KEEPING the pin** (`state.backHeld` + `state.upHeld`, checked before any per-screen handling; the releases that follow are swallowed via `state.chordFired`) | Same |

Neither screen refreshes on **Down** anymore (it was a wasted API call): Down
always means “show me more” — more stops (wider radius) on the list, more
arrivals on the arrivals screen. Manual refresh survives only as **Up at the
very top** of either screen. The arrivals screen is scrollable
(`state.arrTop`, `VISIBLE_ARRIVALS` rows visible). “Load more” **appends** on
both screens (more stops / more arrivals) rather than widening a radius, so
it keeps working in dense areas; both are bounded by the caps in §9
(`MAX_LIST_ROWS`, `ARR_MAX`) and each AppMessage page still fits its §9
wire budget — the watch accumulates the pages in RAM.

Both manual-refresh paths (Up at the top of either screen) share a **3 s
cooldown** (`REFRESH_COOLDOWN_MS`, `state.refrOkAt`, main.js): the phone
answers from cache in ~200 ms, so the in-flight guards alone admitted ~5
full request cycles a second under a mashed Up and crashed the watch
(playbook §B, seventh recurrence). Presses inside the cooldown are no-ops.

List Up taps resolve on release so the 0.5 s hold can open Agencies without triggering a refresh. In Agencies, Up/Down move the selection, tap Select toggles the selected agency, hold Select opens its network map, and Back returns to a fresh list. Each toggle waits for phone acknowledgement and uses a 500 ms cooldown; Select retries failed reads or writes by reloading the actual phone state. In Arrivals, tap Select opens the route map for the cursor-selected or first visible departure. Hold Up toggles the favorite and a tap preserves normal scrolling or refresh. While choosing a route, Select pins its line and destination, so opposite directions of the same line remain separate (including Muni T at Chinatown–Rose Pak). A temporarily absent pinned direction stays selected and cannot open another direction’s map. Legacy pins without a destination initially match the first departure of the saved line. Only the following press opens the map. For Caltrain, the unlocked arrivals cursor selects individual trains. Hold Select on a bundled Muni, SamTrans, AC Transit or Golden Gate diagram, or a Caltrain, BART, HCC or FCC diagram to start or stop journey tracking (“Hold Sel: track trip”). Shared Hillsdale uses the selected departure, including SamTrans 251 at 341949. Bus tracking uses GPS and the displayed stop sequence, with no timetable ETA. Accepted on-route fixes place the geographic marker on the nearest route point; detours keep their GPS position, and arrival checks use the raw fix. A pink crosshair centered at x=16 in the header aligns with the route line, with 2 px strokes inside the 14 px ring. It indicates tracking is enabled, including while waiting for GPS. Geographic journeys use a green arrow outline with a transparent center. Without a measured heading the arrow follows travel order. The footer shows Live, Sched, Est, Off route, At or Passed and the relevant stop. The scheduled shape remains visible. BART uses current phone GPS when available, live predictions and the bundled timetable, including schedule fallback underground. In tracking, tap Select toggles north-up geography and the travel-order diagram. Hold Down on an untracked linear route map to choose a destination before GPS starts; Select confirms it and starts journey tracking. Hold Select can still start tracking immediately and open Destination. A blue selection bar with white bold text starts at x=25 so the route stays visible. The filled dot stays on the tracked stop. The origin stays bold while choosing. The current stop and confirmed destination are bold, passed stops lighten, and the preceding served stop is bold in a slightly darker gray unless current. Gothic has no semibold weight. Up/Down choose a stop, Select sets it, and Back skips it. Hold Down reopens the picker. Back cancels edits or returns from geography to the tracking list. Back from that list or holding Select outside the picker returns to the diagram with “Tracking off”. For buses “Est” indicates minutes based on recent GPS movement, otherwise show remaining stops or GPS status. A short vibration signals the final approach and a double vibration signals GPS-confirmed arrival. The page refreshes every 30 seconds, with passed stops gray and the next stop filled. Map Up/Down scroll stop rows or navigate the preceding/next agency region or quadrant. Select from Muni, SamTrans, AC Transit, Golden Gate Transit, HCC and FCC diagrams opens only the selected line and direction. Select again zooms to the originating stop. Up/Down advance one stop per accepted press in a five-stop window, stopping at either terminus. Geographic detail maps stay north-up with horizontal or 90° labels beside the dots. Bus and shuttle detail views use the same 166×132 px area as the overview. If fitting five stops gives less than 30% magnification, the view fits three instead. Additional visible stops retain their dots and get labels where space permits. Crowded views shorten names or narrow to three stops, retaining the preceding and following stops wherever they exist. Linear diagrams use horizontal labels and travel order. Muni, SamTrans, AC Transit and Golden Gate Transit overviews label the first stop, final terminus and boarding stop before other stops; detail views prioritize the tracker’s focused stop, the boarding stop and termini that are within the map viewport. Essential labels can use a horizontal or 90° orientation, shortened street names and, if needed, a compact label in the nearest available space with a thin gray leader. The blue pointer is reserved before text placement. Remaining overview labels appear where space permits. On an active journey, Up + Back saves its route, destination, view, last GPS index, accepted GPS fix time and matched route distance in `trip.v1` and exits. Up on a map resolves on release so either chord order works. The saved trip opens directly at the next launch and resumes on the phone’s startup handshake. During the closed app interval, phone GPS is not sampled. The saved fix time and route distance bound how far the first resumed bus fix may advance. A storage failure leaves the journey open. Up + Back on an untracked map does not exit. Stopping tracking clears the saved trip. A usable GPS fix at or beyond the selected destination is arrival evidence for both the alert and completion timer. Tracking then continues until at least seven minutes have elapsed and a fresh usable fix lies outside the tracked route perimeter (the existing route-specific thresholds, at least 220–250 m). Schedule estimates alone never complete the journey. An established Caltrain tracking session may resume after its scheduled final stop plus the stale-trip grace period; newly started stale trips remain rejected. Completion clears the saved trip and returns to the stop list. Without a destination, tracking remains active until manually stopped. Black dots mark stops on the agency-colored path. Bus and shuttle arrows follow the ordered street segment at the stop even on loops where the next stop lies behind the vehicle. The travel-direction arrow matches the footer name, using the origin initially and the focused stop after scrolling. BART and Caltrain pointers have a green outline and white interior; other route maps retain the blue arrow. Caltrain stations skipped by the selected train have gray labels and indicators, and destination selection includes served stops only. Other routes open the agency map. Back zooms out, then returns to the route or originating screen. BART opens the region containing the originating station, or the nearest regional view by phone GPS, falling back to San Francisco when location is unavailable, and Select on the overview returns to that region (350 ms page-request cooldown). San Francisco labels sit beside the leftmost station dot, raised 3 px except Embarcadero (5 px) and Daly City (0 px). Montgomery and Embarcadero shift right 1 px, Powell, 16th/Mission, Glen Park and Balboa Park shift left 1 px from their initial anchors. Other regional labels sit beside hand-selected outer station dots, with labels above/below horizontal tracks. All regions use pixel-fitted glyph spacing (one clear pixel between letters, three between words). San Francisco retains its approved top and terminal ink anchors without leader lines. The overview and remaining regions maintain at least two clear pixels from the source map; only Dublin uses a gray leader for labels whose nearest glyph is more than seven pixels from the station anchor. Airport map labels use the three-letter code followed by a capital-height airplane symbol rotated 45° upward-right. SFO appears beside its yellow-line station dot. Map station symbols come from the original artwork. Caltrain uses seven regions and a system overview based on the GTFS corridor, official fare zones and agency transfer information, with the same controls and GPS-based regional selection. Regional labels are kerned, transfer notes use the smaller glyphs, and the segment south of Tamien is dashed for weekday commute-hour service. A blue bracket identifies the originating station and hollow black rings identify transfer stations. Other tap actions fire on press unless specified otherwise. Because
`"back"` is registered, single-tap auto-exit is replaced — LIST-screen
exit is restored manually via `watch.exit()`. Any new button-triggered
request **must** keep its in-flight guard (`state.nearbyPending`,
`state.arrivalsPending`, `state.favPending`) **and** a cooldown when the
response can arrive faster than a human can press (guards serialize, they
don’t rate-limit) — button-mashing without them has crashed the watch
(AGENTS.md §12 item 12; playbook §B/§G). Beneath all of that, protocol.js
**serializes every request** — one on the wire at a time, the rest queued
(playbook §B, twelfth recurrence) — so rapid cross-action presses (e.g.
open a stop, then instantly favorite it) cost a moment of latency rather
than concurrent memory.

## 7. Timing & refresh cadence

| Behavior | Value | Where |
|---|---|---|
| Arrivals auto-refresh while screen open | 60 s | `Timer.repeat` in `openArrivals()`, `main.js:305` |
| Schedule fallback and stop-list status | With CT enabled, Caltrain uses the current GTFS schedule when 511 has no usable live prediction; HCC/FCC use the published weekday timetables when RTPI has none for a stop. SamTrans 251 uses its dated 511 GTFS schedule at stops 341955 and 341949 only. Phone fallback calendars match full local service dates per agency. In use, the phone refreshes dated holiday overrides every 24 hours, retrying failures after an hour and retaining known dates offline. Caltrain fills open slots chronologically across service types. When an individual bus or shuttle line has fewer than three upcoming arrivals, supplement it with scheduled departures up to three, within the requested page limit and excluding matches to existing predictions. Schedule candidates are retrieved per serving line and sorted chronologically before live matching and supplement caps, so frequent routes cannot exhaust the search for a quiet route. Entirely schedule-only results can fill the page. For agencies without local timetables, schedule-only 511 aimed times are used when supplied. Schedule-only minutes are gray in the left column; live arrivals stay on the left, with the gray schedule minute after the route label only when it differs by more than 2 minutes. Waits of 130 minutes or more use the 24-hour clock time. The stop page searches upcoming covered service dates for departures even when the next service is overnight or after a holiday; departures on another local service date show its numeric month/day below the minute and the label updates at midnight. An empty 511 response uses this same multi-day search. Stops with no live or scheduled arrival due within 70 minutes are dimmed and labeled “no arrivals” followed by known serving lines. For HCC/FCC, unqueried or expired RTPI observations stay visually unknown until a successful lookup; a successful empty lookup can establish no live arrivals. At combined stops, every included live source must be known before a no-arrivals state is shown. BART service times use local service-date noon minus 12 elapsed hours, and terminal calls are not listed as departures. BART, Muni, AC Transit, Golden Gate Transit, SamTrans and SF Bay Ferry use bundled GTFS schedules, in addition to CT, HCC and FCC; the two SamTrans 251 stops retain their special dated holiday schedule. The phone loads each operator’s compact timetable lazily and refuses service dates beyond the feed’s actual coverage. After a failed live lookup, a schedule-only stop is known only within its applicable timetable coverage or when a prior service date still supplies an upcoming call. Hillsdale appears once: HCC or FCC when only that toggle is enabled, GCC when both are enabled; GCC arrivals combine both shuttles and include at least one SamTrans 251 arrival from stop 341949 in each requested page when a 251 departure is available, even when shuttle departures would otherwise fill the page. Live 251 predictions take priority for this reserved place. Recent live 511 predictions survive a schedule-only refresh for up to 90 seconds after their original fetch. Hillsdale list availability also counts live route 251 within 70 minutes regardless of the SM toggle. FCC fallback rows retain A1/B1/A2/B2 labels. Its AM and PM Vintage Park entries share one displayed row while preserving both physical coordinates and aggregating fresh live status from both stop IDs. | `transitSchedule.js`, `transit511.js`, `transitCommute.js`, `transitScheduleData.js`, `transit.js` |
| Arrivals offline countdown (minutes tick down with no network) | every wall-clock minute, and immediately on a failed refresh | `tickArrivals()`, `main.js` — each arrival is anchored to an absolute due time (`a.whenMs`, reconstructed in `prepareArrivals()` from the `min` the phone sent plus `state.arrivalsAt`); the displayed minute is re-derived as `round((whenMs - now) / 60 s)` (mirrors the phone’s `serveArrivals`), so it tracks seconds internally and never drifts a whole minute. Ticks are driven by the existing minute-aligned clock `Timer` (via `updateClock()`, **no new timer**) and by `fetchArrivals().catch`. This ticks **online too** (arrivals count down smoothly between the 60 s server refreshes) and offline keeps counting from the last-known data instead of erroring. Ticks update minute values and display strings. The visible rows derive font, right alignment and color in-frame without storing layout fields for every departure. Arrivals >1 min past due are dropped (same threshold as `serveArrivals`); if that empties the list while offline the body reads “No live data”. A refresh whose response is slow (Bluetooth off / phone unreachable) does **not** wait out the 15 s `REQUEST_TIMEOUT_MS`: an `OFFLINE_FALLBACK_MS` (4 s) timer in `fetchArrivals()` drops to this offline tick early (or, on a cold open with no prior data, shows “No phone connection”), while leaving the request in flight so a recovered link still replaces the estimate with live data. This is deliberately **link-state-agnostic** — `watch.connected.app`/`.pebblekit` did not reliably flip on a Bluetooth-off drop, so the fallback bounds the wait by time instead of trying to detect the disconnect |
| Arrivals refresh — live release, no freeze (manual, “load more”, auto-refresh) | duration of the round trip (~1–2 s warm) | `fetchArrivals()`, `main.js` — the arrivals stay **LIVE, interactive, and ticking** through the round trip (no screen freeze; the old design hard-gated `draw()` on `state.refreshing`, which hid the arrivals for the whole 15 s request timeout when the link was down), so a **failed** refresh can keep counting them down offline (see the offline-countdown row above); they are released in `protocol.onBeforeParse` **only when a real data response (`"type":"arrivals"`) is about to be parsed** (playbook §B tenth recurrence), so an error/timeout keeps its arrivals. This mirrors the LIST screen’s live-through-the-round-trip release model. Scroll position survives the reload |
| Arrivals reconnect re-fetch | on the `connected` watch event and the settings-changed ping | `watch.addEventListener("connected", …)` + `protocol.onSettingsChanged` → `refreshCurrent()`, `main.js` — a mid-session Bluetooth reconnect used to leave the running app showing stale data until it was closed and reopened (nothing re-fetched: the list has no periodic refresh and pkjs doesn’t reliably re-ping on reconnect). Both handlers now re-fetch whichever screen is showing; in-flight guards serialize repeated fires. **Exception: a paginated LIST is not reloaded on the `connected` event** (`state.paginated`) — a reconnect reload returns page-0 only, so it would drop every “load more” stop and, with SF Muni off (page-0 collapses to ~just favorites), leave the user at the bottom of favorites mid-scroll. Back from Arrivals also preserves loaded pages instead of fetching page zero. Pull-to-refresh (Up-at-top) and a settings change still reload and re-baseline |
| Manual-refresh cooldown (Up at top, both screens) | 3 s | `REFRESH_COOLDOWN_MS`, `main.js` — see §6 |
| Phone-side full-arrivals cache (absorbs manual + auto refresh) | 45 s | `ARRIVALS_TTL_MS`, `transit511.js:367` |
| Agency-wide stop-info cache (lines/directions per stop + favorite has-arrivals) | 10 min fresh, then **served stale while it refreshes** | `STOP_INFO_TTL_MS` + `getStopInfo()`, `transit511.js` — one StopMonitoring call per agency, no stopcode, and the **fattest endpoint in the API** (Muni is tens of thousands of visits). **Persisted per agency** (`stopinfo.v3.<AGENCY>`, ~145 KB for Muni) and served stale-while-revalidate like the stop lists: fresh serves directly, stale serves the cached map **immediately** and refreshes behind it, only an absent map blocks (first-ever launch). Before this it was in-memory only, so — pkjs being torn down when the watchapp closes — **every** launch re-downloaded all of these and blocked the rows response on the whole fan-out (`buildRows` withInfo), the dominant cost of a cold launch. Serving a stale map is safe here: its lines/directions change on a service-change timescale, and its one time-sensitive use (the “· no arrivals” dimming) only **grays** a row, never hides it — a wrongly-dimmed stop is still shown and tappable, and the background refresh corrects it. The per-agency calls also fire **concurrently** (not serially) in `buildRows`/`getFavoriteStatus`, and concurrent callers now **share one download** (`stopInfoRefreshing`/`stopInfoWaiters`) |
| Persisted rows list (serve-as-final) | 3 min (`ROWS_FRESH_MS`) | `index.js` — a plain `nearby` request is answered instantly from this cache **as final: no `stale:1`, no revalidation** (the watch’s `scheduleRevalidate()` machinery remains in `main.js` but never triggers). `ROWS_CACHE_VERSION` is 8 so cached pages rebuild when row selection or live-wait wire data changes. The deferred-revalidation design (stale:1 → fresh follow-up 5 s later, eleventh recurrence) died 2026-07-12: its second full rows parse ~11 s into boot aborted “memory full” deterministically at the fully-carved arena (playbook §B, sixteenth recurrence). Past 3 min the cache is treated as a miss and the launch takes the normal single-parse fresh path (a “Locating…” wait instead of an instant list). Freshness beyond that is manual: pull-to-refresh sends `fresh:1` directly (seventh recurrence). Widened (“load more”) lists are not cached |
| Stop-list cache | 7 days | `STOP_CACHE_TTL_MS`, `transit511.js:38` |
| Watch request timeout | 15 s | `REQUEST_TIMEOUT_MS`, `protocol.js:48` |
| Phone HTTP timeout | 20 s | `getJSON()`, `transit511.js:45` |
| Geolocation | low accuracy, 10 s timeout, 2 min max age | `handleRequest()`, `index.js:302` |

**Rate-limit math before changing any of these:** 511 allows 60
requests/hour total. The 60 s auto-refresh + 45 s cache pair means one
open arrivals screen costs ≤ 60/hr worst case by itself — shortening
either value can blow the budget (AGENTS.md §12 item 6). Cached arrivals
still tick down correctly (absolute times recomputed at serve time), so a
longer cache degrades freshness less than you’d expect.

## 8. Favorites (owned by the PHONE)

Favorites live in phone localStorage (`favorites.v1` —
`[{agency, code, name, hide?}]`), not on the watch. **Star toggles are
visibility, never deletion**: Select on the watch’s arrivals screen and
the settings page’s show/hide toggles both flip the `hide` flag (a brand
new star creates the record). A hidden favorite’s stop can still appear
as an ordinary unstarred nearby row when physically close — starring it
there unhides it. Deletion is settings-page only: per-favorite 🗑
toggles, confirmed by a dialog at save time (`clayCustomFn`).

| Behavior | Value | Where |
|---|---|---|
| Favorite storage | Preserve every active favorite; retain at most `max(0, 100 − active count)` hidden historical records, shedding the oldest hidden records first. Active favorites can exceed 100. If localStorage rejects a write, the watch reports “Favorite not saved” and Clay shows a Pebble notification; the prior favorite list remains intact | `saveFavs()`, `fav` handler and `webviewclosed`, `index.js`; `toggleFav()`, `main.js` |
| Hide a favorite from the list | (a) farther than `hideFavKm` setting (default 19 km / ~12 mi) — **× `railRadiusX` for a rail favorite** (a `RAIL_AGENCIES` stop or one at a `METRO_HUBS` station, see §9; `stopScale()` gives the per-stop reach and `getFavoriteStatus` returns `far:1`, so rail knowledge stays inside the provider) — reappears when near; (b) `hide` flag (watch unstar or settings toggle). Both keep it saved and cost no payload bytes or API calls while hidden | `buildRows()` + `maxCheckM` arg to `getFavoriteStatus()`, `index.js` / `transit511.js` |
| Delete a favorite | settings page 🗑 toggle + save; `window.confirm` dialog in the webview (degrades to no-dialog if Clay’s DOM changes — see `clayCustomFn`) | `showConfiguration` / `webviewclosed`, `index.js` |
| Dim a row (favorite or nearby stop) | no live prediction due from one minute ago through the next 70 minutes (subtitle gains “· no arrivals” and known serving lines). Determined from agency stop-info prediction timestamps; a failed lookup with no information stays unknown. No per-stop 511 calls | `buildRows()` + `buildMoreRows()`, `index.js`; `getStopInfo()`, `transit511.js` |
| New favorite position | added to the front of the saved list | `fav` handler, `index.js` |
| A favorite reached by scrolling **keeps its star** | Every row the phone sends carries the `f` flag, wherever it sits: the page-0 nearby block (`buildRows`) and “Load more” pages (`buildMoreRows`) both star a stop that is a favorite but didn’t make the favorites block — past the hide line, or capped out of it once you have more than `FAV_ROWS_MAX`=10 favorites. Without it, exactly when there are too many favorites to hold in your head, the surplus ones read as ordinary stops and look **unfavorited** (fixed 2026-08-06; the load-more half predates it). Hidden favorites stay unstarred on purpose — hiding says “don’t treat this as a favorite”, and starring the plain row is how you bring it back | `buildRows()`, `buildMoreRows()`, `index.js` |
| “Load more” stop identities | The phone persists the identities actually delivered in the current list after payload budgeting. Every later search excludes those identities and prioritizes unseen favorites, even if they are outside the opening hide distance. The opening favorites block carries `b:1` so only those rows stay pinned in the watch retention window. | `respond()`, `buildMoreRows()`, `index.js`; `setRowsFromResponse()`, `trimRetained()`, `main.js` |
| Adding a favorite never silently deletes an active favorite | The 100-record budget applies to hidden historical records after reserving space for every active favorite. If active favorites exceed 100, all remain and hidden records are discarded oldest-first. A failed localStorage write leaves the previous list intact and reports failure through the watch or a Pebble notification from Clay | `saveFavs()`, `index.js`; `toggleFav()`, `main.js` |
| Star state is **set, not toggled** | The watch sends the state it wants (`w:1`/`w:0`); the phone applies it idempotently. As a blind flip it was only correct while the watch’s ★ flag was — and the rows cache (below) could serve rows built *before* a favorite existed, so re-starring an apparently-unstarred stop silently **hid** it. Legacy watch builds send no `w` and still get the old flip | `protocol.setFav()`, `main.js`/`protocol.js`; `fav` handler, `index.js` |
| Rows cache is **invalidated** whenever favorites or settings change | The cached list embeds the favorites block and every row’s ★ flag, and it is served **as final** (no revalidation). Nothing dropped it on a favorite change until 2026-07-14: starring a stop, quitting, and relaunching inside the 3-minute window replayed the pre-favorite rows — the stop came back unstarred, and re-starring it hid it (row above). Dropped, not patched: a newly starred stop may not even be among the cached rows | `clearRowsCache()`, `index.js` |
| Favorite records **self-heal** on each list build | `name` is recomposed through `stopLabel()` (records written before it existed read “Bayshore Caltrain St” twice over, with nothing telling the two platforms apart), and `code` is migrated when the stop it named has been retired — a BART favorite saved against a *platform* before stations were collapsed (`canon` from `getFavoriteStatus`); left alone it would resolve to nothing forever. Records that the migration lands on one stop are then merged | `buildRows()` + `dedupeFavs()`, `index.js` |
| A favorite beyond the hide line still shows as an **ordinary** row | It is dropped from the favorites block (`far:1`), but it is **not** suppressed from the nearby block — doing both made a station starred from a deep “load more” page (radius grows to 200 km, past the 19 km `hideFavKm`) vanish from the list *entirely*, starred and unstarred alike, with no way to reach it from the watch | `favKeys` / `shownAsFav()`, `index.js` |
| One-time migration | removed from the watch 2026-07-12 (completed on the only device this app runs on) to free bytecode; the phone still accepts a `mig` field on nearby requests | `importLegacyFavs()` in `index.js` |

## 9. List content & caps

| Behavior | Value | Where |
|---|---|---|
| Row order | favorites (nearest first, **capped at the 10 nearest** — `FAV_ROWS_MAX`, raised from 6 with the 2026-07-12 budget relaxation below; dist-unknown favorites sort last and cap out first) then nearby stops (nearest first); total capped at 14 (`WATCH_LIST_CAP`, mirrors the watch’s `MAX_LIST_ROWS`). Capped-out favorites stay saved and reappear when nearer. 13 uncapped favorites once filled 1143 B alone and crashed the watch (playbook §B, fifteenth recurrence) | `buildRows()`, `index.js` |
| “Nearest” = **effective distance** | Both blocks (favorites and nearby) order by `eff` = real distance ÷ `railRadiusX` for a rail stop, ÷ 1 for everything else (`stopScale()`; the provider returns `eff` beside `dist`, so `index.js` never learns which stops are rail). At 5× a station 3 km out ranks like a 600 m bus stop and interleaves with them; at the 1× default `eff` == `dist` and ordering is exactly as it was. Rows always **display the real distance** — `eff` is a sort key and is never shown. Payload shedding pops the effective-farthest tail, so a scaled-in station is not shed ahead of a bus stop that ranks below it | `stopScale()` + `findNearbyStops()` / `getFavoriteStatus()`, `transit511.js`; `favRows` `_d`, `index.js` |
| What counts as a **rail stop** | Decided **per stop**, not per agency: every stop of `RAIL_AGENCIES` (BA, CT, SB), **plus any stop within `HUB_NEAR_M` = 100 m of one of the 12 `METRO_HUBS`** — Muni Metro’s subway stations (Embarcadero, Montgomery, Powell, Civic Center, Van Ness, Church, Castro, Forest Hill, West Portal, Chinatown–Rose Pak, Union Square/Market, Yerba Buena/Moscone). Those trains are grade-separated and BART-fast while the same lines on the surface are not, so Muni cannot be flagged agency-wide, and 511 publishes nothing that separates them (no `ParentStation`, no mode field, and “Station” in the name also matches surface stops like “Ocean Ave/Balboa Park BART Station”). The hubs are held as **coordinates**, so one proximity test covers both the platforms (within ~50 m of the centroid) and **the stops on the same corner**, which are the same walk once you have decided the train is worth it: 2–7 extra stops per station at 100 m, where 250 m would be 17–24 downtown and hand one intersection most of the list. Stops explicitly named for BART or Caltrain, or within 200 m of a bundled Caltrain or cached BART station, also inherit the multiplier, including HCC/FCC/GCC and SamTrans transfer stops. The test is agency-blind (a Golden Gate stop outside Embarcadero scales too) and is skipped entirely at `railRadiusX` 1 | `METRO_HUBS` / `nearMetroHub()` / `stopScale()`, `transit511.js` |
| Watch list retention | **`LIST_RETAIN_MAX` = 30 retained rows; loading is unlimited.** Down at the bottom appends for as long as stops exist; once the list is full, appending **evicts the oldest rows outside the opening favorites block** (`trimRetained()` — opening favorites stay pinned at the head; selection and the scroll window shift with the rows). Memory is bounded by the cap, not by how far you scroll. Rows you scrolled **far** past are eventually gone if you scroll back up (Up at the top reloads the list from where you are); the cap is sized so a **screen or two** of scrolled-past stops survives, so a fast scroller who overshoots a stop can back up to it (why it went 24 to 30 on 2026-07-17 — right after a load-more the retained rows above the cursor are `30 - favCount - MORE_PAGE - 1`, about 2 screens at the full 10-favorite worst case, `VISIBLE_ROWS` about 5). Pagination uses the phone’s persisted delivered-stop identities, so eviction never rewinds it. Was `MAX_LIST_ROWS`=14; **removing the cap entirely on 2026-07-13 crashed real hardware with “memory full”** (playbook §B, seventeenth recurrence — the load-more page parses beside the retained list). Both 24 (from 14) and now 30 are conservative steps, **unmeasured until confirmed on hardware** (chunk headroom on a deep scroll of a full list) — raise it only against the §F instrumentation | `LIST_RETAIN_MAX` + `trimRetained()`, `main.js` |
| Nearby stop count | `maxStops` setting (default 8) is a **starting default, not a ceiling**: it shapes the opening screen (extended through dense clusters, `WATCH_LIST_CAP`=14 rows on page 0). **Down at the bottom appends unseen stops without limit, prioritizing saved favorites** (retention is capped and slides — see the retention row below). The phone records delivered stop identities after payload budgeting and excludes only those identities on subsequent pages. Unseen saved favorites are resolved independently of the search radius and placed first on later pages, including those beyond the opening hide-distance threshold. `hardCeiling` grows with delivered stop count. Empty intermediate radius pages are retried automatically; loading stops only when the phone returns no rows at `MORE_RADIUS_MAX_M` | `selectNearbyStops()` + `HARD_STOP_CEILING`, `transit511.js`; `fetchMore()`, `main.js` |
| Search radius | `radiusM` setting, default 500 m for the page-0 list; “load more” starts at the larger of the saved radius and `MORE_RADIUS_M`=5000 m, then doubles that radius per request page up to `MORE_RADIUS_MAX_M`=200 km. Empty pages advance the radius instead of ending pagination, and Down from “No stops nearby” can start the wider search. It was a flat 5 km until 2026-07-13  — once you’d seen every stop inside it, every further Down returned an empty page and the watch latched “no more stops” for good. Widening costs no 511 calls (agency stop lists are already cached; radius is just a filter). HCC/FCC static shuttle stops are searched to at least 50 km because their route stops can be farther than the 4 km slider maximum. **Rail stops search out to `radiusM` × `railRadiusX`** (`stopScale()`), so a far station is in the candidate set at all; the same scaling ranks it (row above). Because a Muni stop’s scale depends on *where* it is, the loop gates twice: everything inside `radiusM` × `railRadiusX` is measured, then re-tested against its own `radiusM` × `mult` (so the hub lookup only runs on what survives the wide scan). The rail filter `dist ≤ radiusM × mult` is exactly `eff ≤ radiusM`, so the candidate set is “everything with effective distance ≤ radius, ordered by effective distance”  — widening the radius only **appends** stops that rank after those already shown, which is what keeps index-based `off` pagination duplicate-free even at 30×. Scoped to favorites only until 2026-07-13, when the multiplier was deliberately extended to unstarred stops as well | settings, `transitCommute.js`, `index.js`; `buildMoreRows`, `index.js` |
| Local geographic map labels | Phone-rendered labels sit at least 4 px inside the 192×160 map. Bus and shuttle labels wrap at word boundaries in 14 px rows, up to three for the focus, origin and terminals and two for nearby stops. Every stop favors horizontal text, including wrapped and compact intersection names, before trying rotation. Choose the nearest visible letter within 12 px of the stop center for local placements. Empty space in a label does not block other map features. Rotate its 1 px bold stroke with the letters (right for horizontal text, up for vertical text) and include it in the measured line length. Preserve 2 px clearance from route ink and markers. Use a recognizable shorter name in tight spaces. The footer allows 23 characters. Keep bay, platform, gate, stop and terminal identifiers together, and preserve direction on paired stops. See [Transit maps](docs/TRANSIT-MAPS.md). |
| Map payload | Agency raster is a 1024-character hexadecimal string (64×64 bits); route diagram pages contain at most 10 stop names, each at most 25 characters. The phone constructs a served-stop-only destination picker using the same journey response before tracking starts. Map entry waits for nearby and arrivals requests to finish. Back from a map region waits for its current layer request to finish before zooming out. The watch releases list/arrival/menu rows on entering a map. Full route data stays on the phone. The phone converts network grids and line geometry to sparse planes on demand. All maps reuse the same 192×160 monochrome watch bitmap. A busy header leaves the previous map visible until the first new plane arrives. Rail map corrections are composited on the phone before transmission so original label pixels never flash during layer rendering. The focused bold label plane is sent first, immediately followed by the green direction arrow, then the gray corrections and ordinary map artwork. The phone preloads the line overview, initial zoom and adjacent sections into a six-page memory cache. The watch persists the last matching route page for offline reopening under a versioned key; bump the key when its rendered labels or page format changes so older installed styles are never replayed. Agency grids remain on the phone. BART uses an adapted 192×160, eight-color system map with one reusable 3840 B one-bit mask and up to 1900 Base64 characters per color-plane response. Layers are drawn on separate frames as they arrive, with the map framebuffer retained across clock updates. The BART overview and 11 region pages are available for daytime and evening service. When opened from a selected BART arrival, nonselected line colors dim 50%; the selected line stays full strength, a white-centered green direction pointer is centered on the selected track’s actual station dot, which is cleared from the composited artwork under the arrow; it follows the local track angle in travel direction (the incoming track at a terminus), inactive solid stop dots are gray (including the OAK airport terminal when another line is selected), while station connector lines and hollow interchange rings remain black. The selected bold station label has 1 px of additional letter spacing. Outside San Francisco, shift the focused label by the smallest available offset of up to 8 px if its glyphs would overlap the arrow, leaving at least one clear pixel between the repositioned label and other map ink. The departure time determines the daytime or evening artwork when available; if that artwork omits the selected track at the originating station, use the other service period. The generator stores focused label masks and provides overlapping journey pages for the preceding, current and following stations. Caltrain uses the same 192×160 color-plane format for its overview and seven overlapping regional pages, with the agency red for its rail line. Dynamic geographic route pages use bold focused labels with 1 px of extra letter spacing, and the direction pointer follows the local track in travel order. BART journey tracking uses the same regional artwork with overlapping sections to keep the preceding, current and following stations visible when they exist. | `transitMap.js`, `mapTile.js`, `main.js` |
| AppMessage buffers | 3072 B inbound, 1024 B outbound (`Message` options in `protocol.js`); inbound covers final UTF-8 response budgets and AppMessage overhead; non-row responses are capped at 2600 bytes, and outbound covers compact watch requests. | `protocol.js` |
| Rows payload budget | **1600 B for page-0 lists** (`ROWS_BUDGET` — fits all 14 rows at ~100 B each); **1000 B for “load more” pages** (`MORE_BUDGET` — fits a full 8-stop `MORE_PAGE`; still tighter than page 0 because a load-more response parses beside the retained full list). **Relaxed 2026-07-12 from 880 B / 400 B** — 32 KB-arena trades (playbook §B seventh/thirteenth/fifteenth recurrences; the 400 was sized to a measured ~750 B worst-case free chunk) lifted by the 72 KB heap on firmware ≥ v4.21.0. Revert both (and `FAV_ROWS_MAX` to 6) for any 32 KB-firmware device. Enforced on the **final UTF-8 byte count** of the serialized payload in `respond()` (`id`/`stale:1` overhead included; budgeting before they were appended once put 884 B on the wire and crashed the watch mid-parse). Rows with a live prediction carry one optional absolute ETA in Unix seconds; the watch formats the wait outside draw, and the payload budget still applies. The budget is **absolute**: farthest non-favorite stops shed first, then favorites farthest-first as last resort (shed floor is 1 row, with an explicit error if even that row exceeds the budget — “favorites never shed” let 13 favorites ship a 1143 B payload that crashed the watch parse, playbook §B fifteenth recurrence) | `ROWS_BUDGET`/`MORE_BUDGET` + `respond()`, `index.js` |
| Pinned record (watch) | **6 arrivals**, one stop, `pin.v1` in watch `localStorage` (`MAX_ARRIVALS`, `pinned.js`), including the selected destination for non-Caltrain routes, flags for every saved departure on that route, its canonical route identity and raw GTFS headsign when they differ, Caltrain train numbers, scheduled stop clock times and schedule-only flags. Roughly 350 B plus at most those two strings for the selected route, restored at boot and checked when opening arrivals; written when pinning the route. If the selected departure falls outside the first six results, its route gets one slot in the snapshot and the six records remain chronological. A failed write or removal reports “Pin unchanged” and preserves the previous pin state. Sized against the ~1.2 – 1.6 KB of free chunk a rows response needs to parse (playbook §B): raising it trades that headroom for scroll-back you can only see after a relaunch | `MAX_ARRIVALS`, `src/embeddedjs/pinned.js` |
| Persisted arrivals (phone) | **4 stops**, newest first, `arrivals.v1.<AGENCY>:<code>` (`ARRIVALS_KEEP`). The only cache with no natural ceiling — a stop list is per agency, this is per stop — so an index key (`arrivals.idx.v1`) holds the order and eviction needs no key enumeration | `ARRIVALS_KEEP`, `transit511.js` |
| Arrivals per stop | default 6; **Down “load more” raises it** to `ARR_MAX`=10 (`req.lim` → `MAX_ARRIVALS` cap on the phone) | parse loop `transit511.js` (`limit`); `state.arrLimit`, `main.js` |

## 10. Text truncation lengths

| Text | Cap | Where |
|---|---|---|
| Nearby stop name | Raw provider name (up to 64 chars at collection), fitted on the phone to the 188 px Gothic-Bold 18 list title lane and 24 UTF-8 bytes including any direction suffix. Retain the complete name whenever both budgets permit. | `stopLabel()`, `displayNames.js`, `index.js` |
| Favorite name from cached stop list | Same fitting policy; reserve an additional 16 px for the favorite star. Retain the saved name and direction token when raw provider data is unavailable. | `getFavoriteStatus()`, `buildRows()`, `index.js` |
| Arrivals header (stop name) | Reuse the fitted row name, then fit to the actual `HEADER_TEXT_W` on the watch. | `draw()`, `main.js` |
| Route/line | 10 chars, tokenized per agency by `lineToken()`: bus route numbers are already short (cut at 4); **BART** takes its colour initial in list subtitles only (see §5) and keeps the full “Yellow-N” on the arrivals screen; **Caltrain** publishes a *service pattern* rather than a route, so it keeps Local / Ltd / Express / Bullet / S County labels instead of the meaningless “Loca” produced by the blanket 4-char cut. The stop-list subtitle displays Express as Exp; arrivals keep Express. | `lineToken()`, `transit511.js` and stop-list formatting in `index.js` |
| Destination (arrivals screen) | Fit within 142 px of Gothic-Regular 14 and 24 UTF-8 bytes. Preserve the full provider destination if it fits. When two verified headsigns differ, select the most descriptive one that fits after applying minimal street-type abbreviation; use the shorter alias if necessary. | `displayNames.js`, `cleanDest()`, `canonicalDestination()` |
| Linear map stop name | Fit within 167 px of Gothic-Bold 18 (supports the bold focused/destination label) and 25 UTF-8 bytes. Preserve full stop names and AM/PM designations where they fit. | `displayNames.js`, `transitMap.shortName()`, `transitJourney.js` |

**Stop and destination labels preserve detail until a constraint is reached.**
All providers share `displayNames.js` on the phone. It measures basic ASCII
advances using the [Renaissance metrically compatible Pebble font data](https://github.com/pebble-dev/renaissance), reserves the direction suffix and
favorite-star width, and counts UTF-8 bytes rather than characters. The actual
watch font still performs final pixel fitting. Full names such as “Powell
Street” remain intact if they fit. Over-budget names first abbreviate street
types or standard terminal qualifiers, then retain both intersection segments
by dropping redundant suffixes and using `&` where necessary. If that still
cannot fit, reserve a share of the width and bytes for the cross street before
shortening either segment. A verified complete shorter alias may replace an
overlong name, and hard fitting is the last resort. This keeps the original
watch payload caps while preserving the distinction between streets, stations,
and destinations. No new watch bytecode or alternate-label strings are sent.


On-screen fitting on top of these caps is `ellipsize()` (binary-search,
called only inside `begin()/end()`, results cached per row **while the row
is in the visible scroll window and released once it scrolls away** — both
screens; a permanent cache retained ~1 KB of fitted duplicates on a full
list and crashed a refresh parse, playbook §B eighth recurrence). Raising
the phone-side caps raises payload size — re-check the payload budgets in §9.

The truncation marker is a **period** (`TRUNC`, `main.js`), not an ellipsis:
the marker’s width comes out of the text’s budget, and a “.” is several
pixels narrower than a “…”, so more of the name survives. This is *not* the
same glyph as the “…” busy indicator in §5 — that one means “refresh in
flight” and stays an ellipsis.

## 11. Settings (Clay — `src/pkjs/config.js`, defaults `DEFAULT_SETTINGS` in `index.js`)

| Setting | Default | Notes |
|---|---|---|
| `apiKey` | “” (dev: seeded from `localSecrets`) | Phone-only, never sent to watch |
| `agencies` | SF, BA, CT, HCC, FCC, AC, GG, SM, SB | Toggles (CT = Caltrain, HCC = Hillsdale Caltrain Commuter, FCC = Foster City Commuter, SB = SF Bay Ferry) + free-form `ExtraAgencies` codes for other 511 operators. HCC and FCC use Peninsula Shuttles RTPI plus published schedule fallbacks, with no 511 API key. A one-time settings migration adds both shuttle toggles to existing installs. |
| `radiusM` | 500 | Nearby search radius (× `railRadiusX` for rail stops) |
| `railRadiusX` | 1 (slider 1–30) | How much farther a train or ferry is worth going than a bus. Scales a rail stop’s **reach** (nearby search radius `radiusM` × this; favorites hide line `hideFavKm` × this) and **rank** (real distance ÷ this), for favorites and unstarred stops alike — see §8 and §9. Rail means BART/Caltrain/ferry plus anything at a Muni Metro subway station (§9), which is why the Clay label reads “Train distance multiplier” rather than naming two agencies. Displayed distances stay real. 1 = off |
| `maxStops` | 8 | Soft cap, see §9 |
| `hideFavKm` | 19 (slider 1–100) | Favorites beyond this are left off the watch list, see §8 |
| Favorite stops section | dynamic | Per saved favorite: a `Show_<agency>_<code>` show/hide toggle (sets/clears `hide`) plus a `Del_<agency>_<code>` 🗑 delete toggle (confirmed at save). Appended before the submit button each time the page opens (`showConfiguration`) |

Settings live on the phone. The watch can read and set agency toggles through the `agencies` request, including previously configured extra codes. Writes are explicit on/off states, persisted immediately, and invalidate the row cache. Back from Agencies starts a fresh list search. Phone-side settings changes still send a `SettingsChanged` ping. To add one: `config.js` field →
`webviewclosed` reader → `DEFAULT_SETTINGS` (AGENTS.md §8).

## 12. Startup behavior (`main.js:401-407`)

- **If a stop is pinned, boot opens on it instead** (§13): `loadPin()` runs
  before anything is asked of the phone, so the first frame is real minutes
  even with the phone dead. The pinned copy is the only thing this app
  stores on the watch.
- Otherwise the list is empty until the first response, with status
  “Connecting…” (or “Waiting for phone…” if pebblekit isn’t connected).
- If the phone’s rows cache is under 3 min old (`ROWS_FRESH_MS`), the
  first reply is that cached list, served as final — no revalidation
  follows (see §7’s persisted-rows entry; the old 5 s deferred
  revalidation crashed the watch, playbook §B sixteenth recurrence).
  Older cache = the launch waits through the normal locate + fetch
  (“Connecting…” until the single fresh reply lands).
- The **phone initiates** the first fetch via a `SettingsChanged` ping
  from its `ready` handler — the watch never requests at boot (race, see
  AGENTS.md §6). Recovery if the ping is lost: Up at the top of the list.

## 13. Working with no phone, no GPS, and no network

Three separate failures, three separate answers. They compose: with all
three at once the pinned stop still counts down.

### The principle

**Arrival times are absolute.** 511 returns `ExpectedArrivalTime`, the phone
stores it as `when`, and the watch reconstructs `whenMs` on receipt. A
displayed minute is always `round((whenMs - now) / 60000)`, so a countdown
needs no network, no phone, and no refresh — only arithmetic. Everything
below follows from that one fact, which is why the feature costs so little
code.

### GPS off or refused: a remembered fix

`locate()` in `index.js` escalates: the normal request, then one retry that
accepts anything the OS already holds (`maximumAge` an hour, 3 s timeout — 
this is what answers when GPS is off but the phone has been on wifi all day),
then `lastfix.v1` from a previous run. Only when all three miss does the
request return “No phone location”, which is what it did unconditionally
before.

Nearby search was **already** offline-capable: `findNearbyStops` is pure math
over the cached agency stop lists, so a lat/lon was the only missing
ingredient. The remembered fix is never silently passed off as current — the
rows response carries `fix`, its age in minutes, and the watch replaces the
header title with “Location Nm old” (§5). The rows cache stores the fix
*timestamp*, not its age, so a cached serve discloses the same staleness
rather than under-reporting it by the serve window.

### Network down: the phone serves what it has

`fullArrivalsCache` is now persisted (`arrivals.v1.<AGENCY>:<code>`), because
pkjs is torn down when the watchapp closes and the in-memory copy was empty
on every launch. `ARRIVALS_TTL_MS` still decides what counts as **fresh**;
disk only widens what happens when the fetch **fails** — serve what we have
and say how old it is, rather than an error row. A failed request preserves
the last successful snapshot. A successful empty StopMonitoring response is
persisted as an authoritative no-live-arrivals snapshot, with a completeness
flag distinguishing an empty full result from a capped partial one.

Responses carry `asof`, the epoch ms the predictions were **fetched**, which
is not when they arrive. The watch anchors every `whenMs` to it. Anchoring to
`Date.now()` instead restarted every countdown from scratch, so a
four-minute-old “3” showed as “3” and the bus was gone before the number
moved. Past `OFFLINE_STALE_MS` (90 s, comfortably above the phone’s 45 s
rate-limit cache) the response is labelled with the usual offline footer.

### Phone dead: the pinned stop

Nothing of ours runs once the app closes — pkjs dies with it and the
watch VM dies. So the watch keeps its own record, `pin.v1` in
`localStorage` (`pinned.js`): written on every Back off an arrivals screen
(it is the most recently looked at stop either way) and cleared only by Back on the
stop screen, which is the one unambiguous place to unpin. Boot
reads it before anything is asked of the phone, which is why the first
frame is real minutes with no phone at all.

The gestures (§6), after two failed designs. **Hold Down** reveals the
route cursor; **press Select** commits the route under it and pins it, staying in
the app and handing Up/Down back to scrolling; **Up + Back together** leaves
while keeping the pin; a plain **Back** off the list just leaves, keeping it.

Pinning by holding Back is gone and **cannot be made to work**. It was
tried at 500 ms and again at 250 ms and neither fired on hardware: the
firmware claims a held Back for its own exit before the app is allowed to
see it (user, 2026-08-11: “the back button to clear always overrides the
press and hold”). The double tap went with it — its first tap had
already closed the screen, so the second had to be caught on the LIST,
which was more machinery than the gesture deserved. Pinning moved to
Select, and leaving-while-pinned to a chord,
which is not a hold and so races nothing.

**Not here yet: the launcher subtitle.** Showing the pinned times under the
app name is a separate piece of work on its own branch. It is not merely
unfinished — committing AppGlance slices puts the watch into a reboot
loop, so nothing in this tree may write one.

### Cost

Watch bytecode loads into the same arena as the heap, and this change adds
`pinned.js`, a boot-time `JSON.parse`, and the cursor state. Measured on
hardware from the §F instrumentation line: **25,040 bytes of free chunk at
idle**, against 32,768 available. The parse runs once at boot when the
arena is emptiest, and the blob is an order of magnitude smaller than the
rows payload that `main.js` documents as needing 1.2 – 1.6 KB. Headroom
has still only been measured at idle, not under a rows or arrivals parse,
which is where every recorded crash actually happened.
## Cost

The watch side grew **+4,406 bytes of compiled bytecode** (`mc.xsa` 18,135
→ 22,541, +24%), and bytecode loads into the same arena as the heap:
`pinned.js` (1,459 B), the gestures and cursor in `main.js` (12,882 → 15,122,
+2,240 B), and `protocol.js` (2,517 → 2,732, +215 B). On firmware ≥ v4.21.0 that arena is 72 KB (`src/c/mdbl.c`); on
32 KB firmware this change is **not safe unmeasured**. Confirm headroom from
the §F instrumentation line on hardware before trusting it (AGENTS.md §12.13).

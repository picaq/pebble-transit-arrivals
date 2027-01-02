
# Transit Minute — Pebble Time 2 starter app + framework

Live Bay Area transit arrivals and departures on your wrist,
the watch shows nearby stops (plus your ★ favorites), and opening a stop shows
live predictions that refresh automatically. Supports **SF Muni, BART,
Caltrain, HCC and FCC shuttles, AC Transit, Golden Gate Transit, SamTrans,
and SF Bay Ferry**. 511.org provides live data for its agencies. All listed agencies have clearly marked timetable fallbacks from the bundled service schedules.


<table align="center">
  <tr>
    <td><img width="400" alt="image" src="https://github.com/user-attachments/assets/9aaf7153-a559-47f9-a5ef-5752be035a50" />
</td>
    <td><img width="420" alt="2026-08-24 16 39 25" src="https://github.com/user-attachments/assets/a6e2dada-5d92-4129-8c0c-3b0e0f47e8e0" /></td>
  </tr>
  <tr>
    <td><img width="420" alt="2026-08-24 16 42 35" src="https://github.com/user-attachments/assets/708cbdbd-afc7-410a-b476-724c09a6679e" /></td>
    <td><img width="420" alt="2026-07-09 11 20 59" src="https://github.com/user-attachments/assets/95c979fd-bd8e-49c6-8eb2-a54bda7ed2d2" /></td>
  </tr>
</table>


| Code | Agency | Modes |
| --- | --- | --- |
| `SF` | SF Muni | Bus, Muni Metro light rail, historic streetcar, cable car |
| `BA` | BART | Heavy rail (subway/metro) |
| `AC` | AC Transit | Bus, including Transbay |
| `GG` | Golden Gate Transit | Bus, ferry |
| `SM` | SamTrans | Bus |
| `SB` | SF Bay Ferry (WETA) | Ferry |
| `CC` | County Connection (CCCTA) | Bus |
| `CT` | Caltrain | Commuter rail |
| `HCC` | Hillsdale Caltrain Commuter Shuttle | Shuttle |
| `FCC` | Foster City Commuter Shuttle | Shuttle |

The built-in agencies have settings toggles; `CC` and any other
[511 operator code](https://511.org/open-data/transit) go in the “Extra
agency codes” field. HCC and FCC use Peninsula Shuttles RTPI and do not need
a 511 API key. Only `SF`, `BA`, `CT`, `AC`, `GG`, `SM`, `SB`, and `CC`
get a shared brand color on the stop list and Agencies screen (`AGENCY_COLORS`, `design.md` §5) —
every other extra code still works, just drawn in gray.

This repo doubles as a **boilerplate for future Pebble apps**. `AGENTS.md`
contains the machine-facing development guide
(environment rules, project conventions, doc links); this README covers the
tasks only a human can do. The app is written in **JavaScript** using
Pebble’s modern **Alloy** framework (no C required).

```
├── README.md                 ← you are here (human setup tasks)
├── AGENTS.md                 ← primary agent development guide
├── package.json              ← app manifest (name, UUID, message keys)
├── docs/511-API-NOTES.md     ← transit API reference & quirks
├── docs/TRANSIT-SCHEDULES.md ← schedule fallback sources and update dates
├── docs/ARCHITECTURE-AND-MEMORY.md ← why the watch is a thin client (READ ME)
├── docs/WATCH-DEBUGGING-PLAYBOOK.md ← crash debugging decision tree
├── docs/TROUBLESHOOTING.md ← reusable fixes indexed by symptom
└── src/
    ├── embeddedjs/           ← runs ON THE WATCH (UI and buttons only)
    │   ├── manifest.json     ← every watch module must be listed here
    │   ├── main.js           ← screens, rendering, button handling
    │   ├── pinned.js         ← the pinned stop (the ONLY watch storage)
    │   └── protocol.js       ← watch side of the watch↔phone protocol
    └── pkjs/                 ← runs ON YOUR PHONE (everything else)
        ├── index.js          ← settings + favorites + geolocation + router
        ├── config.js         ← settings page (Clay)
        ├── transit.js        ← provider dispatcher
        ├── transit511.js     ← 511.org client
        ├── transitCommute.js ← Peninsula Shuttles RTPI client
        ├── transitSchedule.js ← schedule fallback logic
        └── transitScheduleData.js ← checked-in schedules and stop locations
```

**Why is the watch side so small?** The watch’s JS VM gets 32 KB for
*everything* — including the app’s own compiled code — so the watch only
draws and handles buttons, while the phone does location, networking,
sorting, and formatting. The full story (including the firmware update
that will eventually lift the limit, and how to watch live memory numbers
with `pebble logs`) is in **docs/ARCHITECTURE-AND-MEMORY.md**.

## Human-initiated tasks (do these once)

### 1. Install the Pebble SDK

The original Pebble SDK is defunct (Pebble Inc. shut down in 2016); this
project uses the community **Rebble** toolchain. Full instructions for your
OS: https://developer.repebble.com/sdk

**Verified path on Ubuntu / WSL Ubuntu 22.04:**

```bash
sudo apt install nodejs npm libsdl2-2.0-0 libglib2.0-0 libpixman-1-0 \
                  zlib1g libsndio7.0 python3.10-venv
curl -LsSf https://astral.sh/uv/install.sh | sh   # installs uv (adds it to PATH)
uv tool install pebble-tool
pebble sdk install latest
```

(`python3.10-venv` isn’t in Rebble’s own docs, but `pebble sdk install` fails
without it — the SDK installer builds a Python venv that needs `ensurepip`.)

Verify with:

```bash
pebble --version   # expect: Pebble Tool v5.x (active SDK: v4.17 or newer)
```

Alloy projects require a recent SDK (4.9+).

**If you’re on WSL**, also install a way to open URLs in your Windows
browser — `pebble emu-app-config` (step 5) and similar commands shell out to
`webbrowser.open_new()`, which fails inside WSL with no browser binary:

```bash
sudo apt install -y wslu
export BROWSER=wslview   # add to ~/.zshrc / ~/.bashrc to make permanent
```

### 2. Personalize the manifest

- In `package.json`, set `name`, `author`, and `displayName`.
- Generate a UUID and paste it into `pebble.uuid`:

  ```bash
  python3 -c "import uuid; print(uuid.uuid4())"
  ```

> **If the build complains about project scaffolding** (e.g. missing manifest
> fields): run `pebble new-project --alloy scratch`, compare its generated
> `package.json` / `src/embeddedjs/manifest.json` with this repo’s, and merge
> any fields your SDK version expects — keeping this repo’s `messageKeys`,
> `capabilities`, `dependencies`, and the `modules` list.
>
> This repo already includes the `wscript` and `src/c/mdbl.c` files that
> `pebble build`/`pebble package install` require for a `"moddable"`-type
> project — don’t delete them even though this app has no hand-written C
> code; they’re generic boilerplate the SDK’s build system needs to exist.

> **Note:** until you replace the placeholder UUID above, running *any*
> `pebble` command from inside this directory will crash with `ValueError:
> badly formed hexadecimal UUID string` (pebble-tool tries to parse
> `package.json` for analytics on every invocation). Fix the UUID first.

### 3. Install the Pebble package

From the project root:

```bash
pebble package install @rebble/clay            # settings page
```

(The app takes its location fix on the phone via PebbleKit JS
`navigator.geolocation`, so `@moddable/pebbleproxy` is no longer needed.)

### 4. Get a free 511.org API key (for 511 agencies)

1. Request a token at https://511.org/open-data/token (email verification).
2. The key arrives by email. **Do not commit it to the repo.** Copy
   `.env.example` to `.env` and paste the key in as `TRANSIT_511_API_TOKEN`:

   ```bash
   cp .env.example .env
   # then edit .env and set TRANSIT_511_API_TOKEN=<your key>
   ```

   `.env` is git-ignored. Then run:

   ```bash
   node scripts/inject-api-key.js
   ```

   This writes `src/pkjs/localSecrets.js` (also git-ignored), which
   `index.js` uses to pre-fill the Clay settings page’s API key field the
   first time you open it — before you’ve saved anything for real. Re-run
   the script whenever you change `.env`, and before `pebble build` (the
   phone JS runtime has no `process.env`, so this has to happen on the
   host). This is purely a local dev convenience — the key you actually
   ship with is whatever’s saved via the settings page (step 6), and it’s
   stored only on your phone, never on the watch or in the repo.

HCC and FCC shuttle predictions and schedule fallbacks do not use this key.

The phone checks holiday calendars for Caltrain, SamTrans 251, HCC and FCC
daily when the app is used. It keeps the last known dates offline. These
updates select the appropriate bundled timetable. The other default 511 agencies use their exact GTFS service calendars. New departure times and expired timetables still require an app update. See [Transit schedule fallbacks](docs/TRANSIT-SCHEDULES.md) for the coverage and regeneration commands.
If those are the only agencies you enable, the key can stay blank.

Note the default limit: **60 API requests per hour per key**. The app is
designed around this (stop lists cached for 7 days; arrivals refresh at most
once per minute), but if you hammer refresh you can hit it. You can email
511 (address on their open-data page) to request a higher limit.

### 5. Build and try it in the emulator

```bash
pebble build
pebble install --emulator emery      # emery = Pebble Time 2
pebble logs --emulator emery         # watch + phone console output
```

Open the settings page in the emulator to enter your API key:

```bash
pebble emu-app-config
```

Paste the API key, choose agencies, save. The emulator reports a simulated
location; on real hardware your phone’s GPS is used.

### 6. Install on your Pebble Time 2

1. On your phone, open the Pebble app → enable the **Developer Connection**
   (see https://developer.repebble.com/guides/tools-and-resources/developer-connection.md)
   and note the phone’s IP address.
2. With phone and computer on the same Wi-Fi:

   ```bash
   pebble install --phone <PHONE_IP>
   ```

3. In the Pebble phone app, open Transit Minute’s **settings (gear icon)**,
   enter your 511 API key if using 511 agencies, pick your agencies, save.

**Rebuilding after code changes:** once the app is already installed on your
watch, pushing an update is the same install command — no uninstall step
needed, it just overwrites the previous version:

```bash
pebble build
pebble install --phone <PHONE_IP>
pebble logs --phone <PHONE_IP>        # optional: watch + phone console output
```

Developer Connection must still be toggled on and the Pebble app in the
foreground on the phone, or `pebble install` fails with
`[Errno 111] Connection refused`.

### 7. Using the app

| Button | Stop list screen | Arrivals screen |
|---|---|---|
| Up | Move selection (refresh nearby stops if already at top). **Hold to open Agencies** | Scroll up (refresh if already at top); with a route cursor showing, move it to the previous route. **Hold to favorite/unfavorite** |
| Down | Move selection (load more stops if already at the bottom) | Scroll down (load more arrivals at the bottom); with a cursor showing, move it to the next route. **Hold to show the cursor** |
| Select | Open stop’s arrivals | With the cursor active, press once to pin and again to open the map. Otherwise, open the map. |
| Back | Exit the app (the pinned stop is kept) | Put the cursor away, or return to the stop list |
| **Up + Back together** | Exit the app, **keeping** the pinned stop | Exit the app, **keeping** the pinned stop |

**Transit maps:** hold Select over an agency in the Agencies screen to open
its pixel network map. Tap Select on an arrivals screen to open the pinned route or the first visible departure. If you are choosing a route, the first press pins it. Up/Down scroll the route diagram. For Muni, SamTrans, AC Transit, Golden Gate Transit, HCC and FCC,
press Select to see only that line and direction. The blue arrow marks the
stop named below and follows the street in the direction of travel, including
on loops. Select again zooms near your stop. Up/Down move one stop at a time through
labeled sections and Back zooms out. Geographic maps stay north-up, with labels rotated where needed. The vertical diagram follows travel order. Other routes open their agency map.
Back returns to the previous screen. In a network map, Select zooms in, Up/Down navigate the preceding/next
quadrant, and Back zooms out. Back on the overview returns to the route
diagram if it was opened from one.
Bundled agency maps require a phone connection and work without internet.
BART uses its licensed developer map with line colors, station names and
transfer symbols. The originating station region or nearest region by phone location opens
first; San Francisco is the fallback when no location is available. Up/Down navigate regions, Back returns to the overview, and Select
zooms into the default region. See [Transit maps](docs/TRANSIT-MAPS.md)
for artwork attribution and regeneration. Caltrain uses an original map
based on its official GTFS geometry, station zones and transfer information,
with seven regional views and the same controls.

When a stop has no live arrival due within 70 minutes, it stays dimmed in the stop list. Known line codes follow “no arrivals.” On the arrivals page, available timetables provide scheduled departures in gray, including later service dates. Waits of 130 minutes or more show the local arrival clock time.

**Journey tracking:** choose a Caltrain or BART train or an HCC or FCC shuttle,
tap Select to open its route, then hold Select to track it. The next stop and
progress update every 30 seconds using phone GPS, live predictions and the
published timetable. Underground, BART tracking uses available live predictions
and falls back to the timetable. Hold Select
again to stop tracking. Tap Select to switch
between geographic and vertical tracking. A pink crosshair means tracking
is enabled, even while waiting for GPS. The green arrow leaves the route
visible through its center. On an untracked linear map, hold Down to choose a destination before GPS starts; Select confirms it and starts tracking. To start without choosing first, hold Select; tracking starts and opens Destination at the next stop. Use Up/Down to move the blue highlight, Select to confirm, or Back to cancel.
The filled dot stays on your tracked stop. Your destination is bold and
the stop just before it is bold in a slightly darker gray until it becomes current. Hold Down
later to reopen the picker.
Back cancels a change or returns from the geographic view to the tracking
list. Back from that list stops tracking and shows “Tracking off” on the
route diagram. Another Back leaves the diagram. The watch shows the estimated arrival
and vibrates when GPS confirms the approach and arrival. Press Up and Back together to save the active journey and leave the app. Reopening resumes the trip when the phone connects. With a destination selected, the app returns to the stop list after GPS confirms arrival, at least seven minutes pass, and GPS confirms you have left the route.

**Bus and Muni Metro tracking:** On a route diagram with “Hold Sel: track trip”,
hold Select to follow your phone’s GPS along the displayed route. This works
on bundled Muni, SamTrans, AC Transit and Golden Gate routes, including
Muni 8, 29 and T and SamTrans 251. Check the direction and terminus before
starting. Select switches views, and holding Down opens the destination
picker. Bus progress uses GPS only. Once the phone observes enough
movement, “Est” shows approximate minutes to the destination based on
recent travel speed. Otherwise the footer shows stops remaining or GPS status.

At shared Hillsdale, choose 251 for SamTrans or the actual shuttle departure
for HCC or FCC. Shuttle tracking follows the selected AM or PM run, including
short FCC trips. The geographic view keeps the published route visible and
places you at your phone location during traffic detours. “Off route” means
the shuttle may be taking another street. With no usable GPS the marker
indicates the predicted stop. Schedule estimates cannot confirm arrival.

**Change agencies directly on the watch:** hold Up for half a second from the
stop list. In Agencies, Up and Down select a row, Select toggles it, and Back
returns to a refreshed stop list. Changes save immediately to the phone’s
settings, so the phone must be connected but its app need not be opened.

Other gestures:

- **Hold Up** on the arrivals screen to favorite or unfavorite the stop.
- **Tap Select** to open the selected line map.

- **Down is held to reveal the route cursor.** The arrivals screen has no
  cursor until you ask for it — it is a readout, not a menu.
- **Leaving is two different gestures on purpose.** A plain Back means “done”:
  it quits and takes the launcher line with it. Back and Up together means
  “keep this for later”: it quits and leaves the stop counting down on the
  launcher.

Pinning does not leave the app, and leaving does not pin. They were one
gesture at first — hold Back — and it could never be made to work: the
firmware claims a held Back for its own exit before the app is allowed to see
it, so the pin never ran.

### Pinning a stop

On an arrivals screen, **hold Down** to bring up the route cursor: one route
stays in full color and the rest fade back. Up and Down move between routes.
Press **Select** to pin the selected route. Press it again to open its map.

Pinning remembers the stop on the watch itself, so opening the app takes you
straight back to it, counting down. That works with the phone off, out of
range, or out of battery, because the times are stored as real clock times
rather than “4 minutes” — they stay right however long the watch sits,
and
stale ones simply drop off.

**Back and Up together** leaves the app and keeps all of that. **A plain Back
off the stop list** leaves and forgets it: that is how you say you are done.

> Showing those times under the app name in the launcher, the way some
> watchapps do, is **not** part of this yet. It is being worked on separately.

Favorites appear at the top of the list with a ★, sorted nearest-first.
They are stored on the phone. Starring/unstarring on the watch and the
settings page’s show/hide toggles do the same thing: control visibility —
nothing is deleted, and a hidden favorite’s stop can still appear as an
ordinary unstarred row when you’re physically near it (star it there to
bring it back). Deleting a stop for good happens on the settings page:
check its 🗑 toggle and save (you’ll be asked to confirm). A favorite
farther away than the “Hide favorites beyond” setting (default 19 km /
~12 mi) also drops off the list and reappears when you’re near it again.
A nearby favorite with nothing currently arriving draws dimmed (gray,
subtitle “no arrivals”); service info comes from one cached agency-wide
request, so a stop that just went quiet can stay undimmed briefly.

**When things are offline.** The app degrades in three steps rather than
failing. Without a GPS fix it falls back to a coarse wifi position and then to
wherever it last saw you, and says so: the header reads “Location 40m old”
instead of the app name, so the distances are never passed off as current.
Without a network the phone answers with the last predictions it fetched, and
the footer says how old they are. With no phone at all, a pinned stop still
counts down from the watch’s own copy.

The stop-count setting is a **starting default, not a limit**: press Down at
the bottom of the list to load more, farther stops, as many times as you like.
Each press searches farther out than the last (5 km, 10, 20, …), so you can keep
going until there is genuinely nothing left to find. The watch holds the most
recent 24 rows in memory (favorites always stay pinned at the top), so stops you
scrolled well past drop off the list as new ones load — press Up at the top to
reload the list around where you are now.

Train stations and ferry terminals are worth going farther for than bus stops,
so the settings page has a **Train distance multiplier** slider (1–30×, default
1 = off). It scales BART, Caltrain, and SF Bay Ferry two ways — for favorites and ordinary
nearby stops alike. **Reach:** they are found this many times farther out
(and favorites stay on the list this many times past the “Hide favorites
beyond” distance, e.g. 19 km × 10 = 190 km, keeping your starred station on
the list for the whole ride). **Rank:** they sort as if they were this many
times closer, so at 5× a station 3 km away sits among the 600 m bus stops
instead of at the bottom. The distance shown on each row is always the real
one — the multiplier only decides ordering and reach.

Muni Metro counts as a train where it runs underground: its twelve subway
stations scale the same way, and so do the stops on the same corner — you
walked there for the train, so whatever else stops there is worth the same
walk. Muni’s surface stops are ordinary stops and are never scaled.

## Troubleshooting

For watch-side crashes, blank screens, and memory errors, the canonical
guide is [docs/WATCH-DEBUGGING-PLAYBOOK.md](docs/WATCH-DEBUGGING-PLAYBOOK.md)
— it classifies the known failure signatures and documents the debugging
workflow that actually works on this hardware. The list below covers
setup/environment issues.

- **“This project is very outdated, and cannot be handled by this SDK”** —
  `pebble-tool` requires a `wscript` file (and, for `"moddable"` projects, a
  `src/c/*.c` native entry point) to exist, even though this app is pure
  JS. Already present in this repo; if you deleted them, regenerate with
  `pebble new-project --alloy scratch` and copy `wscript` + `src/c/mdbl.c`
  back in unmodified.
- **`npm error notarget No matching version found for @moddable/pebbleproxy@^1.0.0`**
  (or similar for `@rebble/clay`) — the version range in `package.json`
  doesn’t match anything published. Check the real versions with
  `npm view @moddable/pebbleproxy versions` / `npm view @rebble/clay versions`
  and use the latest in `package.json`’s `dependencies`.
- **`pebble sdk install` fails building a venv** (“ensurepip is not
  available”) — install `python3.10-venv` (or your system’s matching
  `python3.X-venv` package) and retry.
- **`pebble emu-app-config` (or anything else browser-based) fails with
  “Couldn’t find a suitable web browser”** — expected on a fresh WSL
  install with no browser binary. Install `wslu` and
  `export BROWSER=wslview` so it opens in your Windows browser instead. If
  you additionally hit `TypeError: NamedTemporaryFile() got an unexpected
  keyword argument 'delete_on_close'`, that’s a `pebble-tool` bug on Python
  <3.12 (it uses a 3.12-only kwarg) — remove that argument from
  `open_config_page` in the installed `pebble_tool/util/browser.py`, or
  upgrade to Python 3.12+ for `pebble-tool`’s own venv.
- **“Set API key in app settings”** — step 4/6 not done, or the key was
  mistyped. Keys are UUID-shaped strings.
- **“Rate limited”** — you exceeded 60 requests/hour. Wait, or request a
  higher limit from 511.
- **First nearby search is slow** — the phone downloads and caches each
  enabled agency’s full stop list on first use (Muni’s is ~3,500 stops).
  Subsequent searches are instant and offline. Disable agencies you don’t
  ride to speed up the cold start.
- **Module-not-found error at runtime on the watch** — a file in
  `src/embeddedjs/` isn’t listed in `src/embeddedjs/manifest.json`.
- **A stop shows “No arrivals”** — some 511 operators only publish
  predictions for stops with imminent service; BART predictions are
  station-level. Also verify the agency’s operator code against
  `https://api.511.org/transit/operators?api_key=KEY&format=json`.
- **Nothing loads on real hardware** — confirm the watch is connected to the
  phone and the Pebble app is running; the watch’s network and GPS both go
  through the phone.
- **`Alloy: Fatal Error / memory full` on the watch** — a genuine XS
  allocator failure (distinct from a plain crash), but on this watch it
  showed up despite plenty of *total* free heap — the real cause was
  fragmentation, not exhaustion. The concrete culprit found here: `main.js`’s
  `ellipsize()` used to trim long names one character at a time, doing a
  fresh string concat *and* a fresh substring on every character trimmed —
  dozens of throwaway allocations per call, run for every row on every
  `draw()`. Busy stops (more/longer text) and heavy scrolling/refreshing (more
  `draw()` calls) made it measurably worse, matching what looked like a
  vague, session-length-dependent memory leak. Fixed by binary-searching the
  cut point instead (O(log n) allocations instead of O(n)). General lesson
  for this codebase: watch RAM is small enough that repeated small
  allocations inside anything called from `draw()` are worth auditing, even
  when the *total* memory used looks nowhere near the limit. A later
  recurrence had a different trigger entirely: mashing the manual-refresh
  button on the arrivals screen stacked concurrent request cycles (no
  in-flight guard), whose live buffers spiked past the VM’s memory pool.
  Refresh actions are now guarded and the watch protocol caps in-flight
  requests. Full decision tree:
  [docs/WATCH-DEBUGGING-PLAYBOOK.md](docs/WATCH-DEBUGGING-PLAYBOOK.md).
- **`pebble install --phone`/`pebble ping` time out on `fetch_watch_info`,
  even though the Developer Connection port (9000) is reachable** — the
  request goes out but nothing ever comes back; this is a stuck watch↔phone
  Bluetooth session, not a code or network-routing problem. Escalating fixes,
  roughly in order of least to most disruptive: confirm the watch shows
  “Connected” (not just paired) in the Pebble app; toggle Developer
  Connection off and back on; force-quit and reopen the Pebble app; toggle
  the phone’s Bluetooth radio off/on at the OS level; fully unpair and
  re-pair the watch. If none of those clear it, a full **phone restart** is
  the next step and has fixed this outright in testing here.
- **`pebble install --emulator emery` never connects** — the watch draws its
  first screen fine, but `watch.connected.pebblekit` never goes true and
  every `pebble-tool` command needing a live connection (`ping`, `logs`,
  `screenshot`) times out identically. Verified with a stock, unrelated Alloy
  scaffold app: it hits the exact same wall on `emery` while connecting
  instantly on `--emulator basalt`. This is a `qemu-pebble`/`pebble-tool`
  limitation with Pebble Time 2 (`emery`) emulation in this SDK release, not
  an app bug — for Pebble Time 2 development, test on real hardware via
  `pebble install --phone <PHONE_IP>` instead.

## Extending

- **More agencies (Bay Area):** Caltrain, HCC, and FCC have their own toggles.
  Type other 511 operator codes (e.g. `SC` for VTA) into the “Extra agency
  codes” setting; no code changes are needed.
- **Other regions / providers:** implement a sibling of
  `src/pkjs/transit511.js` exporting `findNearbyStops()`, `getArrivals()`,
  `getFavoriteStatus()`, and `getStopInfo()`, then route it in
  `src/pkjs/transit.js`. The watch code is provider-agnostic.
- **New features with Claude:** open this repo and point Claude at
  `AGENTS.md`. It encodes the environment rules (two JS runtimes, manifest
  modules, message-size limits, rate-limit budget) plus a pre-flight
  checklist, so generated changes stay buildable.

## Data attribution

Transit data © 511 SF Bay / Metropolitan Transportation Commission.
Caltrain schedule data © Peninsula Corridor Joint Powers Board. Shuttle
schedule and RTPI data © Commute.org and Peninsula Shuttles.
511.org requires acknowledgement as the data provider in published apps.

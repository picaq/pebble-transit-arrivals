
# Transit Minute — Pebble Time 2 starter app + framework

Live Bay Area transit arrivals and departures on your wrist,
the watch shows nearby stops (plus your ★ favorites), and opening a stop shows
live predictions that refresh automatically. Supports **SF Muni, BART,
Caltrain, HCC and FCC shuttles, AC Transit, Golden Gate Transit, SamTrans,
and SF Bay Ferry**. 511.org provides live data for its agencies; Caltrain,
HCC, and FCC also have clearly marked schedule fallbacks.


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
| Select | Open stop’s arrivals | Tap to open route map. With a cursor showing, hold to pin the route. |
| Back | Exit the app (the pinned stop is kept) | Put the cursor away, or return to the stop list |
| **Up + Back together** | Exit the app, **keeping** the pinned stop | Exit the app, **keeping** the pinned stop |

**Transit maps:** hold Select over an agency in the Agencies screen to open
its pixel network map. Tap Select on an arrivals screen to open the highlighted
route and direction (or the first visible departure if there is no route
cursor). Up/Down scroll the route diagram. For Muni, SamTrans and AC Transit,
press Select to see only that line and direction. The blue arrow marks the
stop named below and points toward the next stop. Select again zooms near your stop. Up/Down move one stop at a time through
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

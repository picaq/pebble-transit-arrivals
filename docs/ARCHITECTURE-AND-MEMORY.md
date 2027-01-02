# Architecture & the watch memory model

Read this to understand *why* the app is shaped the way it is — especially
why the watch side does so little. For step-by-step crash debugging, use
`docs/WATCH-DEBUGGING-PLAYBOOK.md`; this file is the background story.

**One-paragraph summary:** the firmware default is a 32 KB JavaScript VM
arena, and the app’s own compiled code consumes runtime memory — so
every byte of watch-side JS you write is a byte of runtime memory you lose.
This app spent weeks riding that ceiling, producing a long series of
“memory full” crashes that each looked like a different bug. The durable
answer is an architecture rule: **the watch is a thin client** (draw, fit
text, buttons), and **the phone does everything else** (location, network,
merge, sort, format).

## The default firmware constraint: 32 KB for everything

On Pebble Time 2 the Moddable XS VM is created by the firmware with a
single **32 KB arena** shared by:

- the JS **stack**,
- **slots** (all JS objects, ~16 bytes each),
- **chunks** (strings, buffers), *and*
- **your compiled bytecode** (`mc.xsa` — the whole `src/embeddedjs/`
  output) plus the function objects created when modules load.

Measured on real hardware (2026-07-07): with ~13 KB of app bytecode, the
app booted with **3,328 bytes** of free heap and crashed the moment the
first ~1 KB nearby-stops response was JSON-parsed. Deleting the app body
freed heap almost byte-for-byte (−8.5 KB bytecode → +6.9 KB heap).

**The arena size is fixed by the firmware, not shared with other apps.**
The firmware hands the foreground app its RAM slice at launch regardless of
what else is installed; other apps in the locker live in flash storage and
occupy none of it. So uninstalling unused watch apps frees storage (whose
exhaustion looks like “app installation failed”, never “memory full”) but
cannot enlarge this arena by a single byte. (A background worker some apps
run does use a little *system* RAM, but that’s a separate pool — freeing it
doesn’t grow the app region either.) The only lever on the arena size is
the firmware itself — see the escape hatch below.

### The escape hatch, no longer dormant on the dev watch

`src/c/mdbl.c` requests bigger heaps (currently 5 KiB stack / 38 KiB slots / 30.5 KiB
chunks = 73.5 KiB total, out of emery’s ~122 KB app RAM) via
`ModdableCreationRecord`. Two gotchas discovered the hard way:

1. If **any** of stack/slot/chunk is nonzero, **all three** must be —
   otherwise the VM is silently never created and the app exits straight
   to the watchface with no error.
2. Watch firmware **older than v4.21.0** (released 2026-07-03) has a bug
   (a shadowed local variable, fixed in `coredevices/pebbleos` commit
   `76cd732`) that reads the sizes and then throws them away.

So below v4.21.0 the request is a no-op, and the app must genuinely fit
in 32 KB. When the firmware update arrives, nothing needs changing — the
record starts working automatically. You can confirm with the
instrumentation log (below): “Chunk available” jumps from ~8192 to 32768.

**This happened on the dev watch 2026-07-12** (firmware v4.23.0):
instruments confirm chunk 32768 / slot 32752 / stack 8192 — the full
~72 KB. The 32 KB numbers throughout this doc remain the portable
baseline (any un-updated watch reverts to them). The current dev device
uses fixed larger pools. The larger creation record still has
independent slot and chunk ceilings, and loaded mods, message buffers
and graphics allocations also consume native app RAM. The playbook §B
records the post-firmware measurements and which earlier tradeoffs were
relaxed. Re-measure before adjusting any remaining memory bound.

The phone-only stop timetable bundle adds approximately 3.8 MB of generated JavaScript while leaving `mc.xsa` unchanged. The PBW size includes the phone JavaScript and its source map; it must be measured separately from the native watch archive. Watch requests share one bounded queue, including the active request, so one serialized request owns one queue entry and timer.

### Host-side archive size report

After `pebble build`, run `npm run archive:report` to record the compiled
watch `mc.xsa` size, SHA-256, PBW size, and deltas from two reference points:
39,000 B is an aspirational target; 40,175 B is the archive that booted and
completed the documented hardware exercise in the playbook. These values
help catch growth and compare builds, but archive size alone does not predict
startup success or runtime headroom. The report is advisory and never blocks
a normal build. `npm run archive:budget` explicitly checks the known-good
40,175 B reference; `npm run archive:preserve` saves the exact archive,
available PBW, and JSON report under ignored `.archive-history/`, which
survives `pebble clean`. The report also reads the XSA section directory and
prints the `SYMB` and `MAPS` section sizes and encoded symbol count. Use
preservation when preparing an A/B hardware comparison. The separate
`npm run build:archive-budget` command snapshots the current build, runs
`pebble build`, snapshots the candidate, and returns failure if its archive
exceeds the known-good reference. Plain `pebble build` remains unaffected.

## The design rules that follow

1. **Watch code stays small.** Bytecode is heap. Prefer adding logic to
   `src/pkjs/` (the phone has no meaningful limits) over `src/embeddedjs/`.
2. **The phone sends display-ready data.** The `nearby` response is a
   single pre-merged rows list — favorites (sorted nearest-first, with dim
   flags) then nearby stops, subtitles already formatted (“SF · 320 m ·
   no arrivals”). The watch never merges, sorts, or formats. It retains the compact row objects received from the phone directly, fitting only visible text. Copying the list into a second display object tree wastes slots during startup and refresh.
3. **Budget the final serialized rows response.** Current limits are 1600 B
   for page 0 and 1000 B for append pages (see design §9 for the firmware
   constraints). The phone sheds farthest nonfavorites first and, if
   necessary, farthest favorites from the response. Saved favorites stay
   in phone persistence.
4. **Text is fitted lazily, inside `draw()`.** Fitting (ellipsizing to the
   screen width) needs font metrics, so it must happen on the watch — but
   only for rows actually scrolled into view, at most once per row, inside
   `render.begin()/end()`. Steady-state redraws allocate nothing.
5. **The phone takes the location fix** (`navigator.geolocation` in pkjs).
   The watch’s Location sensor and the `@moddable/pebbleproxy` are gone —
   they cost watch code/heap and the phone’s GPS is the same fix anyway.
   The phone also **owns the favorites list** (watch sends a “fav” toggle
   request; the Clay page has per-favorite remove toggles), and favorites
   beyond the configurable hide distance are left out of the response
   entirely — no payload bytes, no arrival-check API calls.
6. **Startup handshake:** the watch does *not* request at boot (it boots
   faster than the phone’s JS and the request would vanish into a 15 s
   timeout). Instead pkjs sends `SettingsChanged: 1` from its `ready`
   handler, and the watch’s settings-changed hook runs the first fetch.
7. **Every user-triggerable request has an in-flight guard**
   (`nearbyPending`, `arrivalsPending`) — mashed buttons must be no-ops,
   because each in-flight request pins live memory until its round trip
   ends. Serialize the transport and rate-limit cached responses.
   The phone appends the numeric request ID as the final JSON property. The
   watch checks that suffix against its active request before releasing any
   retained display data. A queue entry may wait up to 15 seconds; when sent,
   its timer is restarted for a full 15-second response window. Expired
   queue heads are discarded even while disconnected.
   Payload sizing counts UTF-8 bytes and rejects responses above the wire
   budget before sending them. The existing map layer splitting remains in use.
8. **Render color layers separately when full raster drawing exhausts slots.**
   The verified BART approach uses one reusable 3840 B mask, one color per
   response, native Base64 decoding outside draw(), one framebuffer update
   per color, and partial clock/header redraws. See the BART memory entry
   in the [playbook](WATCH-DEBUGGING-PLAYBOOK.md).

## The crash history, compressed

Every one of these presented as `Alloy: Fatal Error / memory full`:

| # | Apparent cause | Real lesson | Fix |
|---|---|---|---|
| 1 | Session-length “leak” | `ellipsize()` did O(n) string churn per row per frame | `6ae75f8` binary search |
| 2 | Same crash returns while scrolling | Reducing churn isn’t enough; draw() must allocate zero | `8cab132` precompute |
| 3 | Crash on refresh-mashing | In-flight request cycles pin live memory | `7d899ed` guards |
| 4 | Instant crash at launch | **Code size is heap**; #2’s precompute also moved a big allocation burst to response time with ~0 headroom | `86b4966` + `d7ca0d0` thin client |
| 5 | Warm refreshes crash, boot fine | Retained parsed payloads (`rowsSrc`) make the next response parse beside them — keep display data only | derive in-handler, drop the payload tree |
| 6 | “Memory full easily” in normal use | A per-second `secondchange` listener churns ~80 B/s even when its handler early-returns — match wakeup cadence to output cadence | `2db30cc` minute-aligned Timer |
| 7 | Rapid Up-presses on the list | In-flight guards serialize but don’t rate-limit — ~200 ms cached round trips allow ~5 cycles/s; also the 880 B budget missed `id`/`stale` overhead (884 B on the wire) | budget on final payload in `respond()`; fresh-direct pull-to-refresh; 3 s `REFRESH_COOLDOWN_MS` |

The meta-lesson: at near-zero headroom the crash site moves with every
rebuild, so plausible fixes keep “working” briefly. Measure headroom
before trusting any diagnosis (playbook §B/§F).

Separate report (2027-01-01): after Up+Back on a pinned, tracked BART Blue
Line linear map, the watch showed `JavaScript stack overflow`, then failed
to reopen. Luna reviewed the available captures; they contain no watch
traceback or overflow marker, so the call site is still unconfirmed. The
candidate defers trip restore and moves checkpoint writes out of the button
callback. A 40,174 B install reopened a saved BART Green N journey, not the
reported Blue Line; its 58-sample logs show no failure marker (stack peaked
at 3,968/5,120 B). Startup passed, but the exact route and chord remain
unverified. The current source archive is 40,200 B after the 25 B watch-side stop-list refresh; the ETA formatter runs on the phone and adds no watch bytecode. Its hardware sample had 640 B minimum slot headroom and 1,412 B chunk headroom, not allocation high-water values. See the
[playbook entry](WATCH-DEBUGGING-PLAYBOOK.md#journey-exit-javascript-stack-overflow-2027-01-01).

For a reusable symptom-to-fix reference, including later crash cases and
functional bugs, see [Troubleshooting reference](TROUBLESHOOTING.md).

## Seeing memory numbers (works on all firmware)

`src/c/mdbl.c` sets `kModdableCreationFlagLogInstrumentation` — free when
nobody is listening, and when you run `pebble logs --phone <IP>` the watch
prints a CSV line every second:

```
instruments: 0,0,1,0,0,0,57748,4152,4200,20096,21488,288,6144,0,104,7,0,0,0
```

Columns, in order:

| # | Field | | # | Field |
|---|---|---|---|---|
| 1 | Pixels drawn | | 11 | Slot available |
| 2 | Frames drawn | | 12 | Stack used |
| 3 | Timers | | 13 | Stack available |
| 4 | Files | | 14 | Garbage collections |
| 5 | Poco display list used | | 15 | Keys used |
| 6 | Piu command list used | | 16 | Modules loaded |
| 7 | App bytes free (Pebble app heap) | | 17 | Parser used |
| 8 | Chunk used | | 18 | Floating point |
| 9 | Chunk available | | 19 | Promises settled |
| 10 | Slot used | | | |

“…used/available” pairs are current-use vs current-capacity in bytes;
on old firmware capacities grow inside the 32 KB arena, so `chunk avail + slot avail +
stack avail` approaching 32 K means the arena is saturated. At a crash the
log also prints the literal `fxAbort memory full:` line — start `pebble
logs` *before* `pebble install` to catch launch-time events.

To summarize a captured log without manually decoding columns, save the
`pebble logs --phone <IP>` stream to a text file and run
`npm run memory:summary -- watch.log` (or pipe it to
`npm run memory:summary -- -`). The parser reports the sample count, observed
min/max for native app free bytes and each XS pool’s used/available bytes,
with input line numbers, plus documented startup/runtime markers such as
`fxMapArchive failed`, `app_message_open failed`, slot allocation failure,
`fxAbort memory full`, and `Exception loading main`. It only describes what
the log captured: once-per-second samples can miss the failing allocation’s
high-water mark, so the output is not a safety verdict.

Healthy post-response numbers on 32 KB firmware (2026-07-07, thin-client
app, 9 favorites + nearby stops): chunk ≈ 5.0/5.9 KB, slot ≈ 17.6/19.4 KB,
stack 288/6144, zero aborts. On the later 76 KB record the successful BART
San Francisco map diagnostic measured 2824 B native free,
12204/32768 chunk and 31216/38896 slots. Compare each pool independently.

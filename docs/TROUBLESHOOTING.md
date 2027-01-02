# Troubleshooting reference

Use this index to find earlier fixes by symptom. The linked playbook,
design document and provider notes contain the detailed evidence and current
constraints. A similar symptom can have several causes, so reproduce the
specific action and capture the measurements before applying a fix.

## Watch crashes and rendering

| Symptom or evidence | Proven remedy or diagnostic | Code or reference |
|---|---|---|
| Blank screen immediately after successful install | Check every system font family/size against the SDK font table and check module registration. An invalid font can build successfully and throw during module evaluation. | [Watch playbook §A](WATCH-DEBUGGING-PLAYBOOK.md), `main.js`, `manifest.json` |
| `Found mod` followed by fixed-size slot allocation failure before the first frame | The archive mapped successfully in that run. Compare the identical package on the same device, check the startup slot high-water mark with instrumentation, and isolate host compartment/import and persisted-state setup with a scratch build. | [Watch playbook §B](WATCH-DEBUGGING-PLAYBOOK.md), intermittent startup slot-allocation failure |
| `Alloy: Fatal Error / JavaScript stack overflow` after Up+Back on a tracked map | This is distinct from `memory full`. Current candidate defers saved-state restore and checkpoints completed tracked-map responses so the chord callback only exits. The available log captures have no overflow traceback; verify on hardware before treating the cause as isolated. | [Watch playbook §B](WATCH-DEBUGGING-PLAYBOOK.md#journey-exit-javascript-stack-overflow-2027-01-01) |
| App immediately returns to watchface | Verify that the firmware honors the creation record and that all three requested VM pools fit in native app heap. A rejected creation record prevents launch. | `src/c/mdbl.c`, [architecture](ARCHITECTURE-AND-MEMORY.md) |
| `app_message_open failed` on launch | Use explicit inbox/outbox sizes. The default pair of 8200 B buffers exhausted native heap after the agency menu was added. Current sizes are 3072/1024 B. | `protocol.js`, playbook §A |
| `memory full` after scrolling or repeated draws | Audit draw-time string/array/object construction. Cache fitted text only for visible rows, precompute display strings when data changes, and evict offscreen copies. | `fitVisibleRows()`, `prepareArrivals()`, playbook §B recurrences 1–2 and 8 |
| `memory full` during idle countdown | Match timer cadence to the displayed precision. Per-second event dispatch consumed heap even when the handler returned immediately. Use minute-aligned timers. | `updateClock()`, playbook §B recurrence 6 |
| `memory full` on rapid refresh, favorites or screen switching | Guard individual actions, rate-limit fast cached responses, serialize the global AppMessage transport, and release timed-out requests. | `protocol.js` queue, `REFRESH_COOLDOWN_MS`, playbook §B recurrences 3, 7, 12 |
| `Alloy: Fatal Error / memory full` on Emery QEMU | Reproduced on 2027-01-02 with a fresh stock Alloy scaffold on SDK 4.33.1 / pebble-tool 5.5.1. It does not identify an application regression; use the real watch and instrumentation to assess app memory. | [Watch playbook §C](WATCH-DEBUGGING-PLAYBOOK.md) |
| Refresh crashes despite a valid payload | Keep previous rows for display while the request runs; release them immediately before parsing a successful replacement. Keep previous arrivals for error/timeout fallback. | `protocol.onBeforeParse`, playbook §B recurrences 9–10 |
| Late responses clear the current list or queued work times out during an unrelated request | Check the active request ID suffix before the release hook, release rows only on a rows response, and restart the timeout on transmission. Drop expired queued entries while disconnected. | `protocol.js`, `main.js`, `index.js` |
| Non-ASCII stop names exceed the response budget | Count the final JSON payload in UTF-8 bytes, including the request ID. Oversized messages become explicit errors if they cannot fit. | `respond()`, `index.js` |
| Launch succeeds, then delayed crash or navigation stalls | Inspect deferred revalidation and other timed work. Rows cache is served as final, avoiding a second full rows parse during startup. | `ROWS_FRESH_MS`, `respond()`, playbook §B recurrences 11 and 16 |
| Deep scrolling crashes | Bound retained rows with a sliding window, keep a separate monotonic/delivered-stop pagination cursor, and budget append responses against the retained list. | `trimRetained()`, `MORE_BUDGET`, playbook §B recurrences 13, 17 |
| Tiny response crashes or crash site changes with every rebuild | Compare native free bytes, chunk usage, slot usage, and stack usage. Watch bytecode consumes native/VM resources and fixed pools have independent limits. Remove embedded code or move work to the phone before piling on more defenses. | `mdbl.c`, architecture, playbook §B recurrences 4, 14–15 |
| Memory full scrolling arrivals | Check for a larger arrivals reply and XS slot failure. Release stop-row layout properties and avoid retaining fonts, colors and minute positions on every departure. | Watch playbook §B, FCC arrivals scrolling |
| Bus arrow faces backward on a loop | Match directed shape segments in stop order before scaling. A straight line to the next stop can point against traffic. | `mapTile.js`, `orderedDirections` |
| Line map jumps over stops or exits while scrolling | Detail page numbers are one-based stop indices. Keep the app exit chord out of map mode. A 43-stop Muni 22 hardware pass completed with no abort. The original exit had no recorded XS error. | `mapTile.js`, `mapButton()` |
| Agency map crashes with hundreds of rectangles | Prepare a reusable monochrome bitmap on data changes and draw it in one tinted bitmap operation. | `mapTile.js`, `paintMapPlane()`, playbook §B agency map entry |
| Multicolor BART map crashes on open | Isolate decoding versus drawing by temporarily suppressing rendering. Deliver sparse color planes separately, decode outside the draw path, reuse one mask, and composite one color per framebuffer update. Retain the map pixels and repaint the clock/header only. | `paintMapPlane()`, `fetchMap()`, `bartMap()`, playbook §B BART entry |
| Developer connection times out during `fetch_watch_info` | Check the specified phone IP and Bluetooth developer connection. The documented Emery emulator issue also reproduces with the stock scaffold. On hardware, a reachable port with no WatchVersion reply was resolved by restarting the phone. | Playbook §C |

For memory failures, start the logs before installation, reproduce the
trigger, and compare the last healthy instrumentation line with the abort.
Record the exact screen, button sequence, response sizes, native free bytes
and each VM pool. The [two-fix rule](WATCH-DEBUGGING-PLAYBOOK.md) calls for
bisection or a discriminating experiment after two unsuccessful targeted fixes.
Static build RAM totals and total free heap alone cannot establish safety.

## Stop lists, favorites and settings

| Symptom | Previously implemented remedy | Code or reference |
|---|---|---|
| Saved favorites quietly vanish when new ones are added | Preserve every active favorite; cap hidden historical records at the remaining space under 100 and discard oldest hidden records first. Failed phone storage writes are reported on the watch or by a Pebble notification from Clay. Display the nearest 10 in the opening favorites block and keep watch page 0 capped at 14 rows. | `saveFavs()`, `FAV_ROWS_MAX`, [design §8](../design.md) |
| Nearby favorite is missing or loses its star further down the list | Identify favorites by stable agency and stop code, prioritize unseen favorites on later pages even beyond the ordinary radius, and exclude already delivered stop identities. | `recordPageRows()`, `buildMoreRows()`, `getFavoriteStatus()`, commits `7ea0532`, `a3a7c99` |
| Selecting a star unexpectedly removes a favorite | Send the desired state (`w:1` or `w:0`) instead of a blind toggle; invalidate `rows.v2` on change. | `fav` request, `clearRowsCache()`, [AGENTS persistence](../AGENTS.md) |
| Railway transfer stop appears too far down, or a multiplier disappears | Apply scaled effective distance per stop, including nearby Muni Metro hubs and named BART/Caltrain transfer stops. Keep actual distance separate for display and preserve settings when toggling agencies. | `stopScale()`, design §9, commit `4ce6375` |
| Remote stops never appear when scrolling | Expand search radius incrementally, retry empty intermediate radius pages, prioritize unseen saved stops independently of radius, and keep retention separate from search breadth. | `selectNearbyStops()`, `buildMoreRows()`, design §9 |
| Stop list jumps to the opening favorites after reconnect | Suppress automatic page-zero refresh when a paginated list is active; manual refresh remains available. | `watch.connected` handler, commit `22eb8a9` |
| Cold launch waits for all agency data | Persist stop-info maps; serve stale maps immediately while revalidating behind the response. A stale availability map may dim a row, never hide it. | `getStopInfo()`, commit `3e12881` |
| Stop list says “no arrivals” after its arrivals page showed live predictions | Treat the stop-specific live arrivals cache as an availability source, and rebuild the list after leaving a populated stop page. Schedule-only predictions do not clear live-status dimming or add a live-minute suffix. Show only the earliest live wait, using the existing agency-wide feed and cached stop response without extra API calls. | `cachedLiveSnapshot()`, `closeArrivals()`, `noLiveKnown()`, `liveMinuteSuffix()` |
| Stop-list ETA is earlier than the current stop-page prediction or goes missing after a minute | Compare the source timestamps: an eligible live prediction from a newer stop-specific snapshot supersedes an older agency-wide map prediction while its ETA remains in range. A fresh complete empty snapshot clears stale times; an empty truncated or old snapshot leaves the broader map as fallback. A newer agency-wide map remains authoritative. | `cachedLiveSnapshot()`, `nextLiveTime()`, `getStopInfo()` |
| A pinned live departure disappears after its scheduled counterpart is refreshed | Keep one shared canonical destination identity on matched live and scheduled rows. Carry the raw GTFS headsign separately to the map lookup, rather than using it as the pin identity. | `annotateScheduleMatches()`, `serveArrivals()`, `matchingArrival()` |
| Stops disappear from the list after opening a route map | The map releases list rows for memory. Clear the retained-page flag with them so the next Back path loads page zero rather than suppressing refresh against an empty array. | `openMap()`, `closeArrivals()` |
| Bundled bus or ferry timetable is one hour off across daylight-saving change | Convert GTFS service minutes from local noon minus 12 elapsed hours and compute the prior-service-date and early-stop bounds using that same basis. | `eventTime()`, `scheduleFor()` in `transitBundledSchedule.js` |
| Duplicate BART station rows or missing trains on a platform | Use the parent station code plus direction, query the parent monitoring feed and filter DirectionRef; retain separate platform identities for Caltrain/Muni as appropriate. | `SPLIT_BY_DIRECTION`, [511 API notes](511-API-NOTES.md), commit `a3a7c99` |
| Stop names lose a cross street or route destinations are truncated | Retain the full name when width and UTF-8 byte budgets permit. Conditionally shorten recognizable suffixes and terminal qualifiers while keeping both cross streets, then use an appropriate verified alias. | commits `93261fa`, `8944766`, `dfc3182` |
| Watch agency toggle and phone settings disagree | Persist settings on the phone, wait for the desired-state acknowledgement, and invalidate rows on changes. Merge existing stored settings over defaults. | `saveSettings()`, `clearRowsCache()`, `fetchAgencies()` |
| Serving line codes change order when schedules are added or a stop refreshes | The feed visit order and GTFS trip order differ; sort route codes naturally at subtitle assembly so cached, live, and bundled lines share one stable order. | `compareLineCodes()`, `linesSuffix()`, `index.js` |

## Live arrivals, schedules, and offline behavior

| Symptom | Previously implemented remedy | Code or reference |
|---|---|---|
| Stop has scheduled service but no live predictions | A checked stop stays dimmed when no reliable live arrival is due within 70 minutes. Keep known line codes on the list and show schedule-only departures on its arrivals page. | `withScheduleStops()`, [schedule documentation](TRANSIT-SCHEDULES.md) |
| Live arrivals appear briefly then become gray schedule-only rows | Retain recent live estimates for up to 90 seconds from their original fetch when a subsequent response is schedule-only; do not treat missing train numbers as invalid live estimates. | `transit511.js`, schedule documentation |
| A line has fewer than three upcoming arrivals | Supplement that line from supported schedule sources up to three while respecting the page cap and deduplicating by train number or route and scheduled time. | `withSchedule()`, schedule documentation |
| Gray schedule minute conflicts with the live minute | Use gray left-column minutes for schedule-only arrivals, keep actual live minutes on the left, and show a gray right-side comparison only when the difference exceeds two minutes. | `prepareArrivals()`, schedule documentation |
| A delayed vehicle has a separate gray schedule row beside its live estimate | Compare the provider’s aimed time or trip identity with the static timetable before filling missing arrivals. At Muni stop 13196, route 19 trips 12114966–68 had identical 511 aimed and GTFS times, but live headsign “Beach St & Polk St” differed from GTFS “Beach Street”. Match the unique scheduled call, display its comparison on the live row when the difference exceeds two minutes, and use the most descriptive consistent headsign that fits. Unmatched or ambiguous calls remain separate. | `supplementArrivals()`, `transit511.js`, `transitSchedule.js` |
| Caltrain train identity or scheduled clock time is missing | Map the SIRI trip reference to GTFS public train number; fall back to the same stop's aimed time, and look up the scheduled time at that stop. Vehicle IDs cannot identify a train number. | `caltrainScheduledTime()`, [511 API notes](511-API-NOTES.md) |
| Caltrain picker sends an older GPS index after a fresh fix | Reproduce with train 102, request `lastGps: 1`, and a usable fix at route index 2. The picker focused index 2 but returned `lastGps: 1` because a function-scoped `var lastGps` for the schedule floor overwrote the newly measured value. Read the request index as `priorGps`; `node scripts/test-caltrain-picker-regression.js` now asserts both `current` and response `lastGps` are 2. The regression is standalone; there is no package-level test command. | `getJourney()`, `scripts/test-caltrain-picker-regression.js` |
| Shared Hillsdale shuttle stop appears twice or loses a provider's arrivals | Use one stable shared stop identity, derive HCC/FCC/GCC display code from toggles, retrieve both shuttle routes, and include the SamTrans 251 at 341949 independently of its toggle. Prefer live 251 when reserving a place on the page. | `transit.js`, `transitCommute.js`, schedule documentation |
| FCC Vintage Park AM/PM entries duplicate or disappear | Merge display identity while retaining both physical stop coordinates and querying both IDs. Search HCC/FCC at least 50 km. | `commuteDisplayStops()`, `commuteStopGroup()`, schedule documentation |
| GPS unavailable or Bluetooth disconnected | Persist the last valid location, list and arrivals fetch time. Distinguish saved times from live; keep offline times counting down, recover on reconnect, and avoid falsely refreshing the age stamp. | `loadFix()`, `tickArrivals()`, `pinned.js`, commits `0a4b969`, `1c8f2fa`, `218836e`, `5951acf`, `4fc57e8` |
| Pinned stop disappears on exit or offline | Persist the pin and original arrival times, restore the pinned view on launch, and clear it only through the explicit unpin workflow. | `pinned.js`, commits `84c6a0e`, `fa03121`, `fb83801` |
| HCC/FCC has schedule-only results while service is running | Check phone RTPI counts before fallback. HTTP 403 can indicate a missing map Origin header. HTTP 200 with only `schedulePrediction: true` is scheduled service. | `transitCommute.js`, schedule documentation |

## What to record after fixing a bug

Add the observed symptom, exact reproduction, measured evidence, cause
when isolated, verified fix, code location, and any remaining test gap to
the relevant existing document. Update this index when a fix provides a
new reusable pattern. Keep machine-specific IPs and device details in
`LOCAL-NOTES.md`.

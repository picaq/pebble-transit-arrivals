# Transit schedule fallbacks

The phone uses published schedule times when a route or individual shuttle
stop has no usable live prediction. A schedule-only arrival carries `s:1`; the
watch shows its gray minute in the left column. A live estimate stays in the
left column, and its scheduled minute appears in gray after the line label
only when the two differ by more than two minutes. The schedule minute counts
down on the watch along with the live estimate. A matched timetable call belongs to the live row, even when the provider and GTFS use different headsign text. Explicit aimed times and verified trip identity take precedence over text matching; an ambiguous call must remain separate. When a live and timetable headsign refer to the same terminal, use the richest verified display name that fits the destination width and UTF-8 byte budget; abbreviate only when necessary. An RTPI record whose
`schedulePrediction` flag is true is schedule-only for display.

Live and matched scheduled departures share a canonical destination identity
for route pinning, so a live refresh does not make the selected timetable
departure disappear. The original GTFS headsign travels separately for
route-map lookup when it differs from that shared identity. Display cleaning
is applied only after the shared identity is chosen.

The stop list dims any checked stop without a reliable live prediction due
within the next 70 minutes. The subtitle shows “no arrivals” followed by the
known serving lines. Schedule-only stops stay dimmed, but their arrivals screen
shows upcoming gray schedule values, including later covered service dates.
Both live and scheduled waits of 130 minutes or more display the local arrival
clock time. Without a usable live map or a known timetable, stop status stays
unknown.

## Bundled bus, light rail and ferry timetables

The phone uses the [official 511 GTFS operator feeds](https://511.org/open-data/transit)
for Muni (SF), AC Transit (AC), Golden Gate Transit (GG), SamTrans (SM), and
SF Bay Ferry (SB). These cover the default 511 agencies alongside the existing
Caltrain and BART bundles. Other configured 511 operators use any aimed times
supplied by live StopMonitoring until a timetable is bundled for them.

| Feed | Version | Service-date coverage |
|---|---|---|
| SF | 20261208 | 2026-12-05 – 2027-01-29 |
| AC | 20261215 | 2026-08-09 – 2027-04-03 |
| GG | 20261124 | 2026-09-13 – 2027-01-09 |
| SM | 20261216 | 2026-11-15 – 2027-06-19 |
| SB | 20261230 | 2026-11-02 – 2027-02-28 |

Each stop stores compact route/headsign time vectors grouped by the GTFS
service calendar. The phone loads agency data when needed and checks exact
service dates, including calendar additions and removals and calls beyond
24:00. Times are converted from the GTFS service-day basis (local noon minus
12 elapsed hours), not by adding minutes to civil midnight; this keeps calls
correct across daylight-saving transitions. Prior service dates are included
while their latest encoded stop call could still be upcoming, using that same
conversion for the search bound. It searches forward through the feed's supported dates for upcoming
arrivals, retaining both boarding and alighting calls so terminal arrivals
remain visible. The special SamTrans 251 timetable at Hillsdale and Bridgepointe
retains its existing holiday-calendar handling. The shared shuttle stop counts
only live 251 predictions from SamTrans.

The generated data is phone-side only (approximately 3.8 MB of source), with no
new watch resources. Fetch the desired operator ZIP via the 511 `datafeeds`
endpoint, then regenerate the selected agency, for example:

```sh
python3 scripts/generate-bundled-stop-schedules.py --agency GG --gg /tmp/transit-map-GG.zip
```

The generator validates the stop ID/code mapping and retains the source feed
start and end. The weekly coverage check reports expired bundles and warns
within 30 days of expiry. A new GTFS snapshot is required to extend timetable
coverage; calendar dates alone cannot invent departure times beyond the feed.

## Host-side coverage check

Run `python3 scripts/check-schedule-coverage.py` to report the checked-in
Caltrain, SamTrans 251, five bundled 511 operator timetables, and BART service-date coverage against the
host's current date. It warns when a bundle ends within 30 days and exits
nonzero once a bundle's latest supported date has passed. The weekly
read-only GitHub Actions workflow also supports `workflow_dispatch`; it only
checks checked-in metadata. It downloads no feeds and never edits, publishes,
or extends timetable data. HCC/FCC tables have no explicit finite feed window
in their bundle, so they are not included in this date-based check.

The reported dates are source metadata, not a claim that every route runs on
every date in the span. The check fails if today is before a bundle's first
supported date, after its last date, or inside a BART calendar gap. BART
prints each continuous supported service interval and honors calendar weekday
masks and dated add/remove exceptions; an explicit date where all applicable
services are removed counts as a covered no-service day. Warnings are emitted
as GitHub Actions annotations. Caltrain's top-level `feedStart` and `feedEnd`
describe its bundled GTFS snapshot; SamTrans 251 uses its own nested
`feedStart` and `feedEnd` fields.

## BART journey tracking

BART schedule fallback and journey tracking use the official static GTFS trip and stop times bundled
in `src/pkjs/bartJourneyData.js`. The snapshot combines BART's feed through
January 10, 2027 (`google_transit_20260810-20270108_v06.zip`) and the feed
effective January 11, 2027 (downloaded as `google_transit.zip`). The service
calendar and calendar-date exceptions are kept for both feeds, including the
three active Sunday service IDs on January 10. To regenerate that snapshot,
place those two official GTFS ZIPs in the repository root and run exactly:

```sh
python3 scripts/generate-bart-journey-data.py \
  google_transit_20260810-20270108_v06.zip google_transit.zip
```

Arguments are consumed in chronological order, older feed first. For later
feed changes, download the new official feed from BART's stable permalink,
retain every prior feed whose service dates must remain supported, and pass
all retained ZIPs oldest-to-newest. Route IDs are scoped to their source feed,
so each feed retains its own route metadata even when IDs repeat across a
service change. The generator rebuilds the checked-in module; it does not
download feeds or infer a future end date. BART's stable ZIP permalink is
[`google_transit.zip`](https://www.bart.gov/dev/schedules/google_transit.zip),
listed on [BART's GTFS schedules page](https://www.bart.gov/schedules/developers/gtfs).

The selected BART prediction's GTFS trip ID is carried as `v`, separate from
Caltrain's visible train number. If BART omits that ID or it does not match the
static feed, the tracker matches the selected route, direction, station, and
time only when exactly one scheduled trip is sufficiently close, and reports
tracking unavailable when it cannot make that match. The phone passes 511's
aimed time separately from the displayed schedule comparison, so a late
prediction can still be matched to the correct scheduled train. The watch
preserves that time with pinned arrivals. A fresh 511 prediction for
that same trip adjusts the schedule's delay. Phone GPS can advance progress
when the fix is recent, accurate, and near the selected line; underground or
unusable fixes leave schedule and live prediction as the progress source.
BART's GTFS-RT documentation notes that Antioch's trip IDs do not match the
static GTFS IDs and that the Oakland Airport Connector has no realtime arrival
feed, so those cases rely on the timetable where a safe match is available.
The feed's trip IDs, station times, and service dates are phone-side only.

## Caltrain

`src/pkjs/transitScheduleData.js` contains the weekday and weekend stop times
from Caltrain's static GTFS feed. The checked-in snapshot is feed version
2026-11-13, valid 2026-11-13 through 2027-01-31. The companion
`src/pkjs/transitCaltrainTrains.js` maps GTFS trips to public train numbers and
maps each scheduled stop time to its train. The app uses the local
phone timezone for calendar dates and represents the feed's weekend and
special-service exceptions separately; special dates are not treated as
weekends. It considers the prior service date as well so after-midnight trains
whose GTFS time is greater than 24:00 remain available. Arrival-page fallback searches continue through valid service dates to find upcoming trains. The narrower 135-minute window remains for schedule comparison and map lookups. SamTrans and the shuttle schedules use exact service dates as well. The stop-info map retains known route types, and lack of a live arrival within 70 minutes dims the row.

In this snapshot, weekend-service exceptions are 2026-11-26, 2026-12-25, and
2027-01-01. Special-service exceptions are 2026-11-27, 2026-12-24, and
2027-01-18. The November GTFS calendar mislabeled Wednesday, January 27,
2027 as MLK Day. [Caltrain's holiday calendar](https://www.caltrain.com/schedules/holiday-service-schedules)
and [modified timetable](https://www.caltrain.com/media/36013/) place modified
service on Monday, January 18. January 27 uses the ordinary weekday schedule.
Special event extras outside the bundled timetable require provider data.

The phone ships `serviceExceptions` in `transitScheduleData.js`, keyed by
agency and full local service date (YYYYMMDD). Review each agency's holiday
notices against its GTFS calendar when updating the bundle. Check the day of
week in the published year, particularly for floating holidays. Do not copy
month/day pairs forward or infer shared closures between agencies. The bundled dates are the offline baseline. They never extend feed validity.

### Automatic calendar refresh

On the first request while the app is in use, `holidayCalendar.js` checks
which sources are due. It fetches one page at a time in the background,
at most daily after success, retrying failed downloads after an hour of
elapsed time when the app is used. There is no always-running phone task.
The watch can load immediately using the last saved calendar.

[Caltrain](https://www.caltrain.com/schedules/holiday-service-schedules)
and [SamTrans](https://www.samtrans.com/rider-info/holiday-service)
publish tables under year headings. Ignore commented rows, ambiguous
ranges and TBD entries. Check floating holidays against the weekday and
week of the month. The [HCC](https://commute.org/route/hillsdale-caltrain-commuter/)
and [FCC](https://commute.org/route/foster-city-commuter/) pages publish
route alerts. Only explicit dates with years and recognized closure or
regular-service text override an entry. A missing announcement cannot
erase an existing closure.

The phone stores dates and retry times in `holidayCalendar.v1`. A recognized
entry replaces the same agency and date, and changes invalidate the nearby
list cache. Refresh the screen to see a change that arrived after it loaded.
The log reports parsed date counts per agency. A changed page format can
prevent new data from being recognized. Calendar refresh selects among
existing timetable patterns and cannot supply new train times or extend
expired feeds.

BART journey forecasts use the service-specific GTFS calendar and dated
exceptions already stored in the BART journey bundle.

Refresh the Caltrain portion when the feed's `feed_info.txt` end date passes.
The current download is linked from [Caltrain Developer
Resources](https://www.caltrain.com/developer-resources). Download the
official ZIP and generate review fragments with:

```sh
python3 scripts/generate-caltrain-schedule.py /tmp/caltrain-current.zip
```

The tool writes `transitScheduleData.ct.review.json` and
`transitCaltrainTrains.review.js` under `/tmp/caltrain-schedule-review/` by
default. Pass `--out-dir DIR` to choose another review directory. It never
edits the checked-in modules: manually merge the reviewed `feedStart`,
`feedEnd`, and `ct` fields into `transitScheduleData.js`, keep the existing
service-exception entries (the review fragment retains curated CT corrections
inside the new feed range and reports old entries outside it), and replace
`transitCaltrainTrains.js` with the reviewed companion output. The timetable
fragment also lists every raw `calendar_dates.txt` entry so new feed dates
cannot disappear silently; review those against Caltrain's dated service
notices before merging. The tool rejects unknown route labels, service groups,
missing stop or trip identities, and same-stop same-service minute collisions
instead of guessing. It validates weekday/weekend masks against `feed_info`
and expects one dated-special trip group plus the established route labels; a
changed GTFS shape needs a maintainer review/update of the tool. The source
ZIP is not vendored. Stop IDs match the Caltrain stop codes used by the 511 provider.
When 511 has only part of a page, fill remaining places in
departure order, including intervening Locals even when three Locals already
have predictions. For reliable live predictions, an aimed time more
than two minutes away from the expected time is also sent for the gray
right-side comparison.

Caltrain arrival rows show the train number in large text and its service type
(Local, Ltd, Express, or S County) beside it. For live arrivals, the phone maps
511's `FramedVehicleJourneyRef.DatedVehicleJourneyRef` to the GTFS
`trip_short_name`. If 511 omits that trip reference, the aimed arrival time is
matched against the same stop's GTFS time. Schedule fallback rows use that
stop-and-time mapping directly. The November 2026 feed's `trip_id` values match
its public `trip_short_name` values, but the mapping is stored explicitly so a
later feed can keep working if those fields diverge. The number and time are
shown together for each individual stop call; the display does not infer a
train number from `VehicleRef`.

The current mapping was generated from the [Caltrain GTFS download linked by
Caltrain](https://www.caltrain.com/developer-resources). GTFS defines the
public trip name in `trip_short_name`; 511 defines
`DatedVehicleJourneyRef` as the trip ID. Refresh both checked-in Caltrain data
files together when updating the feed.

## HCC and FCC

HCC (Hillsdale Caltrain Commuter, RTPI route 6795) and FCC (Foster City
Commuter, RTPI route 6125) use the Peninsula Shuttles RTPI API for live
predictions. The phone resolves RTPI stop IDs from each route's stops list and
keeps the mapping in local storage. The app's stable stop codes and locations
come from the shuttle GTFS stop list; the arrival fallback times come from the
published Commute.org tables.

The [Peninsula Shuttles map](https://peninsulashuttles.com/) calls
`/api/rtpi?path=` with the encoded path `routes/{id}/stops` or
`stops/{stop}/arrivals?routeId={id}`. Direct requests without Origin returned
403 even with Referer. The phone requests the map origin
`https://peninsulashuttles.com`. The same origin returned all seven HCC and
nine served FCC stop matches. Both use 6909995 at Hillsdale. Check phone logs
for RTPI errors or live and scheduled counts before fallback. A successful
response can be entirely scheduled. Only use the countdown as live when it
is a real prediction. The separate `routes/{id}/patterns` and
`routes/{id}/vehicles` endpoints expose AM/PM geometry and active vehicles.

The schedules in `transitScheduleData.js` were read from the current [HCC
schedule](https://commute.org/route/hillsdale-caltrain-commuter/) and [FCC
schedule](https://commute.org/route/foster-city-commuter/) on 2026-12-20.
These tables are hand-transcribed from the published pages; there is no
checked-in schedule scraper or generation script. Their bundle also has no
feed-validity end date, so the coverage workflow cannot assess their freshness.
Both routes run weekdays only. Both route notices confirm normal service
on Thursday, December 31, 2026 and closure on Friday, January 1, 2027.
Closures suppress both timetable and RTPI schedule-only estimates while
retaining genuine live predictions. FCC's 353 Lakeside stop is omitted while Commute.org's
current service notice lists it out of service. Their shared Hillsdale Caltrain
stop appears once: as HCC or FCC when only that toggle is enabled, and as GCC
when both are enabled. GCC arrivals combine predictions from both routes; the
FCC schedule fallback keeps the published A1/B1/A2/B2 run labels. The FCC AM
and PM Vintage Park schedule entries use one displayed stop while retaining
both physical coordinates for nearby distance ranking and querying both stop
IDs for arrivals. HCC/FCC stop candidates are searched within at least 50 km
so the remote shuttle stops remain discoverable when the general nearby radius
is set to its 4 km maximum. HCC and FCC schedule times are merged by time, so
the app chooses the next AM or PM run automatically. At Hillsdale an HCC
return and departure at the same minute appear once in the arrivals list.
Both calls stay in the underlying timetable for matching the individual loops.

These static tables can lag a schedule change or a same-day disruption. Their
gray minute values distinguish estimates from live predictions.

## SamTrans 251

Regenerating the 2026-12-16 feed revealed that the 19:43 Hillsdale call
at stop 341949 is weekday-only. Both weekend patterns end at 18:43.
The two official weekday service IDs in that archive contain the 19:43:33
call; neither Saturday nor Sunday service includes it.

Only stop IDs **341955** (Fasion Island Blvd & Bridgepointe Cir) and **341949**
(28th Ave & Hillsdale Station) use this schedule fallback. The checked-in
times come from the 511 SamTrans GTFS feed version 2026-12-16, with service
dates 2026-11-15 through 2027-06-19. Weekday, Saturday, Sunday, and Sunday
holiday service are kept separately. The source supplies seconds; the app
stores the published minute at each stop. There is no checked-in generator for
this route subset and the source feed is not vendored. A maintainer must
download the official SamTrans GTFS feed and update the `samtrans251` bundle
and its dates; the coverage check only reports its declared range.

An offline extractor is available for reviewing an archived 511 GTFS ZIP:

```sh
python3 scripts/generate-samtrans-251-schedule.py /path/to/samtrans-gtfs.zip
```

By default it creates `/tmp/samtrans251-schedule.review.json` with exclusive
create semantics, and refuses to overwrite that or any existing output. Pass
`--output /new/path.json` to choose another review path. It reads the feed's
actual `calendar.txt`, `calendar_dates.txt`, and `stop_times.txt`, and emits
only route 251's 341949/341955 stop records plus the SM date overrides needed
by the runtime's weekday, Saturday, Sunday, and closed-service model. Merge
the reviewed `samtrans251` object into `transitScheduleData.js`; for
`serviceExceptions.SM`, remove existing SM keys only inside the new feed's
date range, then apply the generated SM overrides. Keep other agencies' keys
and out-of-range SM dates. Do not replace the whole service-exceptions object.

The extractor fails closed if either supported stop is absent, the feed or
service calendars are malformed, any route 251 trip does not serve both
supported stops, equal-frequency base patterns are ambiguous, or a date's
times cannot be represented as one of the three base patterns or an explicit
closure. It does not publish data, update the checked-in bundle, or validate
agency holiday policy beyond the exceptions in the archived GTFS. Review the
generated dates and source version before merging.

At these two stops, route 251 schedule-only arrivals use the gray left-column
minute. A reliable live estimate keeps its minute on the left and shows a gray
schedule minute after `251` only when the difference exceeds two minutes. The
same 251 service at stop 341949 is also included in the arrivals screen opened
from the shared HCC/FCC/GCC Hillsdale shuttle stop (`4208876`), whether one or
both shuttle toggles are enabled. When a 251 arrival is available, at least
one is kept in each requested arrivals page, even when earlier shuttle
departures would otherwise fill the page.

The shared Hillsdale list row also counts live 251 predictions within 70 minutes, regardless of the SamTrans toggle. Pinned arrivals retain
their schedule-only styling when reopened offline.

A live 251 prediction takes priority over a schedule-only 251 entry when
reserving a place in the shared Hillsdale arrivals page. Recent live 511
predictions survive a schedule-only refresh for up to 90 seconds from their
original fetch, and missing Caltrain train numbers do not invalidate live
predictions. Schedule-based providers use an eight-second 511 arrival timeout
so fallback can return within the watch request deadline.

Caltrain displays the scheduled clock time at the selected stop below its
service type in regular Gothic 14, with no AM/PM suffix (for example, `8:23`). Live arrivals use the 511 aimed time or
look up the train number in the GTFS stop-time table when the aimed time is
missing. The clock time is fixed and stored with pinned arrivals.

For buses and shuttles, when a line has fewer than three upcoming arrivals, the phone
adds timetable departures for that line up to three within the page limit.
Entirely schedule-only results can fill the page. Existing rows are matched
by train number or route and scheduled time to avoid duplicates. This
keeps later trains from displacing earlier Caltrain departures when filling a page. Agencies without a bundled timetable
can use schedule-only aimed times supplied by 511.

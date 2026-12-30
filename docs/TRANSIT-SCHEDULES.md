# Transit schedule fallbacks

The phone uses published schedule times when a route or individual shuttle
stop has no usable live prediction. A schedule-only arrival carries `s:1`; the
watch shows its gray minute in the left column. A live estimate stays in the
left column, and its scheduled minute appears in gray after the line label
only when the two differ by more than two minutes. The schedule minute counts
down on the watch along with the live estimate. An RTPI record whose
`schedulePrediction` flag is true is schedule-only for display.

The stop list treats a scheduled stop as available when a live or scheduled
arrival falls within 135 minutes. If neither source has an arrival in that
window, the row is dimmed and labeled “no arrivals.” The 135-minute rule
covers Caltrain, HCC, FCC, and route 251 at two SamTrans stops; BART and Muni
have no schedule fallback in this app.

## BART journey tracking

BART journey tracking uses the official static GTFS trip and stop times bundled
in `src/pkjs/bartJourneyData.js`. The snapshot combines BART's feed through
January 10, 2027 (`google_transit_20260810-20270108_v06.zip`) and the feed
effective January 11, 2027 (downloaded from `google_transit.zip`). The service
calendar and calendar-date exceptions are kept for both feeds, including the
three active Sunday service IDs on January 10. Refresh this data when the
effective feed changes; BART's stable ZIP permalink is
[`google_transit.zip`](https://www.bart.gov/dev/schedules/google_transit.zip),
listed on [BART's GTFS schedules page](https://www.bart.gov/schedules/developers/gtfs).
Regenerate the compact phone-side module with the feeds in chronological order,
older first: `python3 scripts/generate-bart-journey-data.py CURRENT.zip NEXT.zip`.
Route IDs are scoped to their source feed, so each feed retains its own route
metadata even when IDs repeat across the January 11 service change.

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
whose GTFS time is greater than 24:00 remain available. The stop-info map
includes scheduled trains too, so a stop with a schedule fallback is not
dimmed or labeled “no arrivals.”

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
Resources](https://www.caltrain.com/developer-resources). Stop IDs match the
Caltrain stop codes used by the 511 provider. When 511 has only part of a page, fill remaining places in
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

Only stop IDs **341955** (Fasion Island Blvd & Bridgepointe Cir) and **341949**
(28th Ave & Hillsdale Station) use this schedule fallback. The checked-in
times come from the 511 SamTrans GTFS feed version 2026-12-16, with service
dates 2026-11-15 through 2027-06-19. Weekday, Saturday, Sunday, and Sunday
holiday service are kept separately. The source supplies seconds; the app
stores the published minute at each stop.

At these two stops, route 251 schedule-only arrivals use the gray left-column
minute. A reliable live estimate keeps its minute on the left and shows a gray
schedule minute after `251` only when the difference exceeds two minutes. The
same 251 service at stop 341949 is also included in the arrivals screen opened
from the shared HCC/FCC/GCC Hillsdale shuttle stop (`4208876`), whether one or
both shuttle toggles are enabled. When a 251 arrival is available, at least
one is kept in each requested arrivals page, even when earlier shuttle
departures would otherwise fill the page.

The shared Hillsdale list row also counts 251 arrivals within the 135-minute
availability window, regardless of the SamTrans toggle. Pinned arrivals retain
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

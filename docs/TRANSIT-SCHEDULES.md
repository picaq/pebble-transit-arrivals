# Transit schedule fallbacks

The phone returns live arrivals when a provider has usable prediction data. It
uses published schedule times when a route has no usable live arrivals. Every
schedule-based arrival carries `s:1`; the watch displays its minute in gray,
after the line name, with one line-font em of space. An RTPI record whose
`schedulePrediction` flag is true is also marked this way. Live minutes keep
the existing large left-column treatment.

## Caltrain

`src/pkjs/transitScheduleData.js` contains the weekday and weekend stop times
from Caltrain's static GTFS feed. The checked-in snapshot is feed version
2026-11-13, valid 2026-11-13 through 2027-01-31. The app uses the local
phone timezone for calendar dates and represents the feed's weekend and
special-service exceptions separately; special dates are not treated as
weekends. It considers the prior service date as well so after-midnight trains
whose GTFS time is greater than 24:00 remain available. The stop-info map
includes scheduled trains too, so a stop with a schedule fallback is not
dimmed or labeled “no arrivals.”

In this snapshot, weekend-service exceptions are 2026-11-26, 2026-12-25, and
2027-01-01. Special-service exceptions are 2026-11-27, 2026-12-24, and
2027-01-27.

Refresh the Caltrain portion when the feed's `feed_info.txt` end date passes.
The current download is linked from [Caltrain Developer
Resources](https://www.caltrain.com/developer-resources). Stop IDs match the
Caltrain stop codes used by the 511 provider. Schedule estimates appear only
when the 511 arrival list is empty or unavailable, or when 511 supplies only
aimed (scheduled) times.

## HCC and FCC

HCC (Hillsdale Caltrain Commuter, RTPI route 6795) and FCC (Foster City
Commuter, RTPI route 6125) use the Peninsula Shuttles RTPI API for live
predictions. The phone resolves RTPI stop IDs from each route's stops list and
keeps the mapping in local storage. The app's stable stop codes and locations
come from the shuttle GTFS stop list; the arrival fallback times come from the
published Commute.org tables.

The schedules in `transitScheduleData.js` were read from the current [HCC
schedule](https://commute.org/route/hillsdale-caltrain-commuter/) and [FCC
schedule](https://commute.org/route/foster-city-commuter/) on 2026-12-20.
Both routes run weekdays only. FCC's posted holiday closure dates are included
in its fallback, and its 353 Lakeside stop is omitted while Commute.org's
current service notice lists it out of service. HCC and FCC schedule times
are merged by time, so the app chooses the next AM or PM run automatically.

These static tables can lag a schedule change or a same-day disruption. Their
gray minute values distinguish estimates from live predictions.

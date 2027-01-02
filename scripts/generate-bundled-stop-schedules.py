#!/usr/bin/env python3
"""Build compact phone-side stop schedules from the cached official 511 GTFS.

Run from the repository root. Source zips default to the authoritative feed
archives downloaded under /tmp; generated JS files are lazy-loaded per agency.
Only standard-library modules are used so a clean checkout can reproduce them.
"""

import argparse
import csv
import io
import json
import os
import zipfile
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULTS = {
    "SF": "/tmp/transit-map-SF.zip",
    "AC": "/tmp/transit-map-AC.zip",
    "GG": "/tmp/transit-map-GG.zip",
    "SB": "/tmp/transit-map-SB.zip",
    "SM": "/tmp/samtrans-511-gtfs.zip",
}


def rows(zf, filename):
    with zf.open(filename) as stream:
        text = io.TextIOWrapper(stream, encoding="utf-8-sig", newline="")
        yield from csv.DictReader(text)


def time_minutes(value):
    if not value:
        return None
    parts = value.split(":")
    if len(parts) != 3:
        return None
    try:
        hour, minute, second = map(int, parts)
    except ValueError:
        return None
    if minute > 59 or second > 59:
        return None
    # Timetables are minute-granular in the app; flooring avoids showing a
    # scheduled 10:15:50 as 10:16 before it is due.
    return hour * 60 + minute


def compact_times(minutes):
    """Base-36 first minute plus base-36 minute deltas, separated by dots."""
    alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
    def encode(number):
        if number < 36:
            return alphabet[number]
        out = ""
        while number:
            out = alphabet[number % 36] + out
            number //= 36
        return out
    if not minutes:
        return ""
    values = [minutes[0]]
    values.extend(minutes[i] - minutes[i - 1] for i in range(1, len(minutes)))
    return ".".join(encode(x) for x in values)


def build(agency, path):
    with zipfile.ZipFile(path) as zf:
        info = next(rows(zf, "feed_info.txt"), {})
        feed_start = info.get("feed_start_date", "")
        feed_end = info.get("feed_end_date", "")
        stop_names = {}
        for stop in rows(zf, "stops.txt"):
            stop_id = stop.get("stop_id", "")
            stop_code = stop.get("stop_code", "")
            if stop_code and stop_id != stop_code:
                raise ValueError("%s stop_id/stop_code mismatch: %s != %s" % (agency, stop_id, stop_code))
            stop_names[stop_id] = stop.get("stop_name", "")
        route_names = {}
        for route in rows(zf, "routes.txt"):
            route_names[route["route_id"]] = route.get("route_short_name") or route["route_id"]
        trips = {}
        for trip in rows(zf, "trips.txt"):
            trips[trip["trip_id"]] = (
                route_names.get(trip["route_id"], trip["route_id"]),
                trip.get("trip_headsign") or "",
                trip["service_id"],
            )

        # Resolve blank trip headsigns from each trip's final stop. GTFS feeds
        # may also provide a per-stop stop_headsign, which takes precedence.
        trip_last_stop = {}
        trip_last_sequence = {}
        for st in rows(zf, "stop_times.txt"):
            trip_id = st.get("trip_id", "")
            try:
                sequence = int(st.get("stop_sequence", "0"))
            except ValueError:
                sequence = 0
            if sequence >= trip_last_sequence.get(trip_id, -1):
                trip_last_sequence[trip_id] = sequence
                trip_last_stop[trip_id] = st.get("stop_id", "")

        # Canonical calendar records are deduplicated; service ids with the
        # same weekly range and date exceptions share one runtime record.
        raw_calendars = {}
        for cal in rows(zf, "calendar.txt"):
            mask = sum((1 << i) for i, day in enumerate(
                ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"))
                if cal.get(day) == "1")
            raw_calendars[cal["service_id"]] = [mask, cal["start_date"], cal["end_date"], {}]
        for ex in rows(zf, "calendar_dates.txt"):
            cal = raw_calendars.setdefault(ex["service_id"], [0, feed_start, feed_end, {}])
            cal[3][ex["date"]] = 1 if ex["exception_type"] == "1" else 0

        calendar_indexes = {}
        calendars = []
        service_calendar = {}
        for sid, cal in raw_calendars.items():
            signature = (cal[0], cal[1], cal[2], tuple(sorted(cal[3].items())))
            index = calendar_indexes.get(signature)
            if index is None:
                index = len(calendars)
                calendar_indexes[signature] = index
                calendars.append([cal[0], cal[1], cal[2], cal[3]])
            service_calendar[sid] = index

        # stop -> (line, headsign, calendar) -> unique local service minutes
        patterns = defaultdict(lambda: defaultdict(set))
        for st in rows(zf, "stop_times.txt"):
            meta = trips.get(st.get("trip_id", ""))
            if not meta:
                continue
            # These are arrivals shown to a rider at a stop. Keep a call if it
            # permits either boarding or alighting; this retains terminal
            # arrivals whose pickup is prohibited and excludes only calls that
            # prohibit both. It also avoids presenting drop-off-only calls as
            # boardable departures if callers use the rows as a stop board.
            pickup = st.get("pickup_type", "0") or "0"
            dropoff = st.get("drop_off_type", "0") or "0"
            if pickup == "1" and dropoff == "1":
                continue
            minute = time_minutes(st.get("arrival_time"))
            if minute is None:
                minute = time_minutes(st.get("departure_time"))
            if minute is None:
                continue
            line, trip_headsign, sid = meta
            headsign = (st.get("stop_headsign") or trip_headsign or
                        stop_names.get(trip_last_stop.get(st.get("trip_id", ""), ""), ""))
            cal_index = service_calendar.get(sid)
            if cal_index is None:
                continue
            patterns[st["stop_id"]][(line, headsign, cal_index)].add(minute)

        labels = []
        label_index = {}
        stop_data = {}
        pattern_count = 0
        event_count = 0
        for stop_id, groups in patterns.items():
            packed = []
            max_minute = max((max(times) for times in groups.values() if times), default=0)
            # Repeated trip templates often differ only by service calendar.
            # Store their time vector once and OR the calendar indices.
            by_template = {}
            for (line, headsign, cal_index), minute_set in groups.items():
                label = (line, headsign)
                li = label_index.get(label)
                if li is None:
                    li = len(labels)
                    label_index[label] = li
                    labels.append([line, headsign])
                times = sorted(minute_set)
                template = (li, tuple(times))
                item = by_template.get(template)
                if item is None:
                    item = [li, [], times]
                    by_template[template] = item
                item[1].append(cal_index)
            for li, cal_indexes, times in sorted(by_template.values(), key=lambda x: (x[0], x[2])):
                packed.append([li, cal_indexes, compact_times(times)])
                pattern_count += 1
                event_count += len(times)
            stop_data[stop_id] = [max_minute, packed]

        payload = {"v": 1, "agency": agency, "start": feed_start, "end": feed_end,
                   "cal": calendars, "labels": labels, "stops": stop_data}
        out_path = os.path.join(ROOT, "src", "pkjs", "transitBundledScheduleData" + agency + ".js")
        serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        with open(out_path, "w", encoding="utf-8", newline="\n") as out:
            out.write("// Generated by scripts/generate-bundled-stop-schedules.py; do not edit.\n")
            out.write("module.exports = ")
            out.write(serialized)
            out.write(";\n")
        return {
            "agency": agency, "feed_version": info.get("feed_version", ""),
            "start": feed_start, "end": feed_end, "stops": len(stop_data),
            "labels": len(labels), "patterns": pattern_count, "events": event_count,
            "calendars": len(calendars), "bytes": os.path.getsize(out_path),
            "path": out_path,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for agency, path in DEFAULTS.items():
        parser.add_argument("--" + agency.lower(), default=path, help="%s GTFS zip (default: %s)" % (agency, path))
    parser.add_argument("--agency", action="append", choices=DEFAULTS,
                        help="Regenerate only this agency; repeat for multiple agencies.")
    args = parser.parse_args()
    for agency in args.agency or DEFAULTS:
        result = build(agency, getattr(args, agency.lower()))
        print("{agency}: feed={feed_version} coverage={start}..{end} stops={stops} labels={labels} patterns={patterns} events={events} calendars={calendars} bytes={bytes} file={path}".format(**result))


if __name__ == "__main__":
    main()

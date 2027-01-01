#!/usr/bin/env python3
"""Extract SamTrans 251 timetable data into a separate review artifact.

The script intentionally does not edit transitScheduleData.js. Its output
contains only the two supported stops and the SM service-date overrides needed
for the current runtime's weekday/Saturday/Sunday/closed model.
"""

import argparse
import csv
import json
import sys
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path
from zipfile import BadZipFile, ZipFile


SUPPORTED_STOPS = ("341949", "341955")
DAY_TYPES = {
    0: "weekday", 1: "weekday", 2: "weekday", 3: "weekday", 4: "weekday",
    5: "saturday", 6: "sunday",
}
EXCEPTION_TYPE = {1, 2}
DEFAULT_OUTPUT = Path("/tmp/samtrans251-schedule.review.json")


def read_rows(archive, filename):
    try:
        raw = archive.read(filename).decode("utf-8-sig")
    except KeyError as error:
        raise ValueError(f"GTFS archive is missing {filename}") from error
    return list(csv.DictReader(raw.splitlines()))


def feed_date(value, label):
    try:
        parsed = date(int(value[:4]), int(value[4:6]), int(value[6:8]))
    except (TypeError, ValueError) as error:
        raise ValueError(f"invalid {label}: {value!r}") from error
    if len(value) != 8:
        raise ValueError(f"invalid {label}: {value!r}")
    return parsed


def stop_time_minute(value, trip_id, stop_code):
    if not value:
        raise ValueError(f"trip {trip_id} has no time at stop {stop_code}")
    parts = value.split(":")
    if len(parts) != 3:
        raise ValueError(f"trip {trip_id} has malformed stop time {value!r}")
    try:
        hour, minute, second = (int(part) for part in parts)
    except ValueError as error:
        raise ValueError(f"trip {trip_id} has malformed stop time {value!r}") from error
    if hour < 0 or not 0 <= minute <= 59 or not 0 <= second <= 59:
        raise ValueError(f"trip {trip_id} has out-of-range stop time {value!r}")
    return hour * 60 + minute


def extract(feed_path):
    try:
        archive = ZipFile(feed_path)
    except (OSError, BadZipFile) as error:
        raise ValueError(f"cannot read GTFS ZIP {feed_path}: {error}") from error

    with archive:
        info = read_rows(archive, "feed_info.txt")
        if len(info) != 1:
            raise ValueError("feed_info.txt must contain exactly one metadata row")
        feed_version = info[0].get("feed_version", "").strip()
        if not feed_version:
            raise ValueError("feed_info.txt has no feed_version")
        feed_start = feed_date(info[0].get("feed_start_date", ""), "feed_start_date")
        feed_end = feed_date(info[0].get("feed_end_date", ""), "feed_end_date")
        if feed_end < feed_start:
            raise ValueError("feed_end_date precedes feed_start_date")

        route_rows = [row for row in read_rows(archive, "routes.txt")
                      if row.get("route_short_name") == "251"]
        if len(route_rows) != 1:
            raise ValueError(f"expected exactly one route_short_name 251, found {len(route_rows)}")
        route_id = route_rows[0].get("route_id", "")
        if not route_id:
            raise ValueError("route 251 has no route_id")
        if route_rows[0].get("agency_id") != "SM":
            raise ValueError("route 251 is not assigned to SamTrans agency SM")

        stops_by_id = {}
        matched_stops = {}
        for row in read_rows(archive, "stops.txt"):
            stop_id = row.get("stop_id", "")
            if stop_id in stops_by_id:
                raise ValueError(f"duplicate stop_id {stop_id}")
            stops_by_id[stop_id] = row
            code = row.get("stop_code", "")
            if code in SUPPORTED_STOPS:
                if code in matched_stops:
                    raise ValueError(f"duplicate stop_code {code}")
                if stop_id != code:
                    raise ValueError(f"supported stop {code} has unexpected stop_id {stop_id}")
                matched_stops[code] = row
        missing = [code for code in SUPPORTED_STOPS if code not in matched_stops]
        if missing:
            raise ValueError("feed is missing supported stop code(s): " + ", ".join(missing))

        trips = [row for row in read_rows(archive, "trips.txt")
                 if row.get("route_id") == route_id]
        if not trips:
            raise ValueError("route 251 has no trips")
        trip_by_id = {}
        service_trips = defaultdict(list)
        for trip in trips:
            trip_id = trip.get("trip_id", "")
            service_id = trip.get("service_id", "")
            if not trip_id or not service_id or trip_id in trip_by_id:
                raise ValueError("route 251 has a missing or duplicate trip/service id")
            if trip.get("trip_headsign", "").strip() != "Foster City - Hillsdale":
                raise ValueError(f"route 251 trip {trip_id} has an unsupported headsign")
            trip_by_id[trip_id] = service_id
            service_trips[service_id].append(trip_id)

        times_by_trip = {trip_id: {} for trip_id in trip_by_id}
        seen_sequences = set()
        for row in read_rows(archive, "stop_times.txt"):
            trip_id = row.get("trip_id", "")
            stop_id = row.get("stop_id", "")
            if trip_id not in times_by_trip or stop_id not in SUPPORTED_STOPS:
                continue
            key = (trip_id, stop_id)
            if key in seen_sequences:
                raise ValueError(f"trip {trip_id} visits supported stop {stop_id} more than once")
            seen_sequences.add(key)
            value = row.get("arrival_time") or row.get("departure_time")
            times_by_trip[trip_id][stop_id] = stop_time_minute(value, trip_id, stop_id)
        for trip_id, stop_times in times_by_trip.items():
            if set(stop_times) != set(SUPPORTED_STOPS):
                raise ValueError(f"trip {trip_id} does not serve both supported stop codes")

        calendars = {}
        for row in read_rows(archive, "calendar.txt"):
            service_id = row.get("service_id", "")
            if service_id not in service_trips:
                continue
            if service_id in calendars:
                raise ValueError(f"duplicate calendar row for service {service_id}")
            week_fields = [row.get(day, "") for day in
                           ("monday", "tuesday", "wednesday", "thursday", "friday",
                            "saturday", "sunday")]
            if any(value not in ("0", "1") for value in week_fields):
                raise ValueError(f"service {service_id} has invalid weekday flags")
            calendars[service_id] = (
                [value == "1" for value in week_fields],
                feed_date(row.get("start_date", ""), f"calendar start for {service_id}"),
                feed_date(row.get("end_date", ""), f"calendar end for {service_id}"),
            )
            if calendars[service_id][2] < calendars[service_id][1]:
                raise ValueError(f"service {service_id} calendar end precedes start")

        exceptions = {}
        for row in read_rows(archive, "calendar_dates.txt"):
            service_id = row.get("service_id", "")
            if service_id not in service_trips:
                continue
            key = (service_id, row.get("date", ""))
            if key in exceptions:
                raise ValueError(f"duplicate calendar exception for {key[0]} on {key[1]}")
            try:
                exception_type = int(row.get("exception_type", ""))
            except ValueError as error:
                raise ValueError(f"invalid calendar exception for {key[0]} on {key[1]}") from error
            if exception_type not in EXCEPTION_TYPE:
                raise ValueError(f"unsupported calendar exception type {exception_type}")
            feed_date(key[1], f"calendar exception date for {service_id}")
            exceptions[key] = exception_type

        unknown_services = set(service_trips) - set(calendars) - {
            service_id for service_id, _ in exceptions
        }
        if unknown_services:
            raise ValueError("route 251 services lack calendar coverage: " +
                             ", ".join(sorted(unknown_services)))

        def active_services(day):
            day_key = day.strftime("%Y%m%d")
            active = []
            regular = []
            removed = []
            for service_id in service_trips:
                exception = exceptions.get((service_id, day_key))
                calendar = calendars.get(service_id)
                in_calendar = bool(calendar and calendar[1] <= day <= calendar[2])
                if exception == 1:
                    active.append(service_id)
                elif exception == 2:
                    removed.append(service_id)
                elif in_calendar and calendar[0][day.weekday()]:
                    regular.append(service_id)
                    active.append(service_id)
            if active:
                return active
            # A closure is supported only when the feed explicitly removes all
            # otherwise-scheduled route services for this date.
            if removed and not regular:
                return []
            raise ValueError(f"no route 251 service or explicit closure on {day.isoformat()}")

        def pattern_for(day):
            active = active_services(day)
            pattern = {code: [] for code in SUPPORTED_STOPS}
            for service_id in active:
                for trip_id in service_trips[service_id]:
                    for code in SUPPORTED_STOPS:
                        pattern[code].append(times_by_trip[trip_id][code])
            return tuple(tuple(sorted(set(pattern[code]))) for code in SUPPORTED_STOPS)

        date_patterns = {}
        day = feed_start
        while day <= feed_end:
            date_patterns[day] = pattern_for(day)
            day += timedelta(days=1)

        canonical = {}
        for kind in ("weekday", "saturday", "sunday"):
            observations = Counter(pattern for day, pattern in date_patterns.items()
                                   if DAY_TYPES[day.weekday()] == kind and any(pattern))
            if not observations:
                raise ValueError(f"feed has no active route 251 {kind} pattern")
            highest = max(observations.values())
            winners = [pattern for pattern, count in observations.items() if count == highest]
            if len(winners) != 1:
                raise ValueError(f"ambiguous route 251 {kind} patterns: "
                                 f"{len(winners)} patterns occur {highest} times each")
            canonical[kind] = winners[0]

        overrides = {}
        labels = {pattern: kind for kind, pattern in canonical.items()}
        for day, pattern in date_patterns.items():
            normal_kind = DAY_TYPES[day.weekday()]
            if pattern == canonical[normal_kind]:
                continue
            if not any(pattern):
                overrides[day.strftime("%Y%m%d")] = "closed"
            elif pattern in labels:
                overrides[day.strftime("%Y%m%d")] = labels[pattern]
            else:
                raise ValueError(f"date-specific pattern on {day.isoformat()} does not "
                                 "match weekday, Saturday, Sunday, or closed service")

        stop_data = {}
        for index, code in enumerate(SUPPORTED_STOPS):
            row = matched_stops[code]
            if not row.get("stop_name", "").strip():
                raise ValueError(f"stop {code} has no name")
            lat, lon = float(row.get("stop_lat", "")), float(row.get("stop_lon", ""))
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError(f"stop {code} has invalid coordinates")
            stop_data[code] = [row.get("stop_name", ""), round(lat, 6), round(lon, 6),
                               list(canonical["weekday"][index]),
                               list(canonical["saturday"][index]),
                               list(canonical["sunday"][index])]

    return {
        "feedVersion": feed_version,
        "feedStart": feed_start.strftime("%Y%m%d"),
        "feedEnd": feed_end.strftime("%Y%m%d"),
        "stops": stop_data,
        "serviceExceptions": {"SM": overrides},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("feed", type=Path, help="official SamTrans GTFS ZIP")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT,
                        help=f"new review file (default: {DEFAULT_OUTPUT})")
    args = parser.parse_args()
    try:
        payload = extract(args.feed)
        with args.output.open("x", encoding="utf-8") as output:
            json.dump(payload, output, ensure_ascii=False, indent=2)
            output.write("\n")
    except (OSError, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 1
    print(f"Wrote review data for SamTrans 251 feed {payload['feedVersion']} "
          f"({payload['feedStart']} through {payload['feedEnd']}) to {args.output}")
    print(f"Generated date overrides: {len(payload['serviceExceptions']['SM'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Generate review-only Caltrain phone timetable fragments from official GTFS."""

import argparse
import csv
import io
import json
import re
import sys
import zipfile
from collections import defaultdict
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DATA_PATH = ROOT / "src/pkjs/transitScheduleData.js"
ROUTE_LABELS = {
    "Local Weekday": "Local",
    "Local Weekend": "Local",
    "Limited": "Ltd",
    "Express": "Express",
    "South County": "S County",
}
SERVICE_KEYS = ("weekday", "weekend", "special")


def fail(message):
    raise ValueError(message)


def read_csv(archive, filename):
    try:
        raw = archive.read(filename).decode("utf-8-sig")
    except (KeyError, UnicodeDecodeError) as error:
        fail("cannot read required GTFS file %s: %s" % (filename, error))
    return list(csv.DictReader(io.StringIO(raw)))


def one(rows, label):
    if len(rows) != 1:
        fail("expected exactly one %s row, found %d" % (label, len(rows)))
    return rows[0]


def gtfs_minute(value, label):
    match = re.fullmatch(r"(\d+):(\d{2}):(\d{2})", value or "")
    if not match:
        fail("unsupported or missing time %r at %s" % (value, label))
    hour, minute, second = map(int, match.groups())
    if minute > 59 or second > 59:
        fail("invalid GTFS time %r at %s" % (value, label))
    return hour * 60 + minute


def load_existing_exceptions():
    source = DATA_PATH.read_text(encoding="utf-8")
    prefix = "module.exports = "
    if not source.startswith(prefix) or not source.rstrip().endswith(";"):
        fail("transitScheduleData.js is not in the expected JSON-literal form")
    current = json.loads(source[len(prefix):source.rfind(";")])
    exceptions = current.get("serviceExceptions", {}).get("CT")
    if not isinstance(exceptions, dict):
        fail("existing curated CT serviceExceptions map is missing")
    return exceptions


def generate(feed_path):
    with zipfile.ZipFile(feed_path) as archive:
        feed_info = one(read_csv(archive, "feed_info.txt"), "feed_info")
        feed_start, feed_end = feed_info.get("feed_start_date"), feed_info.get("feed_end_date")
        for label, value in (("feed_start_date", feed_start), ("feed_end_date", feed_end)):
            if not value or not re.fullmatch(r"\d{8}", value):
                fail("feed_info has unsupported %s %r" % (label, value))
            datetime.strptime(value, "%Y%m%d")
        if feed_start > feed_end:
            fail("feed_info start date follows end date")

        calendars = read_csv(archive, "calendar.txt")
        weekday_ids = {r["service_id"] for r in calendars if r.get("service_name", "").endswith("(Weekday)")}
        weekend_ids = {r["service_id"] for r in calendars if r.get("service_name", "").endswith("(Weekend)")}
        if len(weekday_ids) != 1 or len(weekend_ids) != 1 or weekday_ids & weekend_ids:
            fail("expected one unambiguous Weekday and Weekend calendar service")
        weekday = next(r for r in calendars if r["service_id"] in weekday_ids)
        weekend = next(r for r in calendars if r["service_id"] in weekend_ids)
        if [weekday.get(k) for k in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")] != ["1", "1", "1", "1", "1", "0", "0"]:
            fail("weekday calendar has an unsupported day mask")
        if [weekend.get(k) for k in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")] != ["0", "0", "0", "0", "0", "1", "1"]:
            fail("weekend calendar has an unsupported day mask")
        for label, row in (("weekday", weekday), ("weekend", weekend)):
            if row.get("start_date", "") > feed_start or row.get("end_date", "") < feed_end:
                fail("%s calendar does not cover the full feed_info date range" % label)
        service_by_id = {next(iter(weekday_ids)): "weekday", next(iter(weekend_ids)): "weekend"}

        dates = read_csv(archive, "calendar_dates.txt")
        for row in dates:
            try:
                datetime.strptime(row.get("date", ""), "%Y%m%d")
            except ValueError:
                fail("invalid calendar_dates date %r" % row.get("date"))
            if row.get("exception_type") not in ("1", "2"):
                fail("unsupported calendar_dates exception_type %r" % row.get("exception_type"))
        additions = {r["service_id"] for r in dates if r.get("exception_type") == "1"}
        trip_rows = read_csv(archive, "trips.txt")
        trip_service_ids = {r["service_id"] for r in trip_rows}
        special_ids = (trip_service_ids - set(service_by_id)) & additions
        if len(special_ids) != 1:
            fail("expected one dated special-service trip group; found %d" % len(special_ids))
        special_id = next(iter(special_ids))
        if trip_service_ids != set(service_by_id) | {special_id}:
            fail("trip services contain unsupported or unclassified service IDs")
        service_by_id[special_id] = "special"
        unknown_date_services = {r["service_id"] for r in dates} - set(service_by_id)
        if unknown_date_services:
            fail("calendar_dates references unsupported service IDs: %s" %
                 ", ".join(sorted(unknown_date_services)))

        routes = {r["route_id"]: r for r in read_csv(archive, "routes.txt")}
        trips = {}
        trip_numbers = {}
        for trip in trip_rows:
            trip_id = trip["trip_id"]
            if trip_id in trips:
                fail("duplicate trip_id %s" % trip_id)
            route = routes.get(trip["route_id"])
            if not route:
                fail("trip %s references missing route %s" % (trip_id, trip["route_id"]))
            route_name = route.get("route_short_name", "")
            if route_name not in ROUTE_LABELS:
                fail("unsupported route_short_name %r on trip %s" % (route_name, trip_id))
            service = service_by_id.get(trip["service_id"])
            if not service:
                fail("unclassified service %s on trip %s" % (trip["service_id"], trip_id))
            public_number = trip.get("trip_short_name", "")
            if not public_number:
                fail("trip %s has no public trip_short_name" % trip_id)
            trip_numbers[trip_id] = public_number
            trip["_service"] = service
            trip["_line"] = ROUTE_LABELS[route_name]
            trip["_destination"] = trip.get("trip_headsign", "")
            if not trip["_destination"]:
                fail("trip %s has no destination headsign" % trip_id)
            trips[trip_id] = trip

        stops = {r["stop_id"]: r for r in read_csv(archive, "stops.txt")}
        schedule_groups = defaultdict(lambda: defaultdict(list))
        train_rows = defaultdict(lambda: defaultdict(list))
        train_minute_owner = {}
        stop_order = defaultdict(set)
        for stop_time in read_csv(archive, "stop_times.txt"):
            trip_id = stop_time["trip_id"]
            trip = trips.get(trip_id)
            if not trip:
                fail("stop_time references unknown trip %s" % trip_id)
            stop_id = stop_time["stop_id"]
            stop = stops.get(stop_id)
            if not stop or stop.get("location_type", "0") not in ("", "0"):
                fail("trip %s uses unsupported or missing passenger stop %s" % (trip_id, stop_id))
            if not stop.get("stop_name"):
                fail("stop %s has no name" % stop_id)
            try:
                lat, lon = float(stop["stop_lat"]), float(stop["stop_lon"])
            except (KeyError, ValueError):
                fail("stop %s has invalid coordinates" % stop_id)
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                fail("stop %s has out-of-range coordinates" % stop_id)
            minute = gtfs_minute(stop_time.get("arrival_time"), "trip %s stop %s" % (trip_id, stop_id))
            service = trip["_service"]
            line, destination = trip["_line"], trip["_destination"]
            schedule_groups[(stop_id, line, destination)][service].append(minute)
            train_rows[stop_id][service].append((minute, trip_id))
            owner_key = (stop_id, service, minute)
            owner = train_minute_owner.get(owner_key)
            if owner and owner != trip_id:
                fail("ambiguous stop-time lookup at stop %s, %s minute %d: trips %s and %s" %
                     (stop_id, service, minute, owner, trip_id))
            train_minute_owner[owner_key] = trip_id
            sequence = int(stop_time["stop_sequence"])
            if sequence in stop_order[(trip_id, "sequence")]:
                fail("duplicate stop_sequence %d on trip %s" % (sequence, trip_id))
            stop_order[(trip_id, "sequence")].add(sequence)

        ct = {}
        for stop_id in sorted(train_rows):
            stop = stops[stop_id]
            groups = []
            for (group_stop, line, destination), by_service in sorted(schedule_groups.items()):
                if group_stop != stop_id:
                    continue
                groups.append([line, destination] + [sorted(by_service.get(key, [])) for key in SERVICE_KEYS])
            ct[stop_id] = [stop["stop_name"], float(stop["stop_lat"]), float(stop["stop_lon"]), groups]

        train_stop_times = {}
        for stop_id in sorted(train_rows):
            train_stop_times[stop_id] = {}
            for service in SERVICE_KEYS:
                pairs = sorted(train_rows[stop_id].get(service, []))
                train_stop_times[stop_id][service] = [value for pair in pairs for value in pair]

    old_exceptions = load_existing_exceptions()
    exceptions = {date: kind for date, kind in old_exceptions.items() if feed_start <= date <= feed_end}
    exceptions_outside_feed = {date: kind for date, kind in old_exceptions.items()
                               if not feed_start <= date <= feed_end}
    source_dates = [{"date": row["date"], "service": row["service_id"],
                     "exceptionType": int(row["exception_type"]),
                     "name": row.get("holiday_name", "")}
                    for row in dates]
    bundle = {
        "feedVersion": feed_info.get("feed_version", ""),
        "feedStart": feed_start,
        "feedEnd": feed_end,
        "serviceExceptions": exceptions,
        "curatedOverridesOutsideFeedRange": exceptions_outside_feed,
        "gtfsCalendarDates": source_dates,
        "ct": ct,
    }
    trains = {"feedVersion": feed_info.get("feed_version", ""),
              "tripNumbers": trip_numbers, "stopTimes": train_stop_times}
    return bundle, trains


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("feed", type=Path, help="official Caltrain GTFS ZIP")
    parser.add_argument("--out-dir", type=Path,
                        default=Path("/tmp/caltrain-schedule-review"),
                        help="review-only output directory (default: %(default)s)")
    args = parser.parse_args()
    try:
        bundle, trains = generate(args.feed)
        args.out_dir.mkdir(parents=True, exist_ok=True)
        (args.out_dir / "transitScheduleData.ct.review.json").write_text(
            json.dumps(bundle, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        (args.out_dir / "transitCaltrainTrains.review.js").write_text(
            "module.exports = " + json.dumps(trains, ensure_ascii=False, indent=2) + ";\n",
            encoding="utf-8")
    except (OSError, zipfile.BadZipFile, ValueError, KeyError) as error:
        print("Caltrain GTFS generation failed: %s" % error, file=sys.stderr)
        return 1
    print("Wrote review fragments to %s" % args.out_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main())

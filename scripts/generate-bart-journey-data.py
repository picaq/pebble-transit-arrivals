#!/usr/bin/env python3
"""Bundle BART route trip times from one or more official GTFS ZIP feeds."""
import argparse
import csv
import io
import json
import zipfile


def feed_rows(archive, filename):
    return list(csv.DictReader(io.StringIO(archive.read(filename).decode("utf-8-sig"))))


def generate(paths):
    routes = []
    services = []
    patterns, pattern_index, trips = [], {}, []
    stations = {}
    for path in paths:
        with zipfile.ZipFile(path) as archive:
            route_index = {}
            service_index = {}
            stop_rows = feed_rows(archive, "stops.txt")
            by_id = {row["stop_id"]: row for row in stop_rows}
            parents = {}
            for stop in stop_rows:
                if stop["location_type"] == "1":
                    parents[stop["stop_id"]] = stop
                    stations[stop["stop_code"]] = [
                        stop["stop_name"], float(stop["stop_lat"]), float(stop["stop_lon"])
                    ]

            for row in feed_rows(archive, "routes.txt"):
                route_id = row["route_id"]
                if row["route_short_name"].startswith("BB-"):
                    continue
                short = row["route_short_name"]
                line, direction = short.rsplit("-", 1) if "-" in short else (short, "N")
                color = {"Red": 2, "Orange": 3, "Yellow": 4, "Green": 5, "Blue": 6}.get(line, 1)
                route_index[route_id] = len(routes)
                routes.append([line, direction, row["route_long_name"], color])

            for row in feed_rows(archive, "calendar.txt"):
                service_id = row["service_id"]
                if service_id in service_index:
                    continue
                weekdays = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
                mask = sum(1 << i for i, name in enumerate(weekdays) if row[name] == "1")
                service_index[service_id] = len(services)
                services.append([mask, row["start_date"], row["end_date"], {}])
            for row in feed_rows(archive, "calendar_dates.txt"):
                if row["service_id"] in service_index:
                    services[service_index[row["service_id"]]][3][row["date"]] = int(row["exception_type"])

            trip_meta = {
                row["trip_id"]: row for row in feed_rows(archive, "trips.txt")
                if row["route_id"] in route_index
            }
            stop_groups = {}
            for row in feed_rows(archive, "stop_times.txt"):
                if row["trip_id"] in trip_meta:
                    stop_groups.setdefault(row["trip_id"], []).append(row)
            for trip_id, meta in trip_meta.items():
                if meta["service_id"] not in service_index:
                    continue
                codes, seconds = [], []
                ordered = sorted(stop_groups.get(trip_id, []), key=lambda row: int(row["stop_sequence"]))
                for call in ordered:
                    child = by_id.get(call["stop_id"])
                    parent = parents.get(child.get("parent_station", "")) if child else None
                    if not parent:
                        continue
                    code = parent["stop_code"]
                    hour, minute, second = map(int, (call["arrival_time"] or call["departure_time"]).split(":"))
                    if codes and codes[-1] == code:
                        seconds[-1] = hour * 3600 + minute * 60 + second
                        continue
                    codes.append(code)
                    seconds.append(hour * 3600 + minute * 60 + second)
                if len(codes) < 2:
                    continue
                key = ",".join(codes)
                if key not in pattern_index:
                    pattern_index[key] = len(patterns)
                    patterns.append(codes)
                trips.append([trip_id, route_index[meta["route_id"]], service_index[meta["service_id"]], pattern_index[key], seconds])
    return {"routes": routes, "services": services, "patterns": patterns, "trips": trips,
            "stations": stations}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("feeds", nargs="+", help="BART GTFS ZIP files in chronological order")
    parser.add_argument("-o", "--output", default="src/pkjs/bartJourneyData.js")
    args = parser.parse_args()
    data = generate(args.feeds)
    with open(args.output, "w", encoding="utf-8") as output:
        output.write("module.exports = " + json.dumps(data, separators=(",", ":"), ensure_ascii=False) + ";\n")
    print("Wrote %s: %d trips, %d patterns, %d services" %
          (args.output, len(data["trips"]), len(data["patterns"]), len(data["services"])))

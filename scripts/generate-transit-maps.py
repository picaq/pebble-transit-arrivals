#!/usr/bin/env python3
"""Generate phone-side agency rasters and route stop patterns from GTFS ZIPs.
Usage: python3 scripts/generate-transit-maps.py CT=feed.zip BA=feed.zip ...
"""
import argparse
import csv
import io
import json
import math
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

SIZE = 64


def records(feed, name):
    if name not in feed.namelist():
        return []
    with feed.open(name) as source:
        return list(csv.DictReader(io.TextIOWrapper(source, encoding="utf-8-sig")))


def raster(paths):
    points = [p for path in paths for p in path]
    if not points:
        return ""
    latitude = sum(p[0] for p in points) / len(points)
    aspect = math.cos(math.radians(latitude))
    xmin = min(p[1] * aspect for p in points)
    xmax = max(p[1] * aspect for p in points)
    ymin = min(p[0] for p in points)
    ymax = max(p[0] for p in points)
    scale = (SIZE - 5) / max(xmax - xmin, ymax - ymin, 0.00001)
    xpad = (SIZE - (xmax - xmin) * scale) / 2
    ypad = (SIZE - (ymax - ymin) * scale) / 2
    pixels = [[0] * SIZE for _ in range(SIZE)]

    def coordinate(p):
        return round((p[1] * aspect - xmin) * scale + xpad), round((ymax - p[0]) * scale + ypad)

    def mark(x, y):
        if 0 <= x < SIZE and 0 <= y < SIZE:
            pixels[y][x] = 1

    for path in paths:
        previous = None
        for point in path:
            x, y = coordinate(point)
            mark(x, y)
            if previous:
                x0, y0 = previous
                steps = max(abs(x-x0), abs(y-y0), 1)
                for i in range(steps):
                    mark(round(x0+(x-x0)*i/steps), round(y0+(y-y0)*i/steps))
            previous = (x, y)
    return "".join(format(sum(row[x+i] << (3-i) for i in range(4)), "x")
                   for row in pixels for x in range(0, SIZE, 4))


def simplify(points):
    if len(points) < 3:
        return points
    a, b = points[0], points[-1]
    dx, dy = b[0] - a[0], b[1] - a[1]
    length = dx * dx + dy * dy
    farthest, split = 0.00006, None
    for i, (x, y) in enumerate(points[1:-1], 1):
        t = ((x - a[0]) * dx + (y - a[1]) * dy) / length if length else 0
        t = max(0, min(1, t))
        distance = math.hypot(x - a[0] - t * dx, y - a[1] - t * dy)
        if distance > farthest:
            farthest, split = distance, i
    if split is None:
        return [a, b]
    return simplify(points[:split + 1])[:-1] + simplify(points[split:])


def pack_points(points):
    previous = [0, 0]
    result = []
    for point in points:
        for axis, value in enumerate(point):
            current = round(value * 100000)
            delta = current - previous[axis]
            previous[axis] = current
            number = (delta << 1) ^ (delta >> 31)
            while number >= 32:
                result.append(chr(95 + (number & 31)))
                number >>= 5
            result.append(chr(63 + number))
    return "".join(result)


def build(agency, filename):
    shuttle = agency in ("FCC", "HCC")
    with zipfile.ZipFile(filename) as feed:
        stops = {s["stop_id"]: s for s in records(feed, "stops.txt")}
        routes = {r["route_id"]: r for r in records(feed, "routes.txt")}
        directions = {(r["route_id"], r["direction_id"]): r["direction"] for r in records(feed, "directions.txt")}
        trips = {t["trip_id"]: t for t in records(feed, "trips.txt")}
        by_trip = defaultdict(list)
        with feed.open("stop_times.txt") as source:
            for s in csv.DictReader(io.TextIOWrapper(source, encoding="utf-8-sig")):
                if s["stop_id"] in stops:
                    by_trip[s["trip_id"]].append((int(s["stop_sequence"]), s["stop_id"]))
        names = {}
        patterns = Counter()
        train_keys = {}
        used_shapes = set()
        pattern_shapes = defaultdict(Counter)
        coordinates = {}
        for tid, times in by_trip.items():
            t = trips.get(tid)
            if not t or t["route_id"] not in routes:
                continue
            route = routes[t["route_id"]]
            line = route.get("route_short_name") or t["route_id"]
            if shuttle:
                if line.split()[0] != agency:
                    continue
                line = agency
            if agency == "BA":
                line = line.removesuffix("-N").removesuffix("-S")
            if agency == "CT":
                line = next((label for token, label in [("local", "Local"), ("limited", "Ltd"), ("express", "Express"), ("bullet", "Bullet"), ("south county", "S County")] if token in line.lower()), line)
            direction = directions.get((t["route_id"], t.get("direction_id", "")), t.get("direction_id", ""))
            codes = []
            for _, sid in sorted(times):
                stop = stops[sid]
                code = (stop.get("parent_station") or sid) if agency == "BA" else (stop.get("stop_code") or sid)
                if shuttle:
                    code = sid
                if not codes or code != codes[-1]:
                    codes.append(code)
                coordinates[code] = (float(stop["stop_lat"]), float(stop["stop_lon"]))
                names[code] = (stops.get(code, stop).get("stop_name") or stop["stop_name"])
            if len(codes) < 2:
                continue
            key = (line, direction, t.get("trip_headsign") or names[codes[-1]], tuple(codes))
            patterns[key] += 1
            if agency == "CT":
                train_keys[t.get("trip_short_name") or tid] = key
            if t.get("shape_id"):
                pattern_shapes[key][t["shape_id"]] += 1
                used_shapes.add(t["shape_id"])
        paths = defaultdict(list)
        if "shapes.txt" in feed.namelist():
            with feed.open("shapes.txt") as source:
                for s in csv.DictReader(io.TextIOWrapper(source, encoding="utf-8-sig")):
                    if s["shape_id"] in used_shapes:
                        paths[s["shape_id"]].append((int(s["shape_pt_sequence"]), float(s["shape_pt_lat"]), float(s["shape_pt_lon"])))
        geometry = [[(lat, lon) for _, lat, lon in sorted(path)] for path in paths.values()]
        if not geometry:
            geometry = [[(float(s["stop_lat"]), float(s["stop_lon"]))] for s in stops.values() if s.get("stop_lat") and s.get("stop_lon")]
        index = {}
        rows = []
        for key, count in patterns.most_common():
            line, direction, dest, codes = key
            index[key] = len(rows)
            row = [line, direction, dest, count, ",".join(codes)]
            if shuttle or agency in ("SF", "SM", "AC", "GG"):
                choices = pattern_shapes[key].most_common()
                shape = paths[choices[0][0]] if choices else []
                points = [(lat, lon) for _, lat, lon in sorted(shape)]
                locations = [coordinates[code] for code in codes]
                row.extend([pack_points(simplify(points or locations)), pack_points(locations)])
            rows.append(row)
        info = records(feed, "feed_info.txt")
        return {"version": info[0].get("feed_version", "") if info else "", "raster": raster(geometry), "names": names, "patterns": rows, "trains": {n:index[k] for n,k in train_keys.items()}}


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("feeds", nargs="+", help="AGENCY=path-to-GTFS.zip")
parser.add_argument("--output", default="src/pkjs/transitMapData.js")
args = parser.parse_args()
result = {}
for entry in args.feeds:
    agency, filename = entry.split("=", 1)
    result[agency] = build(agency, filename)
    print(agency, len(result[agency]["patterns"]), "patterns")
with Path(args.output).open("w") as output:
    output.write("module.exports = {\n")
    for agency, record in result.items():
        output.write("  " + json.dumps(agency) + ": {\n")
        for key in ("version", "raster", "trains"):
            output.write("    " + json.dumps(key) + ": " + json.dumps(record[key], ensure_ascii=True, separators=(",", ":")) + ",\n")
        output.write('    "names": {\n')
        names = list(record["names"].items())
        for i in range(0, len(names), 8):
            output.write("      " + ",".join(json.dumps(k) + ":" + json.dumps(v, ensure_ascii=True) for k, v in names[i:i+8]) + ",\n")
        output.write('    },\n    "patterns": [\n')
        for pattern in record["patterns"]:
            output.write("      " + json.dumps(pattern, ensure_ascii=True, separators=(",", ":")) + ",\n")
        output.write("    ]\n  },\n")
    output.write("};\n")

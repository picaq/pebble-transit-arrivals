#!/usr/bin/env python3
"""Generate compact Caltrain station and corridor geometry for journey tracking."""

import argparse
import csv
import io
import json
import math
import re
from pathlib import Path
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_FEED = Path("/tmp/caltrain-current.zip")
OUTPUT = ROOT / "src/pkjs/caltrainJourneyData.js"
STATION_ORDER = [
    "san_francisco", "22nd_street", "bayshore", "south_sf", "san_bruno",
    "place_MLBR", "broadway", "burlingame", "san_mateo", "hayward_park",
    "hillsdale", "belmont", "san_carlos", "redwood_city", "menlo_park",
    "palo_alto", "stanford", "california_ave", "san_antonio", "mountain_view",
    "sunnyvale", "lawrence", "santa_clara", "college_park", "sj_diridon",
    "tamien", "capitol", "blossom_hill", "morgan_hill", "san_martin", "gilroy",
]
PLATFORM_NAME = re.compile(r"(?:Northbound|Southbound)$", re.I)


def read_csv(zf, name):
    return list(csv.DictReader(io.StringIO(zf.read(name).decode("utf-8-sig"))))


def distance(a, b):
    lat = math.radians((a[0] + b[0]) / 2)
    dy = (a[0] - b[0]) * 111_195
    dx = (a[1] - b[1]) * 111_195 * math.cos(lat)
    return math.hypot(dx, dy)


def nearest_index(path, point):
    return min(range(len(path)), key=lambda i: distance(path[i], point))


def endpoint_score(path, start, end):
    direct = distance(path[0], start) + distance(path[-1], end)
    reverse = distance(path[-1], start) + distance(path[0], end)
    return min(direct, reverse), direct <= reverse


def simplify(path, tolerance=18):
    """Douglas-Peucker in local metres; retain actual bends, drop dense noise."""
    if len(path) <= 2:
        return path
    lat0 = math.radians(sum(p[0] for p in path) / len(path))
    scale_x = 111_195 * math.cos(lat0)
    scale_y = 111_195
    xy = [(p[1] * scale_x, p[0] * scale_y) for p in path]
    keep = {0, len(path) - 1}
    stack = [(0, len(path) - 1)]
    while stack:
        first, last = stack.pop()
        ax, ay = xy[first]
        bx, by = xy[last]
        dx, dy = bx - ax, by - ay
        denom = dx * dx + dy * dy
        best_i, best_dist = None, tolerance
        for i in range(first + 1, last):
            px, py = xy[i]
            if denom:
                t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / denom))
                d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
            else:
                d = math.hypot(px - ax, py - ay)
            if d > best_dist:
                best_i, best_dist = i, d
        if best_i is not None:
            keep.add(best_i)
            stack.append((first, best_i))
            stack.append((best_i, last))
    return [path[i] for i in sorted(keep)]


def cumulative(path):
    out = [0.0]
    for i in range(1, len(path)):
        out.append(out[-1] + distance(path[i - 1], path[i]))
    return out


def project(path, measures, point):
    lat0 = math.radians(point[0])
    sx = 111_195 * math.cos(lat0)
    sy = 111_195
    best = (float("inf"), 0.0)
    px, py = point[1] * sx, point[0] * sy
    for i in range(1, len(path)):
        ax, ay = path[i - 1][1] * sx, path[i - 1][0] * sy
        bx, by = path[i][1] * sx, path[i][0] * sy
        dx, dy = bx - ax, by - ay
        denom = dx * dx + dy * dy
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / denom)) if denom else 0.0
        d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
        if d < best[0]:
            best = (d, measures[i - 1] + t * (measures[i] - measures[i - 1]))
    return best[1]


def extract(feed_path):
    with ZipFile(feed_path) as zf:
        stop_rows = read_csv(zf, "stops.txt")
        trip_rows = read_csv(zf, "trips.txt")
        shape_rows = read_csv(zf, "shapes.txt")
        feed_info = read_csv(zf, "feed_info.txt")
    parents = {
        row["stop_id"]: (float(row["stop_lat"]), float(row["stop_lon"]))
        for row in stop_rows if row["location_type"] == "1"
    }
    ordered_parents = [parents[code] for code in STATION_ORDER if code in parents]
    if len(ordered_parents) != len(STATION_ORDER):
        raise ValueError("GTFS parent station list is incomplete")
    shapes = {}
    for row in shape_rows:
        shapes.setdefault(row["shape_id"], []).append(
            (int(row["shape_pt_sequence"]), float(row["shape_pt_lat"]), float(row["shape_pt_lon"]))
        )
    shapes = {key: [(lat, lon) for _, lat, lon in sorted(points)] for key, points in shapes.items()}
    sf, sj, tamien, gilroy = (parents[code] for code in
                              ("san_francisco", "sj_diridon", "tamien", "gilroy"))

    # Use an actual long San Francisco–Tamien shape and the scheduled south
    # county shape. The latter starts at Diridon, so cut it at Tamien before
    # joining the two pieces.
    main_candidates = []
    for path in shapes.values():
        score, forward = endpoint_score(path, sf, tamien)
        if score < 1800:
            oriented = path if forward else list(reversed(path))
            main_candidates.append((len(path), score, oriented))
    if not main_candidates:
        raise ValueError("Could not find the San Francisco–Tamien GTFS shape")
    main = max(main_candidates, key=lambda item: (item[0], -item[1]))[2]

    branch_candidates = []
    for trip in trip_rows:
        if trip["shape_id"] not in shapes:
            continue
        path = shapes[trip["shape_id"]]
        endpoint_dist = min(distance(path[0], gilroy), distance(path[-1], gilroy))
        tamien_dist = min(distance(p, tamien) for p in path)
        if endpoint_dist < 1200 and tamien_dist < 1200:
            branch_candidates.append((len(path), endpoint_dist + tamien_dist, path))
    if not branch_candidates:
        raise ValueError("Could not find the GTFS south county shape")
    branch = max(branch_candidates, key=lambda item: (item[0], -item[1]))[2]
    gilroy_at_start = distance(branch[0], gilroy) < distance(branch[-1], gilroy)
    if gilroy_at_start:
        branch = list(reversed(branch))
    ti = nearest_index(branch, tamien)
    gi = nearest_index(branch, gilroy)
    if ti >= gi:
        branch = list(reversed(branch))
        ti = nearest_index(branch, tamien)
        gi = nearest_index(branch, gilroy)
    branch = branch[ti:gi + 1]
    corridor = main + branch[1:]
    corridor = simplify(corridor)
    measures = cumulative(corridor)

    stations = {}
    for row in stop_rows:
        code = row["stop_id"]
        if not row["parent_station"] or not PLATFORM_NAME.search(row["stop_name"]):
            continue
        lat, lon = float(row["stop_lat"]), float(row["stop_lon"])
        m = project(corridor, measures, (lat, lon))
        stations[code] = [round(lat, 5), round(lon, 5), int(round(m))]
    known_parents = set(STATION_ORDER)
    available = {row["parent_station"] for row in stop_rows
                 if row["parent_station"] in known_parents and
                 PLATFORM_NAME.search(row["stop_name"])}
    missing = known_parents - available
    if missing:
        raise ValueError("Missing directional platforms for: " + ", ".join(sorted(missing)))

    packed = {
        "version": feed_info[0].get("feed_version", "unknown"),
        "corridor": [[round(lat, 5), round(lon, 5), int(round(m))]
                     for (lat, lon), m in zip(corridor, measures)],
        "stations": stations,
    }
    return packed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("feed", nargs="?", type=Path, default=DEFAULT_FEED)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    payload = extract(args.feed)
    args.output.write_text("module.exports = " + json.dumps(payload, separators=(",", ":")) + ";\n")
    print("wrote {} corridor points and {} platforms to {}".format(
        len(payload["corridor"]), len(payload["stations"]), args.output))


if __name__ == "__main__":
    main()

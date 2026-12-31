#!/usr/bin/env python3
"""Generate an original regional Caltrain schematic from official GTFS data."""
import argparse
import csv
import json
import math
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile

from PIL import Image, ImageDraw, ImageFont

from transit_map_render import WIDTH, HEIGHT, PALETTE, encode, kerned_label, place_labels

CALTRAIN_PALETTE = PALETTE.copy()
CALTRAIN_PALETTE[2] = (227, 24, 55)

# Official Stations & Zones and Transferring & Connecting, checked 2026-12-28.
# Each record contains the GTFS parent ID, display name, fare zone and note.
STATIONS = [
    ("san_francisco", "San Francisco", 1, "Muni N/T"),
    ("22nd_street", "22nd Street", 1, ""),
    ("bayshore", "Bayshore", 1, ""),
    ("south_sf", "South San Francisco", 1, ""),
    ("san_bruno", "San Bruno", 1, ""),
    ("place_MLBR", "Millbrae", 2, "BART · SFO ✈"),
    ("broadway", "Broadway", 2, "Weekends only"),
    ("burlingame", "Burlingame", 2, ""),
    ("san_mateo", "San Mateo", 2, ""),
    ("hayward_park", "Hayward Park", 2, ""),
    ("hillsdale", "Hillsdale", 2, "HCC · FCC · 251"),
    ("belmont", "Belmont", 2, ""),
    ("san_carlos", "San Carlos", 2, ""),
    ("redwood_city", "Redwood City", 2, ""),
    ("menlo_park", "Menlo Park", 3, ""),
    ("palo_alto", "Palo Alto", 3, ""),
    ("stanford", "Stanford", 3, "Football only"),
    ("california_ave", "California Ave", 3, ""),
    ("san_antonio", "San Antonio", 3, ""),
    ("mountain_view", "Mountain View", 3, "VTA Orange"),
    ("sunnyvale", "Sunnyvale", 3, ""),
    ("lawrence", "Lawrence", 4, ""),
    ("santa_clara", "Santa Clara", 4, "ACE · Amtrak · SJC ✈"),
    ("college_park", "College Park", 4, "Select weekday trains"),
    ("sj_diridon", "San Jose Diridon", 4, "VTA · ACE · Amtrak"),
    ("tamien", "Tamien", 4, "VTA Blue"),
    ("capitol", "Capitol", 5, ""),
    ("blossom_hill", "Blossom Hill", 5, ""),
    ("morgan_hill", "Morgan Hill", 6, ""),
    ("san_martin", "San Martin", 6, ""),
    ("gilroy", "Gilroy", 6, ""),
]
REGIONS = [
    ("San Francisco · Z1", 0, 5),
    ("Millbrae · Z2", 5, 10),
    ("Hillsdale · Z2", 9, 14),
    ("Palo Alto · Z3", 14, 20),
    ("Sunnyvale · Z3/4", 19, 23),
    ("San Jose · Z4", 22, 26),
    ("South County · Z5/6", 25, 31),
]
TRANSFER_IDS = {"san_francisco", "place_MLBR", "hillsdale", "mountain_view",
                "santa_clara", "sj_diridon", "tamien"}


def extract_gtfs(archive):
    with ZipFile(archive) as feed:
        stops = list(csv.DictReader(feed.read("stops.txt").decode("utf-8-sig").splitlines()))
        shapes = defaultdict(list)
        for row in csv.DictReader(feed.read("shapes.txt").decode("utf-8-sig").splitlines()):
            shapes[row["shape_id"]].append((int(row["shape_pt_sequence"]),
                                           float(row["shape_pt_lon"]), float(row["shape_pt_lat"])))
    parents = {row["stop_id"]: (float(row["stop_lon"]), float(row["stop_lat"]))
               for row in stops if row["location_type"] == "1"}
    children = defaultdict(list)
    for row in stops:
        if row["parent_station"]:
            children[row["parent_station"]].append(row["stop_id"])
    paths = [[(x, y) for _, x, y in sorted(points)] for points in shapes.values()]
    north = max((path for path in paths if path[0][1] > 37.77 and path[-1][1] < 37.32), key=len)
    south = max((path for path in paths if path[0][1] > 37.32 and path[-1][1] < 37.05), key=len)
    return parents, children, north, south


def canvas():
    image = Image.new("P", (WIDTH, HEIGHT), 0)
    image.putpalette([channel for color in CALTRAIN_PALETTE for channel in color] +
                     [0] * ((256 - len(CALTRAIN_PALETTE)) * 3))
    return image


def station_marker(draw, point, is_transfer, small=False):
    x, y = point
    radius = (2 if is_transfer else 1) if small else (4 if is_transfer else 2)
    draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=1)
    if is_transfer:
        inside = radius - 1
        draw.ellipse((x - inside, y - inside, x + inside, y + inside), fill=0)


def dashed_line(draw, points, width=3):
    traveled = 0.0
    for start, end in zip(points, points[1:]):
        dx, dy = end[0] - start[0], end[1] - start[1]
        length = math.hypot(dx, dy)
        if not length:
            continue
        offset = 0.0
        while offset < length:
            phase = traveled % 8
            span = min(length - offset, (5 if phase < 5 else 8) - phase)
            if phase < 5:
                a, b = offset / length, (offset + span) / length
                draw.line((round(start[0] + a * dx), round(start[1] + a * dy),
                           round(start[0] + b * dx), round(start[1] + b * dy)), fill=2, width=width)
            if span < 1e-6:
                traveled = round(traveled + 1e-6, 5)
                continue
            offset += span
            traveled += span


def station_keys(positions, children, code, point):
    positions[code] = point
    for platform in children[code]:
        positions[platform] = point


def encode_mask(mask):
    image = Image.new("P", (WIDTH, HEIGHT), 0)
    pixels = mask.load()
    image.putdata([1 if pixels[x, y] else 0 for y in range(HEIGHT) for x in range(WIDTH)])
    return encode(image)[0]


def dot_mask(point, is_transfer, small=False):
    mask = Image.new("1", (WIDTH, HEIGHT))
    station_marker(ImageDraw.Draw(mask), point, is_transfer, small=small)
    return mask


def make_overview(parents, children, north, south, font):
    image = canvas()
    draw = ImageDraw.Draw(image)
    scale = 142 / (parents["san_francisco"][1] - parents["gilroy"][1])
    aspect = math.cos(math.radians(37.4))
    min_lon = min(v[0] for v in parents.values())
    max_lat = parents["san_francisco"][1]

    def project(point):
        lon, lat = point
        return round(52 + (lon - min_lon) * aspect * scale), round(8 + (max_lat - lat) * scale)

    draw.line([project(p) for p in north], fill=2, width=2)
    # South County is a separate limited-service corridor; distance controls dash continuity.
    path = [project(p) for p in south if p[1] < parents["tamien"][1]]
    dashed_line(draw, path, width=2)
    positions = {}
    for code, _, _, _ in STATIONS:
        point = project(parents[code])
        station_keys(positions, children, code, point)
        if code in TRANSFER_IDS or code in ("gilroy", "palo_alto", "redwood_city"):
            station_marker(draw, point, code in TRANSFER_IDS, small=True)
    labels = []
    for code, label, side in [
        ("san_francisco", "San Francisco", "R"),
        ("place_MLBR", "Millbrae", "L"),
        ("hillsdale", "Hillsdale", "R"),
        ("redwood_city", "Redwood City", "L"),
        ("palo_alto", "Palo Alto", "R"),
        ("mountain_view", "Mountain View", "L"),
        ("sj_diridon", "Diridon", "R"),
        ("gilroy", "Gilroy", "L"),
    ]:
        x, y = positions[code]
        glyph = kerned_label(label, font)
        w, h = glyph.size
        tx = x + 5 if side == "R" else x - w - 5
        ty = y - h // 2
        labels.append((label, tx, ty, x, y, (tx, ty, tx + w, ty + h)))
    before_labels = image.copy()
    place_labels(image, image.copy(), labels, font)
    label_masks = {code: Image.new("1", (WIDTH, HEIGHT)) for code, _, _ in [
        ("san_francisco", "San Francisco", "R"), ("place_MLBR", "Millbrae", "L"),
        ("hillsdale", "Hillsdale", "R"), ("redwood_city", "Redwood City", "L"),
        ("palo_alto", "Palo Alto", "R"), ("mountain_view", "Mountain View", "L"),
        ("sj_diridon", "Diridon", "R"), ("gilroy", "Gilroy", "L")
    ]}
    label_anchors = [(code, positions[code]) for code in label_masks]
    masks_pixels = {code: label_masks[code].load() for code in label_masks}
    for y in range(HEIGHT):
        for x in range(WIDTH):
            if image.getpixel((x, y)) == 1 and before_labels.getpixel((x, y)) != 1:
                code = min(label_anchors, key=lambda item: (x - item[1][0]) ** 2 + (y - item[1][1]) ** 2)[0]
                masks_pixels[code][x, y] = 1
    masks = {}
    for code, _, _, _ in STATIONS:
        ids = [code] + children[code]
        marked = code in TRANSFER_IDS or code in ("gilroy", "palo_alto", "redwood_city")
        dot = encode_mask(dot_mask(positions[code], code in TRANSFER_IDS, small=True)) if marked else ""
        label = encode_mask(label_masks[code]) if code in label_masks else ""
        for station_id in ids:
            masks[station_id] = [label, dot]
    return image, positions, masks


def make_region(stations, parents, children, font, small_font, south_county):
    image = canvas()
    draw = ImageDraw.Draw(image)
    text = [(kerned_label(name, font), kerned_label(note, small_font) if note else None)
            for _, name, _, note in stations]
    heights = [name.height + (note.height + 2 if note else 0) for name, note in text]
    bottom = HEIGHT - (16 if south_county else 5)
    gap = (bottom - 5 - sum(heights)) / max(1, len(stations) - 1)
    if gap < 2:
        raise ValueError("Too many labels for this region")
    lons = [parents[code][0] for code, _, _, _ in stations]
    lon_span = max(max(lons) - min(lons), 0.012)
    path = []
    tops = []
    y = 5.0
    for lon, (label, _), height in zip(lons, text, heights):
        x = round(25 + 44 * (lon - min(lons)) / lon_span)
        top = round(y)
        tops.append(top)
        path.append((x, top + label.height // 2))
        y += height + gap
    path_extended = path.copy()
    if stations[0][0] != "san_francisco":
        path_extended.insert(0, (path[0][0], 0))
    if stations[-1][0] != "gilroy":
        path_extended.append((path[-1][0], bottom))
    if south_county:
        draw.line(path_extended[:2], fill=2, width=3)
        dashed_line(draw, path_extended[1:])
    else:
        draw.line(path_extended, fill=2, width=3)
    positions = {}
    for (code, _, _, _), point in zip(stations, path):
        station_marker(draw, point, code in TRANSFER_IDS)
        station_keys(positions, children, code, point)
    route = image.copy()
    last_zone = None
    label_masks = {}
    for (code, name, zone, _), point, (label, note), top, height in zip(stations, path, text, tops, heights):
        x, y = point
        left = x + 6
        for glyph, row in ((label, top), (note, top + label.height + 2)):
            if glyph is None:
                continue
            for gy in range(glyph.height):
                first = next((gx for gx in range(glyph.width) if glyph.getpixel((gx, gy))), None)
                if first is None:
                    continue
                for ry in range(max(0, row + gy - 2), min(HEIGHT, row + gy + 3)):
                    right = next((rx for rx in reversed(range(WIDTH)) if route.getpixel((rx, ry))), x)
                    left = max(left, right + 3 - first)
        if left + max(label.width, note.width if note else 0) > WIDTH - 4:
            raise ValueError(f"Label exceeds map width: {code}")
        image.paste(1, (left, top, left + label.width, top + label.height), label)
        label_mask = Image.new("1", (WIDTH, HEIGHT))
        label_mask.paste(1, (left, top, left + label.width, top + label.height), label)
        label_masks[code] = label_mask
        if note:
            note_top = top + label.height + 2
            image.paste(7, (left, note_top, left + note.width, note_top + note.height), note)
        if last_zone != zone:
            zone_label = kerned_label(f"Z{zone}", small_font)
            image.paste(7, (4, y - zone_label.height // 2, 4 + zone_label.width,
                            y - zone_label.height // 2 + zone_label.height), zone_label)
            last_zone = zone
    if south_county:
        note = kerned_label("South of Tamien: weekday peak", small_font)
        image.paste(7, (4, HEIGHT - note.height - 4, 4 + note.width, HEIGHT - 4), note)
    masks = {}
    for (code, _, _, _), point in zip(stations, path):
        pair = [encode_mask(label_masks[code]), encode_mask(dot_mask(point, code in TRANSFER_IDS))]
        for station_id in [code] + children[code]:
            masks[station_id] = pair
    return image, positions, masks


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--output", type=Path, default=Path("src/pkjs/caltrainMapData.js"))
    parser.add_argument("--preview", type=Path)
    parser.add_argument("--font", default="/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    args = parser.parse_args()
    font = ImageFont.truetype(args.font, 11)
    small_font = ImageFont.truetype(args.font, 9)
    parents, children, north, south = extract_gtfs(args.archive)
    tiles = [("Caltrain network", *make_overview(parents, children, north, south, font))]
    for name, start, end in REGIONS:
        tiles.append((name, *make_region(STATIONS[start:end], parents, children, font, small_font, start == 25)))
    preview = Image.new("RGB", (WIDTH * 2, (HEIGHT + 20) * 4), "white")
    pages = []
    for index, (name, tile, markers, masks) in enumerate(tiles):
        planes = encode(tile)
        if max(map(len, planes)) > 1900:
            raise ValueError(f"Color plane exceeds the 1900-character budget: {name}")
        pages.append([name, planes, markers, masks])
        x, y = (index % 2) * WIDTH, (index // 2) * (HEIGHT + 20)
        preview.paste(tile.convert("RGB"), (x, y + 20))
        ImageDraw.Draw(preview).text((x + 3, y + 3), name, fill="black", font=font)
        print(name, max(map(len, planes)))
    args.output.write_text("module.exports = [\n" +
                           ",\n".join("  " + json.dumps(page, separators=(",", ":")) for page in pages) +
                           "\n];\n")
    if args.preview:
        preview.save(args.preview)


if __name__ == "__main__":
    main()

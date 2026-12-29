#!/usr/bin/env python3
"""Adapt the BART CC-BY developer map to watch-sized, indexed-color tiles."""
import argparse
import colorsys
import json
import math
from pathlib import Path
from zipfile import ZipFile
from io import BytesIO

from PIL import Image, ImageDraw, ImageFont

from transit_map_render import WIDTH, HEIGHT, PALETTE, encode, kerned_label, place_labels

# Coordinates in the normalized 2026-09-18 developer-map artwork.
# code: (label, x, y, label side, interchange)
STATIONS = {
    "904609": ("Richmond", 298, 151, "L", True),
    "904509": ("El Cerrito del Norte", 314, 175, "L", False),
    "904409": ("El Cerrito Plaza", 330, 196, "L", False),
    "904309": ("North Berkeley", 345, 217, "L", False),
    "904209": ("Downtown Berkeley", 360, 238, "L", False),
    "904109": ("Ashby", 375, 259, "L", False),
    "900309": ("MacArthur", 391, 297, "R", True),
    "900209": ("19th St", 391, 321, "R", True),
    "900109": ("12th St", 389, 345, "R", False),
    "901109": ("West Oakland", 330, 384, "T", False),
    "901169": ("Embarcadero", 221, 407, "L", False),
    "901209": ("Montgomery", 212, 421, "L", False),
    "901309": ("Powell", 202, 434, "L", False),
    "901409": ("Civic Center", 193, 448, "L", False),
    "901509": ("16th / Mission", 183, 463, "L", False),
    "901609": ("24th / Mission", 173, 478, "L", False),
    "901709": ("Glen Park", 163, 493, "L", False),
    "901809": ("Balboa Park", 153, 508, "L", True),
    "901909": ("Daly City", 144, 530, "L", True),
    "906109": ("Colma", 146, 553, "L", False),
    "906209": ("South SF", 166, 583, "L", False),
    "906309": ("San Bruno", 187, 614, "L", True),
    "907109": ("SFO ✈", 214, 649, "L", True),
    "906409": ("Millbrae", 235, 693, "L", True),
    "903109": ("Rockridge", 431, 262, "B", False),
    "903209": ("Orinda", 471, 238, "B", False),
    "903309": ("Lafayette", 511, 214, "B", False),
    "903409": ("Walnut Creek", 551, 190, "B", False),
    "903509": ("Pleasant Hill", 591, 166, "B", False),
    "903609": ("Concord", 630, 141, "B", False),
    "903709": ("North Concord", 670, 117, "B", False),
    "903809": ("Pittsburg / Bay Pt", 747, 90, "T", False),
    "transfer": ("Change trains", 763, 90, "B", True),
    "908209": ("Pittsburg Center", 825, 90, "B", False),
    "908309": ("Antioch", 905, 90, "T", False),
    "902109": ("Lake Merritt", 411, 420, "R", False),
    "902209": ("Fruitvale", 439, 448, "R", False),
    "902309": ("Coliseum", 467, 478, "R", True),
    "907409": ("OAK ✈", 429, 514, "L", False),
    "902409": ("San Leandro", 495, 504, "R", False),
    "902509": ("Bay Fair", 520, 532, "R", True),
    "905109": ("Castro Valley", 617, 544, "B", False),
    "905209": ("West Dublin", 729, 534, "B", False),
    "905309": ("Dublin / Pleasanton", 804, 526, "T", False),
    "902609": ("Hayward", 581, 603, "R", False),
    "902709": ("South Hayward", 623, 645, "R", False),
    "902809": ("Union City", 665, 687, "R", False),
    "902909": ("Fremont", 709, 733, "R", False),
    "909209": ("Warm Springs", 732, 793, "R", False),
    "909409": ("Milpitas", 740, 858, "R", False),
    "909509": ("Berryessa", 747, 921, "R", False),
}
SF_LABEL_ANCHORS = (
    {
        "901169": (209, 397), "901209": (199, 411), "901309": (190, 424),
        "901409": (181, 438), "901509": (171, 453), "901609": (159, 470),
        "901709": (150, 485), "901809": (139, 500), "901909": (125, 530),
    },
    {
        "901169": (216, 404), "901209": (208, 417), "901309": (199, 429),
        "901409": (190, 443), "901509": (180, 459), "901609": (168, 475),
        "901709": (159, 490), "901809": (148, 505), "901909": (136, 530),
    },
)

REGIONAL_LABEL_ANCHORS = {
    "904609": ((293, 156), (303, 149), "L", 2),
    "904509": ((310, 177), (319, 172), "L", 2),
    "904409": ((326, 201), (334, 193), "L", 2),
    "904309": ((340, 221), (348, 214), "L", 2),
    "904209": ((355, 242), (363, 235), "L", 2),
    "904109": ((368, 263), (377, 255), "L", 2),
    "900309": ((402, 297), (402, 297), "R", 0),
    "900209": ((401, 321), (400, 321), "R", 0),
    "900109": ((399, 345), (400, 345), "R", 0),
    "901109": ((329, 366), (330, 377), "T", 0),
    "901909": ((125, 530), (136, 530), "L", 0),
    "906109": ((143, 558), (150, 553), "L", 2),
    "906209": ((162, 588), (170, 581), "L", 2),
    "906309": ((182, 618), (191, 612), "L", 2),
    "907109": ((217, 649), (218, 649), "R", -2),
    "906409": ((235, 694), (245, 689), "L", 2),
    "903109": ((431, 262), (431, 262), "R", 3),
    "903209": ((471, 238), (471, 238), "R", 3),
    "903309": ((511, 214), (511, 214), "R", 3),
    "903409": ((551, 190), (551, 190), "R", 3),
    "903509": ((591, 166), (591, 166), "R", 3),
    "903609": ((630, 141), (630, 141), "R", 3),
    "903709": ((670, 117), (670, 117), "R", 3),
    "903809": ((747, 90), (747, 90), "T", 0),
    "transfer": ((763, 90), (763, 90), "B", 0),
    "908209": ((825, 90), (825, 90), "B", 0),
    "908309": ((905, 90), (905, 90), "T", 0),
    "902109": ((420, 413), (420, 413), "R", -3),
    "902209": ((448, 441), (448, 441), "R", -3),
    "902309": ((476, 470), (476, 470), "R", -3),
    "907409": ((429, 514), (429, 514), "B", 0),
    "902409": ((502, 498), (502, 498), "R", -3),
    "902509": ((530, 525), (530, 525), "R", -3),
    "905109": ((617, 544), (617, 544), "B", 0),
    "905209": ((729, 534), (729, 534), "T", 0),
    "905309": ((804, 526), (804, 526), "B", 0),
    "902609": ((585, 600), (585, 600), "R", -3),
    "902709": ((627, 643), (627, 643), "R", -3),
    "902809": ((668, 686), (668, 686), "R", -3),
    "902909": ((712, 732), (712, 732), "R", -3),
    "909209": ((737, 792), (737, 792), "R", 0),
    "909409": ((745, 856), (745, 856), "R", 0),
    "909509": ((753, 920), (753, 920), "R", 0),
}

REGIONS = [
    ("Richmond", (125, 105, 400, 330), ["904609","904509","904409","904309","904209","904109"]),
    ("Oakland", (247, 266, 529, 475), ["900309","900209","900109","901109","902109","902209"]),
    ("San Francisco", (2, 364, 252, 561), ["901169","901209","901309","901409","901509","901609","901709","901809","901909"]),
    ("Peninsula", (0, 518, 285, 727), ["901909","906109","906209","906309","907109","906409"]),
    ("Lamorinda", (375, 157, 620, 319), ["903109","903209","903309","903409","903509"]),
    ("Concord", (530, 67, 773, 270), ["903409","903509","903609","903709","903809"]),
    ("Pittsburg / Antioch", (668, 35, 979, 175), ["903709","903809","transfer","908209","908309"]),
    ("East Oakland", (350, 392, 620, 595), ["902109","902209","902309","907409","902409","902509"]),
    ("Dublin", (493, 460, 892, 622), ["902509","905109","905209","905309"]),
    ("Hayward / Fremont", (514, 561, 783, 772), ["902609","902709","902809","902909"]),
    ("South Bay", (640, 703, 930, 963), ["902909","909209","909409","909509"]),
]

def color_index(rgb):
    r, g, b = rgb
    h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
    if s < .43 or v < .4:
        return 0
    if h < .045 or h > .92:
        return 2
    if h < .12:
        return 3
    if h < .21:
        return 4
    if h < .46:
        return 5
    if h < .8:
        return 6
    return 0

def make_tile(source, box, codes, font, overview=False, horizontal_anchors=None, period=0, region_name=None):
    left, top, right, bottom = box
    scale = min(WIDTH / (right-left), HEIGHT / (bottom-top))
    width, height = round((right-left)*scale), round((bottom-top)*scale)
    ox, oy = (WIDTH-width)//2, (HEIGHT-height)//2
    def point(x, y):
        return (round(ox+(x-left)*scale), round(oy+(y-top)*scale))
    crop = source.crop(tuple(round(v*source.width/1000) for v in box)).resize((width,height), Image.Resampling.LANCZOS)
    layer = Image.new("P", (width,height))
    pixels = []
    source_pixels = list(crop.getdata())
    for i, rgb in enumerate(source_pixels):
        x = left + (i % width) / scale
        y = top + (i // width) / scale
        color = color_index(rgb)
        if (x < 545 and y > 750) or (color == 4 and ((x < 205 and y > 640) or (405 < x < 425 and 515 < y < 535))):
            color = 0
        pixels.append(color)
    for code in codes:
        _,x,y,_,_ = STATIONS[code]
        px,py = point(x,y)
        px,py = px-ox,py-oy
        radius = max(3,round(17*scale))
        for iy in range(max(0,py-radius),min(height,py+radius+1)):
            for ix in range(max(0,px-radius),min(width,px+radius+1)):
                i=iy*width+ix
                if pixels[i] or max(source_pixels[i])>150:
                    continue
                if any(pixels[ny*width+nx]>=2
                       for ny in range(max(0,iy-2),min(height,iy+3))
                       for nx in range(max(0,ix-2),min(width,ix+3))):
                    pixels[i]=1
    layer.putdata(pixels)
    image = Image.new("P",(WIDTH, HEIGHT),0)
    image.putpalette([c for p in PALETTE for c in p] + [0]*((256-len(PALETTE))*3))
    image.paste(layer, (ox,oy))
    draw = ImageDraw.Draw(image)
    airport = [point(x,y) for x,y in [(470,474),(458,485),(450,504),(429,514)]]
    draw.line(airport, fill=7, width=max(1,round(5*scale)))
    if "907409" in codes:
        ax, ay = airport[-1]
        radius = 1 if overview else 2
        draw.ellipse((ax-radius, ay-radius, ax+radius, ay+radius), fill=1)
    positions = {}
    markers = {}
    for code in codes:
        label,x,y,side,transfer = STATIONS[code]
        px,py = point(x,y)
        if not (3<=px<WIDTH-3 and 3<=py<HEIGHT-3):
            continue
        positions[code] = [px,py]
        if overview and not transfer and code not in ("908309","905309","909509"):
            continue
        radius = (2 if transfer else 1) if overview else (3 if transfer else 2)
        markers[code]=(px-radius-1,py-radius-1,px+radius+2,py+radius+2)

    route_pixels = image.copy()
    occupied = []
    labels = []
    for code in codes:
        if code not in positions:
            continue
        label,x,y,side,transfer = STATIONS[code]
        px,py=positions[code]
        if overview and code not in ("904609","908309","905309","909509","906409","901909","900309"):
            continue
        if overview:
            label = {"905309":"Dublin","909509":"Berryessa","901909":"Daly City","900309":"Oakland"}.get(code,label)
        w = math.ceil(draw.textlength(label,font=font))
        h = 11
        if horizontal_anchors:
            anchor_x, anchor_y = point(*horizontal_anchors[code])
            bbox = draw.textbbox((0, 0), label, font=font, anchor="lt")
            h = bbox[3] - bbox[1]
            cx = anchor_x - w - 4
            cy = anchor_y - h // 2
            if code != "901909":
                cy -= 3
                if code in ("901209", "901169"):
                    cx += 1
                if code == "901169":
                    cy -= 2
                if code in ("901309", "901509", "901709", "901809"):
                    cx -= 1
            if cx < 0 or cy < 0 or cx + w >= WIDTH or cy + h >= HEIGHT:
                raise ValueError(f"Horizontal label does not fit: {label}")
            labels.append((label, cx, cy, anchor_x, anchor_y, (cx, cy, cx + w, cy + h)))
            continue
        if not overview:
            daytime, evening, side, shift = REGIONAL_LABEL_ANCHORS[code]
            if region_name == "Lamorinda" and code in ("903409", "903509"):
                side, shift = "L", -3
            if region_name == "Pittsburg / Antioch" and code == "transfer":
                label = "Transfer"
                w = math.ceil(draw.textlength(label, font=font))
            anchor_x, anchor_y = point(*(daytime if period == 0 else evening))
            bbox = draw.textbbox((0, 0), label, font=font, anchor="lt")
            h = bbox[3] - bbox[1]
            if side == "L":
                cx, cy = anchor_x - w - 4, anchor_y - h // 2 + shift
            elif side == "R":
                cx, cy = anchor_x + 4, anchor_y - h // 2 + shift
            elif side == "T":
                cx, cy = anchor_x - w // 2, anchor_y - h - 4
            else:
                cx, cy = anchor_x - w // 2, anchor_y + 4
            if region_name == "Pittsburg / Antioch" and code == "908209":
                cx = anchor_x + 2
            if region_name == "Dublin" and code == "905109":
                cx = anchor_x + 2
                cy = anchor_y + 5
            if region_name == "Oakland" and code == "901109":
                cx -= 4
                cy -= 2
            cx = max(0, min(WIDTH - w - 1, cx))
            cy = max(0, min(HEIGHT - h - 1, cy))
            labels.append((label, cx, cy, anchor_x, anchor_y, (cx, cy, cx + w, cy + h)))
            continue
        candidates=[]
        for direction in (side,"L","R","T","B"):
            for gap in (5,10,16,24,32):
                for offset in (0,-5,5,-10,10,-16,16,-24,24):
                    cx,cy={"L":(px-w-gap,py-h//2+offset),"R":(px+gap,py-h//2+offset),
                           "T":(px-w//2+offset,py-h-gap),"B":(px-w//2+offset,py+gap)}[direction]
                    if not (0<=cx and cx+w<WIDTH and 0<=cy and cy+h<HEIGHT):
                        continue
                    rect=(cx,cy,cx+w,cy+h)
                    if any(rect[0]<b[2]+1 and rect[2]>b[0]-1 and rect[1]<b[3]+1 and rect[3]>b[1]-1 for b in occupied):
                        continue
                    if any(rect[0]<b[2] and rect[2]>b[0] and rect[1]<b[3] and rect[3]>b[1] for b in markers.values()):
                        continue
                    overlap=sum(1 for value in route_pixels.crop(rect).getdata() if value)
                    score=overlap*8+gap+abs(offset)*1.5+(0 if direction==side else 10)
                    candidates.append((score,cx,cy,rect))
        if not candidates:
            continue
        _,cx,cy,rect=min(candidates)
        occupied.append(rect)
        labels.append((label,cx,cy,px,py,rect))
    if horizontal_anchors:
        for label, cx, cy, _, _, rect in labels:
            original = Image.new("1", (rect[2] - rect[0] + 2, rect[3] - rect[1] + 2))
            ImageDraw.Draw(original).text((0, 0), label, font=font, fill=1, anchor="lt")
            bounds = original.getbbox()
            glyph = kerned_label(label, font)
            left = cx + bounds[2] - glyph.width
            top = cy + bounds[1]
            image.paste(1, (left, top, left + glyph.width, top + glyph.height), glyph)
    else:
        place_labels(image, route_pixels, labels, font, leaders=region_name == "Dublin")
    return image,positions

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--output", type=Path, default=Path("src/pkjs/bartMapData.js"))
    parser.add_argument("--preview", type=Path)
    parser.add_argument("--font", default="/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    args = parser.parse_args()
    font = ImageFont.truetype(args.font, 11)
    data = []
    previews = [Image.new("RGB", (WIDTH*3, (HEIGHT+16)*4), "white") for _ in range(2)]
    for period, filename in enumerate(("Daytime","Evening")):
        with ZipFile(args.archive) as archive:
            source = Image.open(BytesIO(archive.read(f"BART Open Source Map {filename} Service.png"))).convert("RGB")
        pages = []
        regions = [("System map",(0,35,1000,960),list(STATIONS))]+REGIONS
        for index,(name,box,codes) in enumerate(regions):
            tile, positions = make_tile(source, box, codes, font, index == 0,
                                         SF_LABEL_ANCHORS[period] if name == "San Francisco" else None, period, name)
            encoded=encode(tile)
            if max(map(len, encoded)) > 1900:
                raise ValueError(f"{name}: color plane exceeds the 1900-character budget")
            pages.append([name,encoded,positions])
            print(filename, name, max(map(len, encoded)))
            x,y=(index%3)*WIDTH,(index//3)*(HEIGHT+16)
            previews[period].paste(tile.convert("RGB"),(x,y+16))
            ImageDraw.Draw(previews[period]).text((x+3,y+1),name,font=font,fill="black")
        data.append(pages)
    formatted = ",\n".join("  [\n" + ",\n".join("    " + json.dumps(page,separators=(",",":")) for page in period) + "\n  ]" for period in data)
    args.output.write_text("module.exports = [\n"+formatted+"\n];\n")
    if args.preview:
        previews[0].save(args.preview)
        previews[1].save(args.preview.with_name(args.preview.stem + "-evening" + args.preview.suffix))

if __name__ == "__main__":
    main()

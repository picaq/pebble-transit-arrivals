"""Shared offline raster and typography helpers for watch-sized transit maps."""
import base64
import math

from PIL import Image, ImageDraw, ImageFilter, ImageFont

WIDTH, HEIGHT = 192, 160
LABEL_CLEARANCE = 2
LEADER_THRESHOLD = 7
PALETTE = [
    (255, 255, 255), (0, 0, 0), (200, 30, 30), (210, 110, 0),
    (215, 170, 0), (0, 140, 60), (0, 90, 200), (120, 120, 120),
]

def encode(image):
    masks = [bytearray([255]) * (WIDTH * HEIGHT // 8) for _ in PALETTE]
    for pos, color in enumerate(image.getdata()):
        if color:
            masks[color][pos // 8] &= ~(1 << (pos % 8))
    planes = []
    for mask in masks[1:]:
        encoded = bytearray()
        pos = 0
        while pos < len(mask):
            skip = 0
            while pos < len(mask) and mask[pos] == 255:
                skip += 1
                pos += 1
            if pos == len(mask):
                break
            while skip >= 255:
                encoded.append(255)
                skip -= 255
            encoded.append(skip)
            start = pos
            while pos < len(mask) and mask[pos] != 255 and pos - start < 255:
                pos += 1
            encoded.append(pos - start)
            encoded.extend(mask[start:pos])
        planes.append(base64.b64encode(encoded).decode("ascii"))
    return planes

def kerned_label(label, font):
    ascent, descent = font.getmetrics()
    height = ascent + descent
    result = Image.new("1", (math.ceil(font.getlength(label)) + 4 * len(label), height))
    result_pixels = result.load()
    right = -1
    previous_start = 0
    word_gap = False
    for character in label:
        if character.isspace():
            word_gap = True
            continue
        bounds = font.getbbox(character, anchor="ls")
        if character == "✈":
            big_font = ImageFont.truetype(font.path, 72)
            plane = Image.new("L", (100, 100))
            ImageDraw.Draw(plane).text((2, 2), "✈", font=big_font, fill=255, anchor="lt")
            plane = plane.crop(plane.getbbox()).rotate(45, expand=True, resample=Image.Resampling.BICUBIC)
            plane = plane.crop(plane.getbbox())
            cap_height = font.getbbox("H", anchor="ls")[3] - font.getbbox("H", anchor="ls")[1]
            plane.thumbnail((cap_height, cap_height), Image.Resampling.LANCZOS)
            plane = plane.point(lambda p: 255 if p >= 90 else 0).convert("1")
            glyph = Image.new("1", (plane.width, height))
            glyph.paste(plane, (0, ascent - cap_height + (cap_height - plane.height) // 2))
        else:
            glyph = Image.new("1", (max(1, bounds[2] - bounds[0]), height))
            ImageDraw.Draw(glyph).text((-bounds[0], ascent), character, font=font, fill=1, anchor="ls")
        ink_bounds = glyph.getbbox()
        if ink_bounds is None:
            continue
        glyph = glyph.crop((ink_bounds[0], 0, ink_bounds[2], height))
        ink = [(x, y) for y in range(height) for x in range(glyph.width) if glyph.getpixel((x, y))]
        if right < 0:
            start = 0
        elif word_gap:
            start = right + 4
        else:
            start = max(previous_start + 1, right - 1)
            while any(
                result_pixels[ix, iy]
                for x, y in ink
                for iy in range(max(0, y - 1), min(height, y + 2))
                for ix in range(max(0, start + x - 1), min(result.width, start + x + 2))
            ):
                start += 1
        for x, y in ink:
            result_pixels[start + x, y] = 1
        previous_start = start
        right = max(right, start + glyph.width - 1)
        word_gap = False
    return result.crop(result.getbbox())


def place_labels(image, route_pixels, labels, font, leaders=False):
    route_mask = Image.new("L", image.size)
    route_mask.putdata([255 if value else 0 for value in route_pixels.getdata()])
    blocked = route_mask.filter(ImageFilter.MaxFilter(2 * LABEL_CLEARANCE + 1))
    blocked_pixels = blocked.load()
    placements = []
    for label, preferred_x, preferred_y, anchor_x, anchor_y, rect in labels:
        glyph = kerned_label(label, font)
        width, height = glyph.size
        old_width, old_height = rect[2] - rect[0], rect[3] - rect[1]
        if rect[2] <= anchor_x:
            preferred_x += old_width - width
        elif preferred_x < anchor_x:
            preferred_x += (old_width - width) // 2
        if rect[3] <= anchor_y:
            preferred_y += old_height - height
        elif preferred_y < anchor_y:
            preferred_y += (old_height - height) // 2
        ink = [(x, y) for y in range(height) for x in range(width) if glyph.getpixel((x, y))]
        placement = None
        for distance in range(WIDTH + HEIGHT):
            offsets = []
            for dx in range(-distance, distance + 1):
                dy = distance - abs(dx)
                offsets.append((dx, dy))
                if dy:
                    offsets.append((dx, -dy))
            offsets.sort(key=lambda offset: abs(offset[1]))
            for dx, dy in offsets:
                cx, cy = preferred_x + dx, preferred_y + dy
                if cx < 0 or cy < 0 or cx + width > WIDTH or cy + height > HEIGHT:
                    continue
                if any(blocked_pixels[cx + x, cy + y] for x, y in ink):
                    continue
                placement = (cx, cy)
                break
            if placement is not None:
                break
        if placement is None:
            raise ValueError(f"No collision-free position for {label}")
        cx, cy = placement
        for x, y in ink:
            for iy in range(max(0, cy + y - 1), min(HEIGHT, cy + y + 2)):
                for ix in range(max(0, cx + x - 1), min(WIDTH, cx + x + 2)):
                    blocked_pixels[ix, iy] = 255
        placements.append((label, cx, cy, anchor_x, anchor_y, ink))

    text_mask = Image.new("L", image.size)
    text_pixels = text_mask.load()
    for label, cx, cy, anchor_x, anchor_y, ink in placements:
        for x, y in ink:
            text_pixels[cx + x, cy + y] = 255
    text_gap = text_mask.filter(ImageFilter.MaxFilter(3))
    draw = ImageDraw.Draw(image)
    for label, cx, cy, anchor_x, anchor_y, ink in placements:
        nearest_x, nearest_y = min(
            ((cx + x, cy + y) for x, y in ink),
            key=lambda pixel: (pixel[0] - anchor_x) ** 2 + (pixel[1] - anchor_y) ** 2,
        )
        if leaders and (nearest_x - anchor_x) ** 2 + (nearest_y - anchor_y) ** 2 > LEADER_THRESHOLD ** 2:
            leader = Image.new("1", image.size)
            ImageDraw.Draw(leader).line((anchor_x, anchor_y, nearest_x, nearest_y), fill=1)
            for y in range(max(0, min(anchor_y, nearest_y)), min(HEIGHT, max(anchor_y, nearest_y) + 1)):
                for x in range(max(0, min(anchor_x, nearest_x)), min(WIDTH, max(anchor_x, nearest_x) + 1)):
                    if leader.getpixel((x, y)) and not route_mask.getpixel((x, y)) and not text_gap.getpixel((x, y)):
                        draw.point((x, y), fill=7)
        for x, y in ink:
            draw.point((cx + x, cy + y), fill=1)



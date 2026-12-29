"""Build compact phone-side glyphs for labels on dynamic line maps."""
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 11)
glyphs = {}
for code in range(32, 127):
    char = chr(code)
    image = Image.new("1", (16, 15))
    ImageDraw.Draw(image).text((1, 0), char, font=font, fill=1)
    bounds = image.getbbox()
    if bounds:
        glyphs[char] = [sum(image.getpixel((x, y)) << y for y in range(image.height))
                        for x in range(bounds[0], bounds[2])]
    else:
        glyphs[char] = [0, 0]
Path("src/pkjs/mapFont.js").write_text("module.exports = " + json.dumps(glyphs) + ";\n")

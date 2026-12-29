var WIDTH = 192;
var HEIGHT = 160;
var STRIDE = WIDTH / 8;

function bitmap() {
  var bytes = new Uint8Array(STRIDE * HEIGHT);
  bytes.fill(255);
  return bytes;
}

function pixel(bytes, x, y) {
  if (x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT) {
    bytes[y * STRIDE + (x >> 3)] &= ~(1 << (x & 7));
  }
}

function base64(bytes) {
  var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var result = "";
  for (var i = 0; i < bytes.length; i += 3) {
    var value = bytes[i] << 16 | bytes[i + 1] << 8 | bytes[i + 2];
    result += alphabet[value >> 18] + alphabet[(value >> 12) & 63] +
      (i + 1 < bytes.length ? alphabet[(value >> 6) & 63] : "=") +
      (i + 2 < bytes.length ? alphabet[value & 63] : "=");
  }
  return result;
}

function encode(bytes, start, end) {
  var output = [];
  var previous = 0;
  for (var i = start; i < end;) {
    if (bytes[i] === 255) { i++; continue; }
    var skip = i - previous;
    while (skip >= 255) { output.push(255); skip -= 255; }
    var first = i;
    while (i < end && bytes[i] !== 255 && i - first < 255) i++;
    output.push(skip, i - first);
    for (var j = first; j < i; j++) output.push(bytes[j]);
    previous = i;
  }
  return base64(output);
}

function tile(req, title, pages, zoom, layers, marker, footer) {
  var packets = [];
  function add(layer, start, end) {
    var plane = encode(layer.bytes, start, end);
    if (plane.length > 1800) {
      var middle = (start + end) >> 1;
      add(layer, start, middle);
      add(layer, middle, end);
    } else if (plane) packets.push({ color: layer.color, plane: plane });
  }
  layers.forEach(function (layer) { add(layer, 0, layer.bytes.length); });
  return {
    a: req.a, title: title.slice(0, 25),
    page: req.p || 0, pages: pages, zoom: zoom, footer: footer,
    packets: packets, marker: marker
  };
}

var cache = [];
function cachedTile(req, key, render) {
  var hit = cache.findIndex(function (entry) { return entry.key === key; });
  var entry = hit < 0 ? { key: key, tile: render() } : cache.splice(hit, 1)[0];
  cache.push(entry);
  if (cache.length > 6) cache.shift();
  var data = entry.tile;
  var index = (req.layer || 1) - 1;
  var packet = data.packets[index];
  if (!packet) throw new Error("Map unavailable");
  return {
    type: "map", tile: 1, a: data.a, title: data.title,
    page: data.page, pages: data.pages, zoom: data.zoom, footer: data.footer,
    plane: packet.plane, color: packet.color, marker: data.marker,
    next: index + 1 < data.packets.length ? index + 2 : 0
  };
}

function network(req, title, grid) {
  var bytes = bitmap();
  var scale = req.p ? 4 : 2;
  var quadrant = (req.p || 1) - 1;
  for (var y = 0; y < 128; y++) {
    var row = (quadrant >> 1) * 32 + Math.floor(y / scale);
    for (var x = 0; x < 128; x++) {
      var bit = row * 64 + (quadrant % 2) * 32 + Math.floor(x / scale);
      if (parseInt(grid[bit >> 2], 16) & (8 >> (bit & 3))) pixel(bytes, x + 32, y + 16);
    }
  }
  return tile(req, title, 5, 1, [{ color: 0, bytes: bytes }], null,
    req.p ? "Up/Down · Back out" : "Sel: zoom");
}

function unpack(text) {
  var values = [0, 0], points = [];
  var i = 0;
  while (i < text.length) {
    for (var axis = 0; axis < 2; axis++) {
      var number = 0, shift = 0, part;
      do {
        part = text.charCodeAt(i++) - 63;
        number |= (part & 31) << shift;
        shift += 5;
      } while (part >= 32);
      values[axis] += (number >>> 1) ^ -(number & 1);
    }
    points.push([values[1] * 0.79, -values[0]]);
  }
  return points;
}

var glyphs = require("./mapFont");

function labelText(name) {
  return name.replace(/\bStreet\b/gi, "St").replace(/\bAvenue\b/gi, "Ave")
    .replace(/\bBoulevard\b/gi, "Blvd").replace(/\bStation\b/gi, "Sta")
    .replace(/\b(St|Ave|Dr|Rd|Blvd) (?=&)/gi, "").replace(/ +/g, " ").trim();
}

function columns(text) {
  var result = [];
  for (var i = 0; i < text.length; i++) {
    result.push(0);
    result = result.concat(glyphs[text[i]] || glyphs["?"]);
  }
  return result;
}

function placeLabels(bytes, path, labels, detail, verticalText) {
  function fits(left, top, width, height) {
    if (left < 2 || top < 2 || left + width > WIDTH - 2 || top + height > HEIGHT - 2) return false;
    for (var y = top - 2; y < top + height + 2; y++) {
      for (var x = left - 2; x < left + width + 2; x++) {
        var index = y * STRIDE + (x >> 3);
        if (!((bytes[index] & path[index]) & (1 << (x & 7)))) return false;
      }
    }
    return true;
  }

  function place(label, ink, rotated) {
    var width = rotated ? 14 : ink.length;
    var height = rotated ? ink.length : 14;
    var x = label.x, y = label.y;
    var cx = Math.max(2, Math.min(WIDTH - width - 2, x - (width >> 1)));
    var cy = Math.max(2, Math.min(HEIGHT - height - 2, y - (height >> 1)));
    var offsets = rotated ? [[cx, y - height - 8], [cx, y + 8]] :
      [[x + 8, cy], [x - width - 8, cy], [cx, y + 8], [cx, y - height - 8]];
    if (detail) offsets.push([x + 5, y + 5], [x - width - 5, y + 5],
      [x + 5, y - height - 5], [x - width - 5, y - height - 5]);
    return offsets.some(function (offset) {
      var left = offset[0], top = offset[1];
      if (!fits(left, top, width, height)) return false;
      ink.forEach(function (column, i) {
        for (var j = 0; column; column >>>= 1, j++) {
          if (!(column & 1)) continue;
          if (rotated) pixel(bytes, left + j, top + height - 1 - i);
          else pixel(bytes, left + i, top + j);
        }
      });
      return true;
    });
  }

  var missing = 0;
  labels.forEach(function (label) {
    var text = labelText(label.name);
    var variants = [text];
    if (detail) {
      var streets = text.split(/ *& */);
      if (streets.length > 1) variants.push(streets[1]);
      variants.push((streets[1] || text).slice(0, 7) + "..");
      if (labels.length <= 3) variants.push((streets[1] || text).slice(0, 4) + "..");
    }
    var placed = variants.some(function (name) {
      var ink = columns(name);
      return place(label, ink, verticalText) || (detail && place(label, ink, !verticalText));
    });
    if (!placed) missing++;
  });
  return missing;
}

function directionArrow(stops, focus, center, path, dots, heading, radius) {
  var origin = stops[focus];
  var dx = 0, dy = 0;
  for (var step = 1; step >= -1; step -= 2) {
    for (var i = focus + step; i >= 0 && i < stops.length; i += step) {
      dx = step * (stops[i][0] - origin[0]);
      dy = step * (stops[i][1] - origin[1]);
      if (dx || dy) break;
    }
    if (dx || dy) break;
  }
  if (heading) { dx = heading[0]; dy = heading[1]; }
  var length = Math.sqrt(dx * dx + dy * dy);
  if (!length) return null;
  var arrow = bitmap();
  radius = radius || 6;
  for (var y = -radius; y <= radius; y++) {
    for (var x = -radius; x <= radius; x++) {
      var along = (x * dx + y * dy) * 6 / (length * radius);
      var across = Math.abs(x * dy - y * dx) * 6 / (length * radius);
      if (along < -5 || along > 6 || across > (6.5 - along) * 0.55 ||
          along < -2 - across * 0.65) continue;
      var px = center[0] + x, py = center[1] + y;
      pixel(arrow, px, py);
      for (var row = py - 1; row <= py + 1; row++) {
        for (var col = px - 1; col <= px + 1; col++) {
          if (col < 0 || col >= WIDTH || row < 0 || row >= HEIGHT) continue;
          var index = row * STRIDE + (col >> 3);
          path[index] |= 1 << (col & 7);
          dots[index] |= 1 << (col & 7);
        }
      }
    }
  }
  return arrow;
}

function line(req, pattern, names, selected, count) {
  count = count || 5;
  var shape = typeof pattern[5] === "string" ? unpack(pattern[5]) : pattern[5];
  var stops = typeof pattern[6] === "string" ? unpack(pattern[6]) : pattern[6];
  var codes = pattern[4].split(",");
  var page = req.p || 0;
  var focus = page ? page - 1 : selected;
  var start = Math.max(0, Math.min(stops.length - count, focus - (count >> 1)));
  var group = page ? stops.slice(start, start + count) : shape.concat(stops);
  if (pattern[7]) group = group.concat([pattern[7]]);
  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  group.forEach(function (point) {
    minX = Math.min(minX, point[0]); maxX = Math.max(maxX, point[0]);
    minY = Math.min(minY, point[1]); maxY = Math.max(maxY, point[1]);
  });
  var spanX = maxX - minX, spanY = maxY - minY;
  var eastWest = page && spanX > spanY;
  var availableX = page && !eastWest ? 56 : 166;
  var availableY = eastWest ? 44 : 132;
  var scale = Math.min(availableX / Math.max(50, spanX), availableY / Math.max(50, spanY));
  var centerX = page && !eastWest ? 41 : 96;
  var centerY = eastWest ? 124 : 80;
  function project(point) {
    return [Math.round(centerX + (point[0] - (minX + maxX) / 2) * scale),
      Math.round(centerY + (point[1] - (minY + maxY) / 2) * scale)];
  }
  var path = bitmap(), dots = bitmap();
  var last = project(shape[0]);
  shape.forEach(function (point) {
    var next = project(point);
    var dx = next[0] - last[0], dy = next[1] - last[1];
    var steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
    if (Math.min(last[0], next[0]) < WIDTH && Math.max(last[0], next[0]) >= 0 &&
        Math.min(last[1], next[1]) < HEIGHT && Math.max(last[1], next[1]) >= 0) {
      for (var i = 0; i <= steps; i++) {
        var x = Math.round(last[0] + dx * i / steps), y = Math.round(last[1] + dy * i / steps);
        pixel(path, x, y);
        pixel(path, x + 1, y);
        pixel(path, x, y + 1);
      }
    }
    last = next;
  });
  var labels = [];
  stops.forEach(function (point, index) {
    if (page && (index < start || index >= start + count)) return;
    var pos = project(point);
    var label = { x: pos[0], y: pos[1], name: names[codes[index]] || codes[index] };
    if (index === focus) labels.unshift(label);
    else labels.push(label);
    var radius = page || !index || index === stops.length - 1 ? 3 : 1;
    for (var x = -radius; x <= radius; x++) {
      for (var y = -radius; y <= radius; y++) {
        if (x * x + y * y <= radius * radius) pixel(dots, pos[0] + x, pos[1] + y);
      }
    }
  });
  var missing = placeLabels(dots, path, labels, page, eastWest);
  if (page && missing && count > 3) return line(req, pattern, names, selected, 3);
  var title = pattern[0] + " · " + pattern[1];
  var marker = project(pattern[7] || stops[focus]);
  var radius = 6;
  if (page) {
    for (var i = start; i < Math.min(start + count, stops.length); i++) {
      if (i === focus) continue;
      var near = project(stops[i]);
      var distance = Math.sqrt(Math.pow(near[0] - marker[0], 2) + Math.pow(near[1] - marker[1], 2));
      radius = Math.max(3, Math.min(radius, Math.floor(distance - 5)));
    }
  }
  var arrow = directionArrow(stops, focus, marker, path, dots, pattern[8], radius);
  var layers = [{ color: 0, bytes: path }, { color: 1, bytes: dots }];
  if (arrow) layers.push({ color: 6, bytes: arrow });
  return tile(req, title, stops.length + 1, selected + 1, layers,
    arrow ? null : marker, labelText(names[codes[focus]] || codes[focus]).slice(0, 23));
}

module.exports = {
  journey: function (req, pattern, names, selected, key) {
    return cachedTile(req, key, function () { return line(req, pattern, names, selected); });
  },
  network: function (req, title, grid) {
    var key = [req.a, req.p || 0, grid].join(":");
    return cachedTile(req, key, function () { return network(req, title, grid); });
  },
  line: function (req, pattern, names, selected) {
    var key = [req.a, req.p || 0, req.pattern, selected].join(":");
    return cachedTile(req, key, function () { return line(req, pattern, names, selected); });
  }
};

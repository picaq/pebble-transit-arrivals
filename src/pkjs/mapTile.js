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

function sparsePixels(encoded) {
  var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var lookup = {};
  for (var i = 0; i < alphabet.length; i++) lookup[alphabet.charAt(i)] = i;
  var packed = [];
  for (var at = 0; at < encoded.length; at += 4) {
    var a = lookup[encoded.charAt(at)] || 0;
    var b = lookup[encoded.charAt(at + 1)] || 0;
    var c = encoded.charAt(at + 2) === "=" ? 0 : lookup[encoded.charAt(at + 2)] || 0;
    var d = encoded.charAt(at + 3) === "=" ? 0 : lookup[encoded.charAt(at + 3)] || 0;
    packed.push((a << 2) | (b >> 4));
    if (encoded.charAt(at + 2) !== "=") packed.push(((b & 15) << 4) | (c >> 2));
    if (encoded.charAt(at + 3) !== "=") packed.push(((c & 3) << 6) | d);
  }
  var pixels = new Uint8Array(STRIDE * HEIGHT);
  pixels.fill(255);
  var pos = 0;
  for (var ri = 0; ri < packed.length;) {
    var skip = packed[ri++];
    while (skip === 255) {
      pos += skip;
      skip = packed[ri++];
    }
    pos += skip;
    var end = ri + packed[ri] + 1;
    ri++;
    while (ri < end) pixels[pos++] = packed[ri++];
  }
  return pixels;
}

function resolveLayers(layers, decode) {
  var resolved = [];
  layers.forEach(function (layer) {
    var bytes = decode(layer);
    resolved.forEach(function (previous) {
      for (var i = 0; i < bytes.length; i++) previous.bytes[i] |= ~bytes[i];
    });
    if (!layer.clear) resolved.push({
      color: layer.color, bright: layer.bright, priority: layer.priority, bytes: bytes
    });
  });
  return resolved.filter(function (layer) { return layer.priority; }).concat(
    resolved.filter(function (layer) { return !layer.priority; })
  );
}

function splitLayers(layers, includeBright) {
  var packets = [];
  function add(layer, start, end) {
    var plane = encode(layer.bytes, start, end);
    if (plane.length > 1800) {
      var middle = (start + end) >> 1;
      add(layer, start, middle);
      add(layer, middle, end);
    } else if (plane) {
      var packet = { color: layer.color };
      if (includeBright) packet.bright = layer.bright;
      packet.plane = plane;
      packets.push(packet);
    }
  }
  layers.forEach(function (layer) { add(layer, 0, layer.bytes.length); });
  return packets;
}

function compositePlanes(layers) {
  return splitLayers(resolveLayers(layers, function (layer) {
    return sparsePixels(layer.plane);
  }), true);
}

function clearLabelPlane(rect) {
  if (!rect) return "";
  var clear = bitmap();
  var left = Math.max(0, rect[0]), top = Math.max(0, rect[1]);
  var right = Math.min(WIDTH, rect[2]), bottom = Math.min(HEIGHT, rect[3]);
  for (var y = top; y < bottom; y++) {
    for (var x = left; x < right; x++) pixel(clear, x, y);
  }
  return encode(clear, 0, clear.length);
}

function mergePlanes(encodedPlanes) {
  var merged = bitmap();
  encodedPlanes.forEach(function (encoded) {
    if (!encoded) return;
    var source = sparsePixels(encoded);
    for (var pos = 0; pos < merged.length * 8; pos++) {
      if (source[pos >> 3] === 255 || (source[pos >> 3] & (1 << (pos & 7)))) continue;
      merged[pos >> 3] &= ~(1 << (pos & 7));
    }
  });
  return encode(merged, 0, merged.length);
}

function inactiveStationDotPlane(blackEncoded, positions, activeCodes, labelRects, activeTrackEncoded, allTrackEncodings, activeTrackIndex) {
  if (!blackEncoded || !positions || !activeCodes) return "";
  var black = sparsePixels(blackEncoded);
  var activeTrack = activeTrackEncoded ? sparsePixels(activeTrackEncoded) : null;
  var allTracks = (allTrackEncodings || []).map(sparsePixels);
  var active = {};
  var labelInk = bitmap();
  if (labelRects) {
    Object.keys(labelRects).forEach(function (code) {
      var rect = labelRects[code];
      if (!rect || rect.length < 4) return;
      var left = Math.max(0, rect[0]), top = Math.max(0, rect[1]);
      var right = Math.min(WIDTH, rect[2]), bottom = Math.min(HEIGHT, rect[3]);
      for (var y = top; y < bottom; y++) {
        for (var x = left; x < right; x++) pixel(labelInk, x, y);
      }
    });
  }
  activeCodes.forEach(function (code) { active[String(code)] = 1; });
  var grayDots = bitmap();
  Object.keys(positions).forEach(function (code) {
    if (active[code] && !activeTrack) return;
    var center = positions[code];
    var points = [];
    var pointIndex = {};
    for (var y = Math.max(0, center[1] - 13); y <= Math.min(HEIGHT - 1, center[1] + 13); y++) {
      for (var x = Math.max(0, center[0] - 13); x <= Math.min(WIDTH - 1, center[0] + 13); x++) {
        if (black[y * STRIDE + (x >> 3)] & (1 << (x & 7))) continue;
        if (!(labelInk[y * STRIDE + (x >> 3)] & (1 << (x & 7)))) continue;
        var key = y * WIDTH + x;
        points.push([x, y, key]);
        pointIndex[key] = points.length - 1;
      }
    }
    var visited = {};
    var components = [];
    points.forEach(function (point) {
      if (visited[point[2]]) return;
      var queue = [point], component = [];
      visited[point[2]] = 1;
      for (var qi = 0; qi < queue.length; qi++) {
        var current = queue[qi];
        component.push(current);
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            var nx = current[0] + dx, ny = current[1] + dy;
            var neighborKey = ny * WIDTH + nx;
            var neighborIndex = pointIndex[neighborKey];
            if (neighborIndex === undefined || visited[neighborKey]) continue;
            visited[neighborKey] = 1;
            queue.push(points[neighborIndex]);
          }
        }
      }
      components.push(component);
    });
    var bestDot = -1, bestDotDistance = Infinity;
    var connectorPixels = {};
    components.forEach(function (component, componentIndex) {
      var meanX = 0, meanY = 0;
      component.forEach(function (point) { meanX += point[0]; meanY += point[1]; });
      meanX /= component.length; meanY /= component.length;
      var xx = 0, yy = 0, xy = 0;
      component.forEach(function (point) {
        var dx = point[0] - meanX, dy = point[1] - meanY;
        xx += dx * dx; yy += dy * dy; xy += dx * dy;
      });
      var angle = 0.5 * Math.atan2(2 * xy, xx - yy);
      var ux = Math.cos(angle), uy = Math.sin(angle);
      var minAlong = Infinity, maxAlong = -Infinity, maxAcross = 0;
      component.forEach(function (point) {
        var dx = point[0] - meanX, dy = point[1] - meanY;
        var along = dx * ux + dy * uy;
        minAlong = Math.min(minAlong, along);
        maxAlong = Math.max(maxAlong, along);
        maxAcross = Math.max(maxAcross, Math.abs(dx * uy - dy * ux));
      });
      var length = maxAlong - minAlong;
      if (length >= 3 && maxAcross <= 2.0) {
        component.forEach(function (point) {
          var dx = point[0] - meanX, dy = point[1] - meanY;
          if (Math.abs(dx * uy - dy * ux) <= 0.75) connectorPixels[point[2]] = 1;
        });
        return;
      }
      if (!active[code] || !activeTrack) return;
      var distance = Infinity;
      component.forEach(function (point) {
        for (var ty = Math.max(0, point[1] - 2); ty <= Math.min(HEIGHT - 1, point[1] + 2); ty++) {
          for (var tx = Math.max(0, point[0] - 2); tx <= Math.min(WIDTH - 1, point[0] + 2); tx++) {
            if (activeTrack[ty * STRIDE + (tx >> 3)] & (1 << (tx & 7))) continue;
            var dx = tx - point[0], dy = ty - point[1];
            distance = Math.min(distance, dx * dx + dy * dy);
          }
        }
      });
      if (distance < bestDotDistance) { bestDot = componentIndex; bestDotDistance = distance; }
    });
    components.forEach(function (component, componentIndex) {
      var keepDot = componentIndex === bestDot && bestDotDistance <= 4;
      component.forEach(function (point) {
        var touchesSelectedTrack = false, touchesOtherTrack = false;
        for (var ti = 0; ti < allTracks.length; ti++) {
          var track = allTracks[ti], touches = false;
          var proximity = ti === activeTrackIndex ? 2 : 4;
          for (var ty = Math.max(0, point[1] - proximity); ty <= Math.min(HEIGHT - 1, point[1] + proximity) && !touches; ty++) {
            for (var tx = Math.max(0, point[0] - proximity); tx <= Math.min(WIDTH - 1, point[0] + proximity); tx++) {
              if (!(track[ty * STRIDE + (tx >> 3)] & (1 << (tx & 7)))) { touches = true; break; }
            }
          }
          if (touches) {
            if (ti === activeTrackIndex) touchesSelectedTrack = true;
            else touchesOtherTrack = true;
          }
        }
        var keepConnector = connectorPixels[point[2]] && !touchesOtherTrack;
        if (!touchesSelectedTrack && !keepConnector && !keepDot) pixel(grayDots, point[0], point[1]);
      });
    });
  });
  return encode(grayDots, 0, grayDots.length);
}

function nearestTrackPoint(encoded, center, target, radius) {
  if (!encoded || !center || !target) return null;
  var source = sparsePixels(encoded);
  var dx = target[0] - center[0], dy = target[1] - center[1];
  var length = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= length;
  dy /= length;
  radius = radius || 12;
  var best = null;
  var bestScore = Infinity;
  var desiredAlong = Math.min(5, radius * 0.55);
  for (var y = Math.max(0, center[1] - radius); y <= Math.min(HEIGHT - 1, center[1] + radius); y++) {
    for (var x = Math.max(0, center[0] - radius); x <= Math.min(WIDTH - 1, center[0] + radius); x++) {
      var mask = 1 << (x & 7);
      if (source[y * STRIDE + (x >> 3)] & mask) continue;
      var ox = x - center[0], oy = y - center[1];
      var distance = ox * ox + oy * oy;
      if (distance > radius * radius) continue;
      var along = ox * dx + oy * dy;
      if (along < 1) continue;
      var across = Math.abs(ox * dy - oy * dx);
      var score = Math.abs(along - desiredAlong) + across * 2 + distance * 0.02;
      if (score < bestScore) {
        bestScore = score;
        best = [x, y];
      }
    }
  }
  return best;
}

function nearestTrackPixel(encoded, center, radius) {
  if (!encoded || !center) return null;
  var source = sparsePixels(encoded);
  radius = radius || 8;
  var best = null;
  var bestDistance = radius * radius + 1;
  for (var y = Math.max(0, center[1] - radius); y <= Math.min(HEIGHT - 1, center[1] + radius); y++) {
    for (var x = Math.max(0, center[0] - radius); x <= Math.min(WIDTH - 1, center[0] + radius); x++) {
      if (source[y * STRIDE + (x >> 3)] & (1 << (x & 7))) continue;
      var dx = x - center[0], dy = y - center[1];
      var distance = dx * dx + dy * dy;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = [x, y];
      }
    }
  }
  return best;
}

function stationTrackDot(blackEncoded, trackEncoded, center, target, radius) {
  if (!blackEncoded || !trackEncoded || !center) return null;
  var black = sparsePixels(blackEncoded);
  var track = sparsePixels(trackEncoded);
  var dx = target ? target[0] - center[0] : 0;
  var dy = target ? target[1] - center[1] : 0;
  var length = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= length; dy /= length;
  radius = radius || 14;
  var candidates = [];
  for (var y = Math.max(0, center[1] - radius); y <= Math.min(HEIGHT - 1, center[1] + radius); y++) {
    for (var x = Math.max(0, center[0] - radius); x <= Math.min(WIDTH - 1, center[0] + radius); x++) {
      if (black[y * STRIDE + (x >> 3)] & (1 << (x & 7))) continue;
      var lineDistance = Infinity;
      for (var ty = Math.max(0, y - 2); ty <= Math.min(HEIGHT - 1, y + 2); ty++) {
        for (var tx = Math.max(0, x - 2); tx <= Math.min(WIDTH - 1, x + 2); tx++) {
          if (track[ty * STRIDE + (tx >> 3)] & (1 << (tx & 7))) continue;
          var ox = tx - x, oy = ty - y;
          var near = ox * ox + oy * oy;
          if (near < lineDistance) lineDistance = near;
        }
      }
      if (lineDistance > 2) continue;
      var sx = x - center[0], sy = y - center[1];
      var distance = sx * sx + sy * sy;
      if (distance > radius * radius) continue;
      var along = sx * dx + sy * dy;
      var across = Math.abs(sx * dy - sy * dx);
      candidates.push({ x: x, y: y, score: distance + across * 0.5 - Math.max(0, along) * 0.1 });
    }
  }
  if (!candidates.length) return null;
  candidates.sort(function (a, b) { return a.score - b.score; });
  var best = candidates[0];
  var sumX = 0, sumY = 0, count = 0;
  candidates.forEach(function (point) {
    var px = point.x - best.x, py = point.y - best.y;
    if (px * px + py * py > 8) return;
    sumX += point.x; sumY += point.y; count++;
  });
  return [Math.round(sumX / count), Math.round(sumY / count)];
}

function orderedDirections(shape, stops) {
  var n = shape.length - 1;
  if (n < 1 || shape === stops) return [];
  var cost = new Float64Array(n), next = new Float64Array(n);
  var parents = [];
  for (var i = 0; i < stops.length; i++) {
    var links = new Int32Array(n), best = 0;
    for (var j = 0; j < n; j++) {
      if (cost[j] < cost[best]) best = j;
      var a = shape[j], b = shape[j + 1];
      var dx = b[0] - a[0], dy = b[1] - a[1];
      var x = stops[i][0] - a[0], y = stops[i][1] - a[1];
      var length2 = dx * dx + dy * dy;
      var t = Math.max(0, Math.min(1, (x * dx + y * dy) / (length2 || 1)));
      x -= dx * t;
      y -= dy * t;
      links[j] = best;
      next[j] = length2 ? cost[best] + x * x + y * y : Infinity;
    }
    parents.push(links);
    var swap = cost;
    cost = next;
    next = swap;
  }
  var last = 0, directions = [];
  for (var k = 1; k < n; k++) if (cost[k] <= cost[last]) last = k;
  if (!isFinite(cost[last])) return [];
  for (var index = stops.length - 1; index >= 0; index--) {
    var from = shape[last], to = shape[last + 1];
    directions[index] = [to[0] - from[0], to[1] - from[1]];
    last = parents[index][last];
  }
  return directions;
}

function segmentDirection(points, project, center, fallback) {
  if (!points || points.length < 2 || !fallback) return fallback;
  var baseLength = Math.sqrt(fallback[0] * fallback[0] + fallback[1] * fallback[1]) || 1;
  var fx = fallback[0] / baseLength, fy = fallback[1] / baseLength;
  var best = null, bestScore = Infinity;
  for (var i = 1; i < points.length; i++) {
    var a = project(points[i - 1]), b = project(points[i]);
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var length = Math.sqrt(dx * dx + dy * dy);
    if (!length) continue;
    var ux = dx / length, uy = dy / length;
    var alignment = ux * fx + uy * fy;
    if (alignment < 0) { ux = -ux; uy = -uy; alignment = -alignment; }
    var along = (center[0] - a[0]) * dx + (center[1] - a[1]) * dy;
    var fraction = Math.max(0, Math.min(1, along / (length * length)));
    var nearX = a[0] + dx * fraction, nearY = a[1] + dy * fraction;
    var offX = nearX - center[0], offY = nearY - center[1];
    var score = offX * offX + offY * offY + (1 - alignment) * 5;
    if (score < bestScore) {
      bestScore = score;
      best = [ux, uy];
    }
  }
  return best || fallback;
}

function directionPlane(center, direction, outlined, requestedRadius) {
  var dx = direction[0], dy = direction[1];
  var length = Math.sqrt(dx * dx + dy * dy);
  if (!length) return "";
  var arrow = bitmap();
  var shape = bitmap();
  var radius = requestedRadius || 6;
  for (var y = -radius; y <= radius; y++) {
    for (var x = -radius; x <= radius; x++) {
      var along = (x * dx + y * dy) * 6 / (length * radius);
      var across = Math.abs(x * dy - y * dx) * 6 / (length * radius);
      if (along < -5 || along > 6 || across > (6.5 - along) * 0.55 ||
          along < -2 - across * 0.65) continue;
      pixel(shape, center[0] + x, center[1] + y);
    }
  }
  if (!outlined) return encode(shape, 0, shape.length);
  for (var py = Math.max(0, center[1] - radius); py <= Math.min(HEIGHT - 1, center[1] + radius); py++) {
    for (var px = Math.max(0, center[0] - radius); px <= Math.min(WIDTH - 1, center[0] + radius); px++) {
      if (shape[py * STRIDE + (px >> 3)] & (1 << (px & 7))) continue;
      var edge = false;
      for (var oy = -1; oy <= 1 && !edge; oy++) {
        for (var ox = -1; ox <= 1; ox++) {
          var nx = px + ox, ny = py + oy;
          if (nx < 0 || nx >= WIDTH || ny < 0 || ny >= HEIGHT) continue;
          if (shape[ny * STRIDE + (nx >> 3)] & (1 << (nx & 7))) { edge = true; break; }
        }
      }
      if (edge) pixel(arrow, px, py);
    }
  }
  return encode(arrow, 0, arrow.length);
}

function tile(req, title, pages, zoom, layers, marker, footer) {
  var packets = splitLayers(resolveLayers(layers, function (layer) {
    return new Uint8Array(layer.bytes);
  }), false);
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
    plane: packet.plane, color: packet.color, clear: packet.clear || undefined, marker: data.marker,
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

function columns(text, tracked) {
  var result = [];
  for (var i = 0; i < text.length; i++) {
    result.push(0);
    if (tracked && i && text[i] !== " " && text[i - 1] !== " ") result.push(0);
    result = result.concat(glyphs[text[i]] || glyphs["?"]);
  }
  return result;
}

function placeLabels(bytes, path, labels, detail, verticalText, grayBytes) {
  function fits(left, top, width, height) {
    if (left < 2 || top < 2 || left + width > WIDTH - 2 || top + height > HEIGHT - 2) return false;
    for (var y = top - 2; y < top + height + 2; y++) {
      for (var x = left - 2; x < left + width + 2; x++) {
        var index = y * STRIDE + (x >> 3);
        var occupied = bytes[index] & path[index];
        if (grayBytes) occupied &= grayBytes[index];
        if (!(occupied & (1 << (x & 7)))) return false;
      }
    }
    return true;
  }

  function place(label, ink, rotated, bold) {
    var width = rotated ? 14 + (bold ? 1 : 0) : ink.length + (bold ? 1 : 0);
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
          if (rotated) {
            pixel(label.gray && grayBytes ? grayBytes : bytes, left + j, top + height - 1 - i);
            if (bold) pixel(label.gray && grayBytes ? grayBytes : bytes, left + j + 1, top + height - 1 - i);
          } else {
            pixel(label.gray && grayBytes ? grayBytes : bytes, left + i, top + j);
            if (bold) pixel(label.gray && grayBytes ? grayBytes : bytes, left + i + 1, top + j);
          }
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
      var ink = columns(name, label.bold);
      return place(label, ink, verticalText, label.bold) ||
        (detail && place(label, ink, !verticalText, label.bold));
    });
    if (!placed) missing++;
  });
  return missing;
}

function directionArrow(stops, focus, center, path, dots, heading, radius, shape, project, outlined) {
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
  else if (shape && project) {
    var local = segmentDirection(shape, project, center, [dx, dy]);
    dx = local[0]; dy = local[1];
  }
  var length = Math.sqrt(dx * dx + dy * dy);
  if (!length) return null;
  if (outlined) return {
    fill: directionPlane(center, [dx, dy], false, radius),
    outline: directionPlane(center, [dx, dy], true, radius)
  };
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
      if (!outlined) {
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
  }
  return arrow;
}

function mapBounds(points) {
  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  points.forEach(function (point) {
    minX = Math.min(minX, point[0]); maxX = Math.max(maxX, point[0]);
    minY = Math.min(minY, point[1]); maxY = Math.max(maxY, point[1]);
  });
  var width = maxX - minX, height = maxY - minY;
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, width: width, height: height,
    scale: Math.min(166 / Math.max(50, width), 132 / Math.max(50, height)) };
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
  var bounds = mapBounds(group);
  var spanX = bounds.width, spanY = bounds.height;
  var eastWest = page && spanX > spanY;
  var detail = page && req.a !== "BA" && req.a !== "CT";
  if (detail && count > 3 && stops.length > 3 &&
      bounds.scale < mapBounds(shape.concat(stops)).scale * 1.3) {
    return line(req, pattern, names, selected, 3);
  }
  var scale = bounds.scale, centerX = 96, centerY = 80;
  if (page && !detail) {
    scale = Math.min((eastWest ? 166 : 56) / Math.max(50, spanX),
      (eastWest ? 44 : 132) / Math.max(50, spanY));
    if (eastWest) centerY = 124;
    else centerX = 41;
  }
  function project(point) {
    return [Math.round(centerX + (point[0] - bounds.x) * scale),
      Math.round(centerY + (point[1] - bounds.y) * scale)];
  }
  var path = bitmap(), dots = bitmap(), gray = bitmap();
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
  var labels = [], extra = [];
  stops.forEach(function (point, index) {
    var outside = page && (index < start || index >= start + count);
    if (outside && !detail) return;
    var pos = project(point);
    if (outside && (pos[0] < 4 || pos[0] >= WIDTH - 4 || pos[1] < 4 || pos[1] >= HEIGHT - 4)) return;
    var skipped = !!(pattern[10] && pattern[10][index]);
    var label = { x: pos[0], y: pos[1], name: names[codes[index]] || codes[index], bold: index === focus, gray: skipped };
    if (outside) extra.push(label);
    else if (index === focus) labels.unshift(label);
    else labels.push(label);
    var radius = page || !index || index === stops.length - 1 ? 3 : 1;
    for (var x = -radius; x <= radius; x++) {
      for (var y = -radius; y <= radius; y++) {
        if (x * x + y * y <= radius * radius) {
          if (skipped) {
            if ((x + y) % 2 === 0) pixel(gray, pos[0] + x, pos[1] + y);
          } else pixel(dots, pos[0] + x, pos[1] + y);
        }
      }
    }
  });
  var missing = placeLabels(dots, path, labels, page, eastWest, gray);
  if (page && missing && count > 3) return line(req, pattern, names, selected, 3);
  if (extra.length) placeLabels(dots, path, extra.filter(function (other) {
    return !labels.some(function (label) { return label.x === other.x && label.y === other.y; });
  }), true, eastWest, gray);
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
  var outlined = req.a === "BA" || req.a === "CT";
  var heading = pattern[8] || (!outlined && orderedDirections(shape, stops)[focus]);
  var arrow = directionArrow(stops, focus, marker, path, dots, heading, radius,
    outlined ? shape : null, project, outlined);
  var routeColor = Number(pattern[9]);
  if (!(routeColor >= 2 && routeColor <= 6)) routeColor = 0;
  var layers = [{ color: routeColor, bytes: path }, { color: 1, bytes: dots }];
  var hasSkipped = pattern[10] && pattern[10].some(function (value) { return !!value; });
  if (hasSkipped) layers.push({ color: 7, bytes: gray, priority: true });
  if (arrow && outlined) {
    layers.push({ color: 0, bytes: sparsePixels(arrow.fill), clear: 1 });
    layers.push({ color: 5, bytes: sparsePixels(arrow.outline) });
  } else if (arrow) layers.push({ color: 6, bytes: arrow });
  return tile(req, title, stops.length + 1, selected + 1, layers,
    arrow ? null : marker, labelText(names[codes[focus]] || codes[focus]).slice(0, 23));
}

module.exports = {
  unpack: unpack,
  compositePlanes: compositePlanes,
  clearLabelPlane: clearLabelPlane,
  mergePlanes: mergePlanes,
  inactiveStationDotPlane: inactiveStationDotPlane,
  directionPlane: directionPlane,
  directionFillPlane: function (center, direction, radius) { return directionPlane(center, direction, false, radius); },
  directionOutlinePlane: function (center, direction) { return directionPlane(center, direction, true); },
  nearestTrackPoint: nearestTrackPoint,
  nearestTrackPixel: nearestTrackPixel,
  stationTrackDot: stationTrackDot,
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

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
  return resolved.filter(function (layer) { return layer.priority === 3; }).concat(
    resolved.filter(function (layer) { return layer.priority === 2; }),
    resolved.filter(function (layer) { return layer.priority === true || layer.priority === 1; }),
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

function avoidArrowOverlap(label, rect, mapPlanes, arrow) {
  if (!label || !arrow || !rect) return label;
  var ink = sparsePixels(label), arrowInk = sparsePixels(arrow);
  var points = [], overlap = false;
  for (var y = 0; y < HEIGHT; y++) {
    for (var x = 0; x < WIDTH; x++) {
      var pos = y * STRIDE + (x >> 3), bit = 1 << (x & 7);
      if (ink[pos] & bit) continue;
      points.push([x, y]);
      if (!(arrowInk[pos] & bit)) overlap = true;
    }
  }
  if (!overlap) return label;
  var occupied = sparsePixels(mergePlanes(mapPlanes));
  var original = sparsePixels(clearLabelPlane(rect));
  for (var i = 0; i < occupied.length; i++) occupied[i] = (occupied[i] | ~original[i]) & arrowInk[i];
  function fits(dx, dy) {
    return points.every(function (point) {
      var x = point[0] + dx, y = point[1] + dy;
      if (x < 4 || x >= WIDTH - 4 || y < 4 || y >= HEIGHT - 4) return false;
      for (var oy = -1; oy <= 1; oy++) {
        for (var ox = -1; ox <= 1; ox++) {
          var px = x + ox, py = y + oy;
          if (!(occupied[py * STRIDE + (px >> 3)] & (1 << (px & 7)))) return false;
        }
      }
      return true;
    });
  }
  for (var distance = 1; distance <= 8; distance++) {
    for (var dy = 0; dy <= distance; dy++) {
      var dx = distance - dy;
      var offsets = [[-dx, -dy], [dx, -dy], [-dx, dy], [dx, dy]];
      for (var j = 0; j < offsets.length; j++) {
        var offset = offsets[j];
        if (!fits(offset[0], offset[1])) continue;
        var shifted = bitmap();
        points.forEach(function (point) { pixel(shifted, point[0] + offset[0], point[1] + offset[1]); });
        return encode(shifted, 0, shifted.length);
      }
    }
  }
  return label;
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

function bartStationDots(blackEncoded, positions, activeCodes, labelRects, allTrackEncodings, activeTrackIndex, focusedStation) {
  if (!blackEncoded || !positions || !activeCodes || !allTrackEncodings) return { gray: "", focused: null };
  var black = sparsePixels(blackEncoded);
  var tracks = allTrackEncodings.map(sparsePixels);
  var active = {};
  activeCodes.forEach(function (code) { active[String(code)] = true; });
  var gray = bitmap();
  var focused = null;
  var labelInk = bitmap();
  Object.keys(labelRects || {}).forEach(function (code) {
    var rect = labelRects[code];
    for (var y = rect[1]; y < rect[3]; y++) {
      for (var x = rect[0]; x < rect[2]; x++) pixel(labelInk, x, y);
    }
  });

  function isInk(bytes, x, y) {
    return x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT &&
      !(bytes[y * STRIDE + (x >> 3)] & (1 << (x & 7)));
  }

  // A through-station dot interrupts its colored rail on both sides.
  // Connector pixels between parallel rails have no rail on either side.
  var directions = [];
  for (var dy = 0; dy <= 6; dy++) {
    for (var dx = -6; dx <= 6; dx++) {
      if ((!dy && dx <= 0) || dx * dx + dy * dy > 36) continue;
      directions.push([dx, dy]);
    }
  }
  directions.sort(function (a, b) {
    return a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1];
  });
  var codes = Object.keys(positions);
  function nearestStation(x, y, direction) {
    var best = null, bestDistance = Infinity;
    var length = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1]);
    codes.forEach(function (code) {
      var dx = positions[code][0] - x, dy = positions[code][1] - y;
      var along = (dx * direction[0] + dy * direction[1]) / length;
      var across = (dx * direction[1] - dy * direction[0]) / length;
      var distance = along * along * 4 + across * across;
      if (distance < bestDistance) { bestDistance = distance; best = code; }
    });
    return bestDistance <= 625 ? best : null;
  }
  var owners = new Int8Array(WIDTH * HEIGHT);
  owners.fill(-1);
  var axes = [];
  for (var y = 0; y < HEIGHT; y++) {
    for (var x = 0; x < WIDTH; x++) {
      if (!isInk(black, x, y) || isInk(labelInk, x, y)) continue;
      var index = y * WIDTH + x;
      for (var d = 0; d < directions.length && owners[index] < 0; d++) {
        var direction = directions[d];
        for (var t = 0; t < tracks.length; t++) {
          if (isInk(tracks[t], x - direction[0], y - direction[1]) &&
              isInk(tracks[t], x + direction[0], y + direction[1])) {
            owners[index] = t;
            axes[index] = direction;
            break;
          }
        }
      }
    }
  }

  // Collect each same-rail dot separately. Round end caps are classified
  // by the same opposite-pixel test, even when only one branch continues.
  var visited = new Uint8Array(owners.length);
  for (var index = 0; index < owners.length; index++) {
    if (owners[index] < 0 || visited[index]) continue;
    var owner = owners[index];
    var component = [index];
    visited[index] = 1;
    var sumX = 0, sumY = 0, axisX = 0, axisY = 0;
    for (var i = 0; i < component.length; i++) {
      var pos = component[i], x = pos % WIDTH, y = Math.floor(pos / WIDTH);
      sumX += x; sumY += y;
      var axis = axes[pos];
      axisX += axis[0]; axisY += axis[1];
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          var nx = x + dx, ny = y + dy;
          if (nx < 0 || nx >= WIDTH || ny < 0 || ny >= HEIGHT) continue;
          var neighbor = ny * WIDTH + nx;
          if (visited[neighbor] || owners[neighbor] !== owner) continue;
          visited[neighbor] = 1;
          component.push(neighbor);
        }
      }
    }
    var cx = sumX / component.length, cy = sumY / component.length;
    var code = nearestStation(cx, cy, [axisX, axisY]);
    if (!code) continue;
    var selected = owner === activeTrackIndex && active[code];
    if (selected && code !== focusedStation) continue;

    // White interchange markers retain their black ring. A hole in a
    // component is white and bracketed by the ring in both axes.
    var holes = 0, radius = 0;
    component.forEach(function (pos) {
      var dx = pos % WIDTH - cx, dy = Math.floor(pos / WIDTH) - cy;
      radius = Math.max(radius, Math.sqrt(dx * dx + dy * dy));
    });
    var holeRadius = Math.max(1.5, radius * 0.5);
    for (var y = Math.ceil(cy - holeRadius); y <= Math.floor(cy + holeRadius); y++) {
      for (var x = Math.ceil(cx - holeRadius); x <= Math.floor(cx + holeRadius); x++) {
        var holeX = x - cx, holeY = y - cy;
        if (holeX * holeX + holeY * holeY > holeRadius * holeRadius) continue;
        if (isInk(black, x, y) || tracks.some(function (track) { return isInk(track, x, y); })) continue;
        if ((isInk(black, x - 1, y) || isInk(black, x - 2, y)) &&
            (isInk(black, x + 1, y) || isInk(black, x + 2, y)) &&
            (isInk(black, x, y - 1) || isInk(black, x, y - 2)) &&
            (isInk(black, x, y + 1) || isInk(black, x, y + 2))) {
          holes++;
        }
      }
    }
    if (!selected && holes * 20 >= component.length) continue;
    // The dot's shoulder may extend just beyond the rail width. Restore
    // that circular fringe from black artwork without filling the gaps
    // between dots or replacing white background.
    radius += 0.65;
    if (selected && focused && focused.size >= component.length) continue;
    var mask = selected ? bitmap() : gray;
    for (var y = Math.ceil(cy - radius); y <= Math.floor(cy + radius); y++) {
      for (var x = Math.ceil(cx - radius); x <= Math.floor(cx + radius); x++) {
        if (!isInk(black, x, y) || isInk(labelInk, x, y)) continue;
        if (owners[y * WIDTH + x] >= 0 && owners[y * WIDTH + x] !== owner) continue;
        var dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy <= radius * radius) pixel(mask, x, y);
      }
    }
    if (selected) focused = {
      center: [Math.round(cx), Math.round(cy)], size: component.length,
      plane: encode(mask, 0, mask.length)
    };
  }
  // Oakland Airport is a solid terminal dot on the airport connector,
  // whose gray artwork plane also contains the Dublin label leaders.
  // Its known center lets us dim the black dot without touching that plane.
  var airport = positions["907409"];
  if (airport) {
    for (var y = -3; y <= 3; y++) {
      for (var x = -3; x <= 3; x++) {
        var px = airport[0] + x, py = airport[1] + y;
        if (x * x + y * y <= 9 && isInk(black, px, py) && !isInk(labelInk, px, py)) {
          pixel(gray, px, py);
        }
      }
    }
  }
  return { gray: encode(gray, 0, gray.length), focused: focused };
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

function trackDirection(encoded, center, direction) {
  if (!encoded || !center || !direction) return direction;
  var length = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1]);
  if (!length) return direction;
  var source = sparsePixels(encoded);
  var ux = direction[0] / length, uy = direction[1] / length;
  var radius = 10;
  var count = 0, sumX = 0, sumY = 0, xx = 0, yy = 0, xy = 0;
  for (var y = Math.max(0, center[1] - radius); y <= Math.min(HEIGHT - 1, center[1] + radius); y++) {
    for (var x = Math.max(0, center[0] - radius); x <= Math.min(WIDTH - 1, center[0] + radius); x++) {
      if (source[y * STRIDE + (x >> 3)] & (1 << (x & 7))) continue;
      var dx = x - center[0], dy = y - center[1];
      if (dx * dx + dy * dy > radius * radius || dx * ux + dy * uy < -2) continue;
      count++;
      sumX += dx; sumY += dy;
      xx += dx * dx; yy += dy * dy; xy += dx * dy;
    }
  }
  if (count < 5) return direction;
  xx -= sumX * sumX / count;
  yy -= sumY * sumY / count;
  xy -= sumX * sumY / count;
  var separation = Math.sqrt((xx - yy) * (xx - yy) + 4 * xy * xy);
  if (separation < (xx + yy) * 0.3) return direction;
  var angle = Math.atan2(2 * xy, xx - yy) / 2;
  var tx = Math.cos(angle), ty = Math.sin(angle);
  if (tx * ux + ty * uy < 0) { tx = -tx; ty = -ty; }
  return [tx, ty];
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

function orderedDirections(shape, stops, segments) {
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
    if (segments) segments[index] = last;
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
  return name.replace(/ Caltrain (?:Station )?(?:Northbound|Southbound)$/i, "")
    .replace(/\s*\(([NSEW])(?:orth|outh|ast|est)bound\)$/i, " $1B")
    .replace(/\s*\((AM|PM) Only\)$/i, " $1")
    .replace(/\s*-\s*(?=(?:Bay|Stop|Gate|Platform|Bus Plaza|Lower Level|Upper Level)\b)/gi, " ")
    .replace(/\s*\((Stop [A-Z]?\d+)\)/gi, " $1")
    .replace(/^Metro (.+) Station\/(?:Downtown|Downtn)$/i, "$1 / Downtown")
    .replace(/^Metro (.+) Station\/(?:Outbound|Outbd)$/i, "$1 / Outbound")
    .replace(/\bFrida Khalo\b/gi, "Frida Kahlo")
    .replace(/\b(Blvd|Ave?|St|Rd|Dr) at /gi, "$1 & ")
    .replace(/([a-z])-(?=[A-Z][a-z]+ (?!Rd\b|Dr\b|St\b|Ave?\b|Blvd\b))/g, "$1 - ")
    .replace(/([a-z.])\(/gi, "$1 (")
    .replace(/\bOpp\.(?=[A-Z])/g, "Opp. ")
    .replace(/\s*([+/])\s*/g, " $1 ")
    .replace(/\bStreet\b/gi, "St").replace(/\bAvenue\b/gi, "Ave")
    .replace(/\bBoulevard\b/gi, "Blvd").replace(/\bStation\b/gi, "Sta")
    .replace(/\b(St|Av|Ave|Dr|Rd|Blvd) (?=[&+])/gi, "").replace(/ +/g, " ").trim();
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

function compactLabel(text) {
  return text.replace(/\b(?:St|Av|Ave|Dr|Rd|Blvd)\.?$/i, "").trim() || text;
}

function boardingLabel(text) {
  var match = /\b(Bay|Stop|Gate|Platform|Terminal) ([A-Z]?\d+[A-Z]?|[A-Z])\b/.exec(text);
  if (!match) return "";
  var base = text.slice(0, match.index).replace(/\s*[-(]?\s*$/, "")
    .replace(/El Cerrito del Norte/, "Del Norte")
    .replace(/^SFO Airport/, "SFO")
    .replace(/\b(?:Transit (?:Center|Ctr)|Shopping Ctr|Bus Plaza|Sta)\b/g, "")
    .replace(/\s+/g, " ").trim();
  var suffix = match[0];
  if (match[1] === "Gate" && base.indexOf(" & ") >= 0) base = base.split(" & ").pop();
  var room = 23 - suffix.length - 1;
  if (base.length > room) {
    base = base.replace(/^.* - /, "").replace(/\bMartin Luther King Jr\b/g, "MLK Jr");
    if (base.length > room) base = base.slice(0, room + 1).replace(/\s+\S*$/, "");
  }
  base = base.replace(/\s+(?:&|del|de|at|of|the)$/i, "");
  return base && base.length <= room ? base + " " + suffix : suffix;
}

function mapFooter(text) {
  if (text.length <= 23) return text;
  var boarding = boardingLabel(text);
  if (boarding) return boarding;
  var compact = compactLabel(text.split(" (")[0]
    .replace(/ (?:Ave?|St|Rd|Dr|Blvd) ([NSEW]B)$/, " $1")).replace(/\bCenter\b/gi, "Ctr")
    .replace(/\bTransit\b/gi, "Trans").replace(/\bHighway\b/gi, "Hwy")
    .replace(/\bParkway\b/gi, "Pkwy").replace(/\bMartin Luther King Jr\b/gi, "MLK Jr");
  if (compact.length <= 23) return compact;
  compact = compact.replace(/ ([&+/]) /g, "$1");
  if (compact.length <= 23) return compact;
  compact = compact.replace(/\bAlameda de las Pulgas\b/gi, "Las Pulgas")
    .replace(/\bPaseo Padre Pkwy\b/gi, "Paseo Padre");
  if (compact.length <= 23) return compact;
  var parts = compact.split(/ - |[&+/]/);
  if (parts.length > 1) {
    var separator = compact.match(/ - |[&+/]/)[0];
    var pair = compactLabel(parts[0]) + separator + compactLabel(parts[1]);
    if (pair.length <= 21 && separator !== " - ") return pair.replace(separator, " " + separator + " ");
    if (pair.length <= 23) return pair;
    if (separator === "&" || separator === "+") {
      if (parts[1].length <= 23) return parts[1];
    }
  }
  return parts[0].replace(/^(.{1,23})(?:\s.*|$)/, "$1").slice(0, 23)
    .replace(/\s+(?:at|of|the|and|&|-)$/i, "");
}

function wrapLabel(text, bold, count) {
  var words = text.split(" ");
  if (words.length < count) return null;
  var widths = words.map(function (word) { return columns(word, bold).length; });
  var gap = columns(" ", false).length;
  var best, score = Infinity;
  function split(start, remaining, rows, cost) {
    var width = 0;
    for (var i = start; i <= words.length - remaining; i++) {
      width += widths[i] + (i === start ? 0 : gap);
      if (width > WIDTH - 8) break;
      if (remaining === 1 && i !== words.length - 1) continue;
      if (/^(?:[&+/-]|at|of|the|and)$/i.test(words[i])) continue;
      if (/^(Bay|Gate|Stop|Terminal)$/.test(words[i]) && /^[A-Z]?\d+[A-Z]?$|^[A-Z]$/.test(words[i + 1])) continue;
      if (/^(?:N|E|W|S|NE|SE|NW|SW)$/.test(words[i]) && remaining > 1) continue;
      if (i === start && /^(St|Dr|Av|Ave|Rd|Blvd|Sta|[NSEW]B)\.?$/i.test(words[i])) continue;
      var next = cost + width * width;
      if (i + 1 < words.length && /^[&+/]$/.test(words[i + 1])) next -= 500;
      if (next >= score && remaining === 1) continue;
      var lines = rows.concat(words.slice(start, i + 1).join(" "));
      if (remaining === 1) { best = lines; score = next; }
      else split(i + 1, remaining - 1, lines, next);
    }
  }
  split(0, count, [], 0);
  return best;
}

function reserveInk(blocked, x, y) {
  for (var row = Math.max(0, y - 2); row <= Math.min(HEIGHT - 1, y + 2); row++) {
    for (var col = Math.max(0, x - 2); col <= Math.min(WIDTH - 1, x + 2); col++) {
      blocked[row * WIDTH + col] = 1;
    }
  }
}

function labelClearance(dots, path, gray, arrow) {
  var blocked = new Uint8Array(WIDTH * HEIGHT);
  for (var i = 0; i < dots.length; i++) {
    var free = dots[i] & path[i] & gray[i] & (arrow ? arrow[i] : 255);
    if (free === 255) continue;
    for (var bit = 0; bit < 8; bit++) {
      if (!(free & (1 << bit))) reserveInk(blocked, (i % STRIDE) * 8 + bit, Math.floor(i / STRIDE));
    }
  }
  return blocked;
}

function placeLabels(bytes, labels, detail, grayBytes, blocked) {
  function place(label, rows, rotated, search) {
    var bold = label.bold;
    var length = Math.max.apply(null, rows.map(function (row) { return row.length; }));
    var depth = rows.length * 14;
    var advance = length + (bold ? 1 : 0);
    var width = rotated ? depth : advance;
    var height = rotated ? advance : depth;
    if (width > WIDTH - 8 || height > HEIGHT - 8) return false;
    var x = label.x, y = label.y;
    var cx = Math.max(4, Math.min(WIDTH - width - 4, x - (width >> 1)));
    var cy = Math.max(4, Math.min(HEIGHT - height - 4, y - (height >> 1)));
    var offsets = rotated ? [[cx, y - height - 8], [cx, y + 8]] :
      [[x + 8, cy], [x - width - 8, cy], [cx, y + 8], [cx, y - height - 8]];
    if (!search && (detail || label.priority)) {
      offsets.push([x + 5, y + 5], [x - width - 5, y + 5],
        [x + 5, y - height - 5], [x - width - 5, y - height - 5]);
      if (!rotated) {
        for (var shift = 0; shift <= Math.max(width >> 1, height >> 1); shift += 4) {
          if (shift <= (height >> 1)) offsets.push([x + 6, cy - shift], [x + 6, cy + shift],
            [x - width - 6, cy - shift], [x - width - 6, cy + shift]);
          if (shift <= (width >> 1)) offsets.push([cx - shift, y + 6], [cx + shift, y + 6],
            [cx - shift, y - height - 6], [cx + shift, y - height - 6]);
          if (shift <= 12) offsets.push([x - width - 6, y - height - shift],
            [x + 6, y - height - shift], [x - width - 6, y + shift], [x + 6, y + shift]);
        }
      }
    }
    var ink = [];
    rows.forEach(function (line, row) {
      var inset = (length - line.length) >> 1;
      line.forEach(function (column, i) {
        for (var j = 0; column; column >>>= 1, j++) {
          if (!(column & 1)) continue;
          var px = rotated ? row * 14 + j : inset + i;
          var py = rotated ? advance - 1 - inset - i : row * 14 + j;
          ink.push(py * WIDTH + px);
          if (bold) ink.push(py * WIDTH + px + (rotated ? -WIDTH : 1));
        }
      });
    });
    var best = -1, bestDistance = search ? Infinity : 145;
    var endX, endY;
    function consider(left, top) {
      left = Math.max(4, Math.min(WIDTH - width - 4, left));
      top = Math.max(4, Math.min(HEIGHT - height - 4, top));
      var dx = Math.max(left - x, x - left - width + 1, 0);
      var dy = Math.max(top - y, y - top - height + 1, 0);
      if (dx * dx + dy * dy >= bestDistance) return;
      var origin = top * WIDTH + left;
      for (var i = 0; i < ink.length; i++) {
        if (blocked[origin + ink[i]]) return;
      }
      for (var k = 0; k < ink.length; k++) {
        var px = left + ink[k] % WIDTH, py = top + Math.floor(ink[k] / WIDTH);
        var distance = (px - x) * (px - x) + (py - y) * (py - y);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = origin;
          endX = px;
          endY = py;
        }
      }
    }
    if (search) {
      for (var top = 4; top + height <= HEIGHT - 4; top += 2) {
        for (var left = 4; left + width <= WIDTH - 4; left += 2) consider(left, top);
      }
    } else {
      offsets.forEach(function (offset) {
        consider(offset[0], offset[1]);
        if (detail || label.priority) {
          consider(offset[0] + 3, offset[1]);
          consider(offset[0] - 3, offset[1]);
          consider(offset[0], offset[1] + 3);
          consider(offset[0], offset[1] - 3);
        }
      });
    }
    if (best < 0) return false;
    var target = label.gray && grayBytes ? grayBytes : bytes;
    for (var k = 0; k < ink.length; k++) {
      var pos = best + ink[k];
      var px = pos % WIDTH, py = Math.floor(pos / WIDTH);
      pixel(target, px, py);
      reserveInk(blocked, px, py);
    }
    if (search && grayBytes && bestDistance > 144) {
      var distance = Math.max(Math.abs(endX - x), Math.abs(endY - y));
      var leader = [];
      for (var step = 1; step < distance; step++) {
        var lx = Math.round(x + (endX - x) * step / distance);
        var ly = Math.round(y + (endY - y) * step / distance);
        if (!blocked[ly * WIDTH + lx]) {
          pixel(grayBytes, lx, ly);
          leader.push(ly * WIDTH + lx);
        }
      }
      leader.forEach(function (pos) { reserveInk(blocked, pos % WIDTH, Math.floor(pos / WIDTH)); });
    }
    return true;
  }

  var missing = 0;
  labels.forEach(function (label) {
    var text = labelText(label.name);
    var important = label.priority || label.bold;
    var vertical = [];
    function attempt(name, search, deferRotation) {
      if (!name) return false;
      var fallback = [];
      for (var n = 1; n <= (important ? 3 : 2); n++) {
        var lines = n === 1 ? [name] : wrapLabel(name, label.bold, n);
        if (!lines) continue;
        var rows = lines.map(function (line) { return columns(line, label.bold); });
        if (place(label, rows, false, search)) return true;
        if (n < 3 && (detail || important)) fallback.push(rows);
      }
      if (deferRotation) {
        vertical = vertical.concat(fallback);
        return false;
      }
      return fallback.some(function (rows) { return place(label, rows, true, search); });
    }
    var boarding = boardingLabel(text);
    var compact = compactLabel(text);
    var placed = boarding && text.length > 23 && attempt(boarding, false, true);
    if (!placed) placed = attempt(text, false, true);
    if (!placed && (detail || important)) {
      if (boarding && text.length <= 23 && boarding !== text) placed = attempt(boarding, false, true);
      if (!placed && compact !== text) placed = attempt(compact, false, true);

      var footer = mapFooter(text).replace(/\s*([&+/])\s*/g, " $1 ");
      if (!placed && !boarding && footer !== compact && /[&+/]/.test(footer)) placed = attempt(footer, false, true);
      var streets = compact.split(/ [&+/-] /);
      var directional = / \/ (Downtown|Outbound)$/.test(compact);
      if (!placed && !boarding && streets.length > 2) {
        var intersection = compact.split(/ [/-] /).find(function (part) { return / [&+] /.test(part); });
        if (intersection) placed = attempt(compactLabel(intersection), false, true);
      }
      if (!placed) placed = vertical.some(function (rows) { return place(label, rows, true, false); });
      if (!placed && !boarding && important && compact.indexOf(" (") > 0) placed = attempt(compact.split(" (")[0], false);
      if (!placed && important && streets.length > 1) placed = attempt(compact, true);
      if (!placed && boarding && important) placed = attempt(boarding, true);
      if (!placed && !boarding && !directional && streets.length > 1) placed = attempt(streets[1], false);
      if (!placed && !boarding && important && streets.length > 1) placed = attempt(streets[0], false);
      if (!placed && important) {
        placed = attempt(boarding ? boarding.split(" ").slice(-2).join(" ") : directional ? streets[0] : streets[1] || compact, true);
        if (!placed && footer !== compact) placed = attempt(footer, true);
      }
    }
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
  var bus = req.a === "HCC" || req.a === "FCC" || req.a === "GCC" || req.a === "SF" || req.a === "SM" || req.a === "AC" || req.a === "GG";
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
    var priority = bus ? (index === focus ? 3 : index === selected ? 2 :
      index === 0 || index === stops.length - 1 ? 1 : 0) : 0;
    var margin = priority ? 0 : 4;
    if (outside && (pos[0] < margin || pos[0] >= WIDTH - margin || pos[1] < margin || pos[1] >= HEIGHT - margin)) return;
    var skipped = !!(pattern[10] && pattern[10][index]);
    var label = { x: pos[0], y: pos[1], name: names[codes[index]] || codes[index], bold: index === focus, gray: skipped, priority: priority };
    if (outside && !label.priority) extra.push(label);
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
  var outlined = req.tracking || req.a === "BA" || req.a === "CT";
  var heading = pattern[8];
  if (!heading || (!heading[0] && !heading[1])) {
    heading = bus ? orderedDirections(shape, stops)[focus] : null;
  }
  var arrow = directionArrow(stops, focus, marker, path, dots, heading, radius,
    outlined ? shape : null, project, outlined);
  if (bus) {
    labels.sort(function (a, b) { return b.priority - a.priority; });
    labels = labels.filter(function (label, index) {
      return !labels.slice(0, index).some(function (other) {
        return label.name === other.name && label.x === other.x && label.y === other.y;
      });
    });
  }
  var arrowInk = arrow && outlined ? sparsePixels(mergePlanes([arrow.fill, arrow.outline])) : arrow;
  var blocked = labelClearance(dots, path, gray, arrowInk);
  var missing = placeLabels(dots, labels, page, gray, blocked);
  if (page && missing && count > 3) return line(req, pattern, names, selected, 3);
  if (extra.length) placeLabels(dots, extra.filter(function (other) {
    return !labels.some(function (label) { return label.x === other.x && label.y === other.y; });
  }), true, gray, blocked);
  var routeColor = Number(pattern[9]);
  if (!(routeColor >= 2 && routeColor <= 6)) routeColor = 0;
  var layers = [{ color: routeColor, bytes: path }, { color: 1, bytes: dots }];
  var hasSkipped = pattern[10] && pattern[10].some(function (value) { return !!value; });
  if (hasSkipped || bus && gray.some(function (byte) { return byte !== 255; })) layers.push({ color: 7, bytes: gray, priority: true });
  if (arrow && outlined) {
    if (!req.tracking) layers.push({ color: 0, bytes: sparsePixels(arrow.fill), clear: 1 });
    layers.push({ color: 5, bytes: sparsePixels(arrow.outline), priority: 2 });
  } else if (arrow) layers.push({ color: 6, bytes: arrow });
  return tile(req, title, stops.length + 1, selected + 1, layers,
    arrow || req.tracking ? null : marker, mapFooter(labelText(names[codes[focus]] || codes[focus])));
}

module.exports = {
  unpack: unpack,
  orderedDirections: orderedDirections,
  compositePlanes: compositePlanes,
  clearLabelPlane: clearLabelPlane,
  avoidArrowOverlap: avoidArrowOverlap,
  mergePlanes: mergePlanes,
  bartStationDots: bartStationDots,
  directionPlane: directionPlane,
  directionFillPlane: function (center, direction, radius) { return directionPlane(center, direction, false, radius); },
  directionOutlinePlane: function (center, direction) { return directionPlane(center, direction, true); },
  nearestTrackPoint: nearestTrackPoint,
  nearestTrackPixel: nearestTrackPixel,
  trackDirection: trackDirection,
  stationTrackDot: stationTrackDot,
  journey: function (req, pattern, names, selected, key) {
    req.tracking = 1;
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

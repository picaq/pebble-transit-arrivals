var data = require("./transitMapData");
var tiles = require("./mapTile");
var shortName = require("./transitMap").shortName;
var completion = require("./journeyCompletion");
var current;

function distance(a, b) {
  var dx = a[0] - b[0], dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy) * 1.11;
}

function project(route, point, i) {
  var a = route.shape[i], b = route.shape[i + 1];
  var dx = b[0] - a[0], dy = b[1] - a[1];
  var t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
  t = Math.max(0, Math.min(1, t));
  var pathPoint = [a[0] + t * dx, a[1] + t * dy];
  return { along: route.meters[i] + t * (route.meters[i + 1] - route.meters[i]),
    off: distance(point, pathPoint), pathPoint: pathPoint, heading: [dx, dy] };
}

function orderedStopGeometry(route, segments) {
  var raw = [], previous = -Infinity, broken = {};
  for (var i = 0; i < route.stops.length; i++) {
    var hit = project(route, route.stops[i], segments[i]);
    raw.push(hit);
    if (hit.along < previous) broken[segments[i]] = 1;
    previous = hit.along;
  }
  if (!Object.keys(broken).length) return null;

  var far = false;
  for (var j = 0; j < route.stops.length; j++) {
    if (broken[segments[j]] && raw[j].off > 200) far = true;
  }

  var shape, points = [];
  if (far) {
    shape = route.stops.slice();
    for (var k = 0; k < shape.length; k++) points[k] = k;
  } else {
    shape = [route.shape[0]];
    var stopIndex = 0;
    for (var segment = 0; segment < route.shape.length - 1; segment++) {
      while (stopIndex < route.stops.length && segments[stopIndex] === segment) {
        var stop = route.stops[stopIndex];
        if (shape[shape.length - 1][0] !== stop[0] || shape[shape.length - 1][1] !== stop[1]) shape.push(stop);
        points[stopIndex] = shape.length - 1;
        stopIndex++;
      }
      shape.push(route.shape[segment + 1]);
    }
  }
  route.shape = shape;
  route.pattern[5] = shape;
  route.meters = [0];
  for (var n = 1; n < shape.length; n++) {
    route.meters.push(route.meters[n - 1] + distance(shape[n - 1], shape[n]));
  }
  return points.map(function (index) { return route.meters[index]; });
}

function start(req, key, now) {
  var set = data[req.a], pattern = set && set.patterns[req.pattern];
  if (!pattern || String(pattern[0]).replace(/[^a-z0-9]/gi, "").toLowerCase() !== String(req.l).replace(/[^a-z0-9]/gi, "").toLowerCase()) {
    throw new Error("Unknown route");
  }
  var codes = pattern[4].split(","), origin = codes.indexOf(String(req.c));
  var shape = tiles.unpack(pattern[5]), stops = tiles.unpack(pattern[6]);
  var segments = [];
  tiles.orderedDirections(shape, stops, segments);
  if (origin < 0 || segments.length !== codes.length) throw new Error("Unknown boarding stop");
  var route = { key: key, started: now, pattern: pattern.slice(), shape: shape, stops: stops, names: set.names,
    origin: origin, selected: origin, confirmed: origin, codes: codes, meters: [0] };
  route.pattern[5] = shape;
  route.pattern[6] = stops;
  for (var i = 1; i < shape.length; i++) {
    route.meters.push(route.meters[i - 1] + distance(shape[i - 1], shape[i]));
  }
  route.calls = orderedStopGeometry(route, segments) || stops.map(function (stop, index) {
    return project(route, stop, segments[index]).along;
  });
  var lastGps = Number(req.lastGps);
  if (isFinite(lastGps) && Math.floor(lastGps) === lastGps && lastGps >= origin && lastGps < codes.length) {
    route.confirmed = lastGps;
    route.selected = lastGps;
  }
  route.along = route.calls[route.confirmed];
  var lastGpsAt = Number(req.lastGpsAt), lastGpsAlong = Number(req.lastGpsAlong);
  if (route.confirmed === lastGps && isFinite(lastGpsAt) && lastGpsAt > 0 &&
      lastGpsAt <= now + 30000 && now - lastGpsAt <= 6 * 60 * 60000 &&
      isFinite(lastGpsAlong) && lastGpsAlong >= route.calls[route.confirmed] - 150 &&
      lastGpsAlong <= route.calls[route.calls.length - 1] + 150) {
    route.ts = lastGpsAt;
    route.along = Math.max(route.along, Math.min(lastGpsAlong, route.calls[route.calls.length - 1]));
    route.samples = [{ ts: lastGpsAt, along: route.along }];
  }
  return route;
}

function locate(route, fix, now) {
  if (!fix || fix.accuracy == null || !(fix.accuracy >= 0 && fix.accuracy <= 80) ||
      !(now - fix.ts >= -30000 && now - fix.ts <= 60000) ||
      !isFinite(fix.lat) || !isFinite(fix.lon) || fix.ts < route.ts) return null;
  var point = [fix.lon * 79000, -fix.lat * 100000];
  var best, score = Infinity;
  var limit = route.ts === undefined ? 600 + Math.max(0, fix.ts - route.started) * 0.035 : 100 + 0.035 * (fix.ts - route.ts);
  for (var i = 0; i < route.shape.length - 1; i++) {
    var hit = project(route, point, i);
    var delta = hit.along - route.along;
    if (delta < -100 || delta > limit) continue;
    var cost = hit.off + Math.abs(delta) * 0.035;
    if (cost < score) { score = cost; best = hit; }
  }
  if (!best || best.off > 1000) return null;
  best.point = point;
  best.detour = best.off > Math.max(100, fix.accuracy * 2);
  if (best.detour) {
    best.heading = [0, 0];
    if (fix.speed > 1.5 && fix.heading != null && fix.heading >= 0 && fix.heading < 360) {
      var angle = fix.heading * Math.PI / 180;
      best.heading = [Math.sin(angle), -Math.cos(angle)];
    }
    return best;
  }
  if (!route.samples || fix.ts - route.ts > 90000) route.samples = [];
  route.ts = fix.ts;
  route.along = Math.max(route.along, best.along);
  var samples = route.samples;
  if (!samples.length || fix.ts > samples[samples.length - 1].ts) {
    samples.push({ ts: fix.ts, along: route.along });
    while (samples.length > 12 || fix.ts - samples[0].ts > 240000) samples.shift();
  }
  while (route.selected + 1 < route.calls.length) {
    var currentStop = route.selected, nextStop = currentStop + 1;
    var currentAlong = Math.abs(best.along - route.calls[currentStop]);
    var currentDistance = distance(best.point, route.stops[currentStop]);
    var nextAlong = Math.abs(best.along - route.calls[nextStop]);
    var nextDistance = distance(best.point, route.stops[nextStop]);
    var currentAt = currentAlong <= 65 && currentDistance <= 85;
    var nextAt = nextAlong <= 65 && nextDistance <= 85;
    var currentScore = currentAlong + currentDistance;
    var nextScore = nextAlong + nextDistance;
    var passed = route.along > route.calls[route.selected] + Math.max(45, fix.accuracy) &&
      currentDistance > 85;
    if (currentAt && (!nextAt || currentScore <= nextScore)) {
      break;
    }
    if (nextAt) {
      if (best.along >= route.calls[currentStop]) route.confirmed = Math.max(route.confirmed, currentStop);
      route.selected = nextStop;
    }
    else if (passed) {
      route.confirmed = currentStop;
      route.selected = nextStop;
    }
    else break;
  }
  if (best.along >= route.calls[route.selected] &&
      best.along - route.calls[route.selected] <= 65 &&
      distance(best.point, route.stops[route.selected]) <= 85) {
    route.confirmed = Math.max(route.confirmed, route.selected);
  }
  return best;
}

function estimatedMinutes(route, target) {
  var samples = route.samples;
  if (!samples || samples.length < 3) return null;
  var elapsed = route.ts - samples[0].ts;
  var moved = route.along - samples[0].along;
  var remaining = route.calls[target] - route.along;
  if (elapsed < 60000 || moved < 200 || remaining <= 0 ||
      moved > elapsed * 0.03 || moved < elapsed * 0.001 ||
      route.along - samples[samples.length - 3].along < 40) return null;
  return Math.ceil(remaining * elapsed / (moved * 60000));
}

function destinationMinimum(route, gps, selected) {
  var last = route.calls.length - 1;
  var minimum = Math.max(selected, route.confirmed + 1);
  if (gps && !gps.detour) {
    while (minimum < last && route.along >= route.calls[minimum]) minimum++;
  }
  return Math.min(last, Math.max(route.origin, minimum));
}

function freshFix(fix, now) {
  return !!(fix && fix.accuracy != null && fix.accuracy >= 0 && fix.accuracy <= 80 &&
    now - fix.ts >= -30000 && now - fix.ts <= 60000 &&
    isFinite(fix.lat) && isFinite(fix.lon));
}

function distanceFromRoute(route, fix) {
  var point = [fix.lon * 79000, -fix.lat * 100000], best = Infinity;
  for (var i = 0; i < route.shape.length - 1; i++) {
    var hit = project(route, point, i);
    if (hit.off < best) best = hit.off;
  }
  return best;
}

function frame(req, fix, now) {
  var key = [req.a, req.pattern, req.l, req.c, req.at].join(":");
  if (!current || key !== current.key || req.lastGps === undefined) current = start(req, key, now);
  var route = current, gps = locate(route, fix, now);
  var last = route.codes.length - 1, selected = route.selected;
  if (req.pick && !req.track) selected = route.origin;
  var pickMinimum = req.pick && !req.track ? Math.min(last, route.origin + 1) : destinationMinimum(route, gps, selected);
  if (req.pick === -1) req.pick = pickMinimum + 1;
  var pick = req.pick ? Math.min(last, Math.max(pickMinimum, req.pick - 1)) : selected;
  var target = req.d >= route.origin && req.d <= last ? req.d : selected;
  function name(i) { return shortName(route.names[route.codes[i]] || route.codes[i]); }
  var onRoute = gps && !gps.detour;
  var at = onRoute && Math.abs(gps.along - route.calls[selected]) <= 65 &&
    distance(gps.point, route.stops[selected]) <= 85;
  var destinationArrived = !req.pick && req.d !== undefined && req.d >= route.origin &&
    req.d <= last && at && selected === target;
  var currentFix = freshFix(fix, now);
  var routeDistance = currentFix ? distanceFromRoute(route, fix) : 0;
  var outsideRoute = !!(currentFix && routeDistance > Math.max(250, fix.accuracy * 3 + 120));
  var completionState = completion.update(req, now, destinationArrived, currentFix, outsideRoute,
    "bus:" + key + ":" + target);
  var alert = 0;
  if (!req.pick && onRoute && req.d === target && target >= selected && target > route.origin) {
    if (target === selected && at) alert = 2;
    else if (route.calls[target] - gps.along <= 300 && gps.along < route.calls[target]) alert = 1;
  }
  var eta = onRoute && req.d !== undefined && estimatedMinutes(route, target);
  var remaining = target - selected + (at ? 0 : 1);
  var footer = req.pick ? "Select: " + name(pick) : target < selected ? "Passed " + name(target) :
    !gps ? "Waiting for GPS" : gps.detour ? "Off route" :
    at && target === selected ? "At " + name(target) :
    eta ? "Est " + eta + "m " + name(target) :
    req.d === undefined ? "Next " + name(selected) : remaining + (remaining === 1 ? " stop to " : " stops to ") + name(target);
  var pattern = route.pattern.slice();
  if (gps) { pattern[7] = gps.detour ? gps.point : gps.pathPoint; pattern[8] = gps.heading; }
  else pattern[8] = [0, 0];
  var tileKey = ["bus", key, selected, pattern[7], pattern[8]].join(":");
  return function (layer) {
    var response;
    if (req.geo && !req.pick) {
      response = tiles.journey({ a: req.a, p: selected + 1, layer: layer }, pattern, route.names, selected, tileKey);
    } else {
      var startIndex = req.pick ? Math.max(0, pick - 5) : req.o === undefined ? Math.max(0, pick - 1) :
        Math.max(0, Math.min(last, req.o));
      response = { type: "map", a: req.a, title: (pattern[0] + " · " + pattern[1]).slice(0, 25),
        start: startIndex, total: last + 1, rows: route.codes.slice(startIndex, startIndex + 10)
          .map(function (_, i) { return name(startIndex + i); }) };
    }
    if (req.pick) response.current = selected;
    response.origin = route.origin;
    response.selected = pick;
    response.footer = footer.slice(0, 25);
    response.tracking = 1;
    response.lastGps = route.confirmed;
    if (route.ts !== undefined) {
      response.lastGpsAt = route.ts;
      response.lastGpsAlong = route.along;
    }
    if (alert > (req.alert || 0)) response.alert = alert;
    if (completionState.done) response.done = 1;
    return response;
  };
}

module.exports = { frame: frame };

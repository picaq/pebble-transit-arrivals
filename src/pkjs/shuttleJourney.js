var maps = require("./transitMap");
var tiles = require("./mapTile");
var completion = require("./journeyCompletion");
var commute = require("./transitCommute");
var MINUTE = 60000;
var current;

function distance(a, b) {
  var x = a[0] - b[0], y = a[1] - b[1];
  return Math.sqrt(x * x + y * y) * 1.11;
}

function pathDistance(point, shape) {
  var best = Infinity;
  for (var i = 1; i < shape.length; i++) {
    var a = shape[i - 1], b = shape[i];
    var x = b[0] - a[0], y = b[1] - a[1];
    var t = ((point[0] - a[0]) * x + (point[1] - a[1]) * y) / (x * x + y * y || 1);
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, distance(point, [a[0] + t * x, a[1] + t * y]));
  }
  return best;
}

function start(req, trip, key) {
  var day = new Date(Number(req.scheduledAt || req.at));
  day.setHours(0, 0, 0, 0);
  var calls = trip.run.calls.map(function (call) {
    return { code: String(call.stop[0]), name: maps.shortName(call.stop[1]),
      when: day.getTime() + call.minute * MINUTE };
  });
  var geometry = maps.shuttleGeometry(trip.agency, trip.pattern);
  var pattern = geometry.pattern.slice();
  if (typeof pattern[5] === "string") pattern[5] = tiles.unpack(pattern[5]);
  var delay = req.s ? 0 : req.at - calls[trip.index].when;
  var confirmed = req.lastGps === undefined ? trip.index - 1 : req.lastGps;
  return { key: key, calls: calls, pattern: pattern, names: geometry.names,
    confirmed: confirmed, departed: confirmed > trip.index,
    delay: Math.abs(delay) <= 20 * MINUTE ? delay : 0, predictions: {} };
}

function refreshPrediction(session, trip, index, now) {
  var call = session.calls[index];
  if (session.pending || now - session.queried < 25000 ||
      call.when + session.delay - now > 30 * MINUTE) return;
  session.pending = true;
  session.queried = now;
  commute.journeyPredictions(trip.agency, call.code, function (err, rows) {
    session.pending = false;
    if (err) return;
    var best = null, diff = 10 * MINUTE;
    rows.forEach(function (row) {
      if (row.s || row.line !== trip.run.line) return;
      var delta = Math.abs(row.when - call.when - session.delay);
      if (delta < diff) { best = row; diff = delta; }
    });
    session.predictions[index] = best && { when: best.when, ts: Date.now() };
  });
}

function position(session, fix, now) {
  if (!fix || fix.accuracy == null || !(fix.accuracy >= 0 && fix.accuracy <= 80) ||
      !(now - fix.ts >= -30000 && now - fix.ts <= 60000) ||
      !isFinite(fix.lat) || !isFinite(fix.lon)) return null;
  var point = [fix.lon * 79000, -fix.lat * 100000];
  var off = pathDistance(point, session.pattern[5]);
  if (off > 2200) return null;
  var prev = session.fix;
  var heading;
  if (fix.speed > 1.5 && fix.heading != null && fix.heading >= 0 && fix.heading < 360) {
    var angle = fix.heading * Math.PI / 180;
    heading = [Math.sin(angle), -Math.cos(angle)];
  } else if (prev && fix.ts > prev.ts && fix.ts - prev.ts < 90000 &&
      distance(point, prev.point) > Math.max(35, fix.accuracy + prev.accuracy)) {
    heading = [point[0] - prev.point[0], point[1] - prev.point[1]];
  } else if (prev && fix.ts === prev.ts) heading = prev.heading;
  session.fix = { point: point, heading: heading, accuracy: fix.accuracy, ts: fix.ts,
    off: off, detour: off > Math.max(100, fix.accuracy * 2) };
  return session.fix;
}

function prediction(session, index, now) {
  var live = session.predictions[index];
  return live && now - live.ts <= 90000 && live.when >= now - MINUTE ? live : null;
}

function progress(session, origin, gps, now) {
  var calls = session.calls, points = session.pattern[6], last = calls.length - 1;
  var due = function (i) {
    var live = prediction(session, i, now);
    return live ? live.when : calls[i].when + session.delay;
  };
  var selected = Math.max(origin, Math.min(last, session.confirmed + 1));
  if (session.next !== undefined) selected = Math.max(selected, session.next);
  if (!gps) {
    while (selected < last && due(selected) < now - 30000) selected++;
    return { selected: selected };
  }
  var at = -1, nearest = 85;
  for (var i = Math.max(origin, session.confirmed); i <= last; i++) {
    if (i === origin && session.departed) continue;
    if (i > origin && due(i) > now + 2 * MINUTE) break;
    if (i === last && calls[i].code === calls[origin].code && i !== origin && !session.departed) continue;
    var meters = distance(gps.point, points[i]);
    if (meters < nearest) { nearest = meters; at = i; }
  }
  if (at >= origin) {
    if (at > session.confirmed && now >= due(at) - 2 * MINUTE) {
      session.confirmed = at;
      if (at > origin) {
        session.departed = true;
        session.delay = now - calls[at].when;
      }
    }
    session.next = at;
    return { selected: at, at: session.confirmed === at };
  }
  if (!session.departed && session.confirmed === origin && now >= due(origin) - 30000 &&
      distance(gps.point, points[origin]) > 150) {
    session.departed = true;
    session.delay = Math.max(session.delay, now - calls[origin].when - 30000);
  }
  if (!session.departed && session.confirmed === origin) return { selected: origin };
  if (session.departed) selected = Math.max(selected, Math.min(last, origin + 1));
  if (!gps.detour) {
    while (selected < last && due(selected) < now - 90000 &&
        distance(gps.point, points[selected + 1]) < distance(gps.point, points[selected])) selected++;
  }
  session.next = selected;
  return { selected: selected };
}

function freshFix(fix, now) {
  return !!(fix && fix.accuracy != null && fix.accuracy >= 0 && fix.accuracy <= 80 &&
    now - fix.ts >= -30000 && now - fix.ts <= 60000 &&
    isFinite(fix.lat) && isFinite(fix.lon));
}

function frame(req, fix, now) {
  var trip = maps.shuttleTrip(req);
  if (!trip || !isFinite(req.at)) throw new Error("No shuttle run");
  var key = [trip.agency, trip.pattern, trip.index, req.at].join(":");
  if (!current || current.key !== key || req.lastGps === undefined) current = start(req, trip, key);
  var session = current, calls = session.calls, last = calls.length - 1;
  var gps = position(session, fix, now);
  var status = progress(session, trip.index, gps, now);
  var selected = status.selected;
  if (req.pick && !req.track) selected = trip.index;
  var pickMinimum = Math.min(last, Math.max(trip.index + 1,
    req.track ? selected + (status.at ? 1 : 0) : trip.index + 1));
  if (req.pick === -1) req.pick = pickMinimum + 1;
  var pick = req.pick ? Math.min(last, Math.max(pickMinimum, req.pick - 1)) : selected;
  var target = req.d >= 0 && req.d <= last ? req.d : selected;
  var call = calls[target];
  var live = prediction(session, target, now);
  var arrived = status.at && selected === target;
  var destinationArrived = !req.pick && req.d !== undefined && req.d >= trip.index &&
    req.d <= last && status.at && selected >= req.d;
  var currentFix = freshFix(fix, now);
  var outsideDistance = currentFix ? pathDistance([fix.lon * 79000, -fix.lat * 100000], session.pattern[5]) : 0;
  var outsideRoute = !!(currentFix && outsideDistance > Math.max(250, fix.accuracy * 3 + 120));
  var completionState = completion.update(req, now, destinationArrived, currentFix, outsideRoute,
    "shuttle:" + key + ":" + target);
  if (!req.pick && !arrived && target >= selected) refreshPrediction(session, trip, target, now);
  var minutes = Math.ceil(((live ? live.when : call.when + session.delay) - now) / MINUTE);
  var source = live ? "Live" : gps && gps.detour ? "Off route" : session.delay ? "Est" : "Sched";
  var footer = source + " " + (minutes > 0 ? minutes + "m" : "Due") + " " + call.name;
  if (arrived) footer = "At " + call.name;
  if (target < trip.index || target < session.confirmed ||
      (target === session.confirmed && selected > target)) footer = "Passed " + call.name;
  if (req.pick) footer = "Select: " + calls[pick].name;
  var alert = 0;
  if (!req.pick && req.d === target && gps && !gps.detour && selected === target &&
      !(target === last && target !== trip.index && call.code === calls[trip.index].code && !session.departed)) {
    if (arrived) alert = 2;
    else if (distance(gps.point, session.pattern[6][target]) < 350 && minutes <= 3) alert = 1;
  }
  var pattern = session.pattern.slice();
  if (gps) {
    pattern[7] = gps.point;
    pattern[8] = gps.heading || (gps.detour ? [0, 0] : null);
  }
  var tileKey = ["shuttle", key, selected, pattern[7], pattern[8]].join(":");
  return function (layer) {
    var response;
    if (req.geo && !req.pick) {
      response = tiles.journey({ a: trip.agency, p: selected + 1, layer: layer },
        pattern, session.names, selected, tileKey);
    } else {
      var startIndex = req.pick ? Math.max(0, Math.min(trip.index, pick), pick - 5) : req.o === undefined ? Math.max(0, pick - 1) :
        Math.max(0, Math.min(last, req.o));
      response = { type: "map", a: trip.agency, title: trip.title, start: startIndex,
        total: calls.length, rows: calls.slice(startIndex, startIndex + 10).map(function (c) { return c.name; }) };
    }
    if (req.pick) response.current = selected;
    response.origin = trip.index;
    response.selected = pick;
    response.footer = footer.slice(0, 25);
    response.tracking = 1;
    response.lastGps = session.confirmed;
    if (alert > (req.alert || 0)) response.alert = alert;
    if (completionState.done) response.done = 1;
    return response;
  };
}

module.exports = { frame: frame };

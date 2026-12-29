/* Caltrain single-train progress. Phone-only; reads cached data and never fetches. */
var maps = require("./transitMapData");
var schedule = require("./transitSchedule");
var transit511 = require("./transit511");
var journeyData = require("./caltrainJourneyData");

var MINUTE = 60000;
var DAY = 24 * 60 * MINUTE;
var MAX_FIX_AGE = 90 * 1000;
var MAX_FIX_FUTURE = 30 * 1000;
var MAX_FIX_ACCURACY = 80;
var ARRIVAL_RADIUS_M = 380;
var BACKTRACK_TOLERANCE_M = 2500;
var MAX_TRIP_AGE = 30 * MINUTE;
var PAGE_SIZE = 10;

function numberTime(value) {
  if (typeof value === "number") return isFinite(value) ? value : NaN;
  if (value === undefined || value === null || value === "") return NaN;
  var n = Number(value);
  if (isFinite(n) && n > 100000000000) return n;
  n = Date.parse(value);
  return isFinite(n) ? n : NaN;
}

function stationName(code) {
  var raw = String((maps.CT.names || {})[String(code)] || code);
  raw = raw.replace(/ Caltrain (?:Station )?(?:Northbound|Southbound)$/i, "");
  raw = raw.replace(/\bStreet\b/gi, "St").replace(/\bAvenue\b/gi, "Ave")
    .replace(/\bBoulevard\b/gi, "Blvd").replace(/\bStation\b/gi, "Sta");
  return raw.slice(0, 25);
}

function parsePattern(trainNo) {
  var ct = maps.CT;
  var patternIndex = ct.trains[String(trainNo)];
  if (patternIndex === undefined || !ct.patterns[patternIndex]) {
    throw new Error("Unsupported Caltrain train " + trainNo);
  }
  var pattern = ct.patterns[patternIndex];
  if (pattern[1] !== "North" && pattern[1] !== "South") {
    throw new Error("Caltrain direction is missing for train " + trainNo);
  }
  return {
    pattern: pattern,
    direction: pattern[1],
    codes: pattern[4].split(",")
  };
}

function scheduleStops(route, originCode, trainNo, originWhen) {
  var from = route.codes.indexOf(String(originCode));
  if (from < 0) {
    throw new Error("Train " + trainNo + " does not stop at " + originCode);
  }
  var codes = route.codes.slice(from);
  var stops = [];
  var previous = -Infinity;
  var near = originWhen;
  for (var i = 0; i < codes.length; i++) {
    var code = codes[i];
    var when = schedule.caltrainScheduledTime(code, trainNo, near);
    if (when === null || !isFinite(when)) continue;
    // GTFS times over 24:00 belong to the prior service date. The schedule
    // helper already resolves these; this repairs a midnight tie if a future
    // feed has two equally-near service dates for one stop.
    while (stops.length && when <= previous && previous - when > 12 * 60 * MINUTE) {
      when += DAY;
    }
    if (when <= previous) continue;
    var location = journeyData.stations[code];
    if (!location) continue;
    stops.push({ code: code, name: stationName(code), m: location[2], when: when });
    previous = when;
    near = when + 8 * MINUTE;
  }
  if (!stops.length || stops[0].code !== String(originCode)) {
    throw new Error("No current schedule for train " + trainNo + " at " + originCode);
  }
  return stops;
}

function findLiveDelay(code, trainNo, scheduledAt, now) {
  var cache = transit511.cachedArrivals("CT", String(code));
  if (!cache || !Array.isArray(cache.list) || !isFinite(cache.ts) ||
      now - cache.ts < -MAX_FIX_FUTURE || now - cache.ts > 2 * MINUTE) return null;
  var best = null;
  var bestDiff = Infinity;
  for (var i = 0; i < cache.list.length; i++) {
    var item = cache.list[i];
    if (String(item.t || "") !== String(trainNo) || item.s) continue;
    var predicted = numberTime(item.when);
    if (!isFinite(predicted) || predicted < now - 2 * MINUTE ||
        predicted > now + 3 * 60 * MINUTE) continue;
    var aimed = numberTime(item.scheduledWhen || item.q);
    var diff = isFinite(aimed) ? Math.abs(aimed - scheduledAt) :
      Math.abs(predicted - scheduledAt);
    if (diff > (isFinite(aimed) ? 8 * MINUTE : 3 * 60 * MINUTE) || diff >= bestDiff) continue;
    var delay = predicted - scheduledAt;
    if (Math.abs(delay) > 90 * MINUTE) continue;
    best = { delay: delay, ts: cache.ts };
    bestDiff = diff;
  }
  return best;
}

function projectFix(fix, now) {
  if (!fix || !isFinite(fix.lat) || !isFinite(fix.lon) ||
      fix.lat < -90 || fix.lat > 90 || fix.lon < -180 || fix.lon > 180) {
    return { ok: false, reason: fix ? "coarse" : "none" };
  }
  var ts = Number(fix.ts);
  var accuracy = Number(fix.accuracy);
  if (!isFinite(ts) || now - ts > MAX_FIX_AGE || ts - now > MAX_FIX_FUTURE) {
    return { ok: false, reason: "stale" };
  }
  if (!isFinite(accuracy) || accuracy <= 0 || accuracy > MAX_FIX_ACCURACY) {
    return { ok: false, reason: "coarse" };
  }

  var path = journeyData.corridor;
  var lat0 = fix.lat * Math.PI / 180;
  var scaleX = 111195 * Math.cos(lat0);
  var scaleY = 111195;
  var px = fix.lon * scaleX;
  var py = fix.lat * scaleY;
  var bestDistance = Infinity;
  var bestM = 0;
  for (var i = 1; i < path.length; i++) {
    var a = path[i - 1];
    var b = path[i];
    var ax = a[1] * scaleX, ay = a[0] * scaleY;
    var bx = b[1] * scaleX, by = b[0] * scaleY;
    var dx = bx - ax, dy = by - ay;
    var length2 = dx * dx + dy * dy;
    var t = length2 ? ((px - ax) * dx + (py - ay) * dy) / length2 : 0;
    t = Math.max(0, Math.min(1, t));
    var x = ax + t * dx, y = ay + t * dy;
    var distance = Math.sqrt((px - x) * (px - x) + (py - y) * (py - y));
    if (distance < bestDistance) {
      bestDistance = distance;
      bestM = a[2] + t * (b[2] - a[2]);
    }
  }
  var maxDistance = Math.min(460, Math.max(220, accuracy * 3 + 120));
  if (bestDistance > maxDistance) return { ok: false, reason: "offroute", distance: bestDistance };
  return { ok: true, m: bestM, distance: bestDistance, ts: ts };
}

function directionIndex(stops, m, direction) {
  var sign = direction === "South" ? 1 : -1;
  for (var i = 0; i < stops.length; i++) {
    var ahead = (stops[i].m - m) * sign;
    if (ahead >= -ARRIVAL_RADIUS_M) {
      return {
        index: i,
        at: Math.abs(ahead) <= ARRIVAL_RADIUS_M,
        beforeOrigin: i === 0 && ahead > ARRIVAL_RADIUS_M,
        terminal: i === stops.length - 1 && Math.abs(ahead) <= ARRIVAL_RADIUS_M
      };
    }
  }
  return { index: stops.length - 1, at: true, terminal: true };
}

function scheduleIndex(stops, now, delay) {
  for (var i = 0; i < stops.length; i++) {
    var when = stops[i].when + delay;
    if (when >= now - 90 * 1000) {
      return {
        index: i,
        at: Math.abs(when - now) <= 90 * 1000,
        terminal: i === stops.length - 1 && when <= now + 90 * 1000
      };
    }
  }
  return { index: stops.length - 1, at: true, terminal: true };
}

function etaLabel(when, now) {
  var minutes = Math.ceil((when - now) / MINUTE);
  if (minutes <= 0) return "Due";
  return minutes === 1 ? "1m" : minutes + "m";
}

function footerFor(source, state, stop, now, fixReason, delayed) {
  var unavailable = source === "gps" ? "" :
    (fixReason === "stale" ? "GPS stale" :
      (fixReason === "offroute" ? "GPS off" :
        (fixReason === "coarse" ? "GPS?" :
          (fixReason === "reversed" ? "GPS reset" : ""))));
  if (state === "terminal") {
    if (source === "gps") return "GPS · Terminal";
    return unavailable ? unavailable + " · Terminal" : "Terminal forecast";
  }
  if (state === "boarding") {
    var wait = stop.when + (delayed || 0) - now;
    var waitText = wait > 90 * 1000 ? " " + etaLabel(stop.when + (delayed || 0), now) : "";
    return (source === "gps" ? "GPS · Boarding" :
      (unavailable ? unavailable + " · Board" :
        (source === "live" ? "Live · Boarding" : "Schedule · Board"))) + waitText;
  }
  if (state === "at") return source === "gps" ? "GPS · At station" :
    (unavailable ? unavailable + " · At station" :
      (source === "live" ? "Live · At station" : "Schedule · At station"));
  var eta = etaLabel(stop.when + (delayed || 0), now);
  var label = source === "gps" ? "GPS · ETA " + eta :
    (unavailable ? unavailable + " · ETA " + eta :
      (delayed ? "Live · ETA " + eta : "Schedule · ETA " + eta));
  return label.slice(0, 24);
}

function getJourney(req, fix, now) {
  req = req || {};
  now = isFinite(Number(now)) ? Number(now) : Date.now();
  var originCode = String(req.c || "");
  var trainNo = String(req.t || "");
  if (!originCode || !trainNo) throw new Error("Caltrain journey needs a stop and train number");

  var route = parsePattern(trainNo);
  var anchor = numberTime(req.scheduledAt);
  if (!isFinite(anchor)) anchor = numberTime(req.at);
  if (!isFinite(anchor)) throw new Error("Caltrain journey needs the selected arrival time");
  var originWhen = schedule.caltrainScheduledTime(originCode, trainNo, anchor);
  if (originWhen === null || !isFinite(originWhen)) {
    throw new Error("No current schedule for train " + trainNo + " at " + originCode);
  }
  var stops = scheduleStops(route, originCode, trainNo, originWhen);
  var finalWhen = stops[stops.length - 1].when;
  if (now > finalWhen + MAX_TRIP_AGE) {
    throw new Error("Caltrain trip " + trainNo + " has already ended");
  }

  var live = findLiveDelay(originCode, trainNo, originWhen, now);
  for (var i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i].when - now) > 90 * MINUTE) continue;
    var candidate = findLiveDelay(stops[i].code, trainNo, stops[i].when, now);
    if (candidate && (!live || candidate.ts > live.ts)) live = candidate;
  }
  var delay = live ? live.delay : 0;
  var scheduled = scheduleIndex(stops, now, delay);
  var projected = projectFix(fix, now);
  var selected = scheduled.index;
  var source = live ? "live" : "schedule";
  var state = scheduled.terminal && stops.length > 1 ? "terminal-forecast" :
    (scheduled.index === 0 && scheduled.at ? "boarding" : (scheduled.at ? "at" : "enroute"));
  var fixReason = projected.reason;
  var lastGps;

  if (projected.ok) {
    var gps = directionIndex(stops, projected.m, route.direction);
    var previousGps = Number(req.lastGps);
    if (isFinite(previousGps) && previousGps >= 0 && previousGps < stops.length &&
        gps.index < previousGps) {
      var backtrack = Math.abs(stops[previousGps].m - stops[gps.index].m);
      if (backtrack <= BACKTRACK_TOLERANCE_M) {
        gps.index = previousGps;
        gps.at = false;
        gps.terminal = previousGps === stops.length - 1;
        gps.held = true;
      } else {
        // A large reversal is more likely a new/off-trip position than GPS
        // jitter. Fall back to the independent schedule forecast this cycle.
        projected.ok = false;
        projected.reason = "reversed";
        fixReason = "reversed";
      }
    }
    if (projected.ok) {
      selected = gps.index;
      source = "gps";
      lastGps = selected;
      if (gps.terminal) state = "terminal";
      else if (gps.index === 0 && (gps.beforeOrigin || gps.at)) state = "boarding";
      else if (gps.at) state = "at";
      else state = gps.held ? "uncertain" : "enroute";
    }
  }

  var pageStart = req.o === undefined ? Math.max(0, selected - 1) :
    Math.max(0, Math.floor(Number(req.o) || 0));
  pageStart = Math.min(pageStart, Math.max(0, stops.length - 1));
  var rows = [];
  for (var i = pageStart; i < stops.length && rows.length < PAGE_SIZE; i++) rows.push(stops[i].name);
  var title = trainNo + " · " + route.pattern[0] + " " + route.direction.charAt(0);
  var footerState = state === "terminal-forecast" ? "terminal" : state;
  var footer = footerFor(source, footerState, stops[selected], now,
    fixReason, live ? delay : 0);
  if (state === "uncertain") footer = "GPS · Progress held";
  var destination = req.pick ? req.pick - 1 : Number(req.d);
  if (destination >= 0 && destination < stops.length) {
    var target = stops[destination];
    var targetLive = findLiveDelay(target.code, trainNo, target.when, now);
    var predicted = target.when + (targetLive ? targetLive.delay : delay);
    if (source === "gps" && !targetLive && selected > 0 && selected <= destination && state !== "boarding") {
      var previous = stops[selected - 1], next = stops[selected];
      var fraction = Math.max(0, Math.min(1, (projected.m - previous.m) / (next.m - previous.m || 1)));
      var scheduledProgress = previous.when + fraction * (next.when - previous.when);
      predicted = now + Math.max(0, target.when - scheduledProgress);
    }
    footer = (req.pick ? "Select: " + target.name : (targetLive ? "Live " : source === "gps" ? "GPS " : "Sched ") + etaLabel(predicted, now) + " " + target.name);
    if (selected >= destination && source === "gps" && (selected > destination || state === "at" || state === "terminal")) footer = "Arrived: " + target.name;
  }
  if (req.pick) {
    destination = Math.max(0, Math.min(stops.length - 1, destination));
    footer = "Select: " + stops[destination].name;
    pageStart = Math.max(0, destination - 1);
    rows = stops.slice(pageStart, pageStart + PAGE_SIZE).map(function (stop) { return stop.name; });
  }
  var response = {
    type: "map", a: "CT", title: title.slice(0, 25),
    start: pageStart, total: stops.length, selected: req.pick ? destination : selected,
    rows: rows, footer: footer.slice(0, 24), tracking: 1,
    nextCode: stops[selected].code,
    nextWhen: stops[selected].when + delay,
    progress: {
      source: source,
      state: state,
      delay: live ? Math.round(delay / MINUTE) : 0
    }
  };
  if (!projected.ok && fix) {
    response.progress.uncertain = 1;
    response.progress.fix = fixReason;
  }
  if (req.s) response.progress.scheduleOnly = 1;
  if (lastGps !== undefined) response.lastGps = lastGps;
  if (state === "terminal") {
    response.done = 1;
    delete response.nextCode;
  }
  if (!req.pick && req.d !== undefined && source === "gps") {
    var arrived = selected > destination || (selected === destination && (state === "at" || state === "terminal"));
    var alert = arrived ? 2 : selected === destination && state === "enroute" ? 1 : 0;
    if (alert > (req.alert || 0)) response.alert = alert;
  }
  if (req.geo && !req.pick) {
    function point(location) { return [location[1] * 79000, -location[0] * 100000]; }
    var names = {};
    var coordinates = stops.map(function (stop) { names[stop.code] = stop.name; return point(journeyData.stations[stop.code]); });
    var path = journeyData.corridor.map(point);
    var position, heading;
    if (source === "gps" && state !== "uncertain") {
      for (var i = 1; i < journeyData.corridor.length; i++) {
        var a = journeyData.corridor[i - 1], b = journeyData.corridor[i];
        if (projected.m > b[2]) continue;
        var f = Math.max(0, Math.min(1, (projected.m - a[2]) / (b[2] - a[2] || 1)));
        position = point([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
        var pa = point(a), pb = point(b), sign = route.direction === "South" ? 1 : -1;
        heading = [sign * (pb[0] - pa[0]), sign * (pb[1] - pa[1])];
        if (!heading[0] && !heading[1]) heading = undefined;
        break;
      }
    }
    var pattern = [trainNo, route.direction, "", 0, stops.map(function (stop) { return stop.code; }).join(","), path, coordinates, position, heading];
    var tile = require("./mapTile").journey({ a: "CT", p: selected + 1, layer: req.layer }, pattern, names, selected,
      ["journey", trainNo, originCode, selected, position && position.join(",")].join(":"));
    tile.footer = response.footer;
    tile.tracking = 1;
    tile.selected = selected;
    tile.lastGps = response.lastGps;
    tile.done = response.done;
    tile.alert = response.alert;
    tile.nextCode = response.nextCode;
    tile.nextWhen = response.nextWhen;
    return tile;
  }
  return response;
}

module.exports = { getJourney: getJourney };

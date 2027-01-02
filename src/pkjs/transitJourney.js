/* Caltrain single-train progress. Phone-only; reads cached data and never fetches. */
var maps = require("./transitMapData");
var schedule = require("./transitSchedule");
var transit511 = require("./transit511");
var journeyData = require("./caltrainJourneyData");
var bartData = require("./bartJourneyData");
var completion = require("./journeyCompletion");
var displayNames = require("./displayNames");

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

function confirmedDestinationArrival(source, selected, destination, atDestination) {
  return source === "gps" && destination >= 0 && selected >= destination &&
    (selected > destination || atDestination);
}

function stationName(code) {
  var raw = String((maps.CT.names || {})[String(code)] || code);
  var aliases = [];
  var caltrain = /^(.*) Caltrain (?:Station )?(Northbound|Southbound)$/i.exec(raw);
  if (caltrain) {
    aliases.push(caltrain[1] + " Caltrain " + caltrain[2]);
    aliases.push(caltrain[1] + " " + caltrain[2]);
  }
  return displayNames.fitName(raw, { width: 167, bold: true, maxBytes: 25, aliases: aliases });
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

function visualCodes(route, originCode) {
  var directionName = route.direction === "North" ? "Northbound" : "Southbound";
  var sign = route.direction === "South" ? 1 : -1;
  var origin = journeyData.stations[String(originCode)];
  var terminalCode = route.codes[route.codes.length - 1];
  var terminal = journeyData.stations[terminalCode];
  if (!origin || !terminal) return route.codes.slice(route.codes.indexOf(String(originCode)));
  var low = Math.min(origin[2], terminal[2]);
  var high = Math.max(origin[2], terminal[2]);
  var result = [];
  Object.keys(maps.CT.names).forEach(function (code) {
    var name = String(maps.CT.names[code] || "");
    var location = journeyData.stations[code];
    if (!location || name.indexOf("Caltrain " + directionName) < 0 ||
        location[2] < low - 100 || location[2] > high + 100) return;
    result.push({ code: code, m: location[2] });
  });
  result.sort(function (a, b) { return sign * (a.m - b.m); });
  var codes = result.map(function (item) { return item.code; });
  var from = codes.indexOf(String(originCode));
  var to = codes.indexOf(terminalCode);
  if (from < 0 || to < from) return route.codes.slice(route.codes.indexOf(String(originCode)));
  return codes.slice(from, to + 1);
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

function destinationFooter(target, source, eta) {
  return (source === "gps" ? "GPS " : source === "live" ? "Live " : "Sched ") +
    eta + " " + target.name;
}

function arrivedFooter(stop) {
  return "Arrived: " + stop.name;
}

function mapJourneyResponse(agency, title, start, total, selected, rows, footer,
                            source, state, delay, nextCode, nextWhen) {
  return {
    type: "map", a: agency, title: title.slice(0, 25),
    start: start, total: total, selected: selected, rows: rows,
    footer: footer.slice(0, 24), tracking: 1,
    nextCode: nextCode, nextWhen: nextWhen,
    progress: { source: source, state: state, delay: delay }
  };
}

function upgradedAlert(previous, level) {
  return level > (Number(previous) || 0) ? level : 0;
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
  var destinationIndex = req.d === undefined ? -1 : Number(req.d);
  var tripIdentity = ["CT", trainNo, originCode, Math.round(anchor), destinationIndex].join(":");
  var projected = projectFix(fix, now);
  var resumedAtDestination = false;
  if (req.track && destinationIndex >= 0 && destinationIndex < stops.length &&
      Math.floor(destinationIndex) === destinationIndex && projected.ok) {
    var resumedGps = directionIndex(stops, projected.m, route.direction);
    resumedAtDestination = confirmedDestinationArrival("gps", resumedGps.index,
      destinationIndex, resumedGps.at);
  }
  var sessionStarted = numberTime(req.session);
  var establishedSession = req.track && isFinite(sessionStarted) &&
    sessionStarted <= finalWhen + MAX_TRIP_AGE;
  if (now > finalWhen + MAX_TRIP_AGE && !establishedSession &&
      !completion.arrivalTime(req, tripIdentity, now) && !resumedAtDestination) {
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

  var visual = visualCodes(route, originCode);
  var visualIndex = visual.indexOf(stops[selected].code);
  if (visualIndex < 0) {
    visual = stops.map(function (stop) { return stop.code; });
    visualIndex = selected;
  }
  var served = {};
  route.codes.forEach(function (code) { served[code] = 1; });
  var visualStart = req.o === undefined ? Math.max(0, visualIndex - 1) :
    Math.max(0, Math.floor(Number(req.o) || 0));
  visualStart = Math.min(visualStart, Math.max(0, visual.length - 1));
  var visualRows = [];
  var skipMask = 0;
  for (var vi = visualStart; vi < visual.length && visualRows.length < PAGE_SIZE; vi++) {
    visualRows.push(stationName(visual[vi]));
    if (!served[visual[vi]]) skipMask |= 1 << (visualRows.length - 1);
  }
  var pageStart = Math.max(0, selected - 1);
  var rows = [];
  for (var i = pageStart; i < stops.length && rows.length < PAGE_SIZE; i++) rows.push(stops[i].name);
  var title = trainNo + " · " + route.pattern[0] + " " + route.direction.charAt(0);
  var footerState = state === "terminal-forecast" ? "terminal" : state;
  var footer = footerFor(source, footerState, stops[selected], now,
    fixReason, live ? delay : 0);
  if (state === "uncertain") footer = "GPS · Progress held";
  if (req.pick && !req.track) selected = 0;
  var pickMinimum = Math.min(1, stops.length - 1);
  if (req.pick && req.track) {
    // GPS marks a station reached inside the arrival radius, before the
    // projected position necessarily crosses its center. Start after it.
    pickMinimum = Math.max(pickMinimum, Math.min(stops.length - 1,
      selected + (source === "gps" && state === "at" ? 1 : 0)));
    var priorGps = Number(req.lastGps);
    var gpsFloor = source !== "gps" && req.lastGps !== undefined && req.lastGps !== null &&
      isFinite(priorGps) && priorGps >= 0 &&
      priorGps < stops.length && Math.floor(priorGps) === priorGps ? priorGps : -1;
    if (gpsFloor >= 0) pickMinimum = Math.max(pickMinimum, gpsFloor);
    var sign = route.direction === "South" ? 1 : -1;
    while (pickMinimum < stops.length - 1 && (source === "gps"
      ? (stops[pickMinimum].m - projected.m) * sign <= 0
      : (pickMinimum !== gpsFloor && stops[pickMinimum].when + delay <= now))) pickMinimum++;
  }
  if (req.pick === -1) req.pick = pickMinimum + 1;
  var destination = req.pick ? Math.max(pickMinimum, req.pick - 1) : Number(req.d);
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
    footer = req.pick ? "Select: " + target.name : destinationFooter(
      target, targetLive ? "live" : source === "gps" ? "gps" : "schedule",
      etaLabel(predicted, now));
    if (selected >= destination && source === "gps" && (selected > destination || state === "at" || state === "terminal")) footer = arrivedFooter(target);
  }
  if (req.pick) {
    destination = Math.max(pickMinimum, Math.min(stops.length - 1, destination));
    footer = "Select: " + stops[destination].name;
    pageStart = Math.max(0, destination - 5);
    rows = stops.slice(pageStart, pageStart + PAGE_SIZE).map(function (stop) { return stop.name; });
  }
  var response = mapJourneyResponse("CT", title,
    req.pick ? pageStart : visualStart,
    req.pick ? stops.length : visual.length,
    req.pick ? destination : visualIndex, rows, footer, source, state,
    live ? Math.round(delay / MINUTE) : 0,
    stops[selected].code, stops[selected].when + delay);
  response.origin = req.pick ? 0 : visual.indexOf(originCode);
  if (req.pick) response.current = selected;
  else {
    if (req.d !== undefined && stops[req.d]) {
      response.destination = visual.indexOf(stops[req.d].code);
      response.previous = req.d > 0 ? visual.indexOf(stops[req.d - 1].code) : -1;
    }
    response.rows = visualRows;
    response.skip = skipMask;
    response.pickIndex = selected;
  }
  if (!projected.ok && fix) {
    response.progress.uncertain = 1;
    response.progress.fix = fixReason;
  }
  if (req.s) response.progress.scheduleOnly = 1;
  if (lastGps !== undefined) response.lastGps = lastGps;
  var destinationArrived = destinationIndex >= 0 && destinationIndex < stops.length &&
    confirmedDestinationArrival(source, selected, destinationIndex,
      state === "at" || state === "terminal");
  var outsideRoute = !projected.ok && projected.reason === "offroute" &&
    projected.distance > Math.min(460, Math.max(220, Number(fix && fix.accuracy) * 3 + 120));
  var completionState = completion.update(req, now, destinationArrived, source === "gps" || outsideRoute,
    outsideRoute, tripIdentity);
  if (completionState.done) {
    response.done = 1;
    delete response.nextCode;
  }
  if (!req.pick && req.d !== undefined && source === "gps") {
    var arrived = confirmedDestinationArrival(source, selected, destination,
      state === "at" || state === "terminal");
    var alert = arrived ? 2 : selected === destination && state === "enroute" ? 1 : 0;
    alert = upgradedAlert(req.alert, alert);
    if (alert) response.alert = alert;
  }
  if (req.geo && !req.pick) {
    function point(location) { return [location[1] * 79000, -location[0] * 100000]; }
    var names = {};
    var visualStops = visual.map(function (code) {
      var location = journeyData.stations[code];
      names[code] = stationName(code);
      return point(location);
    });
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
    var visualSkipped = visual.map(function (code) { return served[code] ? 0 : 1; });
    var pattern = [trainNo, route.direction, "", 0, visual.join(","), path, visualStops, position, heading, 0, visualSkipped];
    var tile = require("./mapTile").journey({ a: "CT", p: visualIndex + 1, layer: req.layer }, pattern, names, visualIndex,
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

function dateKey(date) {
  return String(date.getFullYear()) + (date.getMonth() < 9 ? "0" : "") + (date.getMonth() + 1) +
    (date.getDate() < 10 ? "0" : "") + date.getDate();
}

function serviceRuns(service, date) {
  var key = dateKey(date);
  var exception = service[3][key];
  if (exception !== undefined) return exception === 1;
  if (key < service[1] || key > service[2]) return false;
  return !!(service[0] & (1 << ((date.getDay() + 6) % 7)));
}

function sameDestination(a, b) {
  function clean(value) {
    return String(value || "").toLowerCase().replace(/\bn\s+(?=san\s+jose\b)/g, "north ").replace(/intl/g, "international")
      .replace(/sfo|sfia/g, "sanfranciscointernationalairport").replace(/[^a-z0-9]/g, "");
  }
  var left = clean(a);
  var right = clean(b);
  if (!left || !right) return true;
  return left === right || (left.length >= 5 && right.indexOf(left) === 0) ||
    (right.length >= 5 && left.indexOf(right) === 0);
}

function bartTripById(id) {
  var key = String(id || "");
  for (var i = 0; i < bartData.trips.length; i++) {
    if (bartData.trips[i][0] === key) return bartData.trips[i];
  }
  return null;
}

function getBartJourney(req, fix, now) {
  req = req || {};
  now = isFinite(Number(now)) ? Number(now) : Date.now();
  var origin = String(req.c || "");
  var separator = origin.lastIndexOf("-");
  var direction = separator > 0 ? origin.slice(separator + 1) : "";
  var station = separator > 0 ? origin.slice(0, separator) : origin;
  var line = String(req.l || "");
  var anchor = numberTime(req.scheduledAt);
  if (!isFinite(anchor)) anchor = numberTime(req.at);
  if (!station || !isFinite(anchor)) throw new Error("BART journey needs a station and arrival time");

  var requestedTrip = req.v === undefined ? "" : String(req.v);
  var exact = requestedTrip ? bartTripById(requestedTrip) : null;
  var baseDate = new Date(anchor);
  baseDate.setHours(0, 0, 0, 0);
  var previousDate = new Date(baseDate);
  previousDate.setDate(previousDate.getDate() - 1);
  var nextDate = new Date(baseDate);
  nextDate.setDate(nextDate.getDate() + 1);
  var dateChoices = [previousDate, baseDate, nextDate];
  var candidateTrip = exact;
  var candidateDate = null;
  var candidateIndex = -1;
  var candidateTime = NaN;

  function routeMatches(trip, codes, verifiedTripId) {
    var route = bartData.routes[trip[1]];
    if (!route || (line && route[0].toLowerCase() !== line.toLowerCase()) ||
        (direction && route[1] !== direction)) return -1;
    var terminal = codes.length && bartData.stations[codes[codes.length - 1]];
    if (!verifiedTripId && req.dest && terminal && !sameDestination(req.dest, terminal[0])) return -1;
    return codes.indexOf(station);
  }

  if (exact) {
    var exactCodes = bartData.patterns[exact[3]];
    candidateIndex = routeMatches(exact, exactCodes, true);
    if (candidateIndex < 0) exact = null;
  }
  if (exact) {
    candidateTrip = exact;
    var service = bartData.services[exact[2]];
    var closest = Infinity;
    for (var di = 0; di < dateChoices.length; di++) {
      if (!serviceRuns(service, dateChoices[di])) continue;
      var exactAt = schedule.bartServiceTime(dateChoices[di], exact[4][candidateIndex]);
      if (Math.abs(exactAt - anchor) < closest) {
        closest = Math.abs(exactAt - anchor);
        candidateDate = dateChoices[di];
        candidateTime = exactAt;
      }
    }
    if (!candidateDate || closest > 90 * MINUTE) exact = null;
  }
  if (!exact) {
    var bestDistance = Infinity;
    var secondDistance = Infinity;
    candidateTrip = null;
    for (var ti = 0; ti < bartData.trips.length; ti++) {
      var trip = bartData.trips[ti];
      var codes = bartData.patterns[trip[3]];
      var atIndex = routeMatches(trip, codes);
      if (atIndex < 0) continue;
      var active = bartData.services[trip[2]];
      for (var dj = 0; dj < dateChoices.length; dj++) {
        if (!serviceRuns(active, dateChoices[dj])) continue;
        var scheduled = schedule.bartServiceTime(dateChoices[dj], trip[4][atIndex]);
        var distance = Math.abs(scheduled - anchor);
        if (distance < bestDistance) {
          secondDistance = bestDistance;
          bestDistance = distance;
          candidateTrip = trip;
          candidateDate = dateChoices[dj];
          candidateIndex = atIndex;
          candidateTime = scheduled;
        } else if (distance < secondDistance) secondDistance = distance;
      }
    }
    var tolerance = req.s ? 4 * MINUTE : 8 * MINUTE;
    if (!candidateTrip || bestDistance > tolerance || secondDistance - bestDistance < 90 * 1000) {
      throw new Error("BART train does not match one scheduled trip");
    }
  }

  var route = bartData.routes[candidateTrip[1]];
  var fullCodes = bartData.patterns[candidateTrip[3]];
  var times = candidateTrip[4];
  var stopIndex = fullCodes.indexOf(station);
  if (stopIndex < 0 || (direction && route[1] !== direction)) throw new Error("BART trip direction is unavailable");
  var stops = [];
  for (var si = stopIndex; si < fullCodes.length; si++) {
    var code = fullCodes[si];
    var info = bartData.stations[code];
    if (!info) continue;
    stops.push({
      code: code + "-" + route[1], name: info[0], lat: info[1], lon: info[2],
      when: schedule.bartServiceTime(candidateDate, times[si])
    });
  }
  if (!stops.length) throw new Error("BART trip has no remaining stops");

  var actualAnchor = numberTime(req.at);
  if (!isFinite(actualAnchor)) actualAnchor = anchor;
  var predictionAt = numberTime(req.asof);
  var initialFresh = isFinite(predictionAt) && now - predictionAt >= -MAX_FIX_FUTURE &&
    now - predictionAt <= 2 * MINUTE;
  var initialDelay = req.s || !initialFresh ? 0 : actualAnchor - candidateTime;
  if (!isFinite(initialDelay) || Math.abs(initialDelay) > 90 * MINUTE) initialDelay = 0;
  var live = !req.s && initialFresh ? { delay: initialDelay, ts: predictionAt } : null;
  var baseSelected = 0;
  for (var bi = 0; bi < stops.length; bi++) {
    if (stops[bi].when + initialDelay >= now - 90 * 1000) { baseSelected = bi; break; }
    baseSelected = bi;
  }
  var current = stops[baseSelected];
  var cached = transit511.cachedArrivals("BA", current.code);
  if (cached && Array.isArray(cached.list) && isFinite(cached.ts) &&
      now - cached.ts >= -MAX_FIX_FUTURE && now - cached.ts <= 2 * MINUTE) {
    var liveBest = null;
    var liveBestDiff = Infinity;
    var liveSecondDiff = Infinity;
    for (var ai = 0; ai < cached.list.length; ai++) {
      var arrival = cached.list[ai];
      if (arrival.s) continue;
      if (String(arrival.line || "").toLowerCase() !== route[0].toLowerCase() ||
          !sameDestination(arrival.dest, bartData.stations[fullCodes[fullCodes.length - 1]][0])) continue;
      var actual = numberTime(arrival.when);
      var aimed = numberTime(arrival.scheduledWhen);
      var hasId = String(arrival.v || "") === String(candidateTrip[0]);
      var score = isFinite(aimed) ? Math.abs(aimed - current.when) :
        (isFinite(actual) ? Math.abs(actual - current.when - initialDelay) : Infinity);
      if (score > 90 * MINUTE) continue;
      if (!hasId && score > 5 * MINUTE) continue;
      if (hasId && isFinite(actual)) score = Math.min(score, Math.abs(actual - current.when - initialDelay));
      if (score < liveBestDiff) {
        liveSecondDiff = liveBestDiff;
        liveBestDiff = score;
        liveBest = isFinite(actual) ? { delay: actual - current.when, ts: cached.ts } : null;
      } else if (score < liveSecondDiff) liveSecondDiff = score;
    }
    if (liveBest && (liveBestDiff === 0 || liveSecondDiff - liveBestDiff >= 90 * 1000)) live = liveBest;
  }
  var delay = live ? live.delay : 0;
  var selected = 0;
  for (var ni = 0; ni < stops.length; ni++) {
    if (stops[ni].when + delay >= now - 90 * 1000) { selected = ni; break; }
    selected = ni;
  }

  var gpsState = "schedule";
  var gpsIndex;
  var gpsAt = false;
  var gpsSegment = -1;
  var gpsFraction = 0;
  var gpsOutsideRoute = false;
  var originDeparture = stops[0].when + delay;
  if (fix && isFinite(fix.lat) && isFinite(fix.lon) && isFinite(Number(fix.ts)) &&
      now - Number(fix.ts) <= MAX_FIX_AGE && Number(fix.ts) - now <= MAX_FIX_FUTURE &&
      isFinite(Number(fix.accuracy)) && Number(fix.accuracy) > 0 && Number(fix.accuracy) <= MAX_FIX_ACCURACY) {
    var latScale = 111195;
    var lonScale = 111195 * Math.cos(fix.lat * Math.PI / 180);
    var px = fix.lon * lonScale, py = fix.lat * latScale;
    var lengths = [0], bestDistance = Infinity, along = 0, running = 0;
    for (var gi = 1; gi < stops.length; gi++) {
      var ax = stops[gi - 1].lon * lonScale, ay = stops[gi - 1].lat * latScale;
      var bx = stops[gi].lon * lonScale, by = stops[gi].lat * latScale;
      var dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
      var t = length2 ? ((px - ax) * dx + (py - ay) * dy) / length2 : 0;
      t = Math.max(0, Math.min(1, t));
      var qx = ax + t * dx, qy = ay + t * dy;
      var distance = Math.sqrt((px - qx) * (px - qx) + (py - qy) * (py - qy));
      var segment = Math.sqrt(length2);
      if (distance < bestDistance) {
        bestDistance = distance;
        along = running + segment * t;
        gpsSegment = gi - 1;
        gpsFraction = t;
      }
      running += segment;
      lengths[gi] = running;
    }
    var maxDistance = Math.min(500, Math.max(250, Number(fix.accuracy) * 3 + 120));
    gpsOutsideRoute = bestDistance > maxDistance;
    if (bestDistance <= maxDistance && (now >= originDeparture - 90 * 1000 || along <= 250)) {
      gpsIndex = stops.length - 1;
      for (var gi2 = 0; gi2 < stops.length; gi2++) {
        if (lengths[gi2] >= along - 250) { gpsIndex = gi2; break; }
      }
      gpsAt = Math.abs(lengths[gpsIndex] - along) <= 250;
      var previousGps = Number(req.lastGps);
      if (isFinite(previousGps) && previousGps >= 0 && previousGps < stops.length && gpsIndex < previousGps) {
        if (previousGps - gpsIndex <= 1) gpsIndex = previousGps;
        else gpsIndex = undefined;
      }
      if (gpsIndex !== undefined) {
        selected = gpsIndex;
        // gpsAt must describe the final index after holding progress against
        // a one-stop GPS backtrack.
        gpsAt = Math.abs(lengths[gpsIndex] - along) <= 250;
        gpsState = "gps";
      }
      else gpsSegment = -1;
    } else {
      gpsSegment = -1;
    }
  }

  if (req.pick && !req.track) selected = 0;
  var pickMinimum = Math.min(1, stops.length - 1);
  if (req.pick && req.track) {
    pickMinimum = Math.max(pickMinimum, Math.min(stops.length - 1,
      selected + (gpsState === "gps" && gpsAt ? 1 : 0)));
    var lastGps = Number(req.lastGps);
    var gpsFloor = gpsState !== "gps" && req.lastGps !== undefined && req.lastGps !== null &&
      isFinite(lastGps) && lastGps >= 0 &&
      lastGps < stops.length && Math.floor(lastGps) === lastGps ? lastGps : -1;
    if (gpsFloor >= 0) pickMinimum = Math.max(pickMinimum, gpsFloor);
    while (pickMinimum < stops.length - 1 && (gpsState === "gps"
      ? lengths[pickMinimum] <= along
      : (pickMinimum !== gpsFloor && stops[pickMinimum].when + delay <= now))) pickMinimum++;
  }
  if (req.pick === -1) req.pick = pickMinimum + 1;
  var pick = req.pick ? Math.max(pickMinimum, Math.min(stops.length - 1, Number(req.pick) - 1)) : -1;
  var pageStart = pick >= 0 ? Math.max(0, pick - 5) : Math.max(0, selected - 1);
  if (req.o !== undefined && pick < 0) pageStart = Math.max(0, Math.min(stops.length - 1, Number(req.o) || 0));
  var rows = [];
  for (var rowIndex = pageStart; rowIndex < stops.length && rows.length < PAGE_SIZE; rowIndex++) {
    rows.push(displayNames.fitName(stops[rowIndex].name,
      { width: 167, bold: true, maxBytes: 25 }));
  }
  var focus = pick >= 0 ? pick : selected;
  var target = pick >= 0 ? stops[pick] : (req.d !== undefined ? stops[Math.max(0, Math.min(stops.length - 1, Number(req.d)))] : null);
  var source = gpsState === "gps" ? "gps" : live ? "live" : "schedule";
  var destinationIndex = pick >= 0 ? pick : req.d !== undefined ?
    Math.max(0, Math.min(stops.length - 1, Number(req.d))) : -1;
  var targetWhen = target ? target.when + delay : stops[selected].when + delay;
  if (source === "gps" && target && gpsSegment >= 0 && destinationIndex >= gpsSegment + 1) {
    var progressFrom = stops[gpsSegment], progressTo = stops[gpsSegment + 1];
    var scheduledProgress = progressFrom.when + gpsFraction * (progressTo.when - progressFrom.when);
    targetWhen = now + Math.max(0, target.when - scheduledProgress);
  }
  var eta = etaLabel(targetWhen, now);
  var footer = pick >= 0 ? "Select: " + target.name :
    (target ? destinationFooter(target, source, eta) :
      (source === "gps" ? "GPS · Next " : source === "live" ? "Live · Next " : "Schedule · Next ") + stops[selected].name);
  if (source === "gps" && pick < 0 && req.d !== undefined && destinationIndex >= 0 &&
      (selected > destinationIndex || (selected === destinationIndex && gpsAt))) {
    footer = arrivedFooter(stops[destinationIndex]);
  }
  var response = mapJourneyResponse("BA", route[0] + " " + route[1] + " · " + route[2],
    pageStart, stops.length, focus, rows, footer, source,
    source === "gps" ? (gpsAt ? "at" : "enroute") : "forecast",
    Math.round(delay / MINUTE), stops[selected].code, stops[selected].when + delay);
  response.origin = 0;
  if (req.pick) response.current = selected;
  if (source === "gps") response.lastGps = selected;
  if (!req.pick && source === "gps" && req.d !== undefined) {
    var alertDestination = Math.max(0, Math.min(stops.length - 1, Number(req.d)));
    var alert = confirmedDestinationArrival(source, selected, alertDestination, gpsAt) ? 2 :
      (selected === alertDestination && selected > 0 ? 1 : 0);
    alert = upgradedAlert(req.alert, alert);
    if (alert) response.alert = alert;
  }
  var bartDestinationArrived = confirmedDestinationArrival(source, selected,
    destinationIndex, gpsAt);
  var bartIdentity = ["BA", candidateTrip[0], origin, Math.round(anchor), destinationIndex].join(":");
  var bartCompletion = completion.update(req, now, bartDestinationArrived,
    gpsState === "gps" || gpsOutsideRoute, gpsOutsideRoute, bartIdentity);
  if (bartCompletion.done) {
    response.done = 1;
    delete response.nextCode;
  }
  if (req.geo && pick < 0) {
    var station = stops[selected].code.replace(/-[NS]$/, "");
    var mapRequest = {
      identity: req.c, station: station, codes: fullCodes, selected: fullCodes.indexOf(station),
      lineColor: route[3], layer: req.layer
    };
    if (source === "gps" && gpsSegment >= 0) {
      mapRequest.from = stops[gpsSegment].code.replace(/-[NS]$/, "");
      mapRequest.to = stops[gpsSegment + 1].code.replace(/-[NS]$/, "");
      mapRequest.fraction = gpsFraction;
    }
    var tile = require("./transitMap").getRailJourneyMap(mapRequest);
    if (!tile) throw new Error("BART journey map unavailable");
    tile.title = response.title;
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

module.exports = {
  getJourney: getJourney,
  getBartJourney: getBartJourney,
  visualCodes: visualCodes,
  confirmedDestinationArrival: confirmedDestinationArrival
};

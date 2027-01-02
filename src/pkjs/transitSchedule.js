var data = require("./transitScheduleData");
var caltrainTrains = require("./transitCaltrainTrains");
var holidays = require("./holidayCalendar");
var bundled = require("./transitBundledSchedule");
var displayNames = require("./displayNames");
var bartData;
var SCHEDULE_LOOKAHEAD_MS = 135 * 60000;
var bartLinesByStop = {};
var bartTripsByStop = {};
var bartEndByStop = {};
function ensureBartIndex() {
  if (bartData) return;
  bartData = require("./bartJourneyData");
  for (var bartTripIndex = 0; bartTripIndex < bartData.trips.length; bartTripIndex++) {
    var bartTrip = bartData.trips[bartTripIndex];
    var bartRoute = bartData.routes[bartTrip[1]];
    var bartPattern = bartData.patterns[bartTrip[3]];
    if (!bartRoute || !bartPattern) continue;
    for (var bartStopIndex = 0; bartStopIndex < bartPattern.length; bartStopIndex++) {
      var bartCode = bartPattern[bartStopIndex] + "-" + bartRoute[1];
      var bartLines = bartLinesByStop[bartCode] || (bartLinesByStop[bartCode] = []);
      if (bartLines.indexOf(bartRoute[0]) < 0) bartLines.push(bartRoute[0]);
      (bartTripsByStop[bartCode] || (bartTripsByStop[bartCode] = [])).push(bartTrip);
      var serviceEnd = bartData.services[bartTrip[2]][2];
      if (!bartEndByStop[bartCode] || serviceEnd > bartEndByStop[bartCode]) {
        bartEndByStop[bartCode] = serviceEnd;
      }
    }
  }
}


function dateKey(date) {
  var month = date.getMonth() + 1;
  var day = date.getDate();
  return String(date.getFullYear()) +
    (month < 10 ? "0" : "") + month +
    (day < 10 ? "0" : "") + day;
}

function midnight(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function serviceType(agency, date) {
  var key = dateKey(date);
  var exception = holidays.lookup(agency, key) || data.serviceExceptions[agency][key];
  if (exception) return exception;
  var day = date.getDay();
  if (day !== 0 && day !== 6) return "weekday";
  if (agency === "CT") return "weekend";
  if (agency === "SM") return day === 0 ? "sunday" : "saturday";
  return "closed";
}

function eventTime(serviceDate, minute) {
  var date = midnight(serviceDate);
  date.setMinutes(minute);
  return date.getTime();
}

function bartServiceTime(serviceDate, seconds) {
  var noon = new Date(serviceDate.getFullYear(), serviceDate.getMonth(), serviceDate.getDate(), 12);
  return noon.getTime() - 12 * 60 * 60 * 1000 + seconds * 1000;
}

function inRange(key, start, end) {
  return key >= start && key <= end;
}

function samtransServiceTimes(code, now) {
  var feed = data.samtrans251;
  var stop = feed.stops[String(code)];
  if (!stop) return [];
  var date = new Date(now);
  var key = dateKey(date);
  if (!inRange(key, feed.feedStart, feed.feedEnd)) return [];
  var kind = serviceType("SM", date);
  if (kind === "closed") return [];
  var times = kind === "sunday" ? stop[5] :
    (kind === "saturday" ? stop[4] : stop[3]);
  return times.map(function (minute) {
    return {
      line: "251",
      dest: "Foster City - Hillsdale",
      when: eventTime(date, minute),
      s: 1
    };
  });
}

function caltrainTrainNumber(tripId) {
  if (tripId === undefined || tripId === null) return null;
  var number = caltrainTrains.tripNumbers[String(tripId)];
  return number === undefined ? null : number;
}

function caltrainTrainNumberAtStopTime(code, service, minute) {
  var stop = caltrainTrains.stopTimes[String(code)];
  var pairs = stop && stop[service];
  if (!pairs) return null;
  for (var i = 0; i < pairs.length; i += 2) {
    if (pairs[i] === minute) return caltrainTrainNumber(pairs[i + 1]);
  }
  return null;
}

function caltrainTrainNumberAtTime(code, when) {
  var ms = typeof when === "number" ? when : Date.parse(when);
  if (!isFinite(ms)) return null;
  var date = new Date(ms);
  var minute = date.getHours() * 60 + date.getMinutes();
  if (inRange(dateKey(date), data.feedStart, data.feedEnd)) {
    var kind = serviceType("CT", date);
    var number = caltrainTrainNumberAtStopTime(code, kind, minute);
    if (number) return number;
  }

  // GTFS times after 24:00 belong to the previous service date.
  var previous = new Date(date);
  previous.setDate(previous.getDate() - 1);
  if (!inRange(dateKey(previous), data.feedStart, data.feedEnd)) return null;
  return caltrainTrainNumberAtStopTime(
    code, serviceType("CT", previous), minute + 24 * 60
  );
}

function caltrainScheduledTime(code, trainNo, nearWhen) {
  var stop = caltrainTrains.stopTimes[String(code)];
  if (!stop || !trainNo) return null;
  var best = null;
  var bestDiff = Infinity;
  for (var offset = -1; offset <= 1; offset++) {
    var date = new Date(nearWhen);
    date.setDate(date.getDate() + offset);
    if (!inRange(dateKey(date), data.feedStart, data.feedEnd)) continue;
    var pairs = stop[serviceType("CT", date)] || [];
    for (var i = 0; i < pairs.length; i += 2) {
      if (caltrainTrainNumber(pairs[i + 1]) !== trainNo) continue;
      var when = eventTime(date, pairs[i]);
      var diff = Math.abs(when - nearWhen);
      if (diff < bestDiff) { best = when; bestDiff = diff; }
    }
  }
  return bestDiff < 12 * 60 * 60000 ? best : null;
}

function scheduledClockTime(when) {
  var date = new Date(when);
  var hour = date.getHours();
  var minute = date.getMinutes();
  return (hour % 12 || 12) + ":" + (minute < 10 ? "0" : "") + minute;
}

function commuteStopGroup(agency, code) {
  var route = data.commute[agency];
  var groups = route && route.stopGroups || {};
  code = String(code);
  for (var primary in groups) {
    var codes = groups[primary];
    if (String(primary) === code || codes.indexOf(code) >= 0) {
      return codes.map(String);
    }
  }
  return [code];
}

function commuteDisplayStops(agency) {
  var route = data.commute[agency];
  if (!route) return [];
  var out = [];
  var seen = {};
  route.stops.forEach(function (raw) {
    var codes = commuteStopGroup(agency, raw[0]);
    var primary = codes[0];
    if (seen[primary]) return;
    seen[primary] = 1;
    var first = raw;
    var places = [];
    for (var i = 0; i < codes.length; i++) {
      for (var j = 0; j < route.stops.length; j++) {
        var candidate = route.stops[j];
        if (String(candidate[0]) !== codes[i]) continue;
        if (codes[i] === primary) first = candidate;
        places.push({ code: codes[i], lat: candidate[2], lon: candidate[3] });
        break;
      }
    }
    out.push({
      code: primary,
      name: String(first[1]).replace(/ \((?:AM|PM) Only\)$/, ""),
      codes: codes,
      places: places
    });
  });
  return out;
}

function commuteServiceTimes(agency, stop, now) {
  if (serviceType(agency, new Date(now)) === "closed") return [];
  var out = [];
  for (var j = 0; j < stop[4].length; j++) {
    out.push({
      line: stop[6] && stop[6][j] || agency,
      dest: stop[5],
      when: eventTime(new Date(now), stop[4][j]),
      s: 1
    });
  }
  return out;
}

function getStopServiceTimes(agency, code, now) {
  var route = data.commute[agency];
  if (!route) return [];
  for (var i = 0; i < route.stops.length; i++) {
    if (String(route.stops[i][0]) === String(code)) {
      return commuteServiceTimes(agency, route.stops[i], now);
    }
  }
  return [];
}

function getServiceTimes(agency, code, now) {
  if (agency === "SM") return samtransServiceTimes(code, now);
  var route = data.commute[agency];
  if (!route) return [];
  var codes = commuteStopGroup(agency, code);
  var out = [];
  for (var i = 0; i < codes.length; i++) {
    for (var j = 0; j < route.stops.length; j++) {
      var stop = route.stops[j];
      if (String(stop[0]) === codes[i]) {
        out = out.concat(commuteServiceTimes(agency, stop, now));
        break;
      }
    }
  }
  out.sort(function (a, b) {
    if (a.when !== b.when) return a.when - b.when;
    return a.line < b.line ? -1 : (a.line > b.line ? 1 : 0);
  });
  return uniqueCalls(out);
}

function uniqueCalls(out) {
  var unique = [];
  for (var n = 0; n < out.length; n++) {
    if (!n || out[n].when !== out[n - 1].when ||
        out[n].line !== out[n - 1].line || out[n].dest !== out[n - 1].dest) {
      unique.push(out[n]);
    }
  }
  return unique;
}

function commuteArrivals(agency, code, now, limit) {
  var times = upcomingServiceTimes(getServiceTimes, agency, code, now);
  var out = [];
  for (var i = 0; i < times.length && out.length < limit; i++) {
    if (times[i].when >= now - 60000) out.push(times[i]);
  }
  return out;
}

function getStopArrivals(agency, code, now, limit) {
  var times = upcomingServiceTimes(getStopServiceTimes, agency, code, now);
  var out = [];
  for (var i = 0; i < times.length && out.length < limit; i++) {
    if (times[i].when >= now - 60000) out.push(times[i]);
  }
  return out;
}

function upcomingServiceTimes(load, agency, code, now) {
  var yesterday = new Date(now), tomorrow = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  tomorrow.setDate(tomorrow.getDate() + 1);
  var times = load(agency, code, yesterday.getTime()).concat(load(agency, code, now));
  times = times.concat(load(agency, code, tomorrow.getTime()).filter(function (call) {
    return call.when <= now + SCHEDULE_LOOKAHEAD_MS;
  }));
  times.sort(function (a, b) {
    return a.when - b.when || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0);
  });
  return uniqueCalls(times);
}

function caltrainArrivals(code, now, limit) {
  var dates = [new Date(now), new Date(now), new Date(now)];
  dates[0].setDate(dates[0].getDate() - 1);
  dates[2].setDate(dates[2].getDate() + 1);
  var out = [];
  for (var d = 0; d < dates.length; d++) {
    var calls = caltrainArrivalsForDate(code, now, dates[d]);
    if (d === 2) calls = calls.filter(function (call) { return call.when <= now + SCHEDULE_LOOKAHEAD_MS; });
    out = out.concat(calls);
  }
  out.sort(function (a, b) { return a.when - b.when; });
  return out.slice(0, limit);
}

function getArrivals(agency, code, now, limit) {
  limit = Math.max(1, Math.min(10, limit || 6));
  if (agency === "CT") return caltrainArrivals(code, now, limit);
  if (agency === "SM") {
    var sm = upcomingServiceTimes(getServiceTimes, agency, code, now);
    return sm.filter(function (arrival) { return arrival.when >= now - 60000; })
      .slice(0, limit);
  }
  return commuteArrivals(agency, code, now, limit);
}

// Arrivals-screen fallback. Search service dates directly until the requested
// few calls are found. This avoids widening the agency-wide stop-info scan,
// which runs for every stop on the list. CT/SM stop at their bundled feed end;
// recurring commuter schedules have a bounded 30-day holiday/calendar search.
function getNextScheduledArrivals(agency, code, now, limit, physicalStop, onlyLine) {
  var specialized251 = agency === "SM" && data.samtrans251.stops[String(code)] &&
    (!onlyLine || onlyLine === "251");
  if (bundled.supportsAgency(agency) && bundled.hasStop(agency, code) && !specialized251) {
    return bundled.getArrivals(agency, code, now, limit, onlyLine);
  }
  if (agency === "BA") ensureBartIndex();
  // Fetch a broader candidate window before matching live trips and applying
  // per-route supplement limits. Trimming to the display cap here can discard
  // every quiet route behind live-matched or route-capped calls.
  limit = Math.max(1, Math.min(20, limit || 3));
  var firstDate = new Date(now);
  firstDate.setHours(0, 0, 0, 0);
  firstDate.setDate(firstDate.getDate() - 1); // includes >24:00 service calls
  var lastKey = agency === "CT" ? data.feedEnd :
    (agency === "SM" ? data.samtrans251.feedEnd :
      (agency === "BA" ? bartEndByStop[String(code)] : null));
  var maxDays = lastKey ? 400 : 30;
  var out = specialized251 && !onlyLine
    ? bundled.getArrivals(agency, code, now, limit).filter(function (a) { return a.line !== "251"; })
    : [];
  for (var offset = 0; offset < maxDays; offset++) {
    var date = new Date(firstDate);
    date.setDate(date.getDate() + offset);
    if (lastKey && dateKey(date) > lastKey) break;
    var dayCalls;
    if (agency === "BA") {
      dayCalls = bartArrivalsForDate(code, now, date);
    } else if (agency === "CT") {
      dayCalls = caltrainArrivalsForDate(code, now, date);
    } else if (agency === "SM") {
      dayCalls = samtransServiceTimes(code, date.getTime());
    } else {
      dayCalls = physicalStop
        ? getStopServiceTimes(agency, code, date.getTime())
        : getServiceTimes(agency, code, date.getTime());
    }
    for (var i = 0; i < dayCalls.length; i++) {
      if (dayCalls[i].when >= now - 60000 &&
          (!onlyLine || dayCalls[i].line === onlyLine)) out.push(dayCalls[i]);
    }
    out.sort(function (a, b) { return a.when - b.when; });
    var nextDay = new Date(date);
    nextDay.setDate(nextDay.getDate() + 1);
    if (out.length >= limit && out[limit - 1].when < nextDay.getTime()) return out.slice(0, limit);
  }
  out.sort(function (a, b) { return a.when - b.when; });
  return out.slice(0, limit);
}

function bartArrivalsForDate(code, now, serviceDate) {
  var key = dateKey(serviceDate);
  var out = [];
  var trips = bartTripsByStop[String(code)];
  if (!trips) return out;
  for (var i = 0; i < trips.length; i++) {
    var trip = trips[i];
    var route = bartData.routes[trip[1]];
    var pattern = bartData.patterns[trip[3]];
    if (!route || !pattern || route[1] !== String(code).slice(-1)) continue;
    var stopIndex = pattern.indexOf(String(code).slice(0, -2));
    if (stopIndex < 0 || stopIndex === pattern.length - 1) continue;
    var service = bartData.services[trip[2]];
    var exception = service[3][key];
    var runs = exception !== undefined ? exception === 1 :
      key >= service[1] && key <= service[2] &&
      !!(service[0] & (1 << ((serviceDate.getDay() + 6) % 7)));
    if (!runs) continue;
    var when = bartServiceTime(serviceDate, trip[4][stopIndex]);
    if (when < now - 60000) continue;
    var terminal = bartData.stations[pattern[pattern.length - 1]];
    var arrival = {
      line: route[0], dest: terminal ? terminal[0] : route[2],
      when: when, s: 1, v: trip[0]
    };
    var color = /^(green|yellow|red|orange|blue)$/i.exec(route[0]);
    if (color) arrival.k = color[1].charAt(0).toLowerCase();
    out.push(arrival);
  }
  out.sort(function (a, b) { return a.when - b.when; });
  return out;
}

function caltrainArrivalsForDate(code, now, serviceDate) {
  var stop = data.ct[String(code)];
  var key = dateKey(serviceDate);
  if (!stop || !inRange(key, data.feedStart, data.feedEnd)) return [];
  var day = serviceType("CT", serviceDate);
  if (day === "closed") return [];
  var out = [];
  for (var p = 0; p < stop[3].length; p++) {
    var pattern = stop[3][p];
    var times = day === "special" ? pattern[4] :
      (day === "weekend" ? pattern[3] : pattern[2]);
    for (var t = 0; t < times.length; t++) {
      var when = eventTime(serviceDate, times[t]);
      if (when < now - 60000) continue;
      var kind = day === "special" ? "special" :
        (day === "weekend" ? "weekend" : "weekday");
      var arrival = { line: pattern[0], dest: pattern[1], when: when, s: 1 };
      var trainNo = caltrainTrainNumberAtStopTime(code, kind, times[t]);
      if (trainNo) {
        arrival.t = trainNo;
        arrival.h = scheduledClockTime(when);
      }
      out.push(arrival);
    }
  }
  return out;
}

function destinationKey(arrival) {
  return String(arrival.dest || "").toLowerCase()
    .replace(/\bstreet\b/g, "st")
    .replace(/\bavenue\b/g, "ave")
    .replace(/\bboulevard\b/g, "blvd")
    .replace(/\bdrive\b/g, "dr")
    .replace(/\broad\b/g, "rd")
    .replace(/[^a-z0-9]/g, "");
}

function routeKey(arrival) {
  return arrival.line + ":" + destinationKey(arrival);
}

function sameRoute(a, b) {
  if (a.line !== b.line) return false;
  var x = destinationKey(a), y = destinationKey(b);
  return !x || !y || x === y ||
    (x.length >= 5 && y.indexOf(x) === 0) || (y.length >= 5 && x.indexOf(y) === 0);
}

function matchingDirection(a, b) {
  var aDir = a.dir || a.direction || "";
  var bDir = b.dir || b.direction || "";
  return !aDir || !bDir || String(aDir) === String(bDir);
}

function sameVehicleNearServiceTime(arrival, candidate) {
  var aimed = Number(arrival.scheduledWhen || arrival.q);
  if (isFinite(aimed)) return Math.abs(candidate.when - aimed) <= 60000;
  return Math.abs(candidate.when - arrival.when) <= 6 * 60 * 60000;
}

function canonicalDestination(a, b) {
  var left = String(a.dest || "");
  var right = String(b.dest || "");
  if (!left || !right || !sameRoute(a, b)) return "";
  var fuller = left.length >= right.length ? left : right;
  var shorter = left.length >= right.length ? right : left;
  var opts = { width: 142, bold: false, maxBytes: 24, aliases: [shorter] };
  if (displayNames.fitsName(fuller, opts)) return fuller;
  var fitted = displayNames.fitName(fuller, opts);
  return fitted && displayNames.fitsName(fitted, opts) ? fitted : "";
}

function candidateForLive(arrival, scheduled, matched) {
  // Provider trip ids (BART) and train numbers (Caltrain) are stronger than
  // headsign text, which commonly differs between SIRI and GTFS.
  for (var i = 0; i < scheduled.length; i++) {
    var candidate = scheduled[i];
    if (matched[i] || !matchingDirection(arrival, candidate)) continue;
    if (arrival.v && candidate.v && String(arrival.v) === String(candidate.v)) {
      // A GTFS trip id recurs on each service day. Keep the ID authoritative
      // for delayed predictions, but do not match tomorrow's same trip.
      if (Math.abs(candidate.when - arrival.when) <= 6 * 60 * 60000) return i;
      continue;
    }
    if (!sameVehicleNearServiceTime(arrival, candidate)) continue;
    if (arrival.t && candidate.t && String(arrival.t) === String(candidate.t)) return i;
  }

  if (!arrival.line) return -1;
  var anchor = arrival.scheduledWhen || arrival.q;
  if (isFinite(anchor)) {
    var anchored = [];
    for (var j = 0; j < scheduled.length; j++) {
      var aimedCandidate = scheduled[j];
      if (aimedCandidate.line !== arrival.line || !matchingDirection(arrival, aimedCandidate) ||
          Math.floor(aimedCandidate.when / 60000) !== Math.floor(anchor / 60000)) continue;
      if (!matched[j]) anchored.push(j);
    }
    // Bundled feeds store times at minute precision. Prefer that same service
    // minute before accepting an adjacent call inside the inclusive ±60s
    // window; otherwise two consecutive trips with one headsign look equal.
    if (!anchored.length) {
      for (var j2 = 0; j2 < scheduled.length; j2++) {
        var adjacent = scheduled[j2];
        if (adjacent.line === arrival.line && matchingDirection(arrival, adjacent) &&
            Math.abs(adjacent.when - anchor) <= 60000 && !matched[j2]) anchored.push(j2);
      }
    }
    // Aimed time is an authoritative trip anchor. Permit a provider headsign
    // alias only when it identifies one scheduled call on this line/direction.
    if (anchored.length > 1) {
      var destinationMatch = -1;
      var destinationMatches = 0;
      for (var m = 0; m < anchored.length; m++) {
        var anchoredCandidate = scheduled[anchored[m]];
        if (arrival.dest && anchoredCandidate.dest && sameRoute(arrival, anchoredCandidate)) {
          destinationMatch = anchored[m];
          destinationMatches++;
        }
      }
      if (destinationMatches === 1) anchored = destinationMatch;
      else return -1;
    } else if (anchored.length === 1) {
      anchored = anchored[0];
    } else {
      anchored = -1;
    }
    return anchored >= 0 ? anchored : -1;
  }

  var best = -1;
  var bestDiff = Infinity;
  var secondDiff = Infinity;
  for (var k = 0; k < scheduled.length; k++) {
    var candidateByDest = scheduled[k];
    if (matched[k] || candidateByDest.line !== arrival.line ||
        !matchingDirection(arrival, candidateByDest) || !sameRoute(arrival, candidateByDest)) continue;
    var diff = Math.abs(candidateByDest.when - arrival.when);
    if (diff < bestDiff) { secondDiff = bestDiff; bestDiff = diff; best = k; }
    else if (diff < secondDiff) secondDiff = diff;
  }
  return best >= 0 && bestDiff <= 5 * 60000 && secondDiff - bestDiff > 90000
    ? best : -1;
}

function annotateScheduleMatches(arrivals, scheduled) {
  var matched = {};
  arrivals.forEach(function (arrival) {
    var i = candidateForLive(arrival, scheduled, matched);
    if (i < 0) return;
    matched[i] = true;
    var scheduleWhen = scheduled[i].when;
    var liveKey = destinationKey(arrival);
    var scheduledKey = destinationKey(scheduled[i]);
    var canonical = canonicalDestination(arrival, scheduled[i]);
    if (canonical) {
      // Keep both departures on the same pin identity while retaining the
      // original GTFS headsign for the phone's route-map lookup.
      var mapDest = scheduled[i].rawDest || scheduled[i].dest;
      if (mapDest && mapDest !== canonical) arrival.rawDest = mapDest;
      arrival.dest = canonical;
      scheduled[i].dest = canonical;
      for (var j = 0; j < scheduled.length; j++) {
        var relatedScheduleKey = destinationKey(scheduled[j]);
        if (scheduled[j].line === scheduled[i].line && scheduled[j].dest &&
            matchingDirection(scheduled[i], scheduled[j]) &&
            (relatedScheduleKey === liveKey || relatedScheduleKey === scheduledKey)) {
          scheduled[j].dest = canonical;
        }
      }
      for (var k = 0; k < arrivals.length; k++) {
        var relatedLiveKey = destinationKey(arrivals[k]);
        if (arrivals[k].line === arrival.line && arrivals[k].dest &&
            matchingDirection(arrival, arrivals[k]) &&
            (relatedLiveKey === liveKey || relatedLiveKey === scheduledKey)) {
          arrivals[k].dest = canonical;
          if (mapDest && mapDest !== canonical) arrivals[k].rawDest = mapDest;
        }
      }
    }
    if (!arrival.s && (arrival.q || Math.abs(arrival.when - scheduleWhen) > 120000)) {
      // Keep an authoritative aimed/previous q (which may include seconds)
      // instead of replacing it with a minute-floored GTFS value.
      if (!arrival.q && isFinite(arrival.scheduledWhen) &&
          Math.abs(arrival.scheduledWhen - scheduleWhen) <= 60000) {
        arrival.q = arrival.scheduledWhen;
      } else if (!arrival.q) {
        arrival.q = scheduleWhen;
      }
    }
  });
  return matched;
}

function supplementArrivals(arrivals, scheduled, limit, agency) {
  var result = arrivals.slice();
  var matched = annotateScheduleMatches(arrivals, scheduled);
  var counts = {};
  arrivals.forEach(function (arrival) {
    var key = routeKey(arrival);
    counts[key] = (counts[key] || 0) + 1;
  });
  var hasLive = arrivals.some(function (arrival) { return !arrival.s; });
  for (var i = 0; i < scheduled.length && result.length < limit; i++) {
    var candidate = scheduled[i];
    var key = routeKey(candidate);
    if (matched[i] || (agency !== "CT" && hasLive && (counts[key] || 0) >= 3)) continue;
    result.push(candidate);
    counts[key] = (counts[key] || 0) + 1;
  }
  result.sort(function (a, b) { return a.when - b.when; });
  return result;
}

function hasArrivalsWithin(agency, code, now, horizonMs) {
  var arrivals = getArrivals(agency, code, now, 1);
  return !!(arrivals.length && arrivals[0].when <= now +
    (horizonMs === undefined ? SCHEDULE_LOOKAHEAD_MS : horizonMs));
}

function hasScheduleFallback(agency, code) {
  if (agency === "BA") {
    ensureBartIndex();
    return !!bartLinesByStop[String(code)];
  }
  if (agency === "CT") return !!data.ct[String(code)];
  if (bundled.supportsAgency(agency)) return bundled.hasStop(agency, code) ||
    (agency === "SM" && !!data.samtrans251.stops[String(code)]);
  var route = data.commute[agency];
  if (!route) return false;
  var codes = commuteStopGroup(agency, code);
  return route.stops.some(function (stop) {
    return codes.indexOf(String(stop[0])) >= 0;
  });
}

function getKnownLines(agency, code) {
  var lines = bundled.knownLines(agency, code);
  if (agency === "BA") {
    ensureBartIndex();
    return (bartLinesByStop[String(code)] || []).slice();
  } else if (agency === "CT") {
    var ct = data.ct[String(code)];
    if (ct) ct[3].forEach(function (pattern) {
      if (pattern[0] && lines.indexOf(pattern[0]) < 0) lines.push(pattern[0]);
    });
  } else if (agency === "SM") {
    if (data.samtrans251.stops[String(code)] && lines.indexOf("251") < 0) lines.push("251");
  } else {
    var route = data.commute[agency];
    if (route) {
      var codes = commuteStopGroup(agency, code);
      route.stops.forEach(function (stop) {
        if (codes.indexOf(String(stop[0])) < 0) return;
        (stop[6] || []).forEach(function (line) {
          if (line && lines.indexOf(line) < 0) lines.push(line);
        });
      });
    }
  }
  return lines;
}

function hasScheduleCoverage(agency, now, code) {
  now = now || Date.now();
  var horizon = now + SCHEDULE_LOOKAHEAD_MS;
  var current = new Date(now);
  var lookahead = new Date(horizon);
  var prior = new Date(current);
  prior.setDate(prior.getDate() - 1);

  if (bundled.supportsAgency(agency) &&
      !(agency === "SM" && data.samtrans251.stops[String(code)] &&
        !bundled.hasStop(agency, code))) {
    return !!code && bundled.hasCoverage(agency, code, now, SCHEDULE_LOOKAHEAD_MS);
  }
  var feed = agency === "CT" ? data : agency === "SM" ? data.samtrans251 : null;
  if (agency === "BA") {
    ensureBartIndex();
    var trips = bartTripsByStop[String(code)] || [];
    var currentKey = dateKey(current);
    var lookaheadKey = dateKey(lookahead);
    for (var i = 0; i < trips.length; i++) {
      var service = bartData.services[trips[i][2]];
      if (service && currentKey >= service[1] && lookaheadKey <= service[2]) return true;
    }
    var priorKey = dateKey(prior);
    var priorService = trips.some(function (trip) {
      var service = bartData.services[trip[2]];
      return service && priorKey >= service[1] && priorKey <= service[2];
    });
    var priorCalls = code ? getNextScheduledArrivals(agency, code, now, 1) : [];
    return !!(priorService && priorCalls.length && priorCalls[0].when <= horizon);
  }
  if (!feed) return !!data.commute[agency];
  var currentDate = dateKey(current);
  var lookaheadDate = dateKey(lookahead);
  if (inRange(currentDate, feed.feedStart, feed.feedEnd) &&
      inRange(lookaheadDate, feed.feedStart, feed.feedEnd)) return true;
  // Expired feeds count only when the stop has a real upcoming call from the
  // prior service date (for example, a GTFS time after 24:00).
  var priorDate = dateKey(prior);
  if (!code || !inRange(priorDate, feed.feedStart, feed.feedEnd)) return false;
  var priorCalls = getNextScheduledArrivals(agency, code, now, 1);
  return !!(priorCalls.length && priorCalls[0].when <= horizon);
}

function fallbackStopCodes(agency) {
  if (agency === "BA") {
    ensureBartIndex();
    return Object.keys(bartLinesByStop);
  }
  if (agency === "CT") return Object.keys(data.ct);
  if (agency === "SM") return Object.keys(data.samtrans251.stops);
  return [];
}

function nearestScheduledTime(agency, code, when, maxDiffMs) {
  var times = getServiceTimes(agency, code, when);
  var best = null;
  var bestDiff = Infinity;
  for (var i = 0; i < times.length; i++) {
    var diff = Math.abs(times[i].when - when);
    if (diff < bestDiff) {
      best = times[i].when;
      bestDiff = diff;
    }
  }
  return bestDiff <= (maxDiffMs === undefined ? 20 * 60000 : maxDiffMs)
    ? best : null;
}

function commuteStops(agency) {
  var route = data.commute[agency];
  if (!route) return [];
  return route.stops.map(function (stop) {
    return [stop[0], stop[1], stop[2], stop[3]];
  });
}

function commuteStopInfo(agency, cb, liveForCode) {
  var route = data.commute[agency];
  var map = {};
  if (route) {
    commuteDisplayStops(agency).forEach(function (stop) {
      var liveTimes = [];
      var liveKnown = stop.codes.length > 0;
      stop.codes.forEach(function (code) {
        var live = liveForCode ? liveForCode(code) : null;
        if (!live || !live.known || !Array.isArray(live.times)) liveKnown = false;
        else live.times.forEach(function (when) {
          if (liveTimes.indexOf(when) < 0) liveTimes.push(when);
        });
      });
      stop.codes.forEach(function (code) {
        map[code] = {
          dirs: [], lines: getKnownLines(agency, code),
          liveTimes: liveTimes,
          liveKnown: liveKnown
        };
      });
    });
  }
  cb(null, map);
}

module.exports = {
  data: data,
  serviceType: serviceType,
  getArrivals: getArrivals,
  getNextScheduledArrivals: getNextScheduledArrivals,
  supplementArrivals: supplementArrivals,
  annotateScheduleMatches: annotateScheduleMatches,
  getServiceTimes: getServiceTimes,
  getStopArrivals: getStopArrivals,
  hasArrivalsWithin: hasArrivalsWithin,
  hasScheduleFallback: hasScheduleFallback,
  hasScheduleCoverage: hasScheduleCoverage,
  fallbackStopCodes: fallbackStopCodes,
  nearestScheduledTime: nearestScheduledTime,
  scheduleLookaheadMs: SCHEDULE_LOOKAHEAD_MS,
  bartServiceTime: bartServiceTime,
  caltrainTrainNumber: caltrainTrainNumber,
  caltrainTrainNumberAtTime: caltrainTrainNumberAtTime,
  caltrainScheduledTime: caltrainScheduledTime,
  scheduledClockTime: scheduledClockTime,
  commuteStops: commuteStops,
  commuteDisplayStops: commuteDisplayStops,
  commuteStopGroup: commuteStopGroup,
  commuteStopInfo: commuteStopInfo,
  hasBundledSchedule: bundled.supportsAgency,
  getKnownLines: getKnownLines
};

var data = require("./transitScheduleData");
var caltrainTrains = require("./transitCaltrainTrains");
var holidays = require("./holidayCalendar");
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
function getNextScheduledArrivals(agency, code, now, limit, physicalStop) {
  if (agency === "BA") ensureBartIndex();
  limit = Math.max(1, Math.min(10, limit || 3));
  var firstDate = new Date(now);
  firstDate.setHours(0, 0, 0, 0);
  firstDate.setDate(firstDate.getDate() - 1); // includes >24:00 service calls
  var lastKey = agency === "CT" ? data.feedEnd :
    (agency === "SM" ? data.samtrans251.feedEnd :
      (agency === "BA" ? bartEndByStop[String(code)] : null));
  var maxDays = lastKey ? 400 : 30;
  var out = [];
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
      if (dayCalls[i].when >= now - 60000) out.push(dayCalls[i]);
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

function supplementArrivals(arrivals, scheduled, limit, agency) {
  var result = arrivals.slice();
  var counts = {};
  arrivals.forEach(function (arrival) {
    counts[arrival.line] = (counts[arrival.line] || 0) + 1;
  });
  var hasLive = arrivals.some(function (arrival) { return !arrival.s; });
  var matched = {};
  arrivals.forEach(function (arrival) {
    var best = -1;
    var bestDiff = Infinity;
    // BART trip IDs recur on later service dates, so pair by ID only inside a
    // bounded window. This still folds a delayed live train into its schedule
    // even after the five-minute headsign/time fallback would miss it.
    if (arrival.v) {
      scheduled.forEach(function (candidate, i) {
        if (matched[i] || !candidate.v || String(arrival.v) !== String(candidate.v)) return;
        var tripDiff = Math.abs(candidate.when - arrival.when);
        if (tripDiff <= 6 * 60 * 60000 && tripDiff < bestDiff) {
          best = i;
          bestDiff = tripDiff;
        }
      });
      if (best >= 0) {
        matched[best] = true;
        return;
      }
    }
    scheduled.forEach(function (candidate, i) {
      if (matched[i]) return;
      if (arrival.t && candidate.t) {
        if (arrival.t !== candidate.t) return;
      } else if (arrival.line !== candidate.line) return;
      var diff = Math.abs((arrival.scheduledWhen || arrival.q || arrival.when) - candidate.when);
      if (diff < bestDiff) { best = i; bestDiff = diff; }
    });
    if (best >= 0 && ((arrival.t && arrival.t === scheduled[best].t) ||
        bestDiff <= 5 * 60000)) matched[best] = true;
  });
  for (var i = 0; i < scheduled.length && result.length < limit; i++) {
    var candidate = scheduled[i];
    if (matched[i] || (agency !== "CT" && hasLive && (counts[candidate.line] || 0) >= 3)) continue;
    result.push(candidate);
    counts[candidate.line] = (counts[candidate.line] || 0) + 1;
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
  if (agency === "SM") return !!data.samtrans251.stops[String(code)];
  var route = data.commute[agency];
  if (!route) return false;
  var codes = commuteStopGroup(agency, code);
  return route.stops.some(function (stop) {
    return codes.indexOf(String(stop[0])) >= 0;
  });
}

function getKnownLines(agency, code) {
  var lines = [];
  if (agency === "BA") {
    ensureBartIndex();
    return (bartLinesByStop[String(code)] || []).slice();
  } else if (agency === "CT") {
    var ct = data.ct[String(code)];
    if (ct) ct[3].forEach(function (pattern) {
      if (pattern[0] && lines.indexOf(pattern[0]) < 0) lines.push(pattern[0]);
    });
  } else if (agency === "SM") {
    if (data.samtrans251.stops[String(code)]) lines.push("251");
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

function hasScheduleCoverage(agency, now) {
  var feed = agency === "CT" ? data : agency === "SM" ? data.samtrans251 : null;
  if (!feed) return !!data.commute[agency];
  return inRange(dateKey(new Date(now)), feed.feedStart, feed.feedEnd) &&
    inRange(dateKey(new Date(now + SCHEDULE_LOOKAHEAD_MS)), feed.feedStart, feed.feedEnd);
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
      var groupTimes = [];
      var groupKnown = true;
      stop.codes.forEach(function (code) {
        var live = liveForCode ? liveForCode(code) : null;
        if (!live || !live.known) groupKnown = false;
        if (live && Array.isArray(live.times)) {
          for (var i = 0; i < live.times.length; i++) groupTimes.push(live.times[i]);
        }
        map[code] = {
          dirs: [], lines: getKnownLines(agency, code),
          liveTimes: live && Array.isArray(live.times) ? live.times : [],
          liveKnown: !!(live && live.known)
        };
      });
      // The primary code is the single row shown to the rider. Its availability
      // represents all physical AM/PM boarding points in that display group.
      map[stop.code].liveTimes = groupTimes;
      map[stop.code].liveKnown = groupKnown;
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
  getKnownLines: getKnownLines
};
